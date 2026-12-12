#!/usr/bin/env node
/**
 * render-podcast.mjs
 * Moteur de montage podcast long dynamique Laviedhom (style "La on discute") :
 *  - Cold Open / Teaser dynamique avec sous-titres punchy (.ass) + musique teaser
 *  - Carte titre d'episode en transition (fade in/out)
 *  - Multi-camera virtuelle (wide / wide_med / left / right / tight) par bloc
 *  - Tone-mapping HDR -> SDR (mobius) + etalonnage subtil cinema
 *  - Habillages PNG animes en fondu (lower-thirds, bandeaux chapitres, citations, outro)
 *  - Assemblage sans re-encodage video (-c:v copy) + mastering audio broadcast (-14 LUFS) + ducking musique
 *  - Export automatique des chapitres YouTube horodates + sous-titres .srt alignes a la timeline finale
 *
 * Usage: node scripts/render-podcast.mjs <podcast-plan.json> [--preset=medium] [--crf=19] [--resume]
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { archiveProjectForStudio } from "../../../core/studio-export.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, "..");
const FONTS_DIR = path.join(ENGINE_ROOT, "fonts");

function escFilterPath(p) {
  return path.resolve(p).replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function fmtAssTime(sec) {
  const t = Math.max(0, sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = (t % 60).toFixed(2).padStart(5, "0");
  return `${h}:${String(m).padStart(2, "0")}:${s}`;
}

function fmtSrtTime(sec) {
  const t = Math.max(0, sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const ms = Math.round((t - Math.floor(t)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function fmtChapterTime(sec) {
  const t = Math.max(0, Math.round(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function runFFmpeg(args, label) {
  console.log(`\n>>> [FFmpeg] ${label}`);
  const res = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-stats", "-y", ...args], {
    stdio: "inherit",
  });
  if (res.status !== 0) {
    throw new Error(`FFmpeg a echoue (${label}) avec code ${res.status}`);
  }
}

function runFFmpegAsync(args, label) {
  return new Promise((resolve, reject) => {
    console.log(`>>> [FFmpeg] START ${label}`);
    const p = spawn("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    p.stderr.on("data", (d) => { err += d.toString(); });
    p.on("close", (code) => {
      if (code !== 0) reject(new Error(`FFmpeg echoue (${label}, code ${code}): ${err.slice(-500)}`));
      else {
        console.log(`>>> [FFmpeg] DONE  ${label}`);
        resolve();
      }
    });
  });
}

function buildCropScaleFilter(cam, isHDR) {
  const crop = `crop=${cam.w}:${cam.h}:${cam.x}:${cam.y}`;
  const scale = `scale=1920:1080:flags=lanczos`;
  return `${crop},${scale}`;
}

function buildColorPipeline(isHDR, colorGrade) {
  // Regle permanente 2026-12-01 : aucune colorimetrie, aucun tonemap ni filtre par defaut.
  // Si source HDR (HLG/bt2020), passthrough couleur 10-bit sans alteration ; sinon yuv420p SDR.
  const parts = [];
  parts.push(isHDR ? "format=yuv420p10le" : "format=yuv420p");
  if (colorGrade) parts.push(colorGrade);
  parts.push("setsar=1");
  return parts.join(",");
}

function writeColdOpenAss(captions, totalDur, assPath, showCountdown = true) {
  const lines = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: TeaserCap,Montserrat ExtraBold,64,&H00FFFFFF,&H00FFFFFF,&H00120B07,&H78000000,0,0,0,0,100,100,0,0,1,6,2,2,120,120,76,1",
    "Style: Countdown,Montserrat Bold,26,&H00F2F6FA,&H00F2F6FA,&H000A1018,&H80000000,0,0,0,0,100,100,1.5,0,1,3,1,7,54,54,44,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  // Top-left countdown ("CE PODCAST COMMENCE DANS 0:XX") inspired by La On Discute
  if (showCountdown) {
    const secs = Math.ceil(totalDur);
    for (let s = 0; s < secs; s++) {
      const t0 = s;
      const t1 = Math.min(totalDur, s + 1);
      const rem = Math.max(0, secs - s);
      const mm = Math.floor(rem / 60);
      const ss = String(rem % 60).padStart(2, "0");
      lines.push(
        `Dialogue: 1,${fmtAssTime(t0)},${fmtAssTime(t1)},Countdown,,0,0,0,,CE PODCAST COMMENCE DANS ${mm}:${ss}`
      );
    }
  }
  for (const cap of captions) {
    const clean = String(cap.text).trim().toUpperCase().replace(/\r?\n/g, "\\N");
    if (!clean) continue;
    lines.push(
      `Dialogue: 2,${fmtAssTime(cap.start)},${fmtAssTime(cap.end)},TeaserCap,,0,0,0,,{\\fscx95\\fscy95\\t(0,80,\\fscx100\\fscy100)}${clean}`
    );
  }
  fs.writeFileSync(assPath, "\ufeff" + lines.join("\r\n") + "\r\n", "utf8");
}

function commonVideoArgs(preset, crf, isHDR = false, useQsv = false) {
  if (isHDR && useQsv) {
    const q = Math.max(16, Math.min(28, Number(crf) + 3));
    return [
      "-c:v", "hevc_qsv",
      "-preset", "veryfast",
      "-global_quality", String(q),
      "-tag:v", "hvc1",
      "-pix_fmt", "p010le",
      "-r", "30",
      "-g", "60",
      "-colorspace", "bt2020nc",
      "-color_primaries", "bt2020",
      "-color_trc", "arib-std-b67",
      "-c:a", "pcm_s16le",
      "-ar", "48000",
      "-ac", "2",
    ];
  }
  return [
    "-c:v", "libx264",
    "-preset", preset,
    "-crf", String(crf),
    "-profile:v", isHDR ? "high10" : "high",
    "-level", isHDR ? "5.1" : "4.1",
    "-pix_fmt", isHDR ? "yuv420p10le" : "yuv420p",
    "-r", "30",
    "-g", "60",
    "-bf", "2",
    "-colorspace", isHDR ? "bt2020nc" : "bt709",
    "-color_primaries", isHDR ? "bt2020" : "bt709",
    "-color_trc", isHDR ? "arib-std-b67" : "bt709",
    "-c:a", "pcm_s16le",
    "-ar", "48000",
    "-ac", "2",
  ];
}

function renderColdOpen(plan, workDir, preset, crf, resume, useQsv = false) {
  const outPath = path.join(workDir, "seg_000_cold_open.mkv");
  if (plan.coldOpen?.enabled === false) return { path: null, duration: 0 };
  const clips = plan.coldOpen?.clips || [];
  if (clips.length === 0) return { path: null, duration: 0 };

  const totalDur = clips.reduce((s, c) => s + (c.end - c.start), 0);
  if (resume && fs.existsSync(outPath) && fs.statSync(outPath).size > 50000) {
    console.log(`>>> [Resume] Cold open deja rendu (${totalDur.toFixed(2)}s)`);
    return { path: outPath, duration: totalDur };
  }

  const colorPipe = buildColorPipeline(plan.isHDR, plan.colorGrade);
  const inputs = [];
  const filterLines = [];
  const concatInputs = [];

  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const dur = c.end - c.start;
    const cam = plan.cameras[c.cam] || plan.cameras.wide;
    const seekStart = Math.max(0, c.start - 0.8);
    const relStart = c.start - seekStart;
    const relEnd = c.end - seekStart;

    inputs.push("-ss", seekStart.toFixed(3), "-to", (c.end + 0.5).toFixed(3), "-i", plan.source);
    const fadeOutSt = Math.max(0, dur - 0.015).toFixed(3);
    filterLines.push(
      `[${i}:v]trim=start=${relStart.toFixed(3)}:end=${relEnd.toFixed(3)},setpts=PTS-STARTPTS,fps=30,${buildCropScaleFilter(cam, plan.isHDR)}[v${i}];`
    );
    filterLines.push(
      `[${i}:a]atrim=start=${relStart.toFixed(3)}:end=${relEnd.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,afade=t=in:st=0:d=0.015,afade=t=out:st=${fadeOutSt}:d=0.015[a${i}];`
    );
    concatInputs.push(`[v${i}][a${i}]`);
  }

  let postVideo = `${colorPipe}`;
  const captions = plan.coldOpen?.captions || [];
  const assPath = path.join(workDir, "cold_open.ass");
  writeColdOpenAss(captions, totalDur, assPath, plan.coldOpen?.showCountdown !== false);
  postVideo += `,ass='${escFilterPath(assPath)}':fontsdir='${escFilterPath(FONTS_DIR)}'`;
  const fadeOutV = Math.max(0, totalDur - 0.35).toFixed(3);
  postVideo += `,fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOutV}:d=0.35`;

  const outPixFmt = plan.isHDR ? (useQsv ? "p010le" : "yuv420p10le") : "yuv420p";
  filterLines.push(
    `${concatInputs.join("")}concat=n=${clips.length}:v=1:a=1[cv][ca];`,
    `[cv]${postVideo},format=${outPixFmt}[vout];`,
    `[ca]anull[aout]`
  );

  const filterFile = path.join(workDir, "cold_open.filter.txt");
  fs.writeFileSync(filterFile, filterLines.join("\n"), "utf8");

  runFFmpeg(
    [
      ...inputs,
      "-/filter_complex", filterFile,
      "-map", "[vout]", "-map", "[aout]",
      ...commonVideoArgs(preset, crf, Boolean(plan.isHDR), useQsv),
      outPath,
    ],
    `Cold Open (${clips.length} extraits, ${totalDur.toFixed(1)}s)`
  );

  return { path: outPath, duration: totalDur };
}

function renderIntroCard(plan, workDir, preset, crf, resume, useQsv = false) {
  const ic = plan.introCard;
  if (!ic || ic.enabled === false || !ic.pngPath || !fs.existsSync(ic.pngPath)) return { path: null, duration: 0 };
  const dur = ic.durationSec || 2.8;
  const outPath = path.join(workDir, "seg_001_intro_card.mkv");
  if (resume && fs.existsSync(outPath) && fs.statSync(outPath).size > 20000) {
    console.log(`>>> [Resume] Intro card deja rendue (${dur}s)`);
    return { path: outPath, duration: dur };
  }

  const fadeIn = ic.fadeIn ?? 0.35;
  const fadeOut = ic.fadeOut ?? 0.45;
  const fadeOutSt = Math.max(0, dur - fadeOut).toFixed(3);

  const outPixFmt = plan.isHDR ? (useQsv ? "p010le" : "yuv420p10le") : "yuv420p";

  runFFmpeg(
    [
      "-loop", "1", "-t", dur.toFixed(3), "-i", ic.pngPath,
      "-f", "lavfi", "-t", dur.toFixed(3), "-i", "anullsrc=r=48000:cl=stereo",
      "-filter_complex",
      `[0:v]scale=1920:1080,fps=30,format=${outPixFmt},fade=t=in:st=0:d=${fadeIn},fade=t=out:st=${fadeOutSt}:d=${fadeOut},setsar=1[vout]`,
      "-map", "[vout]", "-map", "1:a",
      ...commonVideoArgs(preset, crf, Boolean(plan.isHDR), useQsv),
      outPath,
    ],
    `Intro Card (${dur}s)`
  );

  return { path: outPath, duration: dur };
}

async function renderMainBlocks(plan, workDir, mainOffsetOut, preset, crf, resume, parallel = 2, useQsv = false) {
  const segs = plan.mainSegments || [];
  if (segs.length === 0) throw new Error("Aucun segment principal dans mainSegments.");

  const blockSize = plan.blockSize || 20;
  const blocks = [];
  let curOut = mainOffsetOut;
  const timelineMap = [];

  for (let i = 0; i < segs.length; i += blockSize) {
    const slice = segs.slice(i, i + blockSize);
    const blockStartOut = curOut;
    const mappedSlice = slice.map((s) => {
      const dur = s.end - s.start;
      const entry = {
        srcStart: s.start,
        srcEnd: s.end,
        outStart: curOut,
        outEnd: curOut + dur,
        dur,
        cam: s.cam || "wide",
      };
      curOut += dur;
      timelineMap.push(entry);
      return entry;
    });
    blocks.push({
      index: blocks.length,
      startOut: blockStartOut,
      endOut: curOut,
      dur: curOut - blockStartOut,
      segs: mappedSlice,
    });
  }

  const allOverlays = (plan.overlays || []).filter((o) => o.pngPath && fs.existsSync(o.pngPath));
  const colorPipe = buildColorPipeline(plan.isHDR, plan.colorGrade);
  const ovFmt = plan.isHDR ? "yuv420p10" : "auto";
  const outPixFmt = plan.isHDR ? (useQsv ? "p010le" : "yuv420p10le") : "yuv420p";
  const blockFiles = blocks.map((blk) =>
    path.join(workDir, `seg_block_${String(blk.index).padStart(3, "0")}.mkv`)
  );

  const jobs = [];
  for (const blk of blocks) {
    const outPath = blockFiles[blk.index];

    if (resume && fs.existsSync(outPath) && fs.statSync(outPath).size > 50000) {
      console.log(`>>> [Resume] Bloc ${blk.index + 1}/${blocks.length} deja rendu`);
      continue;
    }

    const srcMin = Math.max(0, Math.min(...blk.segs.map((s) => s.srcStart)) - 1.0);
    const srcMax = Math.max(...blk.segs.map((s) => s.srcEnd)) + 1.0;

    // Overlays overlapping this block
    const blkOverlays = allOverlays
      .filter((o) => o.endOut > blk.startOut && o.startOut < blk.endOut)
      .map((o) => ({
        pngPath: o.pngPath,
        relStart: Math.max(0, o.startOut - blk.startOut),
        relEnd: Math.min(blk.dur, o.endOut - blk.startOut),
        fade: o.fade ?? 0.3,
      }));

    const inputs = ["-ss", srcMin.toFixed(3), "-to", srcMax.toFixed(3), "-i", plan.source];
    const hasWm = Boolean(plan.watermark?.enabled !== false && plan.watermark?.pngPath && fs.existsSync(plan.watermark.pngPath));
    let wmIdx = null;
    if (hasWm) {
      wmIdx = 1;
      inputs.push("-loop", "1", "-t", blk.dur.toFixed(3), "-i", plan.watermark.pngPath);
    }
    const ovBaseIdx = hasWm ? 2 : 1;
    for (const ov of blkOverlays) {
      inputs.push("-loop", "1", "-t", blk.dur.toFixed(3), "-i", ov.pngPath);
    }

    const fl = [];
    const n = blk.segs.length;
    if (n > 1) {
      fl.push(`[0:v]split=${n}${blk.segs.map((_, k) => `[vs${k}]`).join("")};`);
      fl.push(`[0:a]asplit=${n}${blk.segs.map((_, k) => `[as${k}]`).join("")};`);
    }

    const concatInputs = [];
    for (let k = 0; k < n; k++) {
      const s = blk.segs[k];
      const vIn = n > 1 ? `[vs${k}]` : "[0:v]";
      const aIn = n > 1 ? `[as${k}]` : "[0:a]";
      const rs = (s.srcStart - srcMin).toFixed(3);
      const re = (s.srcEnd - srcMin).toFixed(3);
      const cam = plan.cameras[s.cam] || plan.cameras.wide;
      const fadeOutSt = Math.max(0, s.dur - 0.012).toFixed(3);
      fl.push(
        `${vIn}trim=start=${rs}:end=${re},setpts=PTS-STARTPTS,fps=30,${buildCropScaleFilter(cam, plan.isHDR)}[vt${k}];`
      );
      fl.push(
        `${aIn}atrim=start=${rs}:end=${re},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,afade=t=in:st=0:d=0.012,afade=t=out:st=${fadeOutSt}:d=0.012[at${k}];`
      );
      concatInputs.push(`[vt${k}][at${k}]`);
    }

    if (n > 1) {
      fl.push(`${concatInputs.join("")}concat=n=${n}:v=1:a=1[bv][ba];`);
    } else {
      fl.push(`[vt0]null[bv];`, `[at0]anull[ba];`);
    }

    let curV = "bv_col";
    let fadeExtras = "";
    if (blk.index === 0) fadeExtras += ",fade=t=in:st=0:d=0.35";
    if (blk.index === blocks.length - 1) {
      const fo = Math.max(0, blk.dur - 0.8).toFixed(3);
      fadeExtras += `,fade=t=out:st=${fo}:d=0.8`;
    }
    fl.push(`[bv]${colorPipe}${fadeExtras}[${curV}];`);

    if (hasWm) {
      const wmH = plan.watermark.height || 58;
      const wmAlpha = plan.watermark.opacity ?? 0.62;
      const wmMarginX = plan.watermark.marginX ?? 34;
      const wmMarginY = plan.watermark.marginY ?? 28;
      fl.push(`[${wmIdx}:v]scale=-1:${wmH},format=rgba,colorchannelmixer=aa=${wmAlpha}[wm_s];`);
      fl.push(`[${curV}][wm_s]overlay=W-w-${wmMarginX}:H-h-${wmMarginY}:shortest=1:format=${ovFmt}[bv_wm];`);
      curV = "bv_wm";
    }

    for (let j = 0; j < blkOverlays.length; j++) {
      const ov = blkOverlays[j];
      const inpIdx = ovBaseIdx + j;
      const nextV = `bv_ov${j}`;
      const fOutSt = Math.max(ov.relStart, ov.relEnd - ov.fade).toFixed(3);
      fl.push(
        `[${inpIdx}:v]format=rgba,fade=t=in:st=${ov.relStart.toFixed(3)}:d=${ov.fade}:alpha=1,fade=t=out:st=${fOutSt}:d=${ov.fade}:alpha=1[ovf${j}];`
      );
      fl.push(
        `[${curV}][ovf${j}]overlay=0:0:enable='between(t,${ov.relStart.toFixed(3)},${ov.relEnd.toFixed(3)})':eof_action=pass:format=${ovFmt}[${nextV}];`
      );
      curV = nextV;
    }

    fl.push(`[${curV}]format=${outPixFmt}[vout];`, `[ba]anull[aout]`);
    const filterFile = path.join(workDir, `block_${String(blk.index).padStart(3, "0")}.filter.txt`);
    fs.writeFileSync(filterFile, fl.join("\n"), "utf8");

    jobs.push({
      label: `Bloc ${blk.index + 1}/${blocks.length} (${n} coupes, ${blk.dur.toFixed(1)}s, ${blkOverlays.length} overlays)`,
      args: [
        ...inputs,
        "-/filter_complex", filterFile,
        "-map", "[vout]", "-map", "[aout]",
        ...commonVideoArgs(preset, crf, Boolean(plan.isHDR), useQsv),
        outPath,
      ],
    });
  }

  let nextIdx = 0;
  async function worker() {
    while (nextIdx < jobs.length) {
      const j = jobs[nextIdx++];
      await runFFmpegAsync(j.args, j.label);
    }
  }
  const workers = Array.from({ length: Math.min(parallel, Math.max(1, jobs.length)) }, () => worker());
  await Promise.all(workers);

  return { blockFiles, timelineMap, totalEndOut: curOut };
}

function mapSourceTimeToOut(srcTime, timelineMap) {
  for (const m of timelineMap) {
    if (srcTime >= m.srcStart - 0.01 && srcTime <= m.srcEnd + 0.01) {
      return m.outStart + Math.max(0, srcTime - m.srcStart);
    }
  }
  // Nearest future segment
  for (const m of timelineMap) {
    if (m.srcStart >= srcTime) return m.outStart;
  }
  return timelineMap.length ? timelineMap[timelineMap.length - 1].outEnd : 0;
}

async function main() {
  const args = process.argv.slice(2);
  const planArg = args.find((a) => !a.startsWith("--"));
  if (!planArg) {
    console.error("Usage: node render-podcast.mjs <podcast-plan.json> [--preset=veryfast] [--crf=19] [--parallel=2] [--resume]");
    process.exit(1);
  }
  const getFlag = (name, def) => {
    const f = args.find((a) => a.startsWith(`--${name}=`));
    return f ? f.slice(name.length + 3) : def;
  };
  const planPath = path.resolve(planArg);
  const plan = JSON.parse(fs.readFileSync(planPath, "utf8").replace(/^\uFEFF/, ""));
  const preset = getFlag("preset", plan.preset || "veryfast");
  const crf = Number(getFlag("crf", String(plan.crf || 19)));
  const parallel = Math.max(1, Number(getFlag("parallel", "2")));
  const resume = args.includes("--resume");
  const useQsv = args.includes("--qsv");
  if (!args.includes("--allow-grade")) plan.colorGrade = "";

  const jobDir = path.resolve(plan.jobDir);
  const workDir = path.join(jobDir, "work");
  const outDir = path.join(jobDir, "output");
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 1. Cold Open
  const co = renderColdOpen(plan, workDir, preset, crf, resume, useQsv);
  // 2. Intro Card
  const ic = renderIntroCard(plan, workDir, preset, crf, resume, useQsv);
  const mainOffsetOut = co.duration + ic.duration;

  // Resolve overlay timestamps if specified in sourceTime instead of outTime
  // First precompute timelineMap to resolve any srcTime overlays
  const preTimelineMap = [];
  let acc = mainOffsetOut;
  for (const s of plan.mainSegments || []) {
    const dur = s.end - s.start;
    preTimelineMap.push({ srcStart: s.start, srcEnd: s.end, outStart: acc, outEnd: acc + dur });
    acc += dur;
  }
  const totalEstimatedDur = acc;

  if (Array.isArray(plan.overlays)) {
    for (const ov of plan.overlays) {
      if (typeof ov.srcStart === "number" && typeof ov.startOut !== "number") {
        ov.startOut = mapSourceTimeToOut(ov.srcStart, preTimelineMap);
        ov.endOut = ov.startOut + (ov.duration || 5.0);
      }
      if (ov.fromEndSec && typeof ov.startOut !== "number") {
        ov.startOut = Math.max(mainOffsetOut, totalEstimatedDur - ov.fromEndSec);
        ov.endOut = totalEstimatedDur - 0.8;
      }
    }
  }

  // 3. Main blocks
  const mainRes = await renderMainBlocks(plan, workDir, mainOffsetOut, preset, crf, resume, parallel, useQsv);
  const totalOutDur = mainRes.totalEndOut;

  // 4. Write concat list
  const allParts = [co.path, ic.path, ...mainRes.blockFiles].filter(Boolean);
  const concatListPath = path.join(workDir, "concat_list.txt");
  fs.writeFileSync(
    concatListPath,
    allParts.map((p) => `file '${path.resolve(p).replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n") + "\n",
    "utf8"
  );

  // 5. Final assembly: -c:v copy + unified broadcast audio mastering + teaser/outro music
  const finalOut = path.resolve(plan.outputVideo || path.join(outDir, "podcast_final.mp4"));
  const audioCfg = plan.audio || {};
  const denoise = audioCfg.denoise ? "afftdn=nf=-25," : "";
  const voiceChain = `highpass=f=75,${denoise}equalizer=f=220:t=q:w=1.2:g=-1.5,equalizer=f=3200:t=q:w=1.5:g=1.8,acompressor=threshold=-20dB:ratio=3:attack=10:release=180:makeup=2,loudnorm=I=-14:TP=-1.5:LRA=10,aresample=48000,aformat=channel_layouts=stereo`;

  const finalInputs = ["-f", "concat", "-safe", "0", "-i", concatListPath];
  const afLines = [];
  const mixInputs = ["[v_main]"];
  let extraIdx = 1;

  const hasTeaserMusic = Boolean(plan.teaserMusic?.enabled === true && plan.teaserMusic?.file && fs.existsSync(plan.teaserMusic.file) && mainOffsetOut > 1);
  const hasOutroMusic = Boolean(plan.outroMusic?.enabled === true && plan.outroMusic?.file && fs.existsSync(plan.outroMusic.file));
  const scCount = 1 + (hasTeaserMusic ? 1 : 0) + (hasOutroMusic ? 1 : 0);

  if (scCount > 1) {
    const outs = ["[v_main]"];
    if (hasTeaserMusic) outs.push("[v_sc_t]");
    if (hasOutroMusic) outs.push("[v_sc_o]");
    afLines.push(`[0:a]${voiceChain},asplit=${scCount}${outs.join("")};`);
  } else {
    afLines.push(`[0:a]${voiceChain}[v_main];`);
  }

  if (hasTeaserMusic) {
    const tm = plan.teaserMusic;
    const tDur = mainOffsetOut + 2.2;
    const fadeOutSt = Math.max(0.5, tDur - 2.6).toFixed(2);
    const startSec = tm.startSec || 2;
    const volDb = tm.volumeDb ?? -17;
    finalInputs.push("-stream_loop", "-1", "-i", tm.file);
    afLines.push(
      `[${extraIdx}:a]atrim=start=${startSec}:duration=${tDur.toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,equalizer=f=1200:t=q:w=1.2:g=-4,equalizer=f=2800:t=q:w=1.5:g=-3,volume=${volDb}dB,afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutSt}:d=2.6,apad=whole_dur=${totalOutDur.toFixed(2)}[tm_raw];`
    );
    afLines.push(
      `[tm_raw][v_sc_t]sidechaincompress=threshold=0.04:ratio=4:attack=30:release=350[tm_duck];`
    );
    mixInputs.push("[tm_duck]");
    extraIdx++;
  }

  if (hasOutroMusic) {
    const om = plan.outroMusic;
    const oDur = om.durationSec || 14;
    const delayMs = Math.max(0, Math.round((totalOutDur - oDur) * 1000));
    const startSec = om.startSec || 4;
    const volDb = om.volumeDb ?? -18;
    const fadeOutSt = Math.max(1, oDur - 2.2).toFixed(2);
    finalInputs.push("-stream_loop", "-1", "-i", om.file);
    afLines.push(
      `[${extraIdx}:a]atrim=start=${startSec}:duration=${oDur.toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,equalizer=f=1200:t=q:w=1.2:g=-4,volume=${volDb}dB,afade=t=in:st=0:d=3.0,afade=t=out:st=${fadeOutSt}:d=2.2,adelay=${delayMs}|${delayMs},apad=whole_dur=${totalOutDur.toFixed(2)}[om_raw];`
    );
    afLines.push(
      `[om_raw][v_sc_o]sidechaincompress=threshold=0.04:ratio=4:attack=30:release=350[om_duck];`
    );
    mixInputs.push("[om_duck]");
    extraIdx++;
  }

  if (mixInputs.length > 1) {
    afLines.push(
      `${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`
    );
  } else {
    afLines.push(`[v_main]alimiter=limit=0.95[aout]`);
  }

  const finalFilterPath = path.join(workDir, "final_audio.filter.txt");
  fs.writeFileSync(finalFilterPath, afLines.join("\n"), "utf8");

  runFFmpeg(
    [
      ...finalInputs,
      "-/filter_complex", finalFilterPath,
      "-map", "0:v", "-map", "[aout]",
      "-c:v", "copy",
      ...(plan.isHDR && useQsv ? ["-tag:v", "hvc1"] : []),
      "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart",
      finalOut,
    ],
    `Assemblage final + mastering audio (-14 LUFS) -> ${path.basename(finalOut)}`
  );

  // 6. Export timeline_map.json
  fs.writeFileSync(
    path.join(workDir, "timeline_map.json"),
    JSON.stringify(
      {
        coldOpenDur: Number(co.duration.toFixed(3)),
        introDur: Number(ic.duration.toFixed(3)),
        mainOffsetOut: Number(mainOffsetOut.toFixed(3)),
        totalOutDur: Number(totalOutDur.toFixed(3)),
        segments: mainRes.timelineMap,
      },
      null,
      2
    ),
    "utf8"
  );

  // 7. Export exact YouTube chapters
  const chapterLines = [];
  if (co.duration > 0) chapterLines.push("0:00 Extrait");
  if (Array.isArray(plan.chapters)) {
    for (const ch of plan.chapters) {
      const tOut =
        typeof ch.outStart === "number"
          ? ch.outStart
          : mapSourceTimeToOut(ch.srcStart, mainRes.timelineMap);
      chapterLines.push(`${fmtChapterTime(tOut)} ${ch.title}`);
    }
  }
  const chaptersPath = path.join(outDir, "chapters_timestamps.txt");
  fs.writeFileSync(chaptersPath, chapterLines.join("\n") + "\n", "utf8");

  // 8. Export exact YouTube .srt subtitles if transcriptJson provided
  if (plan.transcriptJson && fs.existsSync(plan.transcriptJson)) {
    const tr = JSON.parse(fs.readFileSync(plan.transcriptJson, "utf8"));
    const srtEntries = [];
    let idx = 1;
    // Cold open captions first
    for (const c of plan.coldOpen?.captions || []) {
      srtEntries.push(`${idx++}\n${fmtSrtTime(c.start)} --> ${fmtSrtTime(c.end)}\n${c.text}\n`);
    }
    // Main transcript segments mapped to final timeline
    for (const seg of tr.segments || []) {
      const mid = (seg.start + seg.end) / 2;
      const hit = mainRes.timelineMap.find((m) => mid >= m.srcStart && mid <= m.srcEnd);
      if (!hit) continue;
      const os = Math.max(hit.outStart, hit.outStart + (seg.start - hit.srcStart));
      const oe = Math.min(hit.outEnd, hit.outStart + (seg.end - hit.srcStart));
      if (oe - os < 0.15) continue;
      let txt = seg.text;
      for (const [from, to] of plan.wordFixes || []) {
        txt = txt.replace(new RegExp(from, "gi"), to);
      }
      srtEntries.push(`${idx++}\n${fmtSrtTime(os)} --> ${fmtSrtTime(oe)}\n${txt.trim()}\n`);
    }
    fs.writeFileSync(path.join(outDir, "subtitles.srt"), "\ufeff" + srtEntries.join("\n"), "utf8");
  }

  // 9. Archiver le projet dans projets/<slug>/ pour le Studio Visuel local
  const archived = args.includes("--no-archive") ? null : archiveProjectForStudio(plan, planPath);

  console.log(`\n=== PODCAST TERMINE ===`);
  console.log(`Video: ${finalOut}`);
  console.log(`Duree finale: ${fmtChapterTime(totalOutDur)} (${totalOutDur.toFixed(1)}s)`);
  console.log(`Chapitres: ${chaptersPath}`);
  if (archived) {
    console.log(`Projet Studio : ${archived.projectDir}`);
    console.log(`Ouvrir Studio : ${archived.studioUrl}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
