import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { DEFAULT_BEA_LOGO, getFfBins, probeMedia } from "./covers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(STUDIO_ROOT, "..");

const PODCAST_ENGINE = process.env.STUDIO_PODCAST_ENGINE || path.join(REPO_ROOT, "engines", "multicam-podcast-and-reels");
const BEA_ENGINE = process.env.STUDIO_INTERVIEW_ENGINE || path.join(REPO_ROOT, "engines", "interview-smart-cards");
const SHARED_FONTS_DIR = path.join(REPO_ROOT, "assets", "fonts");
const FONTS_DIR = fs.existsSync(path.join(PODCAST_ENGINE, "fonts")) ? path.join(PODCAST_ENGINE, "fonts") : SHARED_FONTS_DIR;
const POPPINS_DIR = fs.existsSync(path.join(BEA_ENGINE, "assets", "fonts")) ? path.join(BEA_ENGINE, "assets", "fonts") : SHARED_FONTS_DIR;
const MERGED_FONTS_DIR = path.join(STUDIO_ROOT, "previews", "_fonts");

let Resvg;
try {
  const reqLocal = createRequire(import.meta.url);
  ({ Resvg } = reqLocal("@resvg/resvg-js"));
} catch {
  const reqPod = createRequire(path.join(PODCAST_ENGINE, "package.json"));
  ({ Resvg } = reqPod("@resvg/resvg-js"));
}

const FONT_FILES = [
  "Montserrat-Medium.ttf",
  "Montserrat-SemiBold.ttf",
  "Montserrat-Bold.ttf",
  "Montserrat-ExtraBold.ttf",
  "Montserrat-Black.ttf",
]
  .map((f) => path.join(FONTS_DIR, f))
  .concat(["Poppins-Bold.ttf", "Poppins-ExtraBold.ttf"].map((f) => path.join(POPPINS_DIR, f)))
  .filter((p) => fs.existsSync(p));

function getUnifiedAssFontsDir() {
  try {
    fs.mkdirSync(MERGED_FONTS_DIR, { recursive: true });
    for (const src of FONT_FILES) {
      const dst = path.join(MERGED_FONTS_DIR, path.basename(src));
      if (!fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
      }
    }
    return MERGED_FONTS_DIR;
  } catch {
    return FONTS_DIR;
  }
}

export const ASPECT_DIMENSIONS = {
  "9:16": { w: 1080, h: 1920 },
  "1:1": { w: 1080, h: 1080 },
  "16:9": { w: 1920, h: 1080 },
  "4:5": { w: 1080, h: 1350 },
};

export const CAPTION_PRESETS = {
  laviedhom_pill: {
    label: "Laviedhom Pilule #004E7E",
    font: "Montserrat ExtraBold",
    size: 72,
    textColor: "#FFFFFF",
    outlineColor: "#0A1520",
    outlinePx: 5,
    uppercase: true,
    accentColor: "#004E7E",
    boxMode: "word_pill",
  },
  bea_coral: {
    label: "ASBL béa Corail #F27360",
    font: "Poppins ExtraBold",
    size: 74,
    textColor: "#FFFFFF",
    outlineColor: "#0B1C2B",
    outlinePx: 4,
    uppercase: false,
    accentColor: "#F27360",
    boxMode: "word_pill",
  },
  beasty_yellow: {
    label: "Beasty Punch",
    font: "Montserrat Black",
    size: 78,
    textColor: "#FFFFFF",
    outlineColor: "#000000",
    outlinePx: 7,
    uppercase: true,
    accentColor: "#FFD60A",
    boxMode: "word_color",
  },
  chip_backdrop: {
    label: "With Backdrop",
    font: "Montserrat ExtraBold",
    size: 64,
    textColor: "#FFFFFF",
    outlineColor: "#09131E",
    outlinePx: 0,
    uppercase: true,
    accentColor: "#004E7E",
    boxMode: "full_backdrop",
  },
  highlighter_box: {
    label: "Highlighter Box",
    font: "Montserrat ExtraBold",
    size: 70,
    textColor: "#FFFFFF",
    outlineColor: "#081018",
    outlinePx: 5,
    uppercase: true,
    accentColor: "#18B26B",
    boxMode: "word_pill",
  },
  editorial_clean: {
    label: "Editorial Clean",
    font: "Montserrat Bold",
    size: 60,
    textColor: "#FAF8F4",
    outlineColor: "#0A1017",
    outlinePx: 3,
    uppercase: false,
    accentColor: "#6892AD",
    boxMode: "word_color",
  },
};

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function escXml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escFilterPath(p) {
  return path.resolve(p).replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function hexToAssBgr(hex, alphaHex = "00") {
  const h = String(hex || "#FFFFFF").replace("#", "").padEnd(6, "0");
  const r = h.slice(0, 2);
  const g = h.slice(2, 4);
  const b = h.slice(4, 6);
  return `&H${alphaHex}${b}${g}${r}&`;
}

function hexToFfmpegColor(hex) {
  return "0x" + String(hex || "#0A1520").replace("#", "").slice(0, 6);
}

function ts(t) {
  t = Math.max(0, Number(t || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor(t / 60) % 60;
  const s = t % 60;
  return `${h}:${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}

function rrect(x, y, w, h, r) {
  const k = Math.round(r * 0.5523);
  return (
    `m ${x + r} ${y} l ${x + w - r} ${y} b ${x + w - r + k} ${y} ${x + w} ${y + r - k} ${x + w} ${y + r} ` +
    `l ${x + w} ${y + h - r} b ${x + w} ${y + h - r + k} ${x + w - r + k} ${y + h} ${x + w - r} ${y + h} ` +
    `l ${x + r} ${y + h} b ${x + r - k} ${y + h} ${x} ${y + h - r + k} ${x} ${y + h - r} ` +
    `l ${x} ${y + r} b ${x} ${y + r - k} ${x + r - k} ${y} ${x + r} ${y}`
  );
}

function measureW(text, fontSize = 72, fontFamily = "Montserrat", weight = 800) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2600" height="220"><text x="0" y="150" font-family="${fontFamily}" font-weight="${weight}" font-size="${fontSize}">${escXml(text)}</text></svg>`;
  const r = new Resvg(svg, { font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: fontFamily } });
  const bb = r.getBBox();
  return bb ? bb.width : text.length * fontSize * 0.6;
}

function renderSvgPng(svg, width, outPng) {
  const r = new Resvg(svg, {
    fitTo: { mode: "width", value: width },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Montserrat" },
  });
  fs.writeFileSync(outPng, r.render().asPng());
  return outPng;
}

function makeRibbonPng(ribbon, W, H, accentHex, outPng) {
  const style = ribbon?.hookStyle || "slanted";
  const name = String(ribbon?.name || "Dany Laviedhom").toUpperCase();
  const role = String(ribbon?.role || "Laviedhom").toUpperCase();
  const accent = ribbon?.color || accentHex || "#004E7E";
  const hasCustomPosX = ribbon?.posX !== undefined && ribbon?.posX !== null && ribbon?.posX !== "";
  const y = clamp(Math.round(((Number(ribbon?.posY ?? 7)) / 100) * H), 16, H - 130);

  let svg;
  if (style === "glass") {
    const bw = Math.min(W - 80, Math.max(420, Math.round(Math.max(measureW(name, 38), measureW(role, 24)) + 90)));
    const cx = hasCustomPosX ? Math.round((Number(ribbon.posX) / 100) * W) : Math.round(W / 2);
    const bx = clamp(Math.round(cx - bw / 2), 20, Math.max(20, W - bw - 20));
    const tx = Math.round(bx + bw / 2);
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <rect x="${bx}" y="${y}" width="${bw}" height="114" rx="22" fill="#09131E" fill-opacity="0.84" stroke="${accent}" stroke-width="3" />
      <text x="${tx}" y="${y + 50}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="36">${escXml(name)}</text>
      <text x="${tx}" y="${y + 88}" text-anchor="middle" fill="#9EC8E8" font-family="Montserrat" font-weight="700" font-size="22">${escXml(role)}</text>
    </svg>`;
  } else if (style === "highlighter") {
    const w1 = Math.min(W - 80, Math.max(360, Math.round(measureW(name, 42) + 64)));
    const cx = hasCustomPosX ? Math.round((Number(ribbon.posX) / 100) * W) : Math.round(W / 2);
    const x1 = clamp(Math.round(cx - w1 / 2), 20, Math.max(20, W - w1 - 20));
    const tx = Math.round(x1 + w1 / 2);
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <rect x="${x1}" y="${y}" width="${w1}" height="68" rx="14" fill="${accent}" />
      <text x="${tx}" y="${y + 48}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="38">${escXml(name)}</text>
      ${role ? `<text x="${tx}" y="${y + 104}" text-anchor="middle" fill="#FFFFFF" stroke="#081018" stroke-width="6" paint-order="stroke" font-family="Montserrat" font-weight="800" font-size="25">${escXml(role)}</text>` : ""}
    </svg>`;
  } else {
    const w1 = Math.min(W - 64, Math.max(360, Math.round(measureW(name, 38) + 86)));
    const w2 = Math.min(W - 64, Math.max(320, Math.round(measureW(role, 22) + 80)));
    const maxBoxW = Math.max(w1, w2);
    const x0 = hasCustomPosX
      ? clamp(Math.round((Number(ribbon.posX) / 100) * W - maxBoxW / 2), 20, Math.max(20, W - maxBoxW - 20))
      : 48;
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <polygon points="${x0},${y} ${x0 + w1},${y} ${x0 + w1 - 24},${y + 62} ${x0},${y + 62}" fill="#FFFFFF" fill-opacity="0.96" />
      <text x="${x0 + 24}" y="${y + 45}" fill="#0A1520" font-family="Montserrat" font-weight="900" font-size="36" letter-spacing="1">${escXml(name)}</text>
      ${role ? `<polygon points="${x0},${y + 62} ${x0 + w2},${y + 62} ${x0 + w2 - 20},${y + 108} ${x0},${y + 108}" fill="${accent}" />
      <text x="${x0 + 24}" y="${y + 92}" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="21" letter-spacing="1.4">${escXml(role)}</text>` : ""}
    </svg>`;
  }
  return renderSvgPng(svg, W, outPng);
}

function makeInsertCardPng(card, W, H, accentHex, outPng) {
  const accent = card?.color || accentHex || "#004E7E";
  const eyebrow = String(card?.eyebrow || "À RETENIR").toUpperCase();
  const line1 = String(card?.line1 || "").toUpperCase();
  const emphasis = String(card?.emphasis || "").toUpperCase();
  const line2 = String(card?.line2 || "").toUpperCase();
  const cx = clamp(Math.round(((Number(card?.posX ?? 50)) / 100) * W), 180, W - 180);
  const cy = clamp(Math.round(((Number(card?.posY ?? 48)) / 100) * H), 200, H - 200);
  const emW = Math.min(W - 100, Math.max(260, Math.round(measureW(emphasis || "CLÉ", 66) + 64)));
  const emX = clamp(Math.round(cx - emW / 2), 30, Math.max(30, W - emW - 30));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs>
      <radialGradient id="bg" cx="50%" cy="46%" r="65%">
        <stop offset="0%" stop-color="#13263A"/>
        <stop offset="100%" stop-color="#0A1520"/>
      </radialGradient>
    </defs>
    <rect x="0" y="0" width="${W}" height="${H}" fill="url(#bg)" />
    <rect x="0" y="0" width="${W}" height="10" fill="${accent}" />
    <rect x="0" y="${H - 10}" width="${W}" height="10" fill="${accent}" />
    <text x="${cx}" y="${cy - 150}" text-anchor="middle" fill="#A7C1D1" font-family="Montserrat" font-weight="800" font-size="26" letter-spacing="5">${escXml(eyebrow)}</text>
    <rect x="${cx - 70}" y="${cy - 124}" width="140" height="5" rx="2.5" fill="${accent}" />
    ${line1 ? `<text x="${cx}" y="${cy - 34}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="56">${escXml(line1)}</text>` : ""}
    ${emphasis ? `
      <rect x="${emX}" y="${cy}" width="${emW}" height="102" rx="16" fill="${accent}" />
      <text x="${Math.round(emX + emW / 2)}" y="${cy + 74}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="64">${escXml(emphasis)}</text>
    ` : ""}
    ${line2 ? `<text x="${cx}" y="${cy + 172}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="46">${escXml(line2)}</text>` : ""}
  </svg>`;
  return renderSvgPng(svg, W, outPng);
}

function makeTextOverlayPng(overlay, W, H, accentHex, outPng) {
  const accent = overlay.color || accentHex || "#004E7E";
  const fontFam = String(overlay.font || "Montserrat").toLowerCase().includes("poppins") ? "Poppins" : "Montserrat";
  const text = String(overlay.text || "").toUpperCase();
  const sub = String(overlay.subtext || "");
  const preset = overlay.preset || "headline";
  const hasCustomPosX = overlay.posX !== undefined && overlay.posX !== null && overlay.posX !== "";

  let svg;
  if (preset === "nametag") {
    const fSize = clamp(Number(overlay.fontSize || 30), 18, 64);
    const bw = Math.min(W - 96, Math.max(300, Math.round(Math.max(measureW(text, fSize + 4, fontFam), measureW(sub, 20, fontFam)) + 64)));
    const bh = sub ? 86 : 64;
    const y = clamp(Math.round(((Number(overlay.posY ?? 22)) / 100) * H), 16, H - bh - 16);
    const x0 = hasCustomPosX
      ? clamp(Math.round((Number(overlay.posX) / 100) * W - bw / 2), 20, Math.max(20, W - bw - 38))
      : 56;
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <rect x="${x0}" y="${y}" width="10" height="${bh}" rx="5" fill="${accent}" />
      <rect x="${x0 + 18}" y="${y}" width="${bw}" height="${bh}" rx="14" fill="#09131E" fill-opacity="0.88" />
      <text x="${x0 + 42}" y="${y + (sub ? 42 : 43)}" fill="#FFFFFF" font-family="${fontFam}" font-weight="900" font-size="${fSize}">${escXml(text)}</text>
      ${sub ? `<text x="${x0 + 42}" y="${y + 72}" fill="#A7C1D1" font-family="${fontFam}" font-weight="600" font-size="20">${escXml(sub)}</text>` : ""}
    </svg>`;
  } else if (preset === "location") {
    const fSize = clamp(Number(overlay.fontSize || 24), 16, 52);
    const bw = Math.min(W - 80, Math.max(260, Math.round(measureW(text, fSize + 2, fontFam) + 70)));
    const bh = 54;
    const y = clamp(Math.round(((Number(overlay.posY ?? 22)) / 100) * H), 16, H - bh - 16);
    const cx = hasCustomPosX ? Math.round((Number(overlay.posX) / 100) * W) : Math.round(W / 2);
    const bx = clamp(Math.round(cx - bw / 2), 20, Math.max(20, W - bw - 20));
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <rect x="${bx}" y="${y}" width="${bw}" height="${bh}" rx="27" fill="#0A1520" fill-opacity="0.88" stroke="${accent}" stroke-width="2.5" />
      <circle cx="${bx + 28}" cy="${y + 27}" r="8" fill="${accent}" />
      <text x="${bx + 48}" y="${y + 36}" fill="#FFFFFF" font-family="${fontFam}" font-weight="800" font-size="${fSize}">${escXml(text)}</text>
    </svg>`;
  } else {
    const fSize = clamp(Number(overlay.fontSize || 40), 20, 76);
    const bw = Math.min(W - 80, Math.max(320, Math.round(measureW(text, fSize + 4, fontFam) + 68)));
    const bh = Math.max(68, Math.round(fSize * 1.9));
    const y = clamp(Math.round(((Number(overlay.posY ?? 22)) / 100) * H), 16, H - bh - 16);
    const cx = hasCustomPosX ? Math.round((Number(overlay.posX) / 100) * W) : Math.round(W / 2);
    const bx = clamp(Math.round(cx - bw / 2), 20, Math.max(20, W - bw - 20));
    const tx = Math.round(bx + bw / 2);
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <rect x="${bx}" y="${y}" width="${bw}" height="${bh}" rx="16" fill="${accent}" />
      <text x="${tx}" y="${y + Math.round(bh * 0.67)}" text-anchor="middle" fill="#FFFFFF" font-family="${fontFam}" font-weight="900" font-size="${fSize}">${escXml(text)}</text>
      ${sub ? `<text x="${tx}" y="${y + bh + 34}" text-anchor="middle" fill="#FFFFFF" stroke="#081018" stroke-width="5" paint-order="stroke" font-family="${fontFam}" font-weight="700" font-size="24">${escXml(sub)}</text>` : ""}
    </svg>`;
  }
  return renderSvgPng(svg, W, outPng);
}

function makeBeaTextCardPng(broll, W, H, accentHex, outPng) {
  const accent = accentHex || "#F27360";
  const surtitre = String(broll.surtitre || "ASBL BÉA").toUpperCase();
  const rawTitle = String(broll.caption || "POINT CLÉ").replace(/\*/g, "");
  const titleLines = rawTitle.split(/\r?\n/).filter(Boolean).slice(0, 3);
  const subLines = String(broll.sousTitre || "").split(/\r?\n/).filter(Boolean).slice(0, 2);
  const cy = Math.round(H * 0.46);

  const titleSvg = titleLines
    .map((line, i) => `<text x="${W / 2}" y="${cy - 20 + i * 76}" text-anchor="middle" fill="#FFFFFF" font-family="Poppins" font-weight="800" font-size="62">${escXml(line)}</text>`)
    .join("");
  const subSvg = subLines
    .map((line, i) => `<text x="${W / 2}" y="${cy + titleLines.length * 76 + 30 + i * 42}" text-anchor="middle" fill="#CEDEEB" font-family="Poppins" font-weight="700" font-size="32">${escXml(line)}</text>`)
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs>
      <linearGradient id="beaBg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#1B3A55"/>
        <stop offset="100%" stop-color="#0B1C2B"/>
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="${W}" height="${H}" fill="url(#beaBg)" />
    <rect x="${W / 2 - 60}" y="${cy - 135}" width="120" height="8" rx="4" fill="${accent}" />
    <text x="${W / 2}" y="${cy - 92}" text-anchor="middle" fill="${accent}" font-family="Poppins" font-weight="800" font-size="30" letter-spacing="3">${escXml(surtitre)}</text>
    ${titleSvg}
    ${subSvg}
  </svg>`;
  return renderSvgPng(svg, W, outPng);
}

function makeWatermarkPng(topTxt, botTxt, W, H, outPng, graphicsCfg = {}) {
  const hasPosX = graphicsCfg?.posX !== undefined && graphicsCfg?.posX !== null && graphicsCfg?.posX !== "";
  const hasPosY = graphicsCfg?.posY !== undefined && graphicsCfg?.posY !== null && graphicsCfg?.posY !== "";
  const px = hasPosX ? clamp(Number(graphicsCfg.posX), 4, 96) : null;
  const x = px !== null ? Math.round((px / 100) * W) : W - 48;
  const y = hasPosY ? clamp(Math.round((Number(graphicsCfg.posY) / 100) * H), 28, H - 36) : Math.round(H * 0.075);
  const anchor = px === null ? "end" : (px < 35 ? "start" : (px > 65 ? "end" : "middle"));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <text x="${x}" y="${y}" text-anchor="${anchor}" fill="#FFFFFF" fill-opacity="0.34" font-family="Montserrat" font-weight="900" font-size="23" letter-spacing="3">${escXml(topTxt || "LAVIEDHOM")}</text>
    ${botTxt ? `<text x="${x}" y="${y + 26}" text-anchor="${anchor}" fill="#FFFFFF" fill-opacity="0.28" font-family="Montserrat" font-weight="700" font-size="17" letter-spacing="4">${escXml(botTxt)}</text>` : ""}
  </svg>`;
  return renderSvgPng(svg, W, outPng);
}

/**
 * Construit le graphe FFmpeg pour les 8 layouts d'OpusClip :
 * fill (solo), fit, split (split_2up), three, four, pip, screenshare, gameplay
 * + Background (none/blur/color) + Padding
 */
function buildSegmentLayoutFilter({ inLabel, outLabel, shot, srcInfo, W, H, bgConfig }) {
  const sw = srcInfo.w;
  const sh = srcInfo.h;
  const rawLayout = String(shot.layout || "fill").toLowerCase();

  // Si c'est un plan natif béa déjà pré-composé en 9:16 dans body.mp4 et non modifié par l'utilisateur
  if (
    srcInfo.isPrecomposedBeaBody &&
    W === sw &&
    H === sh &&
    shot.origBeaFrame &&
    rawLayout === String(shot.origBeaFrame).toLowerCase() &&
    Number(shot.zoom || 1) <= 1.01 &&
    Number(bgConfig?.padding || 0) === 0 &&
    (bgConfig?.style || "none") === "none"
  ) {
    return `${inLabel}scale=${W}:${H}:flags=lanczos,setsar=1[${outLabel}]`;
  }

  let layout = rawLayout === "solo" ? "fill" : (rawLayout === "split_2up" ? "split" : rawLayout);
  let zoom = clamp(Number(shot.zoom || 1.04), 1.0, 2.8);
  if (layout === "tight") {
    layout = "fill";
    zoom = Math.max(zoom, 1.18);
  } else if (layout === "wide" || layout === "med" || layout === "punch") {
    zoom = layout === "punch" ? Math.max(zoom, 1.24) : (layout === "med" ? Math.max(zoom, 1.1) : 1.0);
    layout = "fill";
  }

  const pad = Math.max(0, Math.min(80, Math.round(Number(shot.padding ?? bgConfig?.padding ?? 0) / 2) * 2));
  const panX = clamp(Number(shot.panX ?? 50), 0, 100) / 100;
  const panY = clamp(Number(shot.panY ?? 30), 0, 100) / 100;
  const bgStyle = bgConfig?.style || "none";
  const bgHex = hexToFfmpegColor(bgConfig?.color || "#0A1520");
  const blurAmt = clamp(Number(bgConfig?.blurAmount ?? 24), 6, 48);

  const cropToTarget = (tw, th, fx = panX, fy = panY, z = zoom) => {
    tw = Math.max(4, tw - (tw % 2));
    th = Math.max(4, th - (th % 2));
    const tRatio = tw / th;
    let baseW, baseH;
    if (sw / sh > tRatio) {
      baseH = sh;
      baseW = Math.round(sh * tRatio);
    } else {
      baseW = sw;
      baseH = Math.round(sw / tRatio);
    }
    const cw = Math.max(4, Math.min(sw, Math.round(baseW / z / 2) * 2));
    const ch = Math.max(4, Math.min(sh, Math.round(baseH / z / 2) * 2));
    const cx = Math.max(0, Math.min(sw - cw, Math.round((sw - cw) * fx)));
    const cy = Math.max(0, Math.min(sh - ch, Math.round((sh - ch) * fy)));
    return `crop=${cw}:${ch}:${cx}:${cy},scale=${tw}:${th}:flags=lanczos,setsar=1`;
  };

  // 1. FIT (ou FILL avec padding / fond flou / fond couleur)
  if (layout === "fit" || (layout === "fill" && (pad > 0 || bgStyle === "blur" || bgStyle === "color"))) {
    const effectivePad = layout === "fill" && pad === 0 && bgStyle !== "none" ? 28 : pad;
    const innerW = Math.max(64, W - effectivePad * 2);
    const innerH = Math.max(64, H - effectivePad * 2);
    const fgExpr = layout === "fit"
      ? `scale=${innerW}:${innerH}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1`
      : cropToTarget(innerW, innerH);

    if (bgStyle === "blur") {
      return (
        `${inLabel}split=2[${outLabel}_bg0][${outLabel}_fg0];` +
        `[${outLabel}_bg0]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=${blurAmt}:3,setsar=1[${outLabel}_bg];` +
        `[${outLabel}_fg0]${fgExpr}[${outLabel}_fg];` +
        `[${outLabel}_bg][${outLabel}_fg]overlay=(W-w)/2:(H-h)/2,setsar=1[${outLabel}]`
      );
    }
    const col = bgStyle === "color" ? bgHex : "0x05080C";
    return `${inLabel}${fgExpr},pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${col},setsar=1[${outLabel}]`;
  }

  // 2. SPLIT (2-up vertical empilé en portrait/carré, ou côte-à-côte en 16:9 si souhaité -> empilé style Opus)
  if (layout === "split") {
    const gap = Math.max(4, pad || 4);
    const paneW = W - pad * 2;
    const paneH = Math.floor((H - pad * 2 - gap) / 2 / 2) * 2;
    const fx1 = Number(shot.splitLeftX ?? 26) / 100;
    const fx2 = Number(shot.splitRightX ?? 74) / 100;
    const sepCol = bgStyle === "color" ? bgHex : "0x004E7E";
    return (
      `${inLabel}split=2[${outLabel}_a][${outLabel}_b];` +
      `[${outLabel}_a]${cropToTarget(paneW, paneH, fx1, 0.28, zoom)},pad=${W}:${paneH + gap + pad}:${pad}:${pad}:color=${sepCol}[${outLabel}_top];` +
      `[${outLabel}_b]${cropToTarget(paneW, paneH, fx2, 0.28, zoom)},pad=${W}:${H - (paneH + gap + pad)}:${pad}:0:color=${sepCol}[${outLabel}_bot];` +
      `[${outLabel}_top][${outLabel}_bot]vstack=inputs=2,setsar=1[${outLabel}]`
    );
  }

  // 3. THREE (3 bandes horizontales empilées)
  if (layout === "three") {
    const h1 = Math.floor(H / 3 / 2) * 2;
    const h3 = H - h1 * 2;
    return (
      `${inLabel}split=3[${outLabel}_1][${outLabel}_2][${outLabel}_3];` +
      `[${outLabel}_1]${cropToTarget(W, h1, 0.22, 0.28, 1.12)}[${outLabel}_p1];` +
      `[${outLabel}_2]${cropToTarget(W, h1, 0.50, 0.32, 1.02)}[${outLabel}_p2];` +
      `[${outLabel}_3]${cropToTarget(W, h3, 0.78, 0.28, 1.12)}[${outLabel}_p3];` +
      `[${outLabel}_p1][${outLabel}_p2][${outLabel}_p3]vstack=inputs=3,setsar=1[${outLabel}]`
    );
  }

  // 4. FOUR (grille 2x2)
  if (layout === "four") {
    const qw = Math.floor(W / 2 / 2) * 2;
    const qh = Math.floor(H / 2 / 2) * 2;
    return (
      `${inLabel}split=4[${outLabel}_1][${outLabel}_2][${outLabel}_3][${outLabel}_4];` +
      `[${outLabel}_1]${cropToTarget(qw, qh, 0.20, 0.25, 1.18)}[${outLabel}_q1];` +
      `[${outLabel}_2]${cropToTarget(W - qw, qh, 0.80, 0.25, 1.18)}[${outLabel}_q2];` +
      `[${outLabel}_3]${cropToTarget(qw, H - qh, 0.35, 0.40, 1.05)}[${outLabel}_q3];` +
      `[${outLabel}_4]${cropToTarget(W - qw, H - qh, 0.65, 0.40, 1.05)}[${outLabel}_q4];` +
      `[${outLabel}_q1][${outLabel}_q2]hstack=inputs=2[${outLabel}_top];` +
      `[${outLabel}_q3][${outLabel}_q4]hstack=inputs=2[${outLabel}_bot];` +
      `[${outLabel}_top][${outLabel}_bot]vstack=inputs=2,setsar=1[${outLabel}]`
    );
  }

  // 5. PICTURE IN PICTURE (PiP : compatible 9:16, 1:1, 4:5 ET 16:9)
  if (layout === "pip") {
    const refDim = Math.min(W, H);
    const pipW = Math.max(120, Math.round((refDim * 0.34) / 2) * 2);
    const pipH = Math.max(120, Math.round((pipW * (H >= W ? 1.14 : 0.88)) / 2) * 2);
    const marginX = Math.round(W * 0.035);
    const marginY = clamp(Math.round(H * 0.16), 28, Math.max(28, H - pipH - 28));
    return (
      `${inLabel}split=2[${outLabel}_main][${outLabel}_cam];` +
      `[${outLabel}_main]${cropToTarget(W, H, 0.5, 0.4, 1.0)}[${outLabel}_m];` +
      `[${outLabel}_cam]${cropToTarget(pipW - 8, pipH - 8, panX, panY, 1.35)},pad=${pipW}:${pipH}:4:4:color=0x004E7E[${outLabel}_c];` +
      `[${outLabel}_m][${outLabel}_c]overlay=W-w-${marginX}:H-h-${marginY},setsar=1[${outLabel}]`
    );
  }

  // 6. SCREENSHARE (62% haut écran/large + 38% bas speaker centré)
  if (layout === "screenshare") {
    const topH = Math.floor((H * 0.62) / 2) * 2;
    const botH = H - topH;
    return (
      `${inLabel}split=2[${outLabel}_scr][${outLabel}_spk];` +
      `[${outLabel}_scr]scale=${W}:${topH}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${topH}:(ow-iw)/2:(oh-ih)/2:color=0x080E16[${outLabel}_t];` +
      `[${outLabel}_spk]${cropToTarget(W, botH, panX, 0.28, 1.25)}[${outLabel}_b];` +
      `[${outLabel}_t][${outLabel}_b]vstack=inputs=2,setsar=1[${outLabel}]`
    );
  }

  // 7. GAMEPLAY (45% haut speaker + 55% bas action large)
  if (layout === "gameplay") {
    const topH = Math.floor((H * 0.45) / 2) * 2;
    const botH = H - topH;
    return (
      `${inLabel}split=2[${outLabel}_spk][${outLabel}_act];` +
      `[${outLabel}_spk]${cropToTarget(W, topH, panX, 0.26, 1.28)}[${outLabel}_t];` +
      `[${outLabel}_act]${cropToTarget(W, botH, 0.5, 0.55, 1.0)}[${outLabel}_b];` +
      `[${outLabel}_t][${outLabel}_b]vstack=inputs=2,setsar=1[${outLabel}]`
    );
  }

  // 8. FILL par défaut
  return `${inLabel}${cropToTarget(W, H)}[${outLabel}]`;
}

export function getPythonBin() {
  const localPy = path.join(process.env.LOCALAPPDATA || "", "Python", "bin", "python.exe");
  if (fs.existsSync(localPy)) return localPy;
  return "python";
}

export function ensureBeaCleanBaseVideo(beaProjectDir, shortId) {
  const sDir = path.join(beaProjectDir, "build", `s${String(shortId).padStart(2, "0")}`);
  const bodyMp4 = path.join(sDir, "body.mp4");
  const audioWav = path.join(sDir, "audio.wav");
  const cleanBase = path.join(sDir, "_studio_clean_base.mp4");

  if (fs.existsSync(cleanBase) && fs.statSync(cleanBase).size > 20000) {
    return cleanBase;
  }
  if (fs.existsSync(bodyMp4) && fs.existsSync(audioWav)) {
    const { ffmpeg } = getFfBins();
    const tmp = cleanBase + ".tmp.mp4";
    const r = spawnSync(
      ffmpeg,
      [
        "-hide_banner", "-v", "error", "-y",
        "-i", bodyMp4,
        "-i", audioWav,
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "copy",
        "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart",
        "-shortest",
        tmp,
      ],
      { encoding: "utf8" }
    );
    if (r.status === 0 && fs.existsSync(tmp)) {
      fs.renameSync(tmp, cleanBase);
      return cleanBase;
    }
  }
  return "";
}

export function mixMusicOntoRenderedVideo({ videoIn, musicPath, musicVolDb = -19, musicStartSec = 0, outVideo }) {
  const { ffmpeg } = getFfBins();
  const info = probeMedia(videoIn);
  const dur = Math.max(1, info.duration);
  const fadeOutSt = Math.max(0.2, dur - 1.8).toFixed(2);
  const tmpOut = outVideo + ".music_tmp.mp4";

  if (!musicPath || !fs.existsSync(musicPath)) {
    if (path.resolve(videoIn) !== path.resolve(outVideo)) {
      fs.copyFileSync(videoIn, outVideo);
    }
    return outVideo;
  }

  let af;
  if (info.hasAudio !== false) {
    af = [
      `[0:a]aresample=48000,aformat=channel_layouts=stereo,asplit=2[v_main][v_sc];`,
      `[1:a]atrim=start=${Number(musicStartSec || 0).toFixed(2)}:duration=${(dur + 0.5).toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,equalizer=f=1200:t=q:w=1.2:g=-5,equalizer=f=2800:t=q:w=1.5:g=-4,volume=${Number(musicVolDb)}dB,afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutSt}:d=1.8[m_raw];`,
      `[m_raw][v_sc]sidechaincompress=threshold=0.04:ratio=4:attack=30:release=350[m_duck];`,
      `[v_main][m_duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`,
    ].join("");
  } else {
    af = `[1:a]atrim=start=${Number(musicStartSec || 0).toFixed(2)}:duration=${dur.toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,volume=${Number(musicVolDb)}dB,afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutSt}:d=1.8,alimiter=limit=0.95[aout]`;
  }

  const r = spawnSync(
    ffmpeg,
    [
      "-hide_banner", "-v", "error", "-y",
      "-i", videoIn,
      "-stream_loop", "-1", "-i", musicPath,
      "-filter_complex", af,
      "-map", "0:v:0",
      "-map", "[aout]",
      "-c:v", "copy",
      "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart",
      tmpOut,
    ],
    { encoding: "utf8", maxBuffer: 50 * 1024 * 1024 }
  );
  if (r.status !== 0) {
    throw new Error(`Mixage musique échoué: ${r.stderr}`);
  }
  fs.renameSync(tmpOut, outVideo);
  return outVideo;
}

/**
 * Projette un intervalle source [s0, s1] sur la timeline de sortie concaténée
 * lorsque l'utilisateur a supprimé ou raccourci des segments dans `shots`.
 * Si `shots` est continu depuis 0s, renvoie [s0, s1] à l'identique.
 */
function mapSourceWindowToOutput(s0, s1, shotMap) {
  if (!shotMap || shotMap.isContiguousIdentity) {
    return [s0, s1];
  }
  let outStart = null;
  let outEnd = null;
  for (const seg of shotMap.segments) {
    const ovStart = Math.max(s0, seg.srcStart);
    const ovEnd = Math.min(s1, seg.srcEnd);
    if (ovEnd > ovStart + 0.02) {
      const mappedS = seg.outStart + (ovStart - seg.srcStart);
      const mappedE = seg.outStart + (ovEnd - seg.srcStart);
      if (outStart === null || mappedS < outStart) outStart = mappedS;
      if (outEnd === null || mappedE > outEnd) outEnd = mappedE;
    }
  }
  if (outStart === null || outEnd === null || outEnd <= outStart) return null;
  return [outStart, outEnd];
}

function buildShotTimelineMap(rawShots) {
  let cursorOut = 0;
  let isContiguousIdentity = true;
  const segments = [];
  for (let i = 0; i < rawShots.length; i++) {
    const srcStart = Math.max(0, Number(rawShots[i].startSec || 0));
    const srcEnd = Math.max(srcStart + 0.08, Number(rawShots[i].endSec || srcStart + 1));
    if (Math.abs(srcStart - cursorOut) > 0.08) {
      isContiguousIdentity = false;
    }
    const dur = srcEnd - srcStart;
    segments.push({ srcStart, srcEnd, outStart: cursorOut, outEnd: cursorOut + dur, shot: rawShots[i] });
    cursorOut += dur;
  }
  return { isContiguousIdentity, totalOutDur: cursorOut, segments };
}

/**
 * Moteur de rendu universel Studio Montage V2 :
 * Supporte TOUS les types de vidéos (laviedhom-short, laviedhom-podcast, custom-video, bea-short, bea-long),
 * les 4 ratios (9:16, 1:1, 16:9, 4:5), les 8 layouts Opus, Background/Corner/Padding,
 * Presets de sous-titres + ajout/modification/suppression, positions libres (posX/posY),
 * Text overlays, Hook ribbon, Insert card, Watermark, B-rolls image/vidéo/carte,
 * Musique duckée et passthrough HDR 10-bit natif (zéro filtre colorimétrique si colorCorrection=false).
 */
export function renderStudioVideoFromState(projectDir, state, outVideoPath) {
  const { ffmpeg } = getFfBins();

  let sourceVideo = state.cleanSourceVideo || state.sourceVideo || state.previewVideo || "";
  if (state.kind === "bea-short" && state.shortId) {
    const cleanBea = ensureBeaCleanBaseVideo(projectDir, state.shortId);
    if (cleanBea) sourceVideo = cleanBea;
  }
  if (!sourceVideo || !fs.existsSync(sourceVideo)) {
    throw new Error(`Vidéo source introuvable : ${sourceVideo}`);
  }

  const srcInfo = {
    ...probeMedia(sourceVideo),
    isPrecomposedBeaBody: path.basename(sourceVideo) === "_studio_clean_base.mp4",
  };
  const aspectKey = ASPECT_DIMENSIONS[state.aspect] ? state.aspect : "9:16";
  const { w: W, h: H } = ASPECT_DIMENSIONS[aspectKey];

  // Règle permanente absolue : colorCorrection false = passthrough HDR 10-bit natif sans eq/tonemap/unsharp
  const isHDR = srcInfo.isHDR && !state.colorCorrection;
  const ovFmt = isHDR ? "yuv420p10" : "auto";
  const outPixFmt = isHDR ? "yuv420p10le" : "yuv420p";

  const workDir = path.join(projectDir, `_studio_build_${state.shortId || "main"}`);
  fs.mkdirSync(workDir, { recursive: true });

  const maxSrcDur = Math.max(0.5, Number(srcInfo.duration || state.durationSec || 30));
  const rawShots = (Array.isArray(state.shots) && state.shots.length > 0 ? state.shots : [
    { id: "shot-1", startSec: 0, endSec: maxSrcDur, layout: "fill", zoom: 1.0, panX: 50, panY: 30 },
  ])
    .map((s) => {
      const st = clamp(Number(s.startSec || 0), 0, Math.max(0, maxSrcDur - 0.1));
      const en = clamp(Number(s.endSec || maxSrcDur), st + 0.08, maxSrcDur);
      return { ...s, startSec: st, endSec: en };
    })
    .filter((s) => s.endSec > s.startSec + 0.05);

  if (rawShots.length === 0) {
    rawShots.push({ id: "shot-1", startSec: 0, endSec: maxSrcDur, layout: "fill", zoom: 1.0, panX: 50, panY: 30 });
  }

  const shotMap = buildShotTimelineMap(rawShots);
  const dur = Math.max(0.5, shotMap.totalOutDur);

  const presetCfg = {
    ...(CAPTION_PRESETS[state.captionStyle?.preset] || CAPTION_PRESETS.laviedhom_pill),
    ...(state.captionStyle || {}),
  };
  const brandAccent = state.brandKit?.accentColor || presetCfg.accentColor || "#004E7E";

  const splitWindows = [];
  for (const seg of shotMap.segments) {
    const lay = String(seg.shot.layout || "").toLowerCase();
    if (lay === "split" || lay === "split_2up") {
      splitWindows.push([seg.outStart, seg.outEnd]);
    }
  }

  const insRaw =
    state.insertCard?.enabled &&
    (state.insertCard?.emphasis || state.insertCard?.line1 || state.insertCard?.line2)
      ? state.insertCard
      : null;
  const insMapped = insRaw
    ? mapSourceWindowToOutput(Number(insRaw.startSec ?? 4.5), Number(insRaw.endSec ?? 7.2), shotMap)
    : null;

  // Fenêtres de cartes plein écran béa (masquent les sous-titres pendant la carte comme dans bea-moteur)
  const fullscreenBrollWindows = [];
  for (const b of state.brolls || []) {
    if (b.mode === "card_bea") {
      const mw = mapSourceWindowToOutput(Number(b.startSec ?? 0), Number(b.endSec ?? 0), shotMap);
      if (mw) fullscreenBrollWindows.push(mw);
    }
  }

  // 1. Génération ASS avec preset choisi + support customX / customY et posX / posY par sous-titre
  const CAP_SIZE = Math.round((Number(presetCfg.size || 72) * Math.min(W, H * 1.15)) / 1080);
  const ASS_SCALE = 0.75;
  const posMode = presetCfg.position || "auto";
  const hasCustomGlobalY =
    (posMode === "custom" || (presetCfg.customY !== undefined && presetCfg.customY !== null && presetCfg.customY !== "")) &&
    Number.isFinite(Number(presetCfg.customY));

  const defaultY = hasCustomGlobalY
    ? clamp(Math.round((Number(presetCfg.customY) / 100) * H), 48, H - 48)
    : posMode === "top"
      ? Math.round(H * 0.22)
      : posMode === "middle"
        ? Math.round(H * 0.52)
        : Math.round(H * (H >= W ? 0.71 : 0.82));
  const defaultX =
    presetCfg.customX !== undefined && presetCfg.customX !== null && presetCfg.customX !== ""
      ? clamp(Math.round((Number(presetCfg.customX) / 100) * W), 80, W - 80)
      : Math.round(W / 2);
  const splitY = Math.round(H * 0.535);

  const primaryAss = hexToAssBgr(presetCfg.textColor || "#FFFFFF", "00");
  const outlineAss = hexToAssBgr(presetCfg.outlineColor || "#0A1520", "00");
  const accentAss = hexToAssBgr(brandAccent, "00");
  const outlinePx = Number(presetCfg.outlinePx ?? 5);
  const borderStyle = presetCfg.boxMode === "full_backdrop" ? 3 : 1;
  const backAss = presetCfg.boxMode === "full_backdrop" ? hexToAssBgr("#09131E", "35") : "&H78000000&";

  const assLines = [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${W}`, `PlayResY: ${H}`, "WrapStyle: 2", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Cap,${presetCfg.font || "Montserrat ExtraBold"},${CAP_SIZE},${primaryAss},${primaryAss},${outlineAss},${backAss},0,0,0,0,100,100,0,0,${borderStyle},${borderStyle === 3 ? 16 : outlinePx},${borderStyle === 3 ? 0 : 2},5,40,40,0,1`,
    `Style: BrandBox,Montserrat ExtraBold,20,${accentAss},${accentAss},${accentAss},&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  if (state.captionStyle?.showCaptions !== false) {
    for (const sub of state.subtitles || []) {
      const rawS = Number(sub.startSec ?? 0);
      const rawE = Number(sub.endSec ?? rawS + 0.5);
      let txt = String(sub.text || "").trim();
      if (presetCfg.uppercase !== false) txt = txt.toUpperCase();
      if (!txt || rawE <= rawS) continue;

      const mapped = mapSourceWindowToOutput(rawS, rawE, shotMap);
      if (!mapped) continue;
      const [s, e] = mapped;

      const mid = (s + e) / 2;
      if (insMapped && mid >= insMapped[0] && mid <= insMapped[1]) continue;
      if (fullscreenBrollWindows.some(([ba, bb]) => mid >= ba && mid <= bb)) continue;

      const inSplit = !hasCustomGlobalY && posMode === "auto" && splitWindows.some(([a, b]) => mid >= a && mid <= b);
      const hasSubPosY = sub.posY !== undefined && sub.posY !== null && sub.posY !== "";
      const hasSubPosX = sub.posX !== undefined && sub.posX !== null && sub.posX !== "";
      const capY = hasSubPosY
        ? clamp(Math.round((Number(sub.posY) / 100) * H), 48, H - 48)
        : (inSplit ? splitY : defaultY);
      const capX = hasSubPosX
        ? clamp(Math.round((Number(sub.posX) / 100) * W), 80, W - 80)
        : defaultX;

      const words = txt.split(/\s+/).filter(Boolean);
      const empClean = String(sub.emphasisWord || "").toUpperCase().replace(/[.,!?;:«»"…]/g, "").trim();
      const empIdx = empClean ? words.findIndex((w) => w.toUpperCase().replace(/[.,!?;:«»"…]/g, "") === empClean) : -1;

      if (empIdx !== -1 && presetCfg.boxMode === "word_pill") {
        const fontFam = String(presetCfg.font || "Montserrat").startsWith("Poppins") ? "Poppins" : "Montserrat";
        const fullW = measureW(txt, CAP_SIZE, fontFam, 800) * ASS_SCALE;
        const startX = capX - fullW / 2;
        const prefix = words.slice(0, empIdx).join(" ");
        const prefixW = prefix ? measureW(prefix + " ", CAP_SIZE, fontFam, 800) * ASS_SCALE : 0;
        const wordW = measureW(words[empIdx], CAP_SIZE, fontFam, 800) * ASS_SCALE;
        const padX = 16;
        const padY = 8;
        const boxX = Math.round(startX + prefixW - padX);
        const boxY = Math.round(capY - CAP_SIZE * 0.42 - padY);
        const boxW = Math.round(wordW + padX * 2);
        const boxH = Math.round(CAP_SIZE * 0.84 + padY * 2);
        assLines.push(
          `Dialogue: 4,${ts(s)},${ts(e)},BrandBox,,0,0,0,,{\\an7\\pos(${boxX},${boxY})\\p1\\bord0\\shad0\\fad(60,40)}${rrect(0, 0, boxW, boxH, 12)}{\\p0}`
        );
      }

      let displayTxt = txt;
      if (empIdx !== -1 && presetCfg.boxMode === "word_color") {
        const colTag = `{\\c${accentAss}}`;
        const resetTag = `{\\c${primaryAss}}`;
        displayTxt = words.map((w, wi) => (wi === empIdx ? `${colTag}${w}${resetTag}` : w)).join(" ");
      }
      assLines.push(
        `Dialogue: 5,${ts(s)},${ts(e)},Cap,,0,0,0,,{\\an5\\pos(${capX},${capY})\\fscx95\\fscy95\\t(0,80,\\fscx100\\fscy100)}${displayTxt}`
      );
    }
  }

  const assPath = path.join(workDir, "subs.ass");
  fs.writeFileSync(assPath, "\ufeff" + assLines.join("\r\n") + "\r\n", "utf8");

  // 2. Plans vidéo + Audio coupé synchronisé + Transitions
  // Pour > 4 plans, pré-assemblage séquentiel sur disque pour éviter tout deadlock FIFO FFmpeg sur split=N + concat=n=N
  const fl = [];
  const nShots = rawShots.length;
  let baseInputVideo = sourceVideo;

  if (nShots > 4) {
    const segTmpDir = path.join(workDir, "_shots_tmp");
    fs.mkdirSync(segTmpDir, { recursive: true });
    const shotOutPaths = [];
    for (let i = 0; i < nShots; i++) {
      const shot = rawShots[i];
      const s0 = Math.max(0, Number(shot.startSec || 0));
      const s1 = Math.max(s0 + 0.08, Number(shot.endSec || dur));
      const segDur = Math.max(0.08, s1 - s0);
      const shotMp4 = path.join(segTmpDir, `shot_${String(i).padStart(3, "0")}.mp4`);

      const trType = shot.transition || (state.transitions?.auto && i > 0 ? state.transitions.style : "none");
      const trDur = Math.min(0.45, Math.max(0.12, Number(state.transitions?.durationSec || 0.22)));
      const segFl = [];
      segFl.push(
        buildSegmentLayoutFilter({
          inLabel: "[0:v]",
          outLabel: "vlay",
          shot,
          srcInfo,
          W,
          H,
          bgConfig: state.background,
        }) + ";"
      );
      if (trType === "flash_black" && i > 0) {
        segFl.push(`[vlay]fps=30,fade=t=in:st=0:d=${trDur.toFixed(2)}:color=black,format=${outPixFmt}[vout]`);
      } else if (trType === "flash_white" && i > 0) {
        segFl.push(`[vlay]fps=30,fade=t=in:st=0:d=${trDur.toFixed(2)}:color=white,format=${outPixFmt}[vout]`);
      } else {
        segFl.push(`[vlay]fps=30,format=${outPixFmt}[vout]`);
      }

      const shotArgs = [
        "-hide_banner", "-v", "error", "-y",
        "-ss", s0.toFixed(3), "-t", segDur.toFixed(3), "-i", sourceVideo,
        "-filter_complex", segFl.join(""),
        "-map", "[vout]",
      ];
      if (srcInfo.hasAudio !== false) {
        const afOut = Math.max(0, segDur - 0.015).toFixed(3);
        shotArgs.push(
          "-map", "0:a:0",
          "-af", `aresample=48000,aformat=channel_layouts=stereo,afade=t=in:st=0:d=0.012,afade=t=out:st=${afOut}:d=0.012`,
          "-c:a", "aac", "-b:a", "192k"
        );
      } else {
        shotArgs.push("-an");
      }
      shotArgs.push(
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "15",
        "-profile:v", isHDR ? "high10" : "high",
        "-pix_fmt", outPixFmt, "-r", "30",
        "-colorspace", isHDR ? "bt2020nc" : "bt709",
        "-color_primaries", isHDR ? "bt2020" : "bt709",
        "-color_trc", isHDR ? srcInfo.trc : "bt709",
        shotMp4
      );
      const sr = spawnSync(ffmpeg, shotArgs, { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
      if (sr.status !== 0) {
        throw new Error(`FFmpeg pré-découpe plan ${i + 1}/${nShots} échouée: ${(sr.stderr || "").slice(-600)}`);
      }
      shotOutPaths.push(shotMp4);
    }

    const concatListPath = path.join(segTmpDir, "shots_concat.txt");
    fs.writeFileSync(
      concatListPath,
      shotOutPaths.map((p) => `file '${p.replace(/\\/g, "/")}'`).join("\n") + "\n",
      "utf8"
    );
    baseInputVideo = path.join(workDir, "_shots_base.mp4");
    const cr = spawnSync(
      ffmpeg,
      ["-hide_banner", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", concatListPath, "-c", "copy", baseInputVideo],
      { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }
    );
    if (cr.status !== 0) {
      throw new Error(`FFmpeg concat plans échouée: ${(cr.stderr || "").slice(-600)}`);
    }
    fl.push(`[0:v]fps=30[base_v0];`);
    if (srcInfo.hasAudio !== false) {
      fl.push(`[0:a]anull[base_a];`);
    } else {
      fl.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${dur.toFixed(3)}[base_a];`);
    }
  } else {
    fl.push(`[0:v]fps=30,split=${nShots}${rawShots.map((_, i) => `[vs${i}]`).join("")};`);
    if (srcInfo.hasAudio !== false) {
      fl.push(`[0:a]asplit=${nShots}${rawShots.map((_, i) => `[as${i}]`).join("")};`);
    }

    for (let i = 0; i < nShots; i++) {
      const shot = rawShots[i];
      const s0 = Math.max(0, Number(shot.startSec || 0)).toFixed(3);
      const s1 = Math.max(Number(s0) + 0.08, Number(shot.endSec || dur)).toFixed(3);
      const segDur = Number(s1) - Number(s0);

      fl.push(`[vs${i}]trim=start=${s0}:end=${s1},setpts=PTS-STARTPTS[vt${i}];`);
      fl.push(
        buildSegmentLayoutFilter({
          inLabel: `[vt${i}]`,
          outLabel: `vlay${i}`,
          shot,
          srcInfo,
          W,
          H,
          bgConfig: state.background,
        }) + ";"
      );

      const trType = shot.transition || (state.transitions?.auto && i > 0 ? state.transitions.style : "none");
      const trDur = Math.min(0.45, Math.max(0.12, Number(state.transitions?.durationSec || 0.22)));
      if (trType === "flash_black" && i > 0) {
        fl.push(`[vlay${i}]fade=t=in:st=0:d=${trDur.toFixed(2)}:color=black[vf${i}];`);
      } else if (trType === "flash_white" && i > 0) {
        fl.push(`[vlay${i}]fade=t=in:st=0:d=${trDur.toFixed(2)}:color=white[vf${i}];`);
      } else {
        fl.push(`[vlay${i}]null[vf${i}];`);
      }

      if (srcInfo.hasAudio !== false) {
        const afOut = Math.max(0, segDur - 0.015).toFixed(3);
        fl.push(`[as${i}]atrim=start=${s0}:end=${s1},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.012,afade=t=out:st=${afOut}:d=0.012[af${i}];`);
      }
    }

    fl.push(`${rawShots.map((_, i) => `[vf${i}]`).join("")}concat=n=${nShots}:v=1:a=0[base_v0];`);
    if (srcInfo.hasAudio !== false) {
      fl.push(`${rawShots.map((_, i) => `[af${i}]`).join("")}concat=n=${nShots}:v=0:a=1[base_a];`);
    } else {
      fl.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${dur.toFixed(3)}[base_a];`);
    }
  }

  // Color correction optionnelle (STRICTEMENT OFF par défaut — règle HDR 10-bit)
  let curV = "base_v0";
  if (state.colorCorrection === true) {
    fl.push(`[${curV}]eq=contrast=1.05:brightness=0.015:saturation=1.08[base_cc];`);
    curV = "base_cc";
  }

  const ffInputs = ["-i", baseInputVideo];
  let nextIdx = 1;

  const useMusic = Boolean(state.music?.enabled && state.music?.path && fs.existsSync(state.music.path));
  let musicIdx = -1;
  if (useMusic) {
    musicIdx = nextIdx++;
    ffInputs.push("-stream_loop", "-1", "-i", state.music.path);
  }

  // Masque global de coins arrondis si cornerRadius > 0
  const cornerRadius = Math.max(0, Math.min(64, Number(state.background?.cornerRadius || 0)));
  if (cornerRadius > 0) {
    const pad = Math.max(0, Math.min(80, Number(state.background?.padding || 0)));
    const maskSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <defs>
        <mask id="cut">
          <rect width="${W}" height="${H}" fill="white"/>
          <rect x="${pad}" y="${pad}" width="${W - pad * 2}" height="${H - pad * 2}" rx="${cornerRadius}" fill="black"/>
        </mask>
      </defs>
      <rect width="${W}" height="${H}" fill="${state.background?.color || "#05080C"}" mask="url(#cut)"/>
    </svg>`;
    const maskPng = renderSvgPng(maskSvg, W, path.join(workDir, "corner_frame.png"));
    const mIdx = nextIdx++;
    ffInputs.push("-loop", "1", "-t", dur.toFixed(3), "-i", maskPng);
    fl.push(`[${mIdx}:v]format=rgba[cfrm];[${curV}][cfrm]overlay=0:0:shortest=1:format=${ovFmt}[v_corn];`);
    curV = "v_corn";
  }

  // 3. B-Rolls (Image, Vidéo, ou Carte texte béa)
  (state.brolls || []).forEach((b, bi) => {
    const mapped = mapSourceWindowToOutput(Number(b.startSec ?? 0), Number(b.endSec ?? 0), shotMap);
    if (!mapped) return;
    const [bsNum, beNum] = mapped;
    const bs = bsNum.toFixed(3);
    const be = beNum.toFixed(3);
    const bfo = Math.max(bsNum, beNum - 0.18).toFixed(3);

    let mediaPath = b.imagePath || b.path || b.src || "";
    if ((!mediaPath || !fs.existsSync(mediaPath)) && (b.mode === "card_bea" || b.surtitre || b.caption)) {
      mediaPath = makeBeaTextCardPng(b, W, H, brandAccent, path.join(workDir, `bea_card_${bi}.png`));
    }
    if (!mediaPath || !fs.existsSync(mediaPath)) return;

    const isVideoBroll = /\.(mp4|mov|webm|mkv)$/i.test(mediaPath);
    const idx = nextIdx++;
    if (isVideoBroll) {
      ffInputs.push("-stream_loop", "-1", "-t", (beNum - bsNum + 0.35).toFixed(3), "-i", mediaPath);
    } else {
      ffInputs.push("-loop", "1", "-t", dur.toFixed(3), "-i", mediaPath);
    }

    const outV = `vb_${bi}`;
    const timeShift = isVideoBroll ? `trim=duration=${(beNum - bsNum + 0.1).toFixed(3)},setpts=PTS-STARTPTS+${bs}/TB,` : "";

    if (b.mode === "card_overlay") {
      const cardW = Math.round((W * 0.8) / 2) * 2;
      const cardH = Math.round((H * 0.34) / 2) * 2;
      const bx = b.posX != null ? clamp(Math.round((Number(b.posX) / 100) * W - cardW / 2), 16, W - cardW - 16) : "(W-w)/2";
      const by = b.posY != null ? clamp(Math.round((Number(b.posY) / 100) * H - cardH / 2), 16, H - cardH - 16) : Math.round(H * 0.18);
      fl.push(
        `[${idx}:v]${timeShift}scale=${cardW - 12}:${cardH - 12}:force_original_aspect_ratio=increase,crop=${cardW - 12}:${cardH - 12},` +
        `pad=${cardW}:${cardH}:6:6:color=${hexToFfmpegColor(brandAccent)},format=rgba,` +
        `fade=t=in:st=${bs}:d=0.18:alpha=1,fade=t=out:st=${bfo}:d=0.18:alpha=1[bov_${bi}];`
      );
      fl.push(`[${curV}][bov_${bi}]overlay=${bx}:${by}:enable='between(t,${bs},${be})':eof_action=pass:format=${ovFmt}[${outV}];`);
    } else {
      fl.push(
        `[${idx}:v]${timeShift}scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},format=rgba,` +
        `fade=t=in:st=${bs}:d=0.20:alpha=1,fade=t=out:st=${bfo}:d=0.20:alpha=1[bov_${bi}];`
      );
      fl.push(`[${curV}][bov_${bi}]overlay=0:0:enable='between(t,${bs},${be})':eof_action=pass:format=${ovFmt}[${outV}];`);
    }
    curV = outV;
  });

  // 4. Text Overlays personnalisés (Headline, Name tag, Location) avec posX / posY
  (state.textOverlays || []).forEach((ov, ti) => {
    if (!ov.text) return;
    const mapped = mapSourceWindowToOutput(Number(ov.startSec ?? 0), Number(ov.endSec ?? 4), shotMap);
    if (!mapped) return;
    const png = makeTextOverlayPng(ov, W, H, brandAccent, path.join(workDir, `txt_ov_${ti}.png`));
    const idx = nextIdx++;
    const ts0 = mapped[0].toFixed(3);
    const te0 = mapped[1].toFixed(3);
    const tfo = Math.max(mapped[0], mapped[1] - 0.2).toFixed(3);
    ffInputs.push("-loop", "1", "-t", dur.toFixed(3), "-i", png);
    const outV = `vtxt_${ti}`;
    fl.push(`[${idx}:v]format=rgba,fade=t=in:st=${ts0}:d=0.18:alpha=1,fade=t=out:st=${tfo}:d=0.20:alpha=1[tov_${ti}];`);
    fl.push(`[${curV}][tov_${ti}]overlay=0:0:enable='between(t,${ts0},${te0})':eof_action=pass:format=${ovFmt}[${outV}];`);
    curV = outV;
  });

  // 5. Watermark (texte ou logo béa) + Hook Ribbon + Insert Card
  if (state.graphics?.showWatermark !== false) {
    const isBea = state.brand === "béa" || state.brandKit?.id === "bea";
    if (isBea && fs.existsSync(DEFAULT_BEA_LOGO) && !state.brandKit?.watermarkTop) {
      const lgIdx = nextIdx++;
      ffInputs.push("-loop", "1", "-t", dur.toFixed(3), "-i", DEFAULT_BEA_LOGO);
      fl.push(`[${lgIdx}:v]scale=${Math.round(W * 0.14)}:-1,format=rgba[wm];[${curV}][wm]overlay=44:54:shortest=1:format=${ovFmt}[v_wm];`);
      curV = "v_wm";
    } else {
      const wmPng = makeWatermarkPng(
        state.brandKit?.watermarkTop || (isBea ? "ASBL BÉA" : "FRENCH TALK"),
        state.brandKit?.watermarkBottom ?? (isBea ? "ICHEC × ÉCAM" : "LAVIEDHOM"),
        W,
        H,
        path.join(workDir, "wm.png"),
        state.graphics || {}
      );
      const wmIdx = nextIdx++;
      ffInputs.push("-loop", "1", "-t", dur.toFixed(3), "-i", wmPng);
      fl.push(`[${wmIdx}:v]format=rgba[wm];[${curV}][wm]overlay=0:0:shortest=1:format=${ovFmt}[v_wm];`);
      curV = "v_wm";
    }
  }

  if (state.hookRibbon?.enabled && (state.hookRibbon?.name || state.hookRibbon?.role)) {
    const mapped = mapSourceWindowToOutput(
      Number(state.hookRibbon.startSec ?? 0.15),
      Number(state.hookRibbon.endSec ?? 3.0),
      shotMap
    );
    if (mapped) {
      const ribPng = makeRibbonPng(state.hookRibbon, W, H, brandAccent, path.join(workDir, "ribbon.png"));
      const ribIdx = nextIdx++;
      const rs = mapped[0].toFixed(3);
      const re = mapped[1].toFixed(3);
      const rfo = Math.max(mapped[0], mapped[1] - 0.25).toFixed(3);
      ffInputs.push("-loop", "1", "-t", dur.toFixed(3), "-i", ribPng);
      fl.push(`[${ribIdx}:v]format=rgba,fade=t=in:st=${rs}:d=0.20:alpha=1,fade=t=out:st=${rfo}:d=0.25:alpha=1[rib];`);
      fl.push(`[${curV}][rib]overlay=0:0:enable='between(t,${rs},${re})':eof_action=pass:format=${ovFmt}[v_rib];`);
      curV = "v_rib";
    }
  }

  if (insRaw && insMapped) {
    const insPng = makeInsertCardPng(insRaw, W, H, brandAccent, path.join(workDir, "insert.png"));
    const insIdx = nextIdx++;
    const is0 = insMapped[0].toFixed(3);
    const ie0 = insMapped[1].toFixed(3);
    const ifo = Math.max(insMapped[0], insMapped[1] - 0.16).toFixed(3);
    ffInputs.push("-loop", "1", "-t", dur.toFixed(3), "-i", insPng);
    fl.push(`[${insIdx}:v]format=rgba,fade=t=in:st=${is0}:d=0.14:alpha=1,fade=t=out:st=${ifo}:d=0.16:alpha=1[ins];`);
    fl.push(`[${curV}][ins]overlay=0:0:enable='between(t,${is0},${ie0})':eof_action=pass:format=${ovFmt}[v_ins];`);
    curV = "v_ins";
  }

  // 6. Sous-titres ASS (avec dossier de polices unifié Montserrat + Poppins) + format final 10-bit HDR ou 8-bit SDR
  const assFontsDir = getUnifiedAssFontsDir();
  fl.push(`[${curV}]ass='${escFilterPath(assPath)}':fontsdir='${escFilterPath(assFontsDir)}',format=${outPixFmt}[vout];`);

  // 7. Audio (voix normalisée -14 LUFS + musique duckée optionnelle)
  const fadeOutSt = Math.max(0.3, dur - 1.8).toFixed(2);
  if (useMusic) {
    const mStart = Number(state.music.startSec || 0).toFixed(2);
    const mVol = Number(state.music.volumeDb ?? -19);
    if (srcInfo.hasAudio !== false) {
      fl.push(`[base_a]aresample=48000,aformat=channel_layouts=stereo,highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=10:release=200,loudnorm=I=-14:TP=-1.5:LRA=10,asplit=2[v_main][v_sc];`);
      fl.push(`[${musicIdx}:a]atrim=start=${mStart}:duration=${(dur + 0.5).toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,equalizer=f=1200:t=q:w=1.2:g=-5,equalizer=f=2800:t=q:w=1.5:g=-4,volume=${mVol}dB,afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutSt}:d=1.8[m_raw];`);
      fl.push(`[m_raw][v_sc]sidechaincompress=threshold=0.04:ratio=4:attack=30:release=350[m_duck];`);
      fl.push(`[v_main][m_duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`);
    } else {
      fl.push(`[base_a]anullsink;`);
      fl.push(`[${musicIdx}:a]atrim=start=${mStart}:duration=${dur.toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,volume=${mVol}dB,afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutSt}:d=1.8,alimiter=limit=0.95[aout]`);
    }
  } else if (srcInfo.hasAudio !== false) {
    fl.push(`[base_a]aresample=48000,aformat=channel_layouts=stereo,highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=10:release=200,loudnorm=I=-14:TP=-1.5:LRA=10,alimiter=limit=0.95[aout]`);
  } else {
    fl.push(`[base_a]aformat=channel_layouts=stereo[aout]`);
  }

  const filterFile = path.join(workDir, "render.filter.txt");
  fs.writeFileSync(filterFile, fl.join("\n"), "utf8");

  fs.mkdirSync(path.dirname(outVideoPath), { recursive: true });
  const tmpOut = outVideoPath + ".tmp.mp4";
  const r = spawnSync(
    ffmpeg,
    [
      "-hide_banner", "-v", "error", "-y",
      ...ffInputs,
      "-/filter_complex", filterFile,
      "-map", "[vout]",
      "-map", "[aout]",
      "-t", dur.toFixed(3),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
      "-profile:v", isHDR ? "high10" : "high",
      "-pix_fmt", outPixFmt,
      "-r", "30",
      "-colorspace", isHDR ? "bt2020nc" : "bt709",
      "-color_primaries", isHDR ? "bt2020" : "bt709",
      "-color_trc", isHDR ? srcInfo.trc : "bt709",
      "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart",
      tmpOut,
    ],
    { encoding: "utf8", maxBuffer: 50 * 1024 * 1024 }
  );
  if (r.status !== 0) {
    throw new Error(`FFmpeg rendu V2 échoué: ${(r.stderr || "").slice(-900)}`);
  }
  fs.renameSync(tmpOut, outVideoPath);
  return outVideoPath;
}

export const renderLaviedhomShortFromState = renderStudioVideoFromState;

export function renderBeaShort(beaProjectDir, shortId, stateOrMusic = null, outPreviewPath = null) {
  const sDir = path.join(beaProjectDir, "build", `s${String(shortId).padStart(2, "0")}`);
  const finalMp4 = path.join(sDir, `short_${String(shortId).padStart(2, "0")}.mp4`);
  const previewMp4 = outPreviewPath || path.join(sDir, "studio_preview.mp4");

  // Si on reçoit un ProjectState complet de Studio Montage V2, on utilise la base propre (body.mp4 + audio.wav)
  // pour restituer 100 % des modifications (ajouts/suppressions de sous-titres, posX/posY, layouts, ratios, overlays)
  if (stateOrMusic && typeof stateOrMusic === "object" && Array.isArray(stateOrMusic.subtitles)) {
    return renderStudioVideoFromState(beaProjectDir, stateOrMusic, previewMp4);
  }

  // Fallback CLI natif bea.py render (sans écraser plans.json avec do_plan)
  const py = getPythonBin();
  const r = spawnSync(
    py,
    ["bea.py", "render", beaProjectDir, "--only", String(shortId)],
    { cwd: BEA_ENGINE, encoding: "utf8" }
  );
  if (r.status !== 0) {
    throw new Error(`bea.py render échoué:\n${(r.stderr || r.stdout || "").slice(-1000)}`);
  }
  if (stateOrMusic?.enabled && stateOrMusic?.path && fs.existsSync(stateOrMusic.path) && fs.existsSync(finalMp4)) {
    const baseClean = finalMp4.replace(/\.mp4$/, ".voice_only.mp4");
    fs.copyFileSync(finalMp4, baseClean);
    mixMusicOntoRenderedVideo({
      videoIn: baseClean,
      musicPath: stateOrMusic.path,
      musicVolDb: stateOrMusic.volumeDb ?? -20,
      musicStartSec: stateOrMusic.startSec ?? 0,
      outVideo: finalMp4,
    });
  }
  return finalMp4;
}
