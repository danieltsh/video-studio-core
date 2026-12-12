#!/usr/bin/env node
/**
 * qc-podcast.mjs
 * Controle qualite technique, audio (EBU R128) et visuel (planche 3x3) d'un podcast monte.
 * Usage: node scripts/qc-podcast.mjs <video.mp4> <out-dir> [--times=3,15,35,60,120,300,600,900,1200]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function run(cmd, args) {
  return spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 50 * 1024 * 1024 });
}

function main() {
  const args = process.argv.slice(2);
  const pos = args.filter((a) => !a.startsWith("--"));
  if (pos.length < 2) {
    console.error("Usage: node qc-podcast.mjs <video.mp4> <out-dir> [--times=t1,t2,...]");
    process.exit(1);
  }
  const videoPath = path.resolve(pos[0]);
  const outDir = path.resolve(pos[1]);
  fs.mkdirSync(outDir, { recursive: true });

  const timesArg = args.find((a) => a.startsWith("--times="));

  // 1. ffprobe
  const pr = run("ffprobe", [
    "-v", "error", "-print_format", "json", "-show_format", "-show_streams", videoPath,
  ]);
  if (pr.status !== 0) {
    console.error("ffprobe erreur:", pr.stderr);
    process.exit(1);
  }
  const info = JSON.parse(pr.stdout);
  const v = info.streams.find((s) => s.codec_type === "video");
  const a = info.streams.find((s) => s.codec_type === "audio");
  const dur = parseFloat(info.format.duration || v?.duration || "0");

  // 2. EBU R128 loudness check (sample first 180s + mid 180s if > 10 min for speed, or full if <= 10 min)
  const loudArgs = ["-hide_banner", "-i", videoPath, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"];
  const lr = run("ffmpeg", loudArgs);
  const stderr = lr.stderr || "";
  const iMatches = [...stderr.matchAll(/I:\s*(-?[\d.]+)\s*LUFS/g)];
  const lraMatches = [...stderr.matchAll(/LRA:\s*([\d.]+)\s*LU/g)];
  const tpMatches = [...stderr.matchAll(/Peak:\s*(-?[\d.]+)\s*dBFS/g)];
  const integrated = iMatches.length ? Number(iMatches[iMatches.length - 1][1]) : null;
  const lra = lraMatches.length ? Number(lraMatches[lraMatches.length - 1][1]) : null;
  const truePeak = tpMatches.length ? Number(tpMatches[tpMatches.length - 1][1]) : null;

  // 3. Extract 9 QC frames
  let times;
  if (timesArg) {
    times = timesArg.slice(8).split(",").map(Number).filter((t) => !Number.isNaN(t) && t >= 0 && t < dur);
  } else {
    const fracs = [0.008, 0.025, 0.06, 0.14, 0.28, 0.45, 0.62, 0.80, 0.96];
    times = fracs.map((f) => Math.max(0.5, Math.min(dur - 0.5, dur * f)));
  }
  while (times.length < 9) times.push(Math.max(0.5, dur * 0.5));
  times = times.slice(0, 9);

  const framePaths = [];
  for (let i = 0; i < times.length; i++) {
    const fp = path.join(outDir, `qc_${i + 1}.jpg`);
    const t = times[i];
    run("ffmpeg", [
      "-hide_banner", "-v", "error", "-y",
      "-ss", t.toFixed(2),
      "-i", videoPath,
      "-frames:v", "1",
      "-vf", "scale=960:540",
      "-q:v", "2",
      fp,
    ]);
    framePaths.push(fp);
  }

  const sheetPath = path.join(outDir, "qc_sheet_3x3.jpg");
  const inputs = framePaths.flatMap((f) => ["-i", f]);
  run("ffmpeg", [
    "-hide_banner", "-v", "error", "-y",
    ...inputs,
    "-filter_complex",
    "[0:v][1:v][2:v]hstack=inputs=3[r1];[3:v][4:v][5:v]hstack=inputs=3[r2];[6:v][7:v][8:v]hstack=inputs=3[r3];[r1][r2][r3]vstack=inputs=3,scale=2160:-2[v]",
    "-map", "[v]", "-q:v", "2", sheetPath,
  ]);

  const checks = {
    resolutionOk: v?.width === 1920 && v?.height === 1080,
    audioPresent: Boolean(a),
    loudnessOk: integrated !== null && integrated >= -16.5 && integrated <= -12.0,
    truePeakOk: truePeak === null || truePeak <= 0.0,
  };

  const report = {
    file: videoPath,
    sizeMB: Number((Number(info.format.size || 0) / (1024 * 1024)).toFixed(1)),
    durationSec: Number(dur.toFixed(2)),
    video: {
      width: v?.width,
      height: v?.height,
      codec: v?.codec_name,
      pixFmt: v?.pix_fmt,
      fps: v?.avg_frame_rate,
      colorSpace: v?.color_space,
    },
    audio: {
      codec: a?.codec_name,
      sampleRate: a?.sample_rate,
      channels: a?.channels,
      integratedLUFS: integrated,
      lraLU: lra,
      truePeakDBFS: truePeak,
    },
    checks,
    passed: Object.values(checks).every(Boolean),
    qcSheet: sheetPath,
    qcTimes: times.map((t) => Number(t.toFixed(1))),
  };

  fs.writeFileSync(path.join(outDir, "qc_report.json"), JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main();
