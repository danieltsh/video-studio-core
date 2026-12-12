#!/usr/bin/env node
/**
 * render-overlays.mjs
 * Genere les habillages PNG 1920x1080 (transparents) pour un podcast Laviedhom :
 *  - Carte titre d'episode (apres le Cold Open)
 *  - Lower-thirds intervenants (bas-gauche ou bas-droite)
 *  - Bandeaux chapitres (haut-gauche discret, hors zone visage)
 *  - Cartes citations / idees cles (bas-centre editorial)
 *  - Bandeau outro (bas, compatible ecrans de fin YouTube)
 */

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

const W = 1920;
const H = 1080;

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function renderSvgToPng(svg, outPath) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: W },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: "Montserrat",
    },
  });
  const png = resvg.render().asPng();
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, png);
  return outPath;
}

function measureText(text, fontSize, fontWeight = 700) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="200">
    <text x="0" y="120" font-family="Montserrat" font-weight="${fontWeight}" font-size="${fontSize}">${esc(text)}</text>
  </svg>`;
  const resvg = new Resvg(svg, {
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Montserrat" },
  });
  const bb = resvg.getBBox();
  return bb ? bb.width : text.length * fontSize * 0.6;
}

function wrapLines(text, fontSize, fontWeight, maxWidth, maxLines = 2) {
  const words = String(text).trim().split(/\s+/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    if (measureText(cand, fontSize, fontWeight) <= maxWidth) {
      cur = cand;
    } else {
      if (cur) lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.slice(0, maxLines);
}

export function renderIntroCard({ series, episode, title, subtitle, logoPath }, outPath) {
  let logoTag = "";
  if (logoPath && fs.existsSync(logoPath)) {
    const b64 = fs.readFileSync(logoPath).toString("base64");
    logoTag = `<circle cx="960" cy="255" r="78" fill="#F2F6FA" fill-opacity="0.95" stroke="#6B93AD" stroke-width="3" />
  <image href="data:image/png;base64,${b64}" x="898" y="193" width="124" height="124" />`;
  }
  const titleLines = wrapLines(title.toUpperCase(), 72, 900, 1520, 2);
  const baseY = logoTag ? 505 : 445;
  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="960" y="${baseY + idx * 86}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="72" letter-spacing="2">${esc(line)}</text>`
    )
    .join("\n  ");

  const subY = baseY + titleLines.length * 86 + 34;
  const seriesLabel = `${series}${episode ? `  •  ${episode}` : ""}`.toUpperCase();
  const pillW = Math.min(1120, Math.max(540, Math.round(measureText(seriesLabel, 25, 800) * 1.16 + 110)));
  const pillX = Math.round((W - pillW) / 2);
  const pillY = logoTag ? 368 : 320;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <radialGradient id="bg" cx="50%" cy="45%" r="65%">
      <stop offset="0%" stop-color="#142230" stop-opacity="0.96"/>
      <stop offset="100%" stop-color="#070C12" stop-opacity="0.99"/>
    </radialGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#5B86A6"/>
      <stop offset="50%" stop-color="#8AB4D0"/>
      <stop offset="100%" stop-color="#5B86A6"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="${H}" fill="url(#bg)" />
  <rect x="0" y="0" width="${W}" height="6" fill="url(#accent)" />
  <rect x="0" y="${H - 6}" width="${W}" height="6" fill="url(#accent)" />
  ${logoTag}
  <rect x="${pillX}" y="${pillY}" width="${pillW}" height="52" rx="26" fill="#6B93AD" fill-opacity="0.22" stroke="#6B93AD" stroke-width="2" />
  <text x="960" y="${pillY + 35}" text-anchor="middle" fill="#A9CCE3" font-family="Montserrat" font-weight="800" font-size="25" letter-spacing="3">${esc(seriesLabel)}</text>
  ${titleSvg}
  <rect x="840" y="${subY - 38}" width="240" height="4" rx="2" fill="#6B93AD" />
  <text x="960" y="${subY + 14}" text-anchor="middle" fill="#D6E2EC" font-family="Montserrat" font-weight="600" font-size="32">${esc(subtitle)}</text>
  <text x="960" y="960" text-anchor="middle" fill="#7D98AD" font-family="Montserrat" font-weight="600" font-size="22" letter-spacing="4">@LAVIEDHOM</text>
</svg>`;
  return renderSvgToPng(svg, outPath);
}

export function renderLowerThird({ name, role, side = "left" }, outPath) {
  const nameText = String(name).toUpperCase();
  const roleText = String(role || "");
  const wName = measureText(nameText, 30, 800);
  const wRole = measureText(roleText, 21, 600);
  const boxW = Math.min(760, Math.max(340, Math.round(Math.max(wName, wRole) + 74)));
  const boxH = 98;
  const x = side === "right" ? W - 76 - boxW : 76;
  const y = H - 156;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="12" fill="#0B131C" fill-opacity="0.86" stroke="#6B93AD" stroke-opacity="0.55" stroke-width="2" />
  <rect x="${x}" y="${y + 14}" width="8" height="${boxH - 28}" rx="4" fill="#77A3C0" />
  <text x="${x + 30}" y="${y + 44}" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="30" letter-spacing="1">${esc(nameText)}</text>
  <text x="${x + 30}" y="${y + 77}" fill="#A7C5DA" font-family="Montserrat" font-weight="600" font-size="21">${esc(roleText)}</text>
</svg>`;
  return renderSvgToPng(svg, outPath);
}

export function renderChapterBanner({ index, title }, outPath) {
  const num = String(index).padStart(2, "0");
  const cleanTitle = String(title).toUpperCase();
  const textW = measureText(cleanTitle, 23, 800);
  const boxW = Math.min(920, Math.round(textW + 114));
  const boxH = 58;
  const x = 60;
  const y = 52;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="12" fill="#0B131C" fill-opacity="0.84" stroke="#6B93AD" stroke-opacity="0.55" stroke-width="1.5" />
  <rect x="${x + 8}" y="${y + 8}" width="54" height="${boxH - 16}" rx="8" fill="#6B93AD" />
  <text x="${x + 35}" y="${y + 38}" text-anchor="middle" fill="#0B131C" font-family="Montserrat" font-weight="900" font-size="22">${esc(num)}</text>
  <text x="${x + 78}" y="${y + 37}" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="23" letter-spacing="0.8">${esc(cleanTitle)}</text>
</svg>`;
  return renderSvgToPng(svg, outPath);
}

export function renderQuoteBanner({ quote, label = "" }, outPath) {
  const lines = wrapLines(`« ${quote} »`, 34, 800, 1260, 2);
  const maxW = Math.max(...lines.map((l) => measureText(l, 34, 800)));
  const boxW = Math.min(1400, Math.max(540, Math.round(maxW + 96)));
  const boxH = lines.length === 1 ? 94 : 140;
  const x = Math.round((W - boxW) / 2);
  const y = H - boxH - 58;

  const textSvg = lines
    .map(
      (line, idx) =>
        `<text x="960" y="${y + 56 + idx * 46}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="34">${esc(line)}</text>`
    )
    .join("\n  ");

  const labelSvg = label
    ? `<rect x="${Math.round((W - 260) / 2)}" y="${y - 18}" width="260" height="32" rx="16" fill="#6B93AD" />
       <text x="960" y="${y + 4}" text-anchor="middle" fill="#0B131C" font-family="Montserrat" font-weight="900" font-size="16" letter-spacing="2">${esc(label.toUpperCase())}</text>`
    : "";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="16" fill="#0A111A" fill-opacity="0.88" stroke="#6B93AD" stroke-opacity="0.7" stroke-width="2" />
  ${labelSvg}
  ${textSvg}
</svg>`;
  return renderSvgToPng(svg, outPath);
}

export function renderOutroBanner({ text = "ABONNE-TOI POUR LE PROCHAIN FRENCH TALK  •  @LAVIEDHOM" }, outPath) {
  const w = Math.min(1320, Math.round(measureText(text, 24, 800) + 90));
  const x = Math.round((W - w) / 2);
  const y = H - 104;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="${x}" y="${y}" width="${w}" height="58" rx="29" fill="#0B131C" fill-opacity="0.9" stroke="#6B93AD" stroke-width="2" />
  <text x="960" y="${y + 37}" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="24" letter-spacing="1.5">${esc(text)}</text>
</svg>`;
  return renderSvgToPng(svg, outPath);
}

// CLI mode: takes a JSON spec with { outDir, intro, lowerThirds, chapters, quotes, outro }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const specPath = process.argv[2];
  if (!specPath) {
    console.error("Usage: node render-overlays.mjs <overlays-spec.json>");
    process.exit(1);
  }
  const spec = JSON.parse(fs.readFileSync(specPath, "utf8").replace(/^\uFEFF/, ""));
  const outDir = path.resolve(spec.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const generated = {};
  if (spec.intro) {
    generated.intro = renderIntroCard(spec.intro, path.join(outDir, "intro_card.png"));
  }
  if (Array.isArray(spec.lowerThirds)) {
    generated.lowerThirds = spec.lowerThirds.map((lt, i) =>
      renderLowerThird(lt, path.join(outDir, `lower_third_${lt.id || i + 1}.png`))
    );
  }
  if (Array.isArray(spec.chapters)) {
    generated.chapters = spec.chapters.map((ch, i) =>
      renderChapterBanner({ index: i + 1, title: ch.title }, path.join(outDir, `chapter_${String(i + 1).padStart(2, "0")}.png`))
    );
  }
  if (Array.isArray(spec.quotes)) {
    generated.quotes = spec.quotes.map((q, i) =>
      renderQuoteBanner(q, path.join(outDir, `quote_${String(i + 1).padStart(2, "0")}.png`))
    );
  }
  if (spec.outro) {
    generated.outro = renderOutroBanner(spec.outro, path.join(outDir, "outro_banner.png"));
  }
  console.log(JSON.stringify(generated, null, 2));
}
