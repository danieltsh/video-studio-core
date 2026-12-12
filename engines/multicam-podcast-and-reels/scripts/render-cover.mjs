#!/usr/bin/env node
/**
 * render-cover.mjs
 * Genere des miniatures YouTube 1280x720 au style officiel "THE FRENCH TALK" (@Laviedhom) :
 *  - mode "duo"   : photo unique des deux intervenants recadree 16:9
 *  - mode "split" : split-screen 50/50 (Dany a gauche, invite a droite, ligne centrale verticale)
 *
 * Usage: node scripts/render-cover.mjs <cover-spec.json>
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, "..");
const FONTS_DIR = path.join(ENGINE_ROOT, "fonts");

const FONT_FILES = [
  "Montserrat-Medium.ttf",
  "Montserrat-SemiBold.ttf",
  "Montserrat-Bold.ttf",
  "Montserrat-ExtraBold.ttf",
  "Montserrat-Black.ttf",
]
  .map((f) => path.join(FONTS_DIR, f))
  .filter((p) => fs.existsSync(p));

const W = 1280;
const H = 720;

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function measureText(text, fontSize, fontWeight = 900) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="240">
    <text x="0" y="160" font-family="Montserrat" font-weight="${fontWeight}" font-size="${fontSize}">${esc(text)}</text>
  </svg>`;
  const resvg = new Resvg(svg, {
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Montserrat" },
  });
  const bb = resvg.getBBox();
  return bb ? bb.width : text.length * fontSize * 0.65;
}

function probeImage(imgPath) {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", imgPath],
    { encoding: "utf8" }
  );
  if (r.status !== 0) throw new Error(`ffprobe image echoue (${imgPath}): ${r.stderr}`);
  const s = JSON.parse(r.stdout).streams[0];
  return { w: s.width, h: s.height };
}

function renderTextOverlayPng(spec, outPng) {
  const headline = String(spec.headline || "").toUpperCase();
  const topics = String(spec.topics || "").toUpperCase();
  const series = String(spec.series || "THE FRENCH TALK").toUpperCase();
  const byline = String(spec.byline || "by Daniel & Michee");
  const accent = spec.accentColor || "#6892AD";
  const isSplit = spec.mode === "split";

  // Auto-size headline to fit max 1180px cleanly
  let hSize = spec.headlineSize || 94;
  while (hSize > 56 && measureText(headline, hSize, 900) > 1170) {
    hSize -= 2;
  }

  const pillW = Math.min(980, Math.max(380, Math.round(measureText(topics, 21, 800) + 64)));
  const pillX = Math.round((W - pillW) / 2);
  const pillY = 528;

  const badgeW = 580;
  const badgeH = 104;
  const badgeX = Math.round((W - badgeW) / 2);
  const badgeY = 588;

  const dividerSvg = isSplit
    ? `<rect x="637" y="0" width="6" height="${H}" fill="${accent}" />`
    : "";

  const headlineY = 496;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="vig" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#07101A" stop-opacity="0.06"/>
      <stop offset="42%" stop-color="#07101A" stop-opacity="0.14"/>
      <stop offset="72%" stop-color="#07101A" stop-opacity="0.62"/>
      <stop offset="100%" stop-color="#060D16" stop-opacity="0.90"/>
    </linearGradient>
  </defs>
  ${dividerSvg}
  <rect x="0" y="0" width="${W}" height="${H}" fill="url(#vig)" />

  <!-- Headline shadow + thick dark outline + crisp white fill -->
  <text x="640" y="${headlineY + 6}" text-anchor="middle" fill="#050B12" fill-opacity="0.7" stroke="#050B12" stroke-opacity="0.7" stroke-width="22" stroke-linejoin="round" font-family="Montserrat" font-weight="900" font-size="${hSize}">${esc(headline)}</text>
  <text x="640" y="${headlineY}" text-anchor="middle" fill="#08121C" stroke="#08121C" stroke-width="18" stroke-linejoin="round" font-family="Montserrat" font-weight="900" font-size="${hSize}">${esc(headline)}</text>
  <text x="640" y="${headlineY}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="${hSize}">${esc(headline)}</text>

  <!-- Topic Pill -->
  <rect x="${pillX}" y="${pillY}" width="${pillW}" height="40" rx="20" fill="${accent}" />
  <text x="640" y="${pillY + 27}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="21" letter-spacing="1.2">${esc(topics)}</text>

  <!-- Series Box -->
  <rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" rx="22" fill="#09131E" fill-opacity="0.93" stroke="${accent}" stroke-width="2.8" />
  <text x="640" y="${badgeY + 56}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="46" letter-spacing="1">${esc(series)}</text>
  <text x="640" y="${badgeY + 88}" text-anchor="middle" fill="#CEDEEB" font-family="Montserrat" font-weight="600" font-size="22">${esc(byline)}</text>
</svg>`;

  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: W },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Montserrat" },
  });
  fs.writeFileSync(outPng, resvg.render().asPng());
}

function buildCropExpr(imgInfo, targetW, targetH, cropCfg = {}) {
  // If explicit pixel crop { x, y, w, h } provided, use it directly
  if (cropCfg.w && cropCfg.h) {
    return `crop=${cropCfg.w}:${cropCfg.h}:${cropCfg.x || 0}:${cropCfg.y || 0},scale=${targetW}:${targetH}:flags=lanczos`;
  }
  // Otherwise compute aspect-ratio crop with optional focusX (0..1), focusY (0..1), zoom (>=1)
  const zoom = cropCfg.zoom || 1.0;
  const focusX = cropCfg.focusX ?? 0.5;
  const focusY = cropCfg.focusY ?? 0.35;
  const targetRatio = targetW / targetH;
  const srcRatio = imgInfo.w / imgInfo.h;

  let cw, ch;
  if (srcRatio > targetRatio) {
    ch = Math.round(imgInfo.h / zoom);
    cw = Math.round(ch * targetRatio);
  } else {
    cw = Math.round(imgInfo.w / zoom);
    ch = Math.round(cw / targetRatio);
  }
  cw = Math.min(imgInfo.w, Math.max(2, cw));
  ch = Math.min(imgInfo.h, Math.max(2, ch));
  const cx = Math.max(0, Math.min(imgInfo.w - cw, Math.round(imgInfo.w * focusX - cw / 2)));
  const cy = Math.max(0, Math.min(imgInfo.h - ch, Math.round(imgInfo.h * focusY - ch / 2)));
  return `crop=${cw}:${ch}:${cx}:${cy},scale=${targetW}:${targetH}:flags=lanczos`;
}

function renderCover(spec) {
  const outPath = path.resolve(spec.output);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpOverlay = outPath.replace(/\.(jpg|jpeg|png)$/i, ".overlay.png");
  renderTextOverlayPng(spec, tmpOverlay);

  let ffmpegArgs;
  if (spec.mode === "split") {
    const leftImg = path.resolve(spec.leftImage);
    const rightImg = path.resolve(spec.rightImage);
    const lInfo = probeImage(leftImg);
    const rInfo = probeImage(rightImg);
    const lCrop = buildCropExpr(lInfo, 640, 720, spec.leftCrop);
    const rCrop = buildCropExpr(rInfo, 640, 720, spec.rightCrop);
    const lGrade = spec.leftGrade || "";
    const rGrade = spec.rightGrade || "";
    const lChain = lGrade ? `${lCrop},${lGrade}` : lCrop;
    const rChain = rGrade ? `${rCrop},${rGrade}` : rCrop;
    const fc = [
      `[0:v]${lChain}[left];`,
      `[1:v]${rChain}[right];`,
      `[left][right]hstack=inputs=2[bg];`,
      `[bg][2:v]overlay=0:0[out]`,
    ].join("");
    ffmpegArgs = [
      "-hide_banner", "-v", "error", "-y",
      "-i", leftImg,
      "-i", rightImg,
      "-i", tmpOverlay,
      "-filter_complex", fc,
      "-map", "[out]",
      "-q:v", "2",
      outPath,
    ];
  } else {
    const duoImg = path.resolve(spec.duoImage);
    const dInfo = probeImage(duoImg);
    const dCrop = buildCropExpr(dInfo, 1280, 720, spec.duoCrop);
    const dGrade = spec.duoGrade || "";
    const dChain = dGrade ? `${dCrop},${dGrade}` : dCrop;
    const fc = `[0:v]${dChain}[bg];[bg][1:v]overlay=0:0[out]`;
    ffmpegArgs = [
      "-hide_banner", "-v", "error", "-y",
      "-i", duoImg,
      "-i", tmpOverlay,
      "-filter_complex", fc,
      "-map", "[out]",
      "-q:v", "2",
      outPath,
    ];
  }

  const r = spawnSync("ffmpeg", ffmpegArgs, { encoding: "utf8" });
  if (fs.existsSync(tmpOverlay)) fs.unlinkSync(tmpOverlay);
  if (r.status !== 0) {
    throw new Error(`FFmpeg render-cover echoue: ${r.stderr}`);
  }
  console.log(`Cover generee: ${outPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const specArg = process.argv[2];
  if (!specArg) {
    console.error("Usage: node render-cover.mjs <cover-spec.json>");
    process.exit(1);
  }
  const spec = JSON.parse(fs.readFileSync(specArg, "utf8").replace(/^\uFEFF/, ""));
  if (Array.isArray(spec)) {
    for (const s of spec) renderCover(s);
  } else {
    renderCover(spec);
  }
}
