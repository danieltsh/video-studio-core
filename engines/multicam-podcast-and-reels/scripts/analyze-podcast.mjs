#!/usr/bin/env node
/**
 * analyze-podcast.mjs
 * Analyse complete d'un rush podcast long :
 *  1. ffprobe (resolution, fps, duree, HDR, audio) -> analysis/probe.json
 *  2. Frames d'apercu (grille 3x2 + frame haute def avec grille de coordonnees pour le cadrage multi-cam virtuel)
 *  3. Audio 16 kHz mono + detection des silences -> analysis/silences.txt & analysis/silences.json
 *  4. Transcription Whisper locale par tranches (resiste aux podcasts de 1h+) -> analysis/transcript_segments.json & analysis/transcript.txt
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, "..");
const MODEL_PATH = path.join(ENGINE_ROOT, "models", "ggml-large-v3-turbo-q5_0.bin");

function escapeFFmpegFilterPath(p) {
  return path.resolve(p).replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function fmtTime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${s}`
    : `${String(m).padStart(2, "0")}:${s}`;
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 100 * 1024 * 1024,
    ...opts,
  });
  return res;
}

function probeVideo(inputPath) {
  const res = run("ffprobe", [
    "-v", "error",
    "-print_format", "json",
    "-show_format",
    "-show_streams",
    inputPath,
  ]);
  if (res.status !== 0) {
    throw new Error(`ffprobe echoue: ${res.stderr}`);
  }
  const data = JSON.parse(res.stdout);
  const v = data.streams.find((s) => s.codec_type === "video");
  const a = data.streams.find((s) => s.codec_type === "audio");
  if (!v) throw new Error("Aucun flux video detecte.");

  let fps = 30;
  if (v.avg_frame_rate && v.avg_frame_rate.includes("/")) {
    const [num, den] = v.avg_frame_rate.split("/").map(Number);
    if (den > 0 && num > 0) fps = Number((num / den).toFixed(3));
  }

  let rotation = 0;
  if (v.tags?.rotate) rotation = Number(v.tags.rotate) || 0;
  if (Array.isArray(v.side_data_list)) {
    const dm = v.side_data_list.find((sd) => typeof sd.rotation === "number");
    if (dm) rotation = dm.rotation;
  }

  const transfer = v.color_transfer || "";
  const primaries = v.color_primaries || "";
  const isHDR =
    transfer === "arib-std-b67" ||
    transfer === "smpte2084" ||
    primaries === "bt2020";

  return {
    file: path.resolve(inputPath),
    fileName: path.basename(inputPath),
    sizeBytes: Number(data.format.size || 0),
    duration: Number(parseFloat(data.format.duration || v.duration || "0").toFixed(3)),
    width: v.width,
    height: v.height,
    codecVideo: v.codec_name,
    pixFmt: v.pix_fmt,
    fps,
    rotation,
    colorSpace: v.color_space || "",
    colorTransfer: transfer,
    colorPrimaries: primaries,
    isHDR,
    hasAudio: Boolean(a),
    codecAudio: a?.codec_name || null,
    audioChannels: a?.channels || 0,
    audioSampleRate: Number(a?.sample_rate || 0),
  };
}

function parseWhisperNDJSON(rawText, offsetSec, chunkDur) {
  const out = [];
  for (const line of rawText.split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;
    let start = null;
    let end = null;
    let text = "";
    try {
      const obj = JSON.parse(l);
      start = Number(obj.start);
      end = Number(obj.end);
      text = String(obj.text || "").trim();
    } catch {
      const m = l.match(/"start":\s*(\d+(?:\.\d+)?)\s*,\s*"end":\s*(\d+(?:\.\d+)?)\s*,\s*"text":\s*"(.*)"\}\s*$/);
      if (m) {
        start = Number(m[1]);
        end = Number(m[2]);
        text = m[3].replace(/\\"/g, '"').trim();
      }
    }
    if (start === null || end === null || !text) continue;
    out.push({ start, end, text });
  }
  if (out.length === 0) return out;
  const maxEnd = Math.max(...out.map((s) => s.end));
  const isMs = maxEnd > chunkDur * 2 + 5;
  return out.map((s) => ({
    start: Number(((isMs ? s.start / 1000 : s.start) + offsetSec).toFixed(3)),
    end: Number(((isMs ? s.end / 1000 : s.end) + offsetSec).toFixed(3)),
    text: s.text,
  }));
}

function main() {
  const args = process.argv.slice(2);
  const positional = args.filter((a) => !a.startsWith("--"));
  if (positional.length < 2) {
    console.error("Usage: node analyze-podcast.mjs <video> <job-dir> [--chunk-sec=600] [--silence-db=-35] [--silence-dur=0.65] [--skip-transcribe] [--skip-frames]");
    process.exit(1);
  }

  const videoPath = path.resolve(positional[0]);
  const jobDir = path.resolve(positional[1]);
  const analysisDir = path.join(jobDir, "analysis");
  fs.mkdirSync(analysisDir, { recursive: true });

  const getFlag = (name, def) => {
    const f = args.find((a) => a.startsWith(`--${name}=`));
    return f ? f.slice(name.length + 3) : def;
  };
  const chunkSec = Number(getFlag("chunk-sec", "600"));
  const silenceDb = Number(getFlag("silence-db", "-35"));
  const silenceDur = Number(getFlag("silence-dur", "0.65"));
  const skipTranscribe = args.includes("--skip-transcribe");
  const skipFrames = args.includes("--skip-frames");

  console.log(">>> [1/4] Analyse ffprobe...");
  const probe = probeVideo(videoPath);
  fs.writeFileSync(path.join(analysisDir, "probe.json"), JSON.stringify(probe, null, 2), "utf8");
  console.log(
    `Video: ${probe.width}x${probe.height} @ ${probe.fps}fps | duree=${fmtTime(probe.duration)} (${probe.duration}s) | HDR=${probe.isHDR} (${probe.colorTransfer}/${probe.colorPrimaries}) | audio=${probe.audioChannels}ch ${probe.audioSampleRate}Hz`
  );

  // Aucune colorimetrie par defaut (regle permanente 2026-12-01) : pas de tonemap ni filtre couleur
  const hdrToSdr = "format=yuv420p";

  if (!skipFrames) {
    console.log(">>> [2/4] Extraction des frames d'inspection...");
    const fracs = [0.08, 0.22, 0.38, 0.55, 0.72, 0.88];
    const frameFiles = [];
    for (let i = 0; i < fracs.length; i++) {
      const t = Math.max(1, Math.min(probe.duration - 1, probe.duration * fracs[i]));
      const fOut = path.join(analysisDir, `frame_0${i + 1}.jpg`);
      run("ffmpeg", [
        "-hide_banner", "-v", "error", "-y",
        "-ss", t.toFixed(2),
        "-i", videoPath,
        "-frames:v", "1",
        "-vf", `${hdrToSdr},scale=1280:-2`,
        "-q:v", "3",
        fOut,
      ]);
      if (fs.existsSync(fOut)) frameFiles.push(fOut);
    }

    // Contact sheet 3x2
    if (frameFiles.length === 6) {
      const gridOut = path.join(analysisDir, "frames_grid.jpg");
      const inputs = frameFiles.flatMap((f) => ["-i", f]);
      run("ffmpeg", [
        "-hide_banner", "-v", "error", "-y",
        ...inputs,
        "-filter_complex",
        "[0:v][1:v][2:v]hstack=inputs=3[top];[3:v][4:v][5:v]hstack=inputs=3[bot];[top][bot]vstack=inputs=2,scale=1920:-2[v]",
        "-map", "[v]", "-q:v", "3", gridOut,
      ]);
    }

    // High-res mid frame with 10% calibration grid (for exact virtual multi-cam crops)
    const midT = Math.max(1, probe.duration * 0.25);
    const gridRefOut = path.join(analysisDir, "frame_calibration_grid.jpg");
    run("ffmpeg", [
      "-hide_banner", "-v", "error", "-y",
      "-ss", midT.toFixed(2),
      "-i", videoPath,
      "-frames:v", "1",
      "-vf", `${hdrToSdr},scale=1920:1080:force_original_aspect_ratio=decrease,drawgrid=w=iw/10:h=ih/10:t=2:c=yellow@0.55`,
      "-q:v", "2",
      gridRefOut,
    ]);
  }

  console.log(">>> [3/4] Extraction audio 16kHz + detection des silences...");
  const wavPath = path.join(analysisDir, "audio_16k.wav");
  if (!fs.existsSync(wavPath)) {
    const rWav = run("ffmpeg", [
      "-hide_banner", "-v", "error", "-y",
      "-i", videoPath,
      "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
      wavPath,
    ]);
    if (rWav.status !== 0) {
      throw new Error(`Extraction audio echouee: ${rWav.stderr}`);
    }
  }

  const rSil = run("ffmpeg", [
    "-hide_banner", "-i", wavPath,
    "-af", `silencedetect=noise=${silenceDb}dB:d=${silenceDur}`,
    "-f", "null", "-",
  ]);
  const silTxt = rSil.stderr || "";
  fs.writeFileSync(path.join(analysisDir, "silences.txt"), silTxt, "utf8");
  const silences = [];
  let curStart = null;
  for (const line of silTxt.split(/\r?\n/)) {
    const ms = line.match(/silence_start:\s*([\d.]+)/);
    const me = line.match(/silence_end:\s*([\d.]+)/);
    if (ms) curStart = Number(ms[1]);
    if (me && curStart !== null) {
      silences.push([curStart, Number(me[1])]);
      curStart = null;
    }
  }
  fs.writeFileSync(path.join(analysisDir, "silences.json"), JSON.stringify(silences, null, 2), "utf8");
  console.log(`Silences detectes (> ${silenceDur}s a ${silenceDb}dB): ${silences.length}`);

  if (skipTranscribe) {
    console.log(">>> [4/4] Transcription ignoree (--skip-transcribe).");
    return;
  }

  if (!fs.existsSync(MODEL_PATH)) {
    throw new Error(`Modele Whisper introuvable: ${MODEL_PATH}`);
  }

  console.log(`>>> [4/4] Transcription Whisper locale par tranches de ${chunkSec}s...`);
  const allSegments = [];
  const modelEsc = escapeFFmpegFilterPath(MODEL_PATH);
  const numChunks = Math.ceil(probe.duration / chunkSec);

  for (let i = 0; i < numChunks; i++) {
    const startSec = i * chunkSec;
    const dur = Math.min(chunkSec, probe.duration - startSec);
    if (dur < 0.5) continue;

    const rawChunkPath = path.join(analysisDir, `whisper_chunk_${i}.ndjson`);
    if (fs.existsSync(rawChunkPath)) fs.unlinkSync(rawChunkPath);
    const destEsc = escapeFFmpegFilterPath(rawChunkPath);

    console.log(`  Tranche ${i + 1}/${numChunks}: ${fmtTime(startSec)} -> ${fmtTime(startSec + dur)}`);
    const filter = `whisper=model='${modelEsc}':language=fr:queue=20:use_gpu=false:max_len=48:format=json:destination='${destEsc}'`;
    const rW = run("ffmpeg", [
      "-hide_banner", "-v", "error", "-y",
      "-ss", startSec.toFixed(2),
      "-t", dur.toFixed(2),
      "-i", wavPath,
      "-af", filter,
      "-f", "null", "-",
    ]);
    if (rW.status !== 0 || !fs.existsSync(rawChunkPath)) {
      throw new Error(`Whisper echoue sur tranche ${i + 1}: ${rW.stderr}`);
    }
    const raw = fs.readFileSync(rawChunkPath, "utf8");
    const parsed = parseWhisperNDJSON(raw, startSec, dur);
    allSegments.push(...parsed);
    fs.unlinkSync(rawChunkPath);
  }

  fs.writeFileSync(
    path.join(analysisDir, "transcript_segments.json"),
    JSON.stringify({ source: probe.fileName, duration: probe.duration, segments: allSegments }, null, 2),
    "utf8"
  );

  const lines = allSegments.map((s) => `[${fmtTime(s.start)} -> ${fmtTime(s.end)}] ${s.text}`);
  fs.writeFileSync(path.join(analysisDir, "transcript.txt"), lines.join("\n") + "\n", "utf8");
  console.log(`Transcription terminee: ${allSegments.length} segments -> analysis/transcript.txt`);
}

main();
