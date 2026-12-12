/**
 * core/color-audio-standards.mjs
 * Regles permanentes unifiees pour tous les moteurs :
 * - Colorimetrie 100 % naturelle (zero LUT, zero tonemap, zero eq= par defaut)
 * - Passthrough HDR 10-bit (bt2020nc / arib-std-b67) ou SDR (bt709)
 * - Audio voix pure broadcast -14 LUFS, zero musique de fond par defaut
 */
import { execFileSync } from "node:child_process";

export function probeColorSpace(videoPath) {
  try {
    const out = execFileSync(
      "ffprobe",
      [
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=color_space,color_transfer,color_primaries,pix_fmt",
        "-of", "json",
        videoPath
      ],
      { encoding: "utf8" }
    );
    const s = JSON.parse(out)?.streams?.[0] || {};
    const isHlgHdr =
      s.color_transfer === "arib-std-b67" ||
      s.color_primaries === "bt2020" ||
      String(s.pix_fmt || "").includes("10le");
    return { isHlgHdr, stream: s };
  } catch {
    return { isHlgHdr: false, stream: {} };
  }
}

export function getNaturalVideoEncodeArgs(isHlgHdr = false, { crf = 18, preset = "medium" } = {}) {
  if (isHlgHdr) {
    return [
      "-c:v", "libx264",
      "-profile:v", "high10",
      "-pix_fmt", "yuv420p10le",
      "-colorspace", "bt2020nc",
      "-color_trc", "arib-std-b67",
      "-color_primaries", "bt2020",
      "-crf", String(crf),
      "-preset", preset,
      "-movflags", "+faststart"
    ];
  }
  return [
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-colorspace", "bt709",
    "-color_trc", "bt709",
    "-color_primaries", "bt709",
    "-crf", String(crf),
    "-preset", preset,
    "-movflags", "+faststart"
  ];
}

export function getPureVoiceAudioFilter({ fadeOutStart = null, fadeOutDuration = 0.08 } = {}) {
  const chain = [
    "highpass=f=75",
    "acompressor=threshold=-20dB:ratio=3:attack=5:release=60",
    "loudnorm=I=-14:TP=-1.5:LRA=11",
    "alimiter=limit=0.95"
  ];
  if (Number.isFinite(fadeOutStart) && fadeOutStart > 0) {
    chain.push(`afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeOutDuration.toFixed(3)}`);
  }
  return chain.join(",");
}
