import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getFfBins, probeMedia } from "./covers.mjs";

/**
 * Génère en cache une bande de vignettes (filmstrip.jpg) et les pics audio (waveform.json)
 * pour afficher la timeline multi-pistes style OpusClip.
 */
export function buildTimelineAssets(videoPath, cacheDir) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    return { duration: 30, filmstripPath: "", peaks: Array(80).fill(0.25) };
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  const stat = fs.statSync(videoPath);
  const key = crypto.createHash("md5").update(`${videoPath}|${stat.size}|${stat.mtimeMs}`).digest("hex").slice(0, 12);
  const filmstripPath = path.join(cacheDir, `film_${key}.jpg`);
  const wavePath = path.join(cacheDir, `wave_${key}.json`);

  const info = probeMedia(videoPath);
  const dur = Math.max(1, info.duration || 30);
  const { ffmpeg } = getFfBins();

  if (!fs.existsSync(filmstripPath)) {
    const thumbCount = Math.min(20, Math.max(6, Math.round(dur / 3)));
    const fpsExpr = `${thumbCount}/${dur.toFixed(3)}`;
    spawnSync(
      ffmpeg,
      [
        "-hide_banner", "-v", "error", "-y",
        "-i", videoPath,
        "-vf", `fps=${fpsExpr},scale=96:56:force_original_aspect_ratio=increase,crop=96:56,tile=${thumbCount}x1`,
        "-frames:v", "1",
        "-q:v", "4",
        filmstripPath,
      ],
      { encoding: "utf8" }
    );
  }

  let peaks = null;
  if (fs.existsSync(wavePath)) {
    try {
      peaks = JSON.parse(fs.readFileSync(wavePath, "utf8"));
    } catch {
      peaks = null;
    }
  }

  if (!peaks) {
    const sampleRate = 400;
    const rawPcm = path.join(cacheDir, `pcm_${key}.raw`);
    const r = spawnSync(
      ffmpeg,
      [
        "-hide_banner", "-v", "error", "-y",
        "-i", videoPath,
        "-vn", "-ac", "1", "-ar", String(sampleRate),
        "-f", "s16le",
        rawPcm,
      ],
      { encoding: "utf8" }
    );
    const bars = 120;
    peaks = [];
    if (r.status === 0 && fs.existsSync(rawPcm)) {
      const buf = fs.readFileSync(rawPcm);
      const totalSamples = Math.floor(buf.length / 2);
      const step = Math.max(1, Math.floor(totalSamples / bars));
      for (let b = 0; b < bars; b++) {
        let maxAmp = 0;
        const start = b * step;
        const end = Math.min(totalSamples, start + step);
        for (let i = start; i < end; i++) {
          const val = Math.abs(buf.readInt16LE(i * 2)) / 32768;
          if (val > maxAmp) maxAmp = val;
        }
        peaks.push(Number(Math.min(1, Math.max(0.06, maxAmp)).toFixed(3)));
      }
      fs.unlinkSync(rawPcm);
    } else {
      peaks = Array(bars).fill(0.3);
    }
    fs.writeFileSync(wavePath, JSON.stringify(peaks), "utf8");
  }

  return {
    duration: dur,
    filmstripPath: fs.existsSync(filmstripPath) ? filmstripPath : "",
    peaks,
  };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function fmtSrtTime(sec, sep = ",") {
  const s = Math.max(0, Number(sec || 0));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor(s / 60) % 60;
  const ss = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}${sep}${String(ms).padStart(3, "0")}`;
}

export function exportSubtitlesText(subtitles = [], format = "srt") {
  if (format === "txt") {
    return subtitles.map((s) => `[${fmtSrtTime(s.startSec, ".")}] ${s.text}`).join("\n") + "\n";
  }
  if (format === "vtt") {
    const lines = ["WEBVTT", ""];
    subtitles.forEach((s, i) => {
      lines.push(String(i + 1));
      lines.push(`${fmtSrtTime(s.startSec, ".")} --> ${fmtSrtTime(s.endSec, ".")}`);
      lines.push(String(s.text || "").trim());
      lines.push("");
    });
    return lines.join("\n");
  }
  // SRT par défaut
  const lines = [];
  subtitles.forEach((s, i) => {
    lines.push(String(i + 1));
    lines.push(`${fmtSrtTime(s.startSec, ",")} --> ${fmtSrtTime(s.endSec, ",")}`);
    lines.push(String(s.text || "").trim());
    lines.push("");
  });
  return lines.join("\n");
}
