import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { exportShortForStudio } from "../../../core/studio-export.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = path.resolve(__dirname, "..");
const CORE_ROOT = path.resolve(ENGINE, "..", "..");
const require = createRequire(path.join(ENGINE, "package.json"));
const { Resvg } = require("@resvg/resvg-js");

const JOB = process.env.JOB_DIR || path.join(CORE_ROOT, "work-job");
const SRC = process.env.SOURCE_VIDEO || path.join(JOB, "source", "input.mp4");
const MODEL = process.env.WHISPER_MODEL || path.join(CORE_ROOT, "engines", "solo-facecam-short", "models", "ggml-large-v3-turbo-q5_0.bin");
const FONTS_DIR = fs.existsSync(path.join(ENGINE, "fonts")) ? path.join(ENGINE, "fonts") : path.join(CORE_ROOT, "assets", "fonts");
const WORK = path.join(JOB, "work");
const OUT_DIR = path.join(JOB, "output");
const QC_DIR = path.join(JOB, "qc");
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(QC_DIR, { recursive: true });

const FONT_FILES = [
  "Montserrat-Medium.ttf",
  "Montserrat-SemiBold.ttf",
  "Montserrat-Bold.ttf",
  "Montserrat-ExtraBold.ttf",
  "Montserrat-Black.ttf",
].map((f) => path.join(FONTS_DIR, f));

const BRAND_BLUE_HEX = "#004E7E";
const BRAND_BLUE_ASS = "&H007E4E00&";
const BRAND_NAVY_HEX = "#0A1520";

// Regle permanente 2026-12-01 : detection auto HDR (HLG/PQ/bt2020) -> passthrough 10-bit sans filtre couleur
function detectSourceColor(videoPath) {
  try {
    const r = spawnSync("ffprobe", [
      "-v", "error", "-select_streams", "v:0",
      "-show_entries", "stream=color_transfer,color_primaries",
      "-of", "json", videoPath,
    ], { encoding: "utf8" });
    const st = (JSON.parse(r.stdout || "{}").streams || [])[0] || {};
    const tr = String(st.color_transfer || "").toLowerCase();
    const pr = String(st.color_primaries || "").toLowerCase();
    const isHDR = tr === "arib-std-b67" || tr === "smpte2084" || pr === "bt2020";
    return { isHDR, trc: tr === "smpte2084" ? "smpte2084" : "arib-std-b67" };
  } catch {
    return { isHDR: false, trc: "bt709" };
  }
}
const SRC_COLOR = detectSourceColor(SRC);
const OV_FMT = SRC_COLOR.isHDR ? "yuv420p10" : "auto";
const OUT_PIX_FMT = SRC_COLOR.isHDR ? "yuv420p10le" : "yuv420p";

function escXml(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function escFilterPath(p) {
  return path.resolve(p).replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}
function ts(t) {
  t = Math.max(0, t);
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
  return `${h}:${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}
function rrect(x, y, w, h, r) {
  const k = Math.round(r * 0.5523);
  return `m ${x + r} ${y} l ${x + w - r} ${y} b ${x + w - r + k} ${y} ${x + w} ${y + r - k} ${x + w} ${y + r} ` +
    `l ${x + w} ${y + h - r} b ${x + w} ${y + h - r + k} ${x + w - r + k} ${y + h} ${x + w - r} ${y + h} ` +
    `l ${x + r} ${y + h} b ${x + r - k} ${y + h} ${x} ${y + h - r + k} ${x} ${y + h - r} ` +
    `l ${x} ${y + r} b ${x} ${y + r - k} ${x + r - k} ${y} ${x + r} ${y}`;
}
function measureW(text, fontSize = 74, weight = 800) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="200"><text x="0" y="130" font-family="Montserrat" font-weight="${weight}" font-size="${fontSize}">${escXml(text)}</text></svg>`;
  const r = new Resvg(svg, { font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Montserrat" } });
  const bb = r.getBBox();
  return bb ? bb.width : text.length * fontSize * 0.6;
}
function renderSvgPng(svg, outPng) {
  const r = new Resvg(svg, { fitTo: { mode: "width", value: 1080 }, font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Montserrat" } });
  fs.writeFileSync(outPng, r.render().asPng());
  return outPng;
}

function makeSlantedHookPng({ name, role }, outPng) {
  const w1 = Math.max(380, Math.round(measureW(name.toUpperCase(), 40, 900) + 86));
  const w2 = Math.max(340, Math.round(measureW(role.toUpperCase(), 24, 800) + 80));
  const y = 130;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  <polygon points="48,${y} ${48 + w1},${y} ${48 + w1 - 24},${y + 64} 48,${y + 64}" fill="#FFFFFF" fill-opacity="0.96" />
  <text x="72" y="${y + 46}" fill="${BRAND_NAVY_HEX}" font-family="Montserrat" font-weight="900" font-size="38" letter-spacing="1">${escXml(name.toUpperCase())}</text>
  <polygon points="48,${y + 64} ${48 + w2},${y + 64} ${48 + w2 - 20},${y + 112} 48,${y + 112}" fill="${BRAND_BLUE_HEX}" />
  <text x="72" y="${y + 96}" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="22" letter-spacing="1.4">${escXml(role.toUpperCase())}</text>
</svg>`;
  return renderSvgPng(svg, outPng);
}

function makeWatermarkPng(outPng) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  <text x="1028" y="138" text-anchor="end" fill="#FFFFFF" fill-opacity="0.34" font-family="Montserrat" font-weight="900" font-size="24" letter-spacing="3">FRENCH TALK</text>
  <text x="1028" y="166" text-anchor="end" fill="#FFFFFF" fill-opacity="0.28" font-family="Montserrat" font-weight="700" font-size="18" letter-spacing="4">LAVIEDHOM</text>
</svg>`;
  return renderSvgPng(svg, outPng);
}

function makeInsertCardPng({ eyebrow, line1, emphasis, line2 = "" }, outPng) {
  const emW = Math.min(940, Math.round(measureW(emphasis.toUpperCase(), 74, 900) + 64));
  const emX = Math.round((1080 - emW) / 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  <defs>
    <radialGradient id="bg" cx="50%" cy="46%" r="65%">
      <stop offset="0%" stop-color="#112233"/>
      <stop offset="100%" stop-color="${BRAND_NAVY_HEX}"/>
    </radialGradient>
  </defs>
  <rect x="0" y="0" width="1080" height="1920" fill="url(#bg)" />
  <rect x="0" y="0" width="1080" height="10" fill="${BRAND_BLUE_HEX}" />
  <rect x="0" y="1910" width="1080" height="10" fill="${BRAND_BLUE_HEX}" />
  <text x="540" y="760" text-anchor="middle" fill="#A7C1D1" font-family="Montserrat" font-weight="800" font-size="28" letter-spacing="5">${escXml(eyebrow.toUpperCase())}</text>
  <rect x="470" y="790" width="140" height="5" rx="2.5" fill="${BRAND_BLUE_HEX}" />
  <text x="540" y="895" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="66">${escXml(line1.toUpperCase())}</text>
  <rect x="${emX}" y="932" width="${emW}" height="108" rx="16" fill="${BRAND_BLUE_HEX}" />
  <text x="540" y="1012" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="74">${escXml(emphasis.toUpperCase())}</text>
  ${line2 ? `<text x="540" y="1124" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="54">${escXml(line2.toUpperCase())}</text>` : ""}
  <text x="540" y="1680" text-anchor="middle" fill="#FFFFFF" fill-opacity="0.4" font-family="Montserrat" font-weight="700" font-size="22" letter-spacing="4">@DANY_LAVIEDHOM</text>
</svg>`;
  return renderSvgPng(svg, outPng);
}

const EMPHASIS_WORDS = new Set([
  "MOTIVATION", "DISCIPLINE", "ÉLAN", "POUVOIR", "SALLE", "RÉSULTAT", "LONGUEUR",
  "RÈGLES", "MAISON", "VOITURE", "DIRECTEMENT", "ACTION", "PLANIFIÉ", "23H", "SAC",
  "CLASSES", "TRANSPORTS", "MENTAL", "FOUS", "VALISES", "RÉSILIENCE", "PRISON", "DORÉE",
  "TROP", "AISE", "BOUGER", "ÉVOLUER", "APPRENDRE", "GAP", "OBLIGÉ", "AVANCÉES", "PETIT", "PLACE", "S'ARRÊTE", "MEURT",
  "ENTOURAGE", "SORCIER", "SORCELLERIE", "CASH", "ÉNERGIE", "DIFFUSER", "PLUSIEURS", "SEUL", "SEULE",
  "MLM", "TRADING", "ARNAQUE", "EXPÉRIENCE", "CONFORT", "PUBLIC", "LÉGITIME", "CAMÉRA", "JUGÉ", "REGARD", "FREIN",
  "JAMAIS", "MENT", "COMMENTAIRE", "AVION", "PILOTE", "HÔTESSE", "CHECK-IN", "DESTINATION", "ARRÊTER",
]);

const WORD_FIXES = new Map([
  ["gab", "gap"], ["ya", "y a"], ["vedom", "Laviedhom"], ["mich", "Michee"], ["miché", "Michee"],
  ["mlm", "MLM"], ["spari", "sparring"], ["paris", "sparring"], ["sparrings", "sparring"],
  ["partenaires", "partners"], ["monstres", "Mons"], ["disouette", "disent"], ["doré", "dorée"],
  ["t'obliger", "t'es obligé"], ["coffres", "zones de confort"],
]);

function buildV2Ass(words, clipDur, assPath, insertWindow = null) {
  const fixed = words.map((w) => {
    const raw = w.t.trim();
    const punct = (raw.match(/[.,!?;:]+$/) || [""])[0];
    const key = raw.toLowerCase().replace(/[.,!?;:«»"…]+$/g, "");
    return { ...w, t: WORD_FIXES.has(key) ? WORD_FIXES.get(key) + punct : raw };
  });
  for (let i = 0; i < fixed.length; i++) {
    const w0 = fixed[i]?.t.toLowerCase().replace(/[.,!?;:]+$/, "") || "";
    const w1 = fixed[i + 1]?.t.toLowerCase().replace(/[.,!?;:]+$/, "") || "";
    const w2 = fixed[i + 2]?.t.toLowerCase().replace(/[.,!?;:]+$/, "") || "";
    const w3 = fixed[i + 3]?.t.toLowerCase().replace(/[.,!?;:]+$/, "") || "";
    if (w0 === "les" && w1 === "mains" && w2 === "avec") { fixed[i].t = "même"; fixed[i + 1].t = ""; }
    if (w0 === "sport" && w1 === "mature") { fixed[i + 1].t = "toujours"; }
    if (w0 === "c'est" && w1 === "un" && w2 === "sort") { fixed[i + 2].t = "sorcier"; }
    if (w0 === "dans" && w1 === "la" && w2 === "veille") { fixed[i + 1].t = "l'avion"; fixed[i + 2].t = ""; }
    if (w0 === "noter" && w1 === "de" && w2 === "l'air") { fixed[i].t = "hôtesse"; }
    if (w0 === "pour" && w1 === "l'affinage") { fixed[i].t = "au"; fixed[i + 1].t = "final"; }
    if (w0 === "quand" && w1 === "ça" && w2 === "reste") { fixed[i + 1].t = "on"; fixed[i + 2].t = "s'arrête"; }
    if (w0 === "vous" && w1 === "de" && w2 === "vous" && w3 === "dire") { fixed[i + 1].t = "devez"; }
  }

  const chunks = [];
  let cur = null;
  const strong = /[.,!?;:]$/;
  for (const w of fixed) {
    const txt = w.t.replace(/[.,!?;:…"«»]+/g, "").toUpperCase().trim();
    if (!txt) continue;
    if (cur && (cur.words.length >= 3 || (cur.text + " " + txt).length > 17 || w.s - cur.e > 0.5 || cur.brk)) {
      chunks.push(cur);
      cur = null;
    }
    if (!cur) cur = { words: [], text: "", s: Math.max(0, w.s), e: Math.min(clipDur, w.e) };
    cur.words.push(txt);
    cur.text = cur.words.join(" ");
    cur.e = Math.min(clipDur, w.e);
    cur.brk = strong.test(w.t);
  }
  if (cur) chunks.push(cur);
  for (let i = 0; i < chunks.length; i++) {
    const n = chunks[i + 1];
    if (n && n.s - chunks[i].e < 0.45) chunks[i].e = n.s;
    chunks[i].e = Math.min(chunks[i].e, clipDur);
  }

  const CAP_SIZE = 74;
  const CAP_Y = 1435;
  const ASS_SCALE = 0.75;
  const ass = [
    "[Script Info]", "ScriptType: v4.00+", "PlayResX: 1080", "PlayResY: 1920", "WrapStyle: 2", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Cap,Montserrat ExtraBold,${CAP_SIZE},&H00FFFFFF,&H00FFFFFF,&H0020150A,&H78000000,0,0,0,0,100,100,0,0,1,5,2,5,40,40,0,1`,
    `Style: BrandBox,Montserrat ExtraBold,20,${BRAND_BLUE_ASS},${BRAND_BLUE_ASS},${BRAND_BLUE_ASS},&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  for (const ch of chunks) {
    if (insertWindow && (ch.s + ch.e) / 2 >= insertWindow[0] && (ch.s + ch.e) / 2 <= insertWindow[1]) continue;
    const empIdx = ch.words.findIndex((w) => EMPHASIS_WORDS.has(w));
    if (empIdx !== -1) {
      const fullW = measureW(ch.text, CAP_SIZE, 800) * ASS_SCALE;
      const startX = 540 - fullW / 2;
      const prefix = ch.words.slice(0, empIdx).join(" ");
      const prefixW = prefix ? measureW(prefix + " ", CAP_SIZE, 800) * ASS_SCALE : 0;
      const wordW = measureW(ch.words[empIdx], CAP_SIZE, 800) * ASS_SCALE;
      const padX = 16;
      const padY = 8;
      const boxX = Math.round(startX + prefixW - padX);
      const boxY = Math.round(CAP_Y - CAP_SIZE * 0.42 - padY);
      const boxW = Math.round(wordW + padX * 2);
      const boxH = Math.round(CAP_SIZE * 0.84 + padY * 2);
      ass.push(
        `Dialogue: 4,${ts(ch.s)},${ts(ch.e)},BrandBox,,0,0,0,,{\\an7\\pos(${boxX},${boxY})\\p1\\bord0\\shad0\\fad(60,40)}${rrect(0, 0, boxW, boxH, 12)}{\\p0}`
      );
    }
    ass.push(
      `Dialogue: 5,${ts(ch.s)},${ts(ch.e)},Cap,,0,0,0,,{\\an5\\pos(540,${CAP_Y})\\fscx95\\fscy95\\t(0,80,\\fscx100\\fscy100)}${ch.text}`
    );
  }
  fs.writeFileSync(assPath, "\ufeff" + ass.join("\r\n") + "\r\n", "utf8");
  return chunks;
}

function buildShotFilter(inLbl, shot, outLbl) {
  const s = shot.type;
  // Cadrages securises (min 540x960 a 608x1080 en 1080p) : zero visage coupe, zero plan vide
  if (s === "dany_med") return `${inLbl}crop=608:1080:560:0,scale=1080:1920:flags=lanczos,setsar=1[${outLbl}]`;
  if (s === "dany_tight") return `${inLbl}crop=540:960:594:40,scale=1080:1920:flags=lanczos,setsar=1[${outLbl}]`;
  if (s === "dany_wide_solo") return `${inLbl}crop=608:1080:160:0,scale=1080:1920:flags=lanczos,setsar=1[${outLbl}]`;
  if (s === "michee_med") return `${inLbl}crop=608:1080:900:0,scale=1080:1920:flags=lanczos,setsar=1[${outLbl}]`;
  if (s === "michee_tight") return `${inLbl}crop=540:960:934:40,scale=1080:1920:flags=lanczos,setsar=1[${outLbl}]`;
  if (s === "michee_wide_solo") return `${inLbl}crop=608:1080:1140:0,scale=1080:1920:flags=lanczos,setsar=1[${outLbl}]`;
  if (s === "split_2up") {
    return (
      `${inLbl}split=2[${outLbl}_a][${outLbl}_b];` +
      `[${outLbl}_a]crop=900:798:60:110,scale=1080:958:flags=lanczos,setsar=1,pad=1080:962:0:0:color=0x004E7E[${outLbl}_top];` +
      `[${outLbl}_b]crop=900:798:980:60,scale=1080:958:flags=lanczos,setsar=1[${outLbl}_bot];` +
      `[${outLbl}_top][${outLbl}_bot]vstack=inputs=2,setsar=1[${outLbl}]`
    );
  }
  if (s === "split_2up_wide") {
    return (
      `${inLbl}split=2[${outLbl}_a][${outLbl}_b];` +
      `[${outLbl}_a]crop=840:745:160:180,scale=1080:958:flags=lanczos,setsar=1,pad=1080:962:0:0:color=0x004E7E[${outLbl}_top];` +
      `[${outLbl}_b]crop=840:745:1040:140,scale=1080:958:flags=lanczos,setsar=1[${outLbl}_bot];` +
      `[${outLbl}_top][${outLbl}_bot]vstack=inputs=2,setsar=1[${outLbl}]`
    );
  }
  return `${inLbl}crop=608:1080:656:0,scale=1080:1920:flags=lanczos,setsar=1[${outLbl}]`;
}

// Helper: auto-generate 3.6-4.4s smooth & safe shot plan aligned strictly to each clip's underlying podcast camera zones
// Jamais de wideOther aveugle (evite les plans sur le vide ou les visages coupes)
function makeDynamicShots(zones, speaker) {
  const shots = [];
  const med = speaker === "dany" ? "dany_med" : "michee_med";
  const tight = speaker === "dany" ? "dany_tight" : "michee_tight";
  const wideSelf = speaker === "dany" ? "dany_wide_solo" : "michee_wide_solo";

  let toggle = 0;
  for (const z of zones) {
    let cur = z.s;
    let wideStep = 0;
    while (cur < z.e - 0.35) {
      const rem = z.e - cur;
      const step = rem <= 5.2 ? rem : (toggle % 2 === 0 ? 4.2 : 3.6);
      const end = Number(Math.min(z.e, cur + step).toFixed(3));
      let type;
      if (z.cam === "solo") {
        type = toggle % 2 === 0 ? med : tight;
      } else if (z.cam === "wide_med") {
        const pattern = ["split_2up", wideSelf];
        type = pattern[wideStep % pattern.length];
        wideStep++;
      } else {
        const pattern = ["split_2up_wide", wideSelf];
        type = pattern[wideStep % pattern.length];
        wideStep++;
      }
      shots.push({ s: Number(cur.toFixed(3)), e: end, type });
      cur = end;
      toggle++;
    }
  }
  return shots;
}

// All 7 remaining clips in VALIDATED V2 Dynamique style (clip5 already validated & uploaded!)
const CLIPS = [
  {
    id: "clip1_V2_dynamique_motivation-resultat",
    sheetRow: 7,
    start: 177.5,
    end: 221.5,
    speaker: "michee",
    hookRibbon: { name: "Michee", role: "French Talk #3 • Motivation vs Discipline" },
    insertCard: { start: 35.6, end: 37.0, eyebrow: "LA VÉRITÉ", line1: "LA MOTIVATION EST", emphasis: "UN RÉSULTAT", line2: "DE LA DISCIPLINE" },
    music: path.join(ENGINE, "music", "calm_443.mp3"),
    musicStart: 4,
    musicVolDb: -19,
    zones: [
      { s: 0.0,  e: 19.8, cam: "solo" },
      { s: 19.8, e: 31.1, cam: "wide_med" },
      { s: 31.1, e: 42.7, cam: "solo" },
      { s: 42.7, e: 44.0, cam: "wide_med" },
    ],
  },
  {
    id: "clip2_V2_dynamique_regle-sac-sport",
    sheetRow: 8,
    start: 263.4,
    end: 296.2,
    speaker: "michee",
    hookRibbon: { name: "Michee", role: "French Talk #3 • Règle anti-excuses" },
    insertCard: { start: 12.2, end: 13.6, eyebrow: "PIÈGE N°1", line1: "NE RENTRE JAMAIS", emphasis: "CHEZ TOI", line2: "AVANT LE SPORT" },
    music: path.join(ENGINE, "music", "sweet_september_282.mp3"),
    musicStart: 2,
    musicVolDb: -20,
    zones: [
      { s: 0.0,  e: 7.2,  cam: "wide_med" },
      { s: 7.2,  e: 18.7, cam: "solo" },
      { s: 18.7, e: 32.8, cam: "wide_med" },
    ],
  },
  {
    id: "clip3_V2_dynamique_faire-ses-classes",
    sheetRow: 9,
    start: 365.0,
    end: 408.8,
    speaker: "dany",
    hookRibbon: { name: "Dany Laviedhom", role: "French Talk #3 • Faire ses classes" },
    insertCard: { start: 14.0, end: 15.4, eyebrow: "MENTAL", line1: "LES GALÈRES", emphasis: "FORGENT", line2: "TA RÉSILIENCE" },
    music: path.join(ENGINE, "music", "ambient_valley_sunset.mp3"),
    musicStart: 4,
    musicVolDb: -19,
    zones: [
      { s: 0.0,  e: 25.5, cam: "solo" },
      { s: 25.5, e: 36.6, cam: "wide_med" },
      { s: 36.6, e: 43.8, cam: "wide" },
    ],
  },
  {
    id: "clip4_V2_dynamique_redevenir-le-plus-petit",
    sheetRow: 10,
    start: 519.1,
    end: 561.9,
    speaker: "michee",
    hookRibbon: { name: "Michee", role: "French Talk #3 • Zone de confort" },
    insertCard: { start: 38.2, end: 39.7, eyebrow: "RÈGLE DE VIE", line1: "QUAND ON S'ARRÊTE,", emphasis: "ON MEURT" },
    music: path.join(ENGINE, "music", "deep_focus_519.mp3"),
    musicStart: 6,
    musicVolDb: -19,
    zones: [
      { s: 0.0,  e: 18.0, cam: "solo" },
      { s: 18.0, e: 30.0, cam: "wide_med" },
      { s: 30.0, e: 42.8, cam: "solo" },
    ],
  },
  {
    id: "clip6_V2_dynamique_entourage-sorcellerie",
    sheetRow: 12,
    start: 758.5,
    end: 796.2,
    speaker: "dany",
    hookRibbon: { name: "Dany Laviedhom", role: "French Talk #3 • Ton entourage" },
    insertCard: { start: 7.2, end: 8.6, eyebrow: "ENTOURAGE", line1: "ÉVOLUER À PLUSIEURS", emphasis: "CHANGE TOUT" },
    music: path.join(ENGINE, "music", "sweet_september_282.mp3"),
    musicStart: 12,
    musicVolDb: -20,
    zones: [
      { s: 0.0,  e: 15.4, cam: "solo" },
      { s: 15.4, e: 26.8, cam: "wide_med" },
      { s: 26.8, e: 37.7, cam: "wide" },
    ],
  },
  {
    id: "clip7_V2_dynamique_mlm-peur-du-regard",
    sheetRow: 13,
    start: 913.6,
    end: 948.1,
    speaker: "dany",
    hookRibbon: { name: "Dany Laviedhom", role: "French Talk #3 • Peur du regard" },
    insertCard: { start: 23.0, end: 24.4, eyebrow: "MINDSET", line1: "LA PEUR DU REGARD", emphasis: "EST UN FREIN" },
    music: path.join(ENGINE, "music", "outro_piano_reflections.mp3"),
    musicStart: 2,
    musicVolDb: -19,
    zones: [
      { s: 0.0,  e: 12.4, cam: "solo" },
      { s: 12.4, e: 24.5, cam: "wide_med" },
      { s: 24.5, e: 34.5, cam: "solo" },
    ],
  },
  {
    id: "clip8_V2_dynamique_impossible-reussir-seul",
    sheetRow: 14,
    start: 1043.5,
    end: 1075.5,
    speaker: "dany",
    hookRibbon: { name: "Dany Laviedhom", role: "French Talk #3 • Réussir seul ?" },
    insertCard: { start: 3.4, end: 4.8, eyebrow: "LA VÉRITÉ", line1: "ON NE RÉUSSIT", emphasis: "JAMAIS SEUL" },
    music: path.join(ENGINE, "music", "teaser_driving_ambition.mp3"),
    musicStart: 18,
    musicVolDb: -20,
    zones: [
      { s: 0.0,  e: 10.5, cam: "solo" },
      { s: 10.5, e: 22.7, cam: "wide_med" },
      { s: 22.7, e: 32.0, cam: "wide" },
    ],
  },
];

function runAsync(cmd, args, label) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${label}: ${err.slice(-600)}`))));
  });
}

async function prepClip(c) {
  const dur = Number((c.end - c.start).toFixed(3));
  const wav = path.join(WORK, `${c.id}.wav`);
  await runAsync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-ss", c.start.toFixed(3), "-t", dur.toFixed(3), "-i", SRC, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], `wav ${c.id}`);
  const nd = path.join(WORK, `${c.id}_words.ndjson`);
  if (fs.existsSync(nd)) fs.unlinkSync(nd);
  const af = `whisper=model='${escFilterPath(MODEL)}':language=fr:queue=20:use_gpu=false:max_len=1:format=json:destination='${escFilterPath(nd)}'`;
  await runAsync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-i", wav, "-af", af, "-f", "null", "-"], `whisper ${c.id}`);
  const words = [];
  for (const line of fs.readFileSync(nd, "utf8").split(/\r?\n/)) {
    const l = line.trim(); if (!l) continue;
    let s = null, e = null, t = "";
    try { const o = JSON.parse(l); s = +o.start; e = +o.end; t = String(o.text || "").trim(); }
    catch {
      const m = l.match(/"start":\s*(\d+)\s*,\s*"end":\s*(\d+)\s*,\s*"text":\s*"(.*)"\}\s*$/);
      if (m) { s = +m[1]; e = +m[2]; t = m[3].replace(/\\"/g, "").replace(/"/g, "").trim(); }
    }
    if (s !== null && e !== null && t) words.push({ s: +(s / 1000).toFixed(3), e: +(e / 1000).toFixed(3), t });
  }
  console.log(`PREPPED ${c.id} (${dur.toFixed(1)}s, ${words.length} words)`);
  return { ...c, dur, words };
}

async function renderClip(c) {
  const dur = c.dur;
  const shots = makeDynamicShots(c.zones, c.speaker);
  const ribbonPng = makeSlantedHookPng(c.hookRibbon, path.join(WORK, `${c.id}_ribbon.png`));
  const wmPng = makeWatermarkPng(path.join(WORK, `${c.id}_wm.png`));
  const insertPng = makeInsertCardPng(c.insertCard, path.join(WORK, `${c.id}_insert.png`));
  const assPath = path.join(WORK, `${c.id}.ass`);
  const chunks = buildV2Ass(c.words, dur, assPath, [c.insertCard.start, c.insertCard.end]);

  // Exporter automatiquement le projet editable pour le Studio Visuel local
  try {
    exportShortForStudio({
      id: c.id,
      title: c.hookRibbon?.role || c.id,
      speaker: c.hookRibbon?.name || c.speaker,
      sourceVideo: SRC,
      renderedVideo: path.join(OUT_DIR, `${c.id}.mp4`),
      startSec: c.start,
      endSec: c.end,
      hookRibbon: c.hookRibbon,
      insertCard: c.insertCard,
      shots,
      subtitles: chunks,
    });
  } catch (err) {
    console.warn(`WARN Studio export (${c.id}): ${err.message}`);
  }

  const n = shots.length;
  const fl = [];
  fl.push(`[0:v]fps=30,split=${n}${shots.map((_, i) => `[vs${i}]`).join("")};`);
  for (let i = 0; i < n; i++) {
    const sh = shots[i];
    fl.push(`[vs${i}]trim=start=${sh.s.toFixed(3)}:end=${Math.min(dur, sh.e).toFixed(3)},setpts=PTS-STARTPTS[vt${i}];`);
    fl.push(buildShotFilter(`[vt${i}]`, sh, `vf${i}`) + ";");
  }
  fl.push(`${shots.map((_, i) => `[vf${i}]`).join("")}concat=n=${n}:v=1:a=0[base_v];`);

  const insS = c.insertCard.start.toFixed(3);
  const insE = c.insertCard.end.toFixed(3);
  const insFO = (c.insertCard.end - 0.14).toFixed(3);
  const useMusic = Boolean(c.music && c.musicEnabled === true && fs.existsSync(c.music));
  const fadeOutSt = Math.max(0.5, dur - 1.8).toFixed(2);
  const sfxDelayMs = Math.max(0, Math.round(c.insertCard.start * 1000));
  const wmIdx = useMusic ? 2 : 1;
  const ribIdx = useMusic ? 3 : 2;
  const insIdx = useMusic ? 4 : 3;
  fl.push(`[${wmIdx}:v]format=rgba[wm];`);
  fl.push(`[${ribIdx}:v]format=rgba,fade=t=in:st=0.15:d=0.22:alpha=1,fade=t=out:st=2.45:d=0.25:alpha=1[rib];`);
  fl.push(`[${insIdx}:v]format=rgba,fade=t=in:st=${insS}:d=0.12:alpha=1,fade=t=out:st=${insFO}:d=0.14:alpha=1[ins];`);
  fl.push(`[base_v][wm]overlay=0:0:shortest=1:format=${OV_FMT}[v1];`);
  fl.push(`[v1][rib]overlay=0:0:enable='between(t,0.15,2.75)':eof_action=pass:format=${OV_FMT}[v2];`);
  fl.push(`[v2][ins]overlay=0:0:enable='between(t,${insS},${insE})':eof_action=pass:format=${OV_FMT}[v3];`);
  fl.push(`[v3]ass='${escFilterPath(assPath)}':fontsdir='${escFilterPath(FONTS_DIR)}',format=${OUT_PIX_FMT}[vout];`);

  if (useMusic) {
    fl.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-14:TP=-1.5:LRA=10,asplit=2[v_main][v_sc];`);
    fl.push(`[1:a]atrim=start=${c.musicStart}:duration=${(dur + 0.5).toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,equalizer=f=1200:t=q:w=1.2:g=-5,equalizer=f=2800:t=q:w=1.5:g=-4,volume=${c.musicVolDb}dB,afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutSt}:d=1.8[m_raw];`);
    fl.push(`[m_raw][v_sc]sidechaincompress=threshold=0.04:ratio=4:attack=30:release=350[m_duck];`);
    fl.push(`anoisesrc=d=0.28:c=pink:r=48000:a=0.14,aformat=channel_layouts=stereo,lowpass=f=650,highpass=f=90,afade=t=in:st=0:d=0.08,afade=t=out:st=0.12:d=0.16,volume=-10dB,adelay=${sfxDelayMs}|${sfxDelayMs},apad=whole_dur=${dur.toFixed(2)}[sfx];`);
    fl.push(`[v_main][m_duck][sfx]amix=inputs=3:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`);
  } else {
    fl.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-14:TP=-1.5:LRA=10[v_main];`);
    fl.push(`anoisesrc=d=0.28:c=pink:r=48000:a=0.14,aformat=channel_layouts=stereo,lowpass=f=650,highpass=f=90,afade=t=in:st=0:d=0.08,afade=t=out:st=0.12:d=0.16,volume=-10dB,adelay=${sfxDelayMs}|${sfxDelayMs},apad=whole_dur=${dur.toFixed(2)}[sfx];`);
    fl.push(`[v_main][sfx]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`);
  }

  const filterPath = path.join(WORK, `${c.id}.filter.txt`);
  fs.writeFileSync(filterPath, fl.join("\n"), "utf8");

  const outFile = path.join(OUT_DIR, `${c.id}.mp4`);
  console.log(`>>> RENDER START ${c.id} (${dur.toFixed(1)}s, ${n} shots, ${useMusic ? "avec musique" : "voix pure"})`);
  const ffInputs = [
    "-ss", c.start.toFixed(3), "-t", dur.toFixed(3), "-i", SRC,
  ];
  if (useMusic) ffInputs.push("-stream_loop", "-1", "-i", c.music);
  ffInputs.push(
    "-loop", "1", "-t", dur.toFixed(3), "-i", wmPng,
    "-loop", "1", "-t", dur.toFixed(3), "-i", ribbonPng,
    "-loop", "1", "-t", dur.toFixed(3), "-i", insertPng,
  );
  await runAsync("ffmpeg", [
    "-hide_banner", "-v", "error", "-y",
    ...ffInputs,
    "-/filter_complex", filterPath,
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
    "-profile:v", SRC_COLOR.isHDR ? "high10" : "high", "-pix_fmt", OUT_PIX_FMT, "-r", "30",
    "-colorspace", SRC_COLOR.isHDR ? "bt2020nc" : "bt709",
    "-color_primaries", SRC_COLOR.isHDR ? "bt2020" : "bt709",
    "-color_trc", SRC_COLOR.isHDR ? SRC_COLOR.trc : "bt709",
    "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
    outFile,
  ], `render ${c.id}`);

  const lr = spawnSync("ffmpeg", ["-hide_banner", "-i", outFile, "-vn", "-af", "ebur128", "-f", "null", "-"], { encoding: "utf8" });
  const im = [...(lr.stderr || "").matchAll(/I:\s*(-?[\d.]+)\s*LUFS/g)];
  const lufs = im.length ? Number(im[im.length - 1][1]) : null;
  const f1 = path.join(QC_DIR, `${c.id}_hook.jpg`);
  const f2 = path.join(QC_DIR, `${c.id}_split.jpg`);
  spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-ss", "1.4", "-i", outFile, "-frames:v", "1", "-vf", "scale=320:568", "-q:v", "2", f1]);
  spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-ss", Math.min(dur - 4, 21.5).toFixed(2), "-i", outFile, "-frames:v", "1", "-vf", "scale=320:568", "-q:v", "2", f2]);
  console.log(`>>> RENDER DONE  ${c.id} | ${dur.toFixed(1)}s | ${lufs} LUFS`);
  return { id: c.id, sheetRow: c.sheetRow, dur: Math.round(dur), lufs, outFile, f1, f2 };
}

async function main() {
  // Phase 1: 4-way parallel Whisper word transcription
  let pIdx = 0;
  const prepped = new Array(CLIPS.length);
  async function pWorker() {
    while (pIdx < CLIPS.length) {
      const i = pIdx++;
      prepped[i] = await prepClip(CLIPS[i]);
    }
  }
  await Promise.all([pWorker(), pWorker(), pWorker(), pWorker()]);

  // Phase 2: 3-way parallel render
  let rIdx = 0;
  const rendered = new Array(prepped.length);
  async function rWorker() {
    while (rIdx < prepped.length) {
      const i = rIdx++;
      rendered[i] = await renderClip(prepped[i]);
    }
  }
  await Promise.all([rWorker(), rWorker(), rWorker()]);

  // Build 2-row x 7-col QC contact sheet (Row 1 = hook @ 1.4s, Row 2 = split/mid @ 21.5s)
  const topIn = rendered.flatMap((r) => ["-i", r.f1]);
  const botIn = rendered.flatMap((r) => ["-i", r.f2]);
  const n = rendered.length;
  const sheetPath = path.join(QC_DIR, "qc_all7_v2_dynamique.jpg");
  spawnSync("ffmpeg", [
    "-hide_banner", "-v", "error", "-y",
    ...topIn, ...botIn,
    "-filter_complex",
    `${rendered.map((_, i) => `[${i}:v]`).join("")}hstack=inputs=${n}[r1];` +
    `${rendered.map((_, i) => `[${i + n}:v]`).join("")}hstack=inputs=${n}[r2];` +
    `[r1][r2]vstack=inputs=2[v]`,
    "-map", "[v]", "-q:v", "2", sheetPath,
  ]);
  fs.writeFileSync(path.join(OUT_DIR, "manifest_v2_7.json"), JSON.stringify(rendered, null, 2), "utf8");
  console.log("ALL 7 V2 DYNAMIQUE SHORTS DONE ->", sheetPath);
}

main().catch((e) => { console.error(e); process.exit(1); });
