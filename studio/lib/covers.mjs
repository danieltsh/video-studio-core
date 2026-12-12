import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const PODCAST_ENGINE = process.env.STUDIO_PODCAST_ENGINE || path.join(REPO_ROOT, "engines", "multicam-podcast-and-reels");
const BEA_ENGINE = process.env.STUDIO_INTERVIEW_ENGINE || path.join(REPO_ROOT, "engines", "interview-smart-cards");
const SHARED_FONTS_DIR = path.join(REPO_ROOT, "assets", "fonts");

let Resvg;
try {
  const reqLocal = createRequire(import.meta.url);
  ({ Resvg } = reqLocal("@resvg/resvg-js"));
} catch {
  const reqPod = createRequire(path.join(PODCAST_ENGINE, "package.json"));
  ({ Resvg } = reqPod("@resvg/resvg-js"));
}

const MONTSERRAT_DIR = path.join(PODCAST_ENGINE, "fonts");
const POPPINS_DIR = path.join(BEA_ENGINE, "assets", "fonts");

const ALL_FONT_FILES = [
  "Montserrat-Medium.ttf",
  "Montserrat-SemiBold.ttf",
  "Montserrat-Bold.ttf",
  "Montserrat-ExtraBold.ttf",
  "Montserrat-Black.ttf",
]
  .map((f) => path.join(MONTSERRAT_DIR, f))
  .concat(
    ["Poppins-Bold.ttf", "Poppins-ExtraBold.ttf"].map((f) => path.join(POPPINS_DIR, f))
  )
  .filter((p) => fs.existsSync(p));

export const DEFAULT_DANY_PORTRAIT = path.join(PODCAST_ENGINE, "assets", "dany_laviedhom_ytb.png");
export const DEFAULT_LAVIEDHOM_LOGO = path.join(PODCAST_ENGINE, "assets", "logo_laviedhom_transparent.png");
export const DEFAULT_BEA_LOGO = path.join(BEA_ENGINE, "assets", "logos", "logo-original.png");

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

let _ffBins = null;
export function getFfBins() {
  if (_ffBins) return _ffBins;
  const check = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
  if (check.status === 0) {
    _ffBins = { ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
    return _ffBins;
  }
  const localApp = process.env.LOCALAPPDATA || "";
  const wingetDir = path.join(localApp, "Microsoft", "WinGet", "Packages");
  if (fs.existsSync(wingetDir)) {
    for (const d of fs.readdirSync(wingetDir)) {
      if (d.startsWith("Gyan.FFmpeg")) {
        const sub = path.join(wingetDir, d);
        for (const s of fs.readdirSync(sub)) {
          const bin = path.join(sub, s, "bin");
          if (fs.existsSync(path.join(bin, "ffmpeg.exe"))) {
            _ffBins = {
              ffmpeg: path.join(bin, "ffmpeg.exe"),
              ffprobe: path.join(bin, "ffprobe.exe"),
            };
            return _ffBins;
          }
        }
      }
    }
  }
  _ffBins = { ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
  return _ffBins;
}

export function probeMedia(filePath) {
  const { ffprobe } = getFfBins();
  const r = spawnSync(
    ffprobe,
    [
      "-v", "error",
      "-show_entries", "stream=codec_type,width,height,color_transfer,color_primaries,color_space:format=duration",
      "-of", "json",
      filePath,
    ],
    { encoding: "utf8" }
  );
  if (r.status !== 0) {
    throw new Error(`ffprobe échoué sur ${filePath}: ${r.stderr}`);
  }
  const parsed = JSON.parse(r.stdout || "{}");
  const streams = parsed.streams || [];
  const st = streams.find((s) => s.codec_type === "video") || streams[0] || {};
  const hasAudio = streams.some((s) => s.codec_type === "audio");
  const tr = String(st.color_transfer || "").toLowerCase();
  const pr = String(st.color_primaries || "").toLowerCase();
  const isHDR = tr === "arib-std-b67" || tr === "smpte2084" || pr === "bt2020";
  return {
    w: Number(st.width) || 1920,
    h: Number(st.height) || 1080,
    duration: Number(parsed.format?.duration) || 0,
    hasAudio,
    isHDR,
    trc: tr === "smpte2084" ? "smpte2084" : "arib-std-b67",
  };
}

/**
 * Extrait une frame fidèle (zéro tonemap, zéro eq, zéro unsharp — règle permanente 2026-12-01)
 */
export function extractVideoFrame(videoPath, timeSec, outPng) {
  const { ffmpeg } = getFfBins();
  fs.mkdirSync(path.dirname(outPng), { recursive: true });
  const t = Math.max(0, Number(timeSec || 0)).toFixed(3);
  const r = spawnSync(
    ffmpeg,
    [
      "-hide_banner", "-v", "error", "-y",
      "-ss", t,
      "-i", videoPath,
      "-frames:v", "1",
      "-vf", "format=rgb24",
      outPng,
    ],
    { encoding: "utf8" }
  );
  if (r.status !== 0) {
    throw new Error(`Extraction frame échouée (${t}s): ${r.stderr}`);
  }
  return outPng;
}

function measureText(text, fontSize, fontFamily = "Montserrat", fontWeight = 900) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2800" height="300">
    <text x="0" y="200" font-family="${fontFamily}" font-weight="${fontWeight}" font-size="${fontSize}">${esc(text)}</text>
  </svg>`;
  const resvg = new Resvg(svg, {
    font: { fontFiles: ALL_FONT_FILES, loadSystemFonts: false, defaultFontFamily: fontFamily },
  });
  const bb = resvg.getBBox();
  return bb ? bb.width : text.length * fontSize * 0.62;
}

function renderSvgToPng(svg, width, outPng) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: width },
    font: { fontFiles: ALL_FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Montserrat" },
  });
  fs.writeFileSync(outPng, resvg.render().asPng());
  return outPng;
}

function buildCropExpr(imgInfo, targetW, targetH, cropCfg = {}) {
  const zoom = Math.max(1.0, Math.min(3.5, Number(cropCfg.zoom || 1.0)));
  const focusX = Math.max(0, Math.min(1, Number(cropCfg.focusX ?? 0.5)));
  const focusY = Math.max(0, Math.min(1, Number(cropCfg.focusY ?? 0.35)));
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
  cw = Math.min(imgInfo.w, Math.max(2, cw - (cw % 2)));
  ch = Math.min(imgInfo.h, Math.max(2, ch - (ch % 2)));
  const cx = Math.max(0, Math.min(imgInfo.w - cw, Math.round(imgInfo.w * focusX - cw / 2)));
  const cy = Math.max(0, Math.min(imgInfo.h - ch, Math.round(imgInfo.h * focusY - ch / 2)));
  // Aucun filtre colorimétrique ni unsharp (règle permanente 2026-12-01)
  return `crop=${cw}:${ch}:${cx}:${cy},scale=${targetW}:${targetH}:flags=lanczos`;
}

/**
 * Génère une Cover Longue 16:9 (1280x720) — Duo ou Split 50/50
 */
export function generateLongCover16x9(spec, outPath) {
  const { ffmpeg } = getFfBins();
  const W = 1280;
  const H = 720;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpOverlay = outPath + ".overlay.png";

  const mode = spec.mode === "split" ? "split" : "duo";
  const headline = String(spec.headline || "TITRE DE L'ÉPISODE").toUpperCase();
  const topics = String(spec.topics || "MINDSET • ACTION • RÉSILIENCE").toUpperCase();
  const series = String(spec.series ?? "THE FRENCH TALK").toUpperCase();
  const byline = String(spec.byline ?? "by Daniel & Invité");
  const accent = spec.accentColor || "#6892AD";

  let hSize = Number(spec.headlineSize || 92);
  while (hSize > 48 && measureText(headline, hSize, "Montserrat", 900) > 1170) {
    hSize -= 2;
  }

  const pillW = topics ? Math.min(1040, Math.max(340, Math.round(measureText(topics, 21, "Montserrat", 800) + 64))) : 0;
  const pillX = Math.round((W - pillW) / 2);
  const pillY = 528;
  const badgeW = 580;
  const badgeH = 104;
  const badgeX = Math.round((W - badgeW) / 2);
  const badgeY = 588;
  const headlineY = 496;

  const dividerSvg = mode === "split" ? `<rect x="637" y="0" width="6" height="${H}" fill="${accent}" />` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs>
      <linearGradient id="vig" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#07101A" stop-opacity="0.05"/>
        <stop offset="42%" stop-color="#07101A" stop-opacity="0.14"/>
        <stop offset="72%" stop-color="#07101A" stop-opacity="0.62"/>
        <stop offset="100%" stop-color="#060D16" stop-opacity="0.90"/>
      </linearGradient>
    </defs>
    ${dividerSvg}
    <rect x="0" y="0" width="${W}" height="${H}" fill="url(#vig)" />
    <text x="640" y="${headlineY + 6}" text-anchor="middle" fill="#050B12" fill-opacity="0.7" stroke="#050B12" stroke-opacity="0.7" stroke-width="22" stroke-linejoin="round" font-family="Montserrat" font-weight="900" font-size="${hSize}">${esc(headline)}</text>
    <text x="640" y="${headlineY}" text-anchor="middle" fill="#08121C" stroke="#08121C" stroke-width="18" stroke-linejoin="round" font-family="Montserrat" font-weight="900" font-size="${hSize}">${esc(headline)}</text>
    <text x="640" y="${headlineY}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="${hSize}">${esc(headline)}</text>
    ${topics ? `
      <rect x="${pillX}" y="${pillY}" width="${pillW}" height="40" rx="20" fill="${accent}" />
      <text x="640" y="${pillY + 27}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="21" letter-spacing="1.2">${esc(topics)}</text>
    ` : ""}
    ${series ? `
      <rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" rx="22" fill="#09131E" fill-opacity="0.93" stroke="${accent}" stroke-width="2.8" />
      <text x="640" y="${badgeY + 56}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="44" letter-spacing="1">${esc(series)}</text>
      <text x="640" y="${badgeY + 88}" text-anchor="middle" fill="#CEDEEB" font-family="Montserrat" font-weight="600" font-size="22">${esc(byline)}</text>
    ` : ""}
  </svg>`;

  renderSvgToPng(svg, W, tmpOverlay);

  let ffArgs;
  if (mode === "split") {
    const leftImg = spec.leftImage && fs.existsSync(spec.leftImage) ? spec.leftImage : DEFAULT_DANY_PORTRAIT;
    const rightImg = spec.rightImage;
    if (!rightImg || !fs.existsSync(rightImg)) {
      if (fs.existsSync(tmpOverlay)) fs.unlinkSync(tmpOverlay);
      throw new Error("Image droite (invité) introuvable pour le mode Split.");
    }
    const lInfo = probeMedia(leftImg);
    const rInfo = probeMedia(rightImg);
    const lCrop = buildCropExpr(lInfo, 640, 720, spec.leftCrop);
    const rCrop = buildCropExpr(rInfo, 640, 720, spec.rightCrop);
    const fc = `[0:v]${lCrop}[l];[1:v]${rCrop}[r];[l][r]hstack=inputs=2[bg];[bg][2:v]overlay=0:0[out]`;
    ffArgs = ["-hide_banner", "-v", "error", "-y", "-i", leftImg, "-i", rightImg, "-i", tmpOverlay, "-filter_complex", fc, "-map", "[out]", "-frames:v", "1", "-q:v", "2", outPath];
  } else {
    const duoImg = spec.duoImage;
    if (!duoImg || !fs.existsSync(duoImg)) {
      if (fs.existsSync(tmpOverlay)) fs.unlinkSync(tmpOverlay);
      throw new Error("Image principale introuvable pour la cover 16:9.");
    }
    const dInfo = probeMedia(duoImg);
    const dCrop = buildCropExpr(dInfo, 1280, 720, spec.duoCrop);
    const fc = `[0:v]${dCrop}[bg];[bg][1:v]overlay=0:0[out]`;
    ffArgs = ["-hide_banner", "-v", "error", "-y", "-i", duoImg, "-i", tmpOverlay, "-filter_complex", fc, "-map", "[out]", "-frames:v", "1", "-q:v", "2", outPath];
  }

  const r = spawnSync(ffmpeg, ffArgs, { encoding: "utf8" });
  if (fs.existsSync(tmpOverlay)) fs.unlinkSync(tmpOverlay);
  if (r.status !== 0) {
    throw new Error(`FFmpeg cover 16:9 échoué: ${r.stderr}`);
  }
  return outPath;
}

/**
 * Découpe une ligne avec *mot* en segments [{ text, accent }]
 */
function parseAsteriskRuns(line) {
  return String(line || "")
    .toUpperCase()
    .split("*")
    .map((part, idx) => ({ text: part, accent: idx % 2 === 1 }))
    .filter((r) => r.text.length > 0);
}

/**
 * Génère une Cover Short 9:16 (1080x1920) — Style Laviedhom (#004E7E) ou Style béa (#F27360 + logo)
 * Zone de texte centrée dans le carré/4:5 central pour rester 100 % lisible sur les grilles Instagram/TikTok/YouTube !
 */
export function generateShortCover9x16(spec, outPath) {
  const { ffmpeg } = getFfBins();
  const W = 1080;
  const H = 1920;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const bgImage = spec.bgImage;
  if (!bgImage || !fs.existsSync(bgImage)) {
    throw new Error("Image de fond introuvable pour la cover Short 9:16.");
  }

  const brandStyle = spec.brandStyle === "bea" ? "bea" : "laviedhom";
  const fontFam = brandStyle === "bea" ? "Poppins" : "Montserrat";
  const accent = spec.accentColor || (brandStyle === "bea" ? "#F27360" : "#004E7E");
  const eyebrow = String(spec.eyebrow ?? (brandStyle === "bea" ? "PARTAGE D'EXPÉRIENCE  ·  ALTERNANCE" : "LAVIEDHOM")).toUpperCase();
  const rawLines = Array.isArray(spec.lines)
    ? spec.lines
    : String(spec.lines || "TEXTE DE TA\n*COVER* SHORT").split(/\r?\n/).filter(Boolean);
  const lines = rawLines.slice(0, 4).map(parseAsteriskRuns);
  const centerY = Number(spec.centerY || 1260); // dans la zone sûre grille 4:5 (300..1620)

  let size = Number(spec.fontSize || (brandStyle === "bea" ? 104 : 92));
  const padX = 22;
  const padY = 10;
  const maxW = 920;

  let lineWidths = [];
  while (size > 46) {
    lineWidths = lines.map((runs) =>
      runs.reduce((sum, r) => sum + measureText(r.text, size, fontFam, 900) + (r.accent ? padX * 2 + 20 : 0), 0)
    );
    if (Math.max(0, ...lineWidths) <= maxW) break;
    size -= 3;
  }

  const lineH = Math.round(size * 1.24);
  const blockTop = Math.round(centerY - (lineH * lines.length) / 2);

  let linesSvg = "";
  lines.forEach((runs, li) => {
    let x = Math.round((W - lineWidths[li]) / 2);
    const baselineY = blockTop + li * lineH + Math.round(size * 0.84);
    for (const r of runs) {
      const tw = measureText(r.text, size, fontFam, 900);
      if (r.accent) {
        const bx = x + 10;
        const by = baselineY - Math.round(size * 0.82) - padY;
        const bw = Math.round(tw + padX * 2);
        const bh = Math.round(size * 1.02 + padY * 2);
        linesSvg += `<rect x="${bx}" y="${by + 7}" width="${bw}" height="${bh}" rx="20" fill="#000000" fill-opacity="0.42" />`;
        linesSvg += `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="20" fill="${accent}" />`;
        linesSvg += `<text x="${bx + padX}" y="${baselineY}" fill="#FFFFFF" font-family="${fontFam}" font-weight="900" font-size="${size}">${esc(r.text)}</text>`;
        x += bw + 20;
      } else {
        linesSvg += `<text x="${x + 4}" y="${baselineY + 7}" fill="#050B12" fill-opacity="0.78" stroke="#050B12" stroke-opacity="0.78" stroke-width="14" stroke-linejoin="round" font-family="${fontFam}" font-weight="900" font-size="${size}">${esc(r.text)}</text>`;
        linesSvg += `<text x="${x}" y="${baselineY}" fill="#FFFFFF" font-family="${fontFam}" font-weight="900" font-size="${size}">${esc(r.text)}</text>`;
        x += Math.round(tw);
      }
    }
  });

  const eyebrowY = blockTop - 52;
  const ebW = eyebrow ? Math.min(920, Math.round(measureText(eyebrow, 30, fontFam, 800) + 52)) : 0;
  const ebSvg = eyebrow
    ? (brandStyle === "bea"
      ? `<rect x="${(W - 84) / 2}" y="${eyebrowY - 46}" width="84" height="8" rx="4" fill="${accent}" />
         <text x="540" y="${eyebrowY}" text-anchor="middle" fill="#FFFFFF" font-family="${fontFam}" font-weight="700" font-size="34">${esc(eyebrow)}</text>`
      : `<rect x="${Math.round((W - ebW) / 2)}" y="${eyebrowY - 36}" width="${ebW}" height="48" rx="24" fill="${accent}" />
         <text x="540" y="${eyebrowY - 3}" text-anchor="middle" fill="#FFFFFF" font-family="${fontFam}" font-weight="800" font-size="26" letter-spacing="2">${esc(eyebrow)}</text>`)
    : "";

  const footerHandle = spec.footerHandle !== undefined
    ? String(spec.footerHandle)
    : (brandStyle === "bea" ? "" : "@DANY_LAVIEDHOM");

  const tmpOverlay = outPath + ".overlay.png";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs>
      <linearGradient id="topShade" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#050B12" stop-opacity="0.48"/>
        <stop offset="100%" stop-color="#050B12" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="botShade" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#050B12" stop-opacity="0"/>
        <stop offset="45%" stop-color="#050B12" stop-opacity="0.58"/>
        <stop offset="100%" stop-color="#050B12" stop-opacity="0.88"/>
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="${W}" height="440" fill="url(#topShade)" />
    <rect x="0" y="760" width="${W}" height="1160" fill="url(#botShade)" />
    ${ebSvg}
    ${linesSvg}
    ${footerHandle ? `<text x="540" y="1565" text-anchor="middle" fill="#FFFFFF" fill-opacity="0.55" font-family="${fontFam}" font-weight="700" font-size="24" letter-spacing="3">${esc(footerHandle.toUpperCase())}</text>` : ""}
  </svg>`;

  renderSvgToPng(svg, W, tmpOverlay);

  const imgInfo = probeMedia(bgImage);
  const bgCrop = buildCropExpr(imgInfo, W, H, spec.crop);

  const showBeaLogo = brandStyle === "bea" && spec.showLogo !== false && fs.existsSync(DEFAULT_BEA_LOGO);
  let ffArgs;
  if (showBeaLogo) {
    const fc = `[0:v]${bgCrop}[bg];[bg][1:v]overlay=0:0[b1];[2:v]scale=210:-1[lg];[b1][lg]overlay=(W-w)/2:290[out]`;
    ffArgs = ["-hide_banner", "-v", "error", "-y", "-i", bgImage, "-i", tmpOverlay, "-i", DEFAULT_BEA_LOGO, "-filter_complex", fc, "-map", "[out]", "-frames:v", "1", "-q:v", "2", outPath];
  } else {
    const fc = `[0:v]${bgCrop}[bg];[bg][1:v]overlay=0:0[out]`;
    ffArgs = ["-hide_banner", "-v", "error", "-y", "-i", bgImage, "-i", tmpOverlay, "-filter_complex", fc, "-map", "[out]", "-frames:v", "1", "-q:v", "2", outPath];
  }

  const r = spawnSync(ffmpeg, ffArgs, { encoding: "utf8" });
  if (fs.existsSync(tmpOverlay)) fs.unlinkSync(tmpOverlay);
  if (r.status !== 0) {
    throw new Error(`FFmpeg cover 9:16 échoué: ${r.stderr}`);
  }
  return outPath;
}
