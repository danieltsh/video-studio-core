#!/usr/bin/env node
/**
 * engines/multicam-podcast-and-reels/scripts/render-talkshow-tv.mjs
 * Moteur generique de montage Talk-Show TV / Podcast 16:9 (Video Studio Core) :
 *  - Cold Open dynamique en ouverture
 *  - Carton Titre sur plan large floute (Gaussian blur) + typo epuree (light + extrabold)
 *  - Multi-camera virtuelle 3 angles (wide / wide_med / left_mcu / right_mcu) sur source 4K ou 1080p
 *  - Habillage TV permanent minimaliste (titre haut-gauche + watermark translucide bas-gauche)
 *  - Lower-Third couleur de marque en debut d'interview
 *  - Colorimetrie 100 % naturelle (passthrough HDR HLG 10-bit ou SDR bt709, zero LUT/tonemap/eq)
 *  - Audio voix pure broadcast -14 LUFS (zero musique de fond par defaut)
 *  - Outro TV floutee avec reseaux sociaux
 *  - Export automatique des 4 livrables (.mp4, cover 16:9, description_youtube.txt, subtitles.srt)
 *  - Archivage automatique du projet editable dans studio/custom_projects/<slug>/ (http://localhost:3456)
 *
 * Usage :
 *   node engines/multicam-podcast-and-reels/scripts/render-talkshow-tv.mjs <plan.json>
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { probeColorSpace, getNaturalVideoEncodeArgs } from "../../../core/color-audio-standards.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const require = createRequire(import.meta.url);

function loadResvg() {
  const candidates = [
    path.join(REPO_ROOT, "studio", "node_modules", "@resvg", "resvg-js"),
    path.join(REPO_ROOT, "engines", "multicam-podcast-and-reels", "node_modules", "@resvg", "resvg-js"),
    "@resvg/resvg-js",
  ];
  for (const c of candidates) {
    try {
      return require(c).Resvg;
    } catch {}
  }
  throw new Error("Module @resvg/resvg-js introuvable. Lancez `npm install` dans studio/.");
}

const Resvg = loadResvg();
const FONTS_DIRS = [
  path.join(REPO_ROOT, "assets", "fonts"),
  path.join(REPO_ROOT, "engines", "solo-facecam-short", "fonts"),
].filter((d) => fs.existsSync(d));

function escXml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function slugify(str = "talkshow") {
  return String(str)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "talkshow";
}

function runFFmpeg(args, label) {
  console.log(`>>> [FFmpeg] ${label}`);
  const r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args], {
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(`FFmpeg failed (${label}): ${r.stderr}`);
  }
}

function renderSvgToPng(svg, outPath) {
  const resvg = new Resvg(svg, {
    font: { fontDirs: FONTS_DIRS, loadSystemFonts: true, defaultFontFamily: "Montserrat" },
    fitTo: { mode: "original" },
  });
  fs.writeFileSync(outPath, resvg.render().asPng());
}

function fmtSrt(sec) {
  const t = Math.max(0, sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const ms = Math.round((t - Math.floor(t)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(Math.min(999, ms)).padStart(3, "0")}`;
}

function fmtChap(sec) {
  const t = Math.max(0, Math.round(sec));
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function main() {
  const planPath = process.argv[2];
  if (!planPath || !fs.existsSync(planPath)) {
    console.error("Usage: node render-talkshow-tv.mjs <plan.json>");
    process.exit(1);
  }

  const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
  const source = path.resolve(path.dirname(planPath), plan.source);
  if (!fs.existsSync(source)) {
    throw new Error(`Video source introuvable : ${source}`);
  }

  const slug = slugify(plan.slug || plan.title || "episode");
  const outDir = path.resolve(path.dirname(planPath), plan.outDir || `./output_${slug}`);
  const workDir = path.join(outDir, "_work");
  const segsDir = path.join(workDir, "segs");
  const ovlDir = path.join(workDir, "overlays");
  for (const d of [outDir, workDir, segsDir, ovlDir]) fs.mkdirSync(d, { recursive: true });

  const brandName = plan.brand?.name || "STUDIO";
  const accent = plan.brand?.primaryColor || "#004E7E";
  const seriesTag = plan.brand?.seriesTag || "TALK SHOW";
  const titleLight = plan.titleLight || "";
  const titleBold = plan.titleBold || plan.title || "EPISODE";
  const fullTitle = `${titleLight} ${titleBold}`.trim().toUpperCase();
  const guestName = plan.guest?.name || "INVITE";
  const guestRole = plan.guest?.subtitle || "";
  const handlesLine = (plan.outroHandles || []).join("   •   ");

  // 1. Overlays vectoriels TV (style Talk-Show epure)
  const titleCardPng = path.join(ovlDir, "title_card.png");
  renderSvgToPng(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
      <rect width="1920" height="1080" fill="#060B12" fill-opacity="0.48"/>
      <text x="960" y="395" text-anchor="middle" fill="#D5E8F7" font-family="Montserrat" font-weight="700" font-size="28" letter-spacing="8">${escXml(seriesTag)}</text>
      <text x="960" y="515" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-size="90" letter-spacing="3">
        <tspan font-weight="400">${escXml(titleLight ? titleLight + " " : "")}</tspan><tspan font-weight="900">${escXml(titleBold)}</tspan>
      </text>
      <rect x="880" y="558" width="160" height="6" rx="3" fill="${escXml(accent)}"/>
      <text x="960" y="622" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="700" font-size="34" letter-spacing="5">${escXml(`AVEC ${guestName}${guestRole ? "  •  " + guestRole : ""}`.toUpperCase())}</text>
      <text x="960" y="668" text-anchor="middle" fill="#B5D4EC" font-family="Montserrat" font-weight="600" font-size="24" letter-spacing="3">${escXml(plan.location || "")}</text>
    </svg>`,
    titleCardPng
  );

  const tvBugPng = path.join(ovlDir, "tv_bug.png");
  renderSvgToPng(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
      <defs>
        <filter id="sh" x="-10%" y="-10%" width="130%" height="130%">
          <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#000000" flood-opacity="0.65"/>
        </filter>
      </defs>
      <text x="64" y="72" fill="#FFFFFF" fill-opacity="0.86" font-family="Montserrat" font-weight="700" font-size="22" letter-spacing="3.5" filter="url(#sh)">${escXml(fullTitle)}</text>
      <text x="64" y="1028" fill="#FFFFFF" fill-opacity="0.58" font-family="Montserrat" font-weight="900" font-size="24" letter-spacing="5" filter="url(#sh)">${escXml(brandName.toUpperCase())}</text>
    </svg>`,
    tvBugPng
  );

  const lowerThirdPng = path.join(ovlDir, "lower_third.png");
  renderSvgToPng(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
      <rect x="64" y="868" width="560" height="114" rx="12" fill="#0A121C" fill-opacity="0.84"/>
      <rect x="64" y="868" width="10" height="114" rx="5" fill="${escXml(accent)}"/>
      <text x="98" y="918" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="40" letter-spacing="2">${escXml(guestName.toUpperCase())}</text>
      <text x="98" y="958" fill="#B8D9F2" font-family="Montserrat" font-weight="600" font-size="24" letter-spacing="0.5">${escXml(plan.guest?.lowerThirdSub || guestRole)}</text>
    </svg>`,
    lowerThirdPng
  );

  const outroCardPng = path.join(ovlDir, "outro_card.png");
  const half = Math.ceil(brandName.length / 2);
  renderSvgToPng(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
      <rect width="1920" height="1080" fill="#060B12" fill-opacity="0.56"/>
      <text x="960" y="455" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-size="82" letter-spacing="10">
        <tspan font-weight="300">${escXml(brandName.slice(0, half).toUpperCase())}</tspan><tspan font-weight="900">${escXml(brandName.slice(half).toUpperCase())}</tspan>
      </text>
      <rect x="890" y="492" width="140" height="5" rx="2.5" fill="${escXml(accent)}"/>
      <text x="960" y="555" text-anchor="middle" fill="#D5E8F7" font-family="Montserrat" font-weight="700" font-size="26" letter-spacing="5">${escXml(seriesTag)}</text>
      <text x="960" y="618" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="600" font-size="26" letter-spacing="2">${escXml(handlesLine)}</text>
    </svg>`,
    outroCardPng
  );

  // 2. Colorimetrie 100 % naturelle (HDR HLG 10-bit ou SDR bt709) + NVENC auto si GPU present
  const { isHlgHdr } = probeColorSpace(source);
  const vEncode = [
    ...getNaturalVideoEncodeArgs(isHlgHdr, { crf: 18, preset: "faster", useNvenc: true }).filter((x) => x !== "-movflags" && x !== "+faststart"),
    "-r", String(plan.fps || 24),
  ];

  const defaultCams = {
    wide: "scale=1920:1080:flags=lanczos,setsar=1",
    wide_med: "crop=iw*0.9:ih*0.9:iw*0.05:ih*0.05,scale=1920:1080:flags=lanczos,setsar=1",
    left_mcu: "crop=iw*0.6:ih*0.6:iw*0.05:ih*0.18,scale=1920:1080:flags=lanczos,setsar=1",
    right_mcu: "crop=iw*0.6:ih*0.6:iw*0.35:ih*0.18,scale=1920:1080:flags=lanczos,setsar=1",
  };
  const cams = { ...defaultCams, ...(plan.cams || {}) };
  const blocks = plan.blocks || [];
  if (!blocks.length) throw new Error("plan.blocks est vide.");

  const concatLines = [];
  const timelineMap = [];
  let cursor = 0;

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const segOut = path.join(segsDir, `seg_${String(i).padStart(3, "0")}.mp4`);

    if (b.type === "title_card" || b.type === "outro_card") {
      const png = b.type === "title_card" ? titleCardPng : outroCardPng;
      const dur = Number(b.duration || 4.5);
      const fc = `[0:v]scale=1920:1080:flags=lanczos,gblur=sigma=28,setsar=1[bg];[1:v]format=rgba[ovl];[bg][ovl]overlay=0:0,fade=t=in:st=0:d=0.45,fade=t=out:st=${(dur - 0.55).toFixed(2)}:d=0.55[vout]`;
      runFFmpeg(
        [
          "-ss", Number(b.bgTime || 10).toFixed(2), "-i", source,
          "-loop", "1", "-i", png,
          "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
          "-t", dur.toFixed(2),
          "-filter_complex", fc, "-map", "[vout]", "-map", "2:a:0",
          ...vEncode, "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
          segOut,
        ],
        `${i + 1}/${blocks.length} ${b.label || b.type}`
      );
      timelineMap.push({ ...b, outStart: cursor, outEnd: cursor + dur });
      cursor += dur;
      concatLines.push(`file '${segOut.replace(/\\/g, "/")}'`);
      continue;
    }

    const dur = Number(b.end) - Number(b.start);
    const preSeek = Math.max(0, Number(b.start) - 2.0);
    const postSeek = Number(b.start) - preSeek;
    const baseVf = cams[b.cam] || cams.wide;
    const isCold = b.type === "cold_open";
    const isLastClip = i === blocks.length - 1 || (i === blocks.length - 2 && blocks[blocks.length - 1].type === "outro_card");
    const fadeOutA = isCold ? 0.25 : (isLastClip ? 0.12 : 0.018);
    const af = `highpass=f=75,acompressor=threshold=-20dB:ratio=3:attack=5:release=60,alimiter=limit=0.95,afade=t=in:st=${postSeek.toFixed(3)}:d=${isCold ? "0.05" : "0.015"},afade=t=out:st=${Math.max(postSeek, postSeek + dur - fadeOutA).toFixed(3)}:d=${fadeOutA.toFixed(3)}`;

    const inputs = ["-ss", preSeek.toFixed(3), "-i", source];
    let fc = "";
    if (isCold) {
      fc = `[0:v]${baseVf},fade=t=in:st=0:d=0.25,fade=t=out:st=${(dur - 0.35).toFixed(2)}:d=0.35[vout]`;
    } else if (b.lowerThird) {
      inputs.push("-loop", "1", "-i", tvBugPng, "-loop", "1", "-i", lowerThirdPng);
      const ltEnd = Math.min(dur - 0.3, 5.5);
      fc = `[0:v]${baseVf}[bg];[bg][1:v]overlay=0:0[bg2];[bg2][2:v]overlay=0:0:enable='between(t,0.4,${ltEnd.toFixed(2)})',fade=t=in:st=0:d=0.25[vout]`;
    } else {
      inputs.push("-loop", "1", "-i", tvBugPng);
      const tailFade = isLastClip ? `,fade=t=out:st=${(dur - 0.35).toFixed(2)}:d=0.35` : "";
      fc = `[0:v]${baseVf}[bg];[bg][1:v]overlay=0:0${tailFade}[vout]`;
    }

    runFFmpeg(
      [
        ...inputs, "-ss", postSeek.toFixed(3), "-t", dur.toFixed(3),
        "-filter_complex", fc, "-map", "[vout]", "-map", "0:a:0",
        "-af", af, ...vEncode,
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
        segOut,
      ],
      `${i + 1}/${blocks.length} [${b.cam || "wide"}] ${b.label || ""}`
    );
    timelineMap.push({ ...b, outStart: cursor, outEnd: cursor + dur });
    cursor += dur;
    concatLines.push(`file '${segOut.replace(/\\/g, "/")}'`);
  }

  // 3. Concatenation + loudnorm -14 LUFS sans reencodage video
  const concatTxt = path.join(workDir, "concat.txt");
  fs.writeFileSync(concatTxt, concatLines.join("\n") + "\n", "utf8");
  const mergedMp4 = path.join(workDir, "merged.mp4");
  runFFmpeg(["-f", "concat", "-safe", "0", "-i", concatTxt, "-c", "copy", mergedMp4], "Concatenation");

  const finalMp4 = path.join(outDir, `${plan.outputBaseName || slug}.mp4`);
  runFFmpeg(
    ["-i", mergedMp4, "-c:v", "copy", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", finalMp4],
    "Mastering audio -14 LUFS"
  );

  // 4. Cover YouTube 16:9 naturelle
  const coverBase = path.join(workDir, "cover_base.png");
  runFFmpeg(
    ["-ss", String(plan.coverFrameSec || 60), "-i", source, "-frames:v", "1", "-vf", "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720", coverBase],
    "Extraction frame Cover 16:9"
  );
  const coverOvl = path.join(ovlDir, "cover_ovl.png");
  renderSvgToPng(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
      <defs>
        <linearGradient id="bg" x1="0" y1="0.52" x2="0" y2="1">
          <stop offset="0%" stop-color="#050A12" stop-opacity="0"/>
          <stop offset="100%" stop-color="#050A12" stop-opacity="0.88"/>
        </linearGradient>
      </defs>
      <rect width="1280" height="720" fill="url(#bg)"/>
      <rect x="48" y="42" width="335" height="44" rx="8" fill="${escXml(accent)}" fill-opacity="0.95"/>
      <text x="215" y="71" text-anchor="middle" fill="#FFFFFF" font-family="Montserrat" font-weight="800" font-size="19" letter-spacing="2.5">${escXml(seriesTag.slice(0, 26))}</text>
      <text x="52" y="618" fill="#FFFFFF" font-family="Montserrat" font-weight="900" font-size="66">${escXml(fullTitle)}</text>
      <text x="54" y="668" fill="#B5DBFA" font-family="Montserrat" font-weight="700" font-size="28" letter-spacing="2">${escXml(`${guestName}${guestRole ? " — " + guestRole : ""}`.toUpperCase())}</text>
    </svg>`,
    coverOvl
  );
  const finalCover = path.join(outDir, `cover_${slug}.jpg`);
  runFFmpeg(["-i", coverBase, "-i", coverOvl, "-filter_complex", "[0:v][1:v]overlay=0:0[v]", "-map", "[v]", "-q:v", "2", finalCover], "Cover 16:9");

  // 5. Sous-titres .srt recales + archivage projet Studio Visuel local (localhost:3456)
  const studioSubtitles = [];
  if (plan.transcriptJson && fs.existsSync(path.resolve(path.dirname(planPath), plan.transcriptJson))) {
    const rawSegs = JSON.parse(fs.readFileSync(path.resolve(path.dirname(planPath), plan.transcriptJson), "utf8")).segments || [];
    const srtEntries = [];
    for (const b of timelineMap) {
      if (b.type !== "cold_open" && b.type !== "clip") continue;
      const dur = Number(b.end) - Number(b.start);
      for (const s of rawSegs) {
        const mid = (s.start + s.end) / 2;
        if (mid >= b.start && mid <= b.end) {
          const ns = b.outStart + Math.max(0, s.start - b.start);
          const ne = b.outStart + Math.min(dur, s.end - b.start);
          if (ne > ns + 0.08 && s.text?.trim()) {
            srtEntries.push({ start: ns, end: ne, text: s.text.trim() });
            studioSubtitles.push({ start: Number(ns.toFixed(2)), end: Number(ne.toFixed(2)), text: s.text.trim() });
          }
        }
      }
    }
    fs.writeFileSync(
      path.join(outDir, "subtitles.srt"),
      srtEntries.map((e, i) => `${i + 1}\n${fmtSrt(e.start)} --> ${fmtSrt(e.end)}\n${e.text}\n`).join("\n"),
      "utf8"
    );
  }

  // Archiver dans studio/custom_projects/<slug>/editing-script.json pour edition dans http://localhost:3456
  const studioDir = path.join(REPO_ROOT, "studio", "custom_projects", slug);
  fs.mkdirSync(studioDir, { recursive: true });
  fs.writeFileSync(
    path.join(studioDir, "editing-script.json"),
    JSON.stringify(
      {
        version: 2,
        aspectRatio: "16:9",
        brand: { name: brandName, accentColor: accent },
        meta: { title: `${brandName} — ${guestName}`, guest: guestName, chapters: (plan.chapters || []).map((c) => ({ ...c, label: fmtChap(c.t || 0) })) },
        source: { path: finalMp4, rawPath: source, duration: Math.round(cursor * 1000), width: 1920, height: 1080 },
        coverPath: finalCover,
        segments: timelineMap
          .filter((b) => b.type === "cold_open" || b.type === "clip")
          .map((b, i) => ({ id: `seg_${i}`, start: Number(b.outStart.toFixed(2)), end: Number(b.outEnd.toFixed(2)), rawStart: b.start, rawEnd: b.end, cam: b.cam, label: b.label })),
        subtitles: studioSubtitles,
      },
      null,
      2
    ),
    "utf8"
  );

  console.log(`\n=== TALK-SHOW TV TERMINE (${cursor.toFixed(1)}s) ===`);
  console.log(`MP4    : ${finalMp4}`);
  console.log(`Cover  : ${finalCover}`);
  console.log(`Studio : http://localhost:3456 (projet "${slug}")`);
}

main();
