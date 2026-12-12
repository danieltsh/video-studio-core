import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_BEA_LOGO,
  DEFAULT_DANY_PORTRAIT,
  extractVideoFrame,
  generateLongCover16x9,
  generateShortCover9x16,
  probeMedia,
} from "./lib/covers.mjs";
import {
  ASPECT_DIMENSIONS,
  CAPTION_PRESETS,
  ensureBeaCleanBaseVideo,
  mixMusicOntoRenderedVideo,
  renderBeaShort,
  renderLaviedhomShortFromState,
  renderStudioVideoFromState,
} from "./lib/renderer.mjs";
import { buildTimelineAssets, exportSubtitlesText } from "./lib/timeline.mjs";
import {
  generatePlatformCopy,
  loadScheduledPosts,
  loadSchedulerConfig,
  saveScheduledPosts,
  saveSchedulerConfig,
  scheduleOrPublishPost,
} from "./lib/scheduler.mjs";
import { groupWordsIntoSubtitles, transcribeMedia } from "./lib/transcriber.mjs";
import { buildCleanPlan } from "../core/clean-cuts.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(__dirname, "public");
const UPLOADS_DIR = path.join(__dirname, "uploads");
const PREVIEWS_DIR = path.join(__dirname, "previews");
const TIMELINE_CACHE_DIR = path.join(__dirname, "previews", "timeline");
const SCHEDULED_PACKAGES_DIR = path.join(__dirname, "scheduled_packages");
const CUSTOM_PROJECTS_DIR = path.join(__dirname, "custom_projects");
const GLOBAL_LEXIQUE_PATH = path.join(__dirname, "lexique-global.json");
const SCHEDULER_CONFIG_PATH = path.join(__dirname, "scheduler-config.json");
const SCHEDULED_POSTS_PATH = path.join(__dirname, "calendar-posts.json");

const IS_PORTABLE_REPO = fs.existsSync(path.join(REPO_ROOT, "engines", "multicam-podcast-and-reels"));
const PODCAST_ENGINE = process.env.STUDIO_PODCAST_ENGINE || path.join(REPO_ROOT, "engines", "multicam-podcast-and-reels");
const SOLO_ENGINE = process.env.STUDIO_SOLO_ENGINE || path.join(REPO_ROOT, "engines", "solo-facecam-short");
const BEA_ENGINE = process.env.STUDIO_INTERVIEW_ENGINE || path.join(REPO_ROOT, "engines", "interview-smart-cards");
const DEMO_DIR = path.join(REPO_ROOT, "demo-project");

const MUSIC_DIR = path.join(PODCAST_ENGINE, "music");
const CUSTOM_MUSIC_DIR = path.join(__dirname, "uploads", "music");
const CUSTOM_BROLL_DIR = path.join(__dirname, "uploads", "broll");
const CUSTOM_COVERS_DIR = path.join(__dirname, "uploads", "covers");
const CUSTOM_VIDEOS_DIR = path.join(__dirname, "uploads", "videos");
const BRAND_KITS_PATH = path.join(__dirname, "brand-kits.json");

for (const d of [
  UPLOADS_DIR, PREVIEWS_DIR, TIMELINE_CACHE_DIR, SCHEDULED_PACKAGES_DIR, CUSTOM_PROJECTS_DIR,
  CUSTOM_MUSIC_DIR, CUSTOM_BROLL_DIR, CUSTOM_COVERS_DIR, CUSTOM_VIDEOS_DIR,
]) {
  fs.mkdirSync(d, { recursive: true });
}

if (!fs.existsSync(GLOBAL_LEXIQUE_PATH)) {
  fs.writeFileSync(
    GLOBAL_LEXIQUE_PATH,
    JSON.stringify({ mots: { miché: "Michee", vedom: "Laviedhom", essec: "ICHEC", ecam: "ÉCAM" } }, null, 2),
    "utf8"
  );
}

if (!fs.existsSync(BRAND_KITS_PATH)) {
  fs.writeFileSync(
    BRAND_KITS_PATH,
    JSON.stringify(
      [
        {
          id: "laviedhom",
          name: "Laviedhom Officiel",
          accentColor: "#004E7E",
          secondaryColor: "#0A1520",
          font: "Montserrat ExtraBold",
          captionPreset: "laviedhom_pill",
          watermarkTop: "FRENCH TALK",
          watermarkBottom: "LAVIEDHOM",
        },
        {
          id: "bea",
          name: "ASBL béa",
          accentColor: "#F27360",
          secondaryColor: "#1B3A55",
          font: "Poppins ExtraBold",
          captionPreset: "bea_coral",
          watermarkTop: "ASBL BÉA",
          watermarkBottom: "ICHEC × ÉCAM",
        },
        {
          id: "french_talk",
          name: "The French Talk",
          accentColor: "#6892AD",
          secondaryColor: "#09131E",
          font: "Montserrat Black",
          captionPreset: "editorial_clean",
          watermarkTop: "THE FRENCH TALK",
          watermarkBottom: "@LAVIEDHOM",
        },
      ],
      null,
      2
    ),
    "utf8"
  );
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
};

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function writeJsonPretty(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function readBody(req, maxBytes = 500 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error("Fichier trop volumineux (> 500 Mo)"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function streamLocalFile(req, res, filePath) {
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end("Introuvable");
    return;
  }
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || "application/octet-stream";
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10) || 0;
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": Math.max(0, end - start + 1),
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      "Content-Length": stat.size,
      "Accept-Ranges": "bytes",
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

function slugifyName(str) {
  return (
    String(str || "video")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "video"
  );
}

function getLatestMtime(...paths) {
  let max = 0;
  for (const p of paths) {
    if (p && fs.existsSync(p)) {
      const m = fs.statSync(p).mtimeMs;
      if (m > max) max = m;
    }
  }
  return max;
}

function discoverProjects() {
  const items = [];

  // 0. Projets vidéos locales importées (custom_projects)
  if (fs.existsSync(CUSTOM_PROJECTS_DIR)) {
    for (const d of fs.readdirSync(CUSTOM_PROJECTS_DIR)) {
      const dir = path.join(CUSTOM_PROJECTS_DIR, d);
      if (!fs.statSync(dir).isDirectory()) continue;
      const es = path.join(dir, "editing-script.json");
      if (!fs.existsSync(es)) continue;
      const script = readJsonSafe(es) || {};
      const savedPath = path.join(dir, "studio-state-main.json");
      const saved = readJsonSafe(savedPath);
      const studioPreview = path.join(dir, "studio_preview.mp4");
      const bestVideo = [studioPreview, script?.source?.path, saved?.sourceVideo].find(
        (p) => p && fs.existsSync(p)
      ) || "";
      items.push({
        uid: `custom-video::${d}`,
        kind: "custom-video",
        brand: saved?.brand || script?.brand?.name || "Importé",
        aspect: saved?.aspect || script?.aspectRatio || "9:16",
        title: saved?.title || script?.meta?.title || d,
        subtitle: `Vidéo importée • ${Math.round((script?.source?.duration || 0) / 1000)}s`,
        projectDir: dir,
        videoPath: bestVideo,
        hasVideo: Boolean(bestVideo),
        updatedAt: getLatestMtime(es, savedPath),
      });
    }
  }

  // 1. Projets Démo
  if (fs.existsSync(DEMO_DIR)) {
    for (const d of fs.readdirSync(DEMO_DIR)) {
      const dir = path.join(DEMO_DIR, d);
      const es = path.join(dir, "editing-script.json");
      if (fs.statSync(dir).isDirectory() && fs.existsSync(es)) {
        const script = readJsonSafe(es);
        const savedPath = path.join(dir, "studio-state-main.json");
        const saved = readJsonSafe(savedPath);
        const studioPreview = path.join(dir, "studio_preview.mp4");
        const bestVideo = [studioPreview, script?.source?.path].find((p) => p && fs.existsSync(p)) || "";
        items.push({
          uid: `lvh-demo::${d}`,
          kind: "laviedhom-short",
          brand: "Démo",
          aspect: saved?.aspect || script?.aspectRatio || "9:16",
          title: saved?.title || script?.meta?.title || d,
          subtitle: "Projet exemple 9:16",
          projectDir: dir,
          videoPath: bestVideo,
          hasVideo: Boolean(bestVideo),
          updatedAt: getLatestMtime(es, savedPath),
        });
      }
    }
  }

  // 2. Shorts Laviedhom
  const shortsRoot = path.join(PODCAST_ENGINE, "projets", "shorts");
  if (fs.existsSync(shortsRoot)) {
    for (const d of fs.readdirSync(shortsRoot)) {
      const dir = path.join(shortsRoot, d);
      const es = path.join(dir, "editing-script.json");
      if (fs.existsSync(es)) {
        const script = readJsonSafe(es);
        const savedPath = path.join(dir, "studio-state-main.json");
        const saved = readJsonSafe(savedPath);
        const handoff = readJsonSafe(path.join(dir, "ai-producer-handoff.json")) || {};
        const studioPreview = path.join(dir, "studio_preview.mp4");
        const bestVideo = [studioPreview, handoff.renderedVideo, script?.source?.path, handoff.sourceVideo].find(
          (p) => p && fs.existsSync(p)
        ) || "";
        items.push({
          uid: `lvh-short::${d}`,
          kind: "laviedhom-short",
          brand: "Laviedhom",
          aspect: saved?.aspect || script?.aspectRatio || "9:16",
          title: saved?.title || script?.meta?.title || handoff.title || d,
          subtitle: `Short • ${Math.round((script?.source?.duration || 0) / 1000)}s`,
          projectDir: dir,
          videoPath: bestVideo,
          hasVideo: Boolean(bestVideo),
          updatedAt: getLatestMtime(es, savedPath),
        });
      }
    }
  }

  // 3. Podcasts & Lots Laviedhom
  const podRoot = path.join(PODCAST_ENGINE, "projets");
  if (fs.existsSync(podRoot)) {
    for (const d of fs.readdirSync(podRoot)) {
      if (d === "shorts") continue;
      const dir = path.join(podRoot, d);
      if (!fs.statSync(dir).isDirectory()) continue;
      const planPath = path.join(dir, "podcast-plan.json");
      if (fs.existsSync(planPath)) {
        const plan = readJsonSafe(planPath) || {};
        const savedPath = path.join(dir, "studio-state-main.json");
        const saved = readJsonSafe(savedPath);
        const studioPreview = path.join(dir, "studio_preview.mp4");
        const video = [studioPreview, plan.outputVideo, plan.source].find((p) => p && fs.existsSync(p)) || "";
        items.push({
          uid: `lvh-podcast::${d}`,
          kind: "laviedhom-podcast",
          brand: "Laviedhom",
          aspect: saved?.aspect || "16:9",
          title: saved?.title || plan.title || d,
          subtitle: "Podcast 16:9",
          projectDir: dir,
          videoPath: video,
          hasVideo: Boolean(video),
          updatedAt: getLatestMtime(planPath, savedPath),
        });
      } else {
        for (const sub of fs.readdirSync(dir)) {
          const subDir = path.join(dir, sub);
          const es = path.join(subDir, "editing-script.json");
          if (fs.existsSync(subDir) && fs.statSync(subDir).isDirectory() && fs.existsSync(es)) {
            const script = readJsonSafe(es);
            const savedPath = path.join(subDir, "studio-state-main.json");
            const saved = readJsonSafe(savedPath);
            const handoff = readJsonSafe(path.join(subDir, "ai-producer-handoff.json")) || {};
            const studioPreview = path.join(subDir, "studio_preview.mp4");
            const isLongV1 = script?.type === "youtube_long_16x9" || Boolean(script?.outputPath);
            const bestVideo = [studioPreview, script?.outputPath, handoff.renderedVideo, script?.source?.path, handoff.sourceVideo].find(
              (p) => p && fs.existsSync(p)
            ) || "";
            items.push({
              uid: `lvh-lot::${d}::${sub}`,
              kind: isLongV1 ? "laviedhom-podcast" : "laviedhom-short",
              brand: "Laviedhom",
              aspect: saved?.aspect || (isLongV1 ? "16:9" : "9:16"),
              title: saved?.title || script?.title || script?.meta?.title || handoff.title || `${d}/${sub}`,
              subtitle: isLongV1 ? `Vidéo 16:9 (${d})` : `Short 9:16 (${d})`,
              projectDir: subDir,
              videoPath: bestVideo,
              hasVideo: Boolean(bestVideo),
              updatedAt: getLatestMtime(es, savedPath),
            });
          }
        }
      }
    }
  }

  // 4. Shorts & Vidéos longues ASBL béa
  const beaRoot = path.join(BEA_ENGINE, "projets");
  if (fs.existsSync(beaRoot)) {
    for (const d of fs.readdirSync(beaRoot)) {
      const dir = path.join(beaRoot, d);
      if (!fs.statSync(dir).isDirectory()) continue;
      const specPath = path.join(dir, "spec.json");
      if (fs.existsSync(specPath)) {
        const spec = readJsonSafe(specPath) || {};
        for (const sh of spec.shorts || []) {
          const sDir = path.join(dir, "build", `s${String(sh.id).padStart(2, "0")}`);
          const studioPreview = path.join(sDir, "studio_preview.mp4");
          const mp4 = path.join(sDir, `short_${String(sh.id).padStart(2, "0")}.mp4`);
          const savedPath = path.join(dir, `studio-state-${sh.id}.json`);
          const saved = readJsonSafe(savedPath);
          const bestVideo = [studioPreview, mp4].find((p) => p && fs.existsSync(p)) || "";
          items.push({
            uid: `bea-short::${d}::${sh.id}`,
            kind: "bea-short",
            brand: "béa",
            aspect: saved?.aspect || "9:16",
            title: saved?.title || `#${String(sh.id).padStart(2, "0")} — ${sh.titre}`,
            subtitle: `Short béa (${d})`,
            projectDir: dir,
            shortId: sh.id,
            videoPath: bestVideo,
            hasVideo: Boolean(bestVideo),
            updatedAt: getLatestMtime(specPath, savedPath),
          });
        }
      }
      const longPath = path.join(dir, "projet-long.json");
      if (fs.existsSync(longPath)) {
        const pl = readJsonSafe(longPath) || {};
        const savedPath = path.join(dir, "studio-state-main.json");
        const saved = readJsonSafe(savedPath);
        const studioPreview = path.join(dir, "studio_preview.mp4");
        const mp4 = path.join(dir, "long", "video-longue.mp4");
        const bestVideo = [studioPreview, mp4].find((p) => p && fs.existsSync(p)) || "";
        items.push({
          uid: `bea-long::${d}`,
          kind: "bea-long",
          brand: "béa",
          aspect: saved?.aspect || "16:9",
          title: saved?.title || pl.titre || `Vidéo longue béa (${d})`,
          subtitle: `Vidéo longue 16:9 (${d})`,
          projectDir: dir,
          videoPath: bestVideo,
          hasVideo: Boolean(bestVideo),
          updatedAt: getLatestMtime(longPath, savedPath),
        });
      }
    }
  }

  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

function normalizeLayoutName(l) {
  const s = String(l || "fill").toLowerCase();
  if (s === "solo") return "fill";
  if (s === "split_2up") return "split";
  return s;
}

function withV2Defaults(baseState, savedStudio) {
  const isBea = baseState.brand === "béa";
  return {
    ...baseState,
    aspect: savedStudio?.aspect || baseState.aspect || "9:16",
    colorCorrection: Boolean(savedStudio?.colorCorrection ?? false),
    background: savedStudio?.background || {
      style: "none",
      color: "#0A1520",
      blurAmount: 24,
      cornerRadius: 0,
      padding: 0,
    },
    captionStyle: savedStudio?.captionStyle || {
      showCaptions: true,
      preset: isBea ? "bea_coral" : "laviedhom_pill",
      font: isBea ? "Poppins ExtraBold" : "Montserrat ExtraBold",
      size: 72,
      textColor: "#FFFFFF",
      outlineColor: isBea ? "#0B1C2B" : "#0A1520",
      outlinePx: isBea ? 4 : 5,
      uppercase: !isBea,
      position: "auto",
    },
    brandKit: savedStudio?.brandKit || {
      id: isBea ? "bea" : "laviedhom",
      accentColor: isBea ? "#F27360" : "#004E7E",
      watermarkTop: isBea ? "ASBL BÉA" : "FRENCH TALK",
      watermarkBottom: isBea ? "ICHEC × ÉCAM" : "LAVIEDHOM",
    },
    hookRibbon: savedStudio?.hookRibbon || baseState.hookRibbon || {
      enabled: false,
      hookStyle: "slanted",
      name: isBea ? "ASBL béa" : (baseState.speaker || "Dany Laviedhom"),
      role: baseState.title || "",
      startSec: 0.15,
      endSec: 3.0,
      posY: 7,
    },
    insertCard: savedStudio?.insertCard || baseState.insertCard || {
      enabled: false,
      startSec: 4.5,
      endSec: 7.2,
      eyebrow: "À RETENIR",
      line1: "",
      emphasis: "",
      line2: "",
      posX: 50,
      posY: 48,
    },
    transitions: savedStudio?.transitions || {
      auto: false,
      style: "none",
      durationSec: 0.22,
    },
    graphics: savedStudio?.graphics || {
      showWatermark: true,
    },
    textOverlays: Array.isArray(savedStudio?.textOverlays)
      ? savedStudio.textOverlays
      : (baseState.textOverlays || []),
  };
}

function loadEditingScriptProjectState(entry, savedStudio) {
  const esPath = path.join(entry.projectDir, "editing-script.json");
  const hoPath = path.join(entry.projectDir, "ai-producer-handoff.json");
  const script = readJsonSafe(esPath) || {};
  const handoff = readJsonSafe(hoPath) || {};
  const studioPreview = path.join(entry.projectDir, "studio_preview.mp4");

  const sourceVideo = [script?.source?.path, handoff.sourceVideo, savedStudio?.sourceVideo].find(
    (p) => p && fs.existsSync(p) && path.basename(p) !== "studio_preview.mp4"
  ) || "";
  const previewVideo = [studioPreview, handoff.renderedVideo, sourceVideo].find((p) => p && fs.existsSync(p)) || "";

  const tracks = Object.fromEntries((script.tracks || []).map((t) => [t.type, t.items || []]));
  const subtitles = [];
  for (const item of tracks.captions || []) {
    for (const seg of item.segments || []) {
      const text = (seg.words || []).map((w) => w.text).join(" ");
      subtitles.push({
        id: seg.id || item.id,
        startSec: Number(((seg.timelineIn || 0) / 1000).toFixed(2)),
        endSec: Number(((seg.timelineOut || 0) / 1000).toFixed(2)),
        text,
        emphasisWord: seg.emphasisWord || "",
        positionY: seg.positionY === 1435 ? 1360 : (seg.positionY || 1360),
        ...(seg.posX !== undefined ? { posX: seg.posX } : {}),
        ...(seg.posY !== undefined ? { posY: seg.posY } : {}),
      });
    }
  }

  const shots = [];
  const brolls = [];
  const scriptTextOverlays = [];
  let hookRibbon = {
    enabled: false,
    hookStyle: "slanted",
    name: script?.meta?.speaker || "Dany Laviedhom",
    role: script?.meta?.title || "",
    startSec: 0.15,
    endSec: 3.0,
    posY: 7,
  };
  let insertCard = {
    enabled: false,
    startSec: 4.5,
    endSec: 7.2,
    eyebrow: "À RETENIR",
    line1: "",
    emphasis: "",
    line2: "",
    posX: 50,
    posY: 48,
  };

  for (const v of tracks.visualEffects || []) {
    if (v.overlayType === "hookRibbon") {
      hookRibbon = {
        enabled: true,
        hookStyle: v.meta?.hookStyle || "slanted",
        name: v.meta?.name || "Dany Laviedhom",
        role: v.meta?.role || "",
        startSec: Number(((v.timelineIn ?? 150) / 1000).toFixed(2)),
        endSec: Number(((v.timelineOut ?? 3000) / 1000).toFixed(2)),
        ...(v.meta?.posX !== undefined ? { posX: v.meta.posX } : {}),
        posY: v.meta?.posY ?? 7,
      };
    } else if (v.overlayType === "insertCard") {
      insertCard = {
        enabled: true,
        startSec: Number(((v.timelineIn ?? 4500) / 1000).toFixed(2)),
        endSec: Number(((v.timelineOut ?? 7200) / 1000).toFixed(2)),
        eyebrow: v.meta?.eyebrow || "À RETENIR",
        line1: v.meta?.line1 || "",
        emphasis: v.meta?.emphasis || "",
        line2: v.meta?.line2 || "",
        posX: v.meta?.posX ?? 50,
        posY: v.meta?.posY ?? 48,
      };
    } else if (v.overlayType === "broll") {
      brolls.push({
        id: v.id,
        startSec: Number(((v.timelineIn || 0) / 1000).toFixed(2)),
        endSec: Number(((v.timelineOut || 3000) / 1000).toFixed(2)),
        mode: v.kind === "overlay" ? "card_overlay" : "fullscreen",
        imagePath: v.meta?.imagePath || v.meta?.path || v.meta?.src || "",
        caption: v.meta?.caption || v.meta?.label || "",
        ...(v.meta?.posX !== undefined ? { posX: v.meta.posX } : {}),
        ...(v.meta?.posY !== undefined ? { posY: v.meta.posY } : {}),
      });
    } else if (v.overlayType === "textOverlay") {
      scriptTextOverlays.push({
        ...(v.meta || {}),
        startSec: Number(((v.timelineIn || 0) / 1000).toFixed(2)),
        endSec: Number(((v.timelineOut || 3500) / 1000).toFixed(2)),
      });
    } else if (v.speakerEffect) {
      const [px, py] = String(v.speakerEffect.origin || "50% 30%")
        .split(/\s+/)
        .map((s) => parseFloat(s) || 50);
      shots.push({
        id: v.id,
        startSec: Number(((v.timelineIn || 0) / 1000).toFixed(2)),
        endSec: Number(((v.timelineOut || 3000) / 1000).toFixed(2)),
        layout: normalizeLayoutName(v.speakerEffect.layout || (v.kind === "split_2up" ? "split" : "fill")),
        zoom: Number(v.speakerEffect.scale || 1.04),
        panX: px,
        panY: py,
      });
    }
  }

  let durSec = Number(((script?.source?.duration || 0) / 1000).toFixed(2));
  if (!durSec && sourceVideo) {
    try {
      durSec = Number((probeMedia(sourceVideo).duration || 30).toFixed(2));
    } catch {
      durSec = 30;
    }
  }
  if (!durSec) durSec = 30;

  if (shots.length === 0) {
    shots.push({ id: "shot-1", startSec: 0, endSec: durSec, layout: "fill", zoom: 1.02, panX: 50, panY: 30 });
  }

  const bgMusicItem = (tracks.sfx || []).find((s) => s.id === "bg-music");
  const defaultMusic = {
    enabled: Boolean(savedStudio?.music?.enabled ?? Boolean(bgMusicItem)),
    path: savedStudio?.music?.path ?? bgMusicItem?.sourceUri ?? handoff.musicPath ?? "",
    volumeDb: Number(savedStudio?.music?.volumeDb ?? bgMusicItem?.gainDb ?? -19),
    startSec: Number(savedStudio?.music?.startSec ?? ((bgMusicItem?.srcStart || 0) / 1000)),
  };

  const existingCover916 = path.join(entry.projectDir, "cover_short_9x16.jpg");
  const finalSubtitles = Array.isArray(savedStudio?.subtitles) ? savedStudio.subtitles : subtitles;
  const finalBrolls = Array.isArray(savedStudio?.brolls) ? savedStudio.brolls : brolls;
  const finalShots = (Array.isArray(savedStudio?.shots) && savedStudio.shots.length > 0 ? savedStudio.shots : shots).map(
    (s) => ({ ...s, layout: normalizeLayoutName(s.layout) })
  );

  return withV2Defaults(
    {
      ...entry,
      title: savedStudio?.title || script?.meta?.title || entry.title,
      speaker: savedStudio?.speaker || script?.meta?.speaker || "Dany Laviedhom",
      durationSec: durSec,
      sourceVideo,
      cleanSourceVideo: sourceVideo,
      previewVideo,
      renderedTarget: handoff.renderedVideo || "",
      savedCoverPath: fs.existsSync(existingCover916) ? existingCover916 : "",
      subtitles: finalSubtitles,
      shots: finalShots,
      brolls: finalBrolls,
      hookRibbon: savedStudio?.hookRibbon || hookRibbon,
      insertCard: savedStudio?.insertCard || insertCard,
      textOverlays: Array.isArray(savedStudio?.textOverlays) ? savedStudio.textOverlays : scriptTextOverlays,
      music: defaultMusic,
      coverShort: savedStudio?.coverShort || {
        brandStyle: "laviedhom",
        eyebrow: "LAVIEDHOM",
        lines: `${(script?.meta?.title || "TITRE DU SHORT").slice(0, 26)}\n*À RETENIR*`,
        accentColor: "#004E7E",
        bgImage: "",
        crop: { zoom: 1.05, focusX: 0.5, focusY: 0.32 },
      },
      coverLong: savedStudio?.coverLong || {
        mode: "duo",
        headline: script?.meta?.title || "TITRE DE LA VIDÉO",
        topics: "MINDSET • ACTION • RÉSILIENCE",
        series: "THE FRENCH TALK",
        byline: "by Daniel",
        accentColor: "#6892AD",
        duoImage: "",
        leftImage: fs.existsSync(DEFAULT_DANY_PORTRAIT) ? DEFAULT_DANY_PORTRAIT : "",
        rightImage: "",
        duoCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.35 },
        leftCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.32 },
        rightCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.32 },
      },
    },
    savedStudio
  );
}

function loadProjectState(uid) {
  const all = discoverProjects();
  const entry = all.find((x) => x.uid === uid);
  if (!entry) throw new Error(`Projet introuvable: ${uid}`);

  const savedStudioPath = path.join(entry.projectDir, `studio-state-${entry.shortId || "main"}.json`);
  const savedStudio = readJsonSafe(savedStudioPath);

  if (entry.kind === "laviedhom-short" || entry.kind === "custom-video") {
    return loadEditingScriptProjectState(entry, savedStudio);
  }

  if (entry.kind === "bea-short") {
    const specPath = path.join(entry.projectDir, "spec.json");
    const plansPath = path.join(entry.projectDir, "plans.json");
    const spec = readJsonSafe(specPath) || {};
    const plans = readJsonSafe(plansPath) || [];
    const sh = (spec.shorts || []).find((s) => s.id === entry.shortId) || {};
    const plan = plans.find((p) => p.id === entry.shortId) || {};
    const sDir = path.join(entry.projectDir, "build", `s${String(entry.shortId).padStart(2, "0")}`);
    const studioPreview = path.join(sDir, "studio_preview.mp4");
    const mp4 = path.join(sDir, `short_${String(entry.shortId).padStart(2, "0")}.mp4`);
    const hookPng = path.join(sDir, "hook.png");
    const hookBg = path.join(sDir, "hook_fond.png");
    const proxy0 = path.join(entry.projectDir, "proxy", "00.mp4");
    const cleanBeaBase = ensureBeaCleanBaseVideo(entry.projectDir, entry.shortId);

    const rawWords = (plan.words || []).map((w) => ({
      text: w.t,
      startSec: Number(w.a || 0),
      endSec: Number(w.b || 0),
      speaker: w.spk,
    }));
    const groupedSubtitles = rawWords.length > 0
      ? groupWordsIntoSubtitles(rawWords, { maxWordsPerCue: 3, totalDuration: plan.total || 0 })
      : [];

    const brolls = (sh.cartes || []).map((c, idx) => {
      let resolvedImg = "";
      if (c.broll) {
        const cand1 = path.join(BEA_ENGINE, "assets", "broll", c.broll);
        if (fs.existsSync(cand1) && fs.statSync(cand1).isFile()) resolvedImg = cand1;
        else if (fs.existsSync(cand1) && fs.statSync(cand1).isDirectory()) {
          const first = fs.readdirSync(cand1).find((f) => /\.(png|jpe?g|webp)$/i.test(f));
          if (first) resolvedImg = path.join(cand1, first);
        } else if (fs.existsSync(c.broll)) resolvedImg = c.broll;
      }
      return {
        id: `carte-${idx}`,
        cardIndex: idx,
        cardType: c.type || (resolvedImg ? "photo" : "titre"),
        startSec: c.debut,
        endSec: c.fin,
        surtitre: c.surtitre || "",
        caption: c.titre || "",
        sousTitre: c.sous_titre || "",
        brollKey: c.broll || "",
        imagePath: resolvedImg,
        mode: c.type === "photo" ? "card_overlay" : "card_bea",
      };
    });

    const shots = (plan.shots || []).map((s, idx) => ({
      id: `shot-${idx}`,
      shotIndex: idx,
      startSec: Number(Number(s.t0 || 0).toFixed(2)),
      endSec: Number((Number(s.t0 || 0) + Number(s.dur || 2)).toFixed(2)),
      layout: s.frame || "fill",
      origBeaFrame: s.frame || "fill",
      speaker: s.spk,
      zoom: 1.0,
      panX: 50,
      panY: 30,
    }));

    const sourceVideo = [cleanBeaBase, mp4, proxy0].find((p) => p && fs.existsSync(p)) || "";
    const previewVideo = [studioPreview, mp4, cleanBeaBase, proxy0].find((p) => p && fs.existsSync(p)) || "";

    return withV2Defaults(
      {
        ...entry,
        title: savedStudio?.title || sh.titre || entry.title,
        durationSec: plan.total || 35,
        sourceVideo,
        cleanSourceVideo: cleanBeaBase || sourceVideo,
        previewVideo,
        renderedTarget: mp4,
        savedCoverPath: fs.existsSync(hookPng) ? hookPng : "",
        hookLines: savedStudio?.hookLines || sh.hook || ["Titre du", "*short*"],
        hookSurtitre: savedStudio?.hookSurtitre || sh.hook_surtitre || spec.hook_surtitre || "PARTAGE D'EXPÉRIENCE  ·  ALTERNANCE",
        descriptions: savedStudio?.descriptions || sh.descriptions || { linkedin: "", tiktok: "", instagram_youtube: "" },
        subtitles: Array.isArray(savedStudio?.subtitles) ? savedStudio.subtitles : groupedSubtitles,
        brolls: Array.isArray(savedStudio?.brolls) ? savedStudio.brolls : brolls,
        shots: Array.isArray(savedStudio?.shots) && savedStudio.shots.length > 0 ? savedStudio.shots : shots,
        music: savedStudio?.music || { enabled: false, path: "", volumeDb: -20, startSec: 0 },
        coverShort: savedStudio?.coverShort || {
          brandStyle: "bea",
          eyebrow: sh.hook_surtitre || spec.hook_surtitre || "PARTAGE D'EXPÉRIENCE  ·  ALTERNANCE",
          lines: (sh.hook || ["Comment trouver", "son *alternance*"]).join("\n"),
          accentColor: "#F27360",
          bgImage: fs.existsSync(hookBg) ? hookBg : "",
          crop: { zoom: 1.0, focusX: 0.5, focusY: 0.35 },
        },
        coverLong: savedStudio?.coverLong || {
          mode: "duo",
          headline: sh.titre || "PARTAGE D'EXPÉRIENCE BÉA",
          topics: "ALTERNANCE • MASTER BUSINESS ANALYSIS • ICHEC × ÉCAM",
          series: "ASBL BÉA",
          byline: "avec Adelin & Daniel",
          accentColor: "#F27360",
          duoImage: fs.existsSync(hookBg) ? hookBg : "",
          leftImage: fs.existsSync(DEFAULT_DANY_PORTRAIT) ? DEFAULT_DANY_PORTRAIT : "",
          rightImage: fs.existsSync(hookBg) ? hookBg : "",
          duoCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.35 },
          leftCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.32 },
          rightCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.32 },
        },
      },
      savedStudio
    );
  }

  // Podcast Long Laviedhom ou Vidéo Longue béa
  const planPath = path.join(entry.projectDir, "podcast-plan.json");
  const esV1Path = path.join(entry.projectDir, "editing-script.json");
  const plBeaPath = path.join(entry.projectDir, "projet-long.json");
  const plan = readJsonSafe(planPath) || readJsonSafe(esV1Path) || readJsonSafe(plBeaPath) || {};
  const ovSpec = readJsonSafe(path.join(entry.projectDir, "overlays-spec.json")) || {};
  const studioPreview = path.join(entry.projectDir, "studio_preview.mp4");
  const beaLongMp4 = path.join(entry.projectDir, "long", "video-longue.mp4");
  const cleanVideo = [plan.outputVideo, plan.outputPath, beaLongMp4, plan.source].find(
    (p) => p && fs.existsSync(p) && path.basename(p) !== "studio_preview.mp4"
  ) || "";
  const previewVideo = fs.existsSync(studioPreview) ? studioPreview : cleanVideo;
  const durSec = cleanVideo ? (probeMedia(cleanVideo).duration || 300) : (plan.durationSec || plan.duree || 300);

  const rawSubs = plan.studioSubtitles || plan.coldOpen?.captions || plan.sous_titres || [];
  const subtitles = rawSubs.map((c, idx) => ({
    id: c.id || `sub-${idx + 1}`,
    startSec: Number(c.startSec ?? c.start ?? c.debut ?? 0),
    endSec: Number(c.endSec ?? c.end ?? c.fin ?? 3),
    text: c.text ?? c.texte ?? "",
    emphasisWord: c.emphasisWord || "",
    ...(c.posX !== undefined ? { posX: c.posX } : {}),
    ...(c.posY !== undefined ? { posY: c.posY } : {}),
  }));

  const defaultShots = [{ id: "seg-0", startSec: 0, endSec: Number(durSec.toFixed(2)), layout: "fill", zoom: 1.0, panX: 50, panY: 35 }];

  return withV2Defaults(
    {
      ...entry,
      title: savedStudio?.title || plan.title || plan.titre || entry.title,
      durationSec: Number(durSec.toFixed(2)),
      sourceVideo: cleanVideo,
      cleanSourceVideo: cleanVideo,
      previewVideo,
      renderedTarget: plan.outputVideo || plan.outputPath || (fs.existsSync(beaLongMp4) ? beaLongMp4 : ""),
      subtitles: Array.isArray(savedStudio?.subtitles) ? savedStudio.subtitles : subtitles,
      brolls: Array.isArray(savedStudio?.brolls) ? savedStudio.brolls : [],
      shots: Array.isArray(savedStudio?.shots) && savedStudio.shots.length > 0 ? savedStudio.shots : defaultShots,
      music: savedStudio?.music || {
        enabled: Boolean(plan.teaserMusic?.enabled),
        path: plan.teaserMusic?.file || "",
        volumeDb: plan.teaserMusic?.volumeDb ?? -18,
        startSec: plan.teaserMusic?.startSec ?? 0,
      },
      coverLong: savedStudio?.coverLong || {
        mode: "duo",
        headline: ovSpec?.intro?.title || plan.title || plan.titre || "THE FRENCH TALK",
        topics: "ENTREPRENEURIAT • MINDSET • ACTION",
        series: ovSpec?.intro?.series || "THE FRENCH TALK",
        byline: ovSpec?.intro?.subtitle || "by Daniel & Invité",
        accentColor: "#6892AD",
        duoImage: "",
        leftImage: fs.existsSync(DEFAULT_DANY_PORTRAIT) ? DEFAULT_DANY_PORTRAIT : "",
        rightImage: "",
        duoCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.35 },
        leftCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.32 },
        rightCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.32 },
      },
      coverShort: savedStudio?.coverShort || {
        brandStyle: entry.brand === "béa" ? "bea" : "laviedhom",
        eyebrow: entry.brand === "béa" ? "ASBL BÉA" : "FRENCH TALK",
        lines: "EXTRAIT CHOC\n*À RETENIR*",
        accentColor: entry.brand === "béa" ? "#F27360" : "#004E7E",
        bgImage: "",
        crop: { zoom: 1.05, focusX: 0.5, focusY: 0.32 },
      },
    },
    savedStudio
  );
}

function listMusicTracks() {
  const tracks = [];
  const inferMood = (name) => {
    const n = name.toLowerCase();
    if (n.includes("calm") || n.includes("piano") || n.includes("outro")) return "Calme";
    if (n.includes("deep") || n.includes("ambient") || n.includes("sunset")) return "Profond";
    if (n.includes("driving") || n.includes("teaser") || n.includes("action")) return "Énergique";
    return "Instrumental";
  };
  const scan = (dir, tag) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      if (/\.(mp3|wav|m4a|ogg)$/i.test(f)) {
        const full = path.join(dir, f);
        const clean = f.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
        tracks.push({ name: clean, filename: f, mood: inferMood(clean), tag, path: full });
      }
    }
  };
  scan(MUSIC_DIR, "Bibliothèque Laviedhom");
  scan(CUSTOM_MUSIC_DIR, "Ma Librairie");
  return tracks;
}

function listBrollLibrary() {
  const images = [];
  const beaBroll = path.join(BEA_ENGINE, "assets", "broll");
  if (fs.existsSync(beaBroll)) {
    for (const theme of fs.readdirSync(beaBroll)) {
      const td = path.join(beaBroll, theme);
      if (fs.statSync(td).isDirectory()) {
        for (const f of fs.readdirSync(td)) {
          if (/\.(png|jpe?g|webp)$/i.test(f)) {
            images.push({ name: `${theme} / ${f}`, theme, brollKey: `${theme}/${f}`, path: path.join(td, f), mediaType: "image" });
          }
        }
      } else if (/\.(png|jpe?g|webp)$/i.test(theme)) {
        images.push({ name: theme, theme: "général", brollKey: theme, path: td, mediaType: "image" });
      }
    }
  }
  for (const [dir, mediaType] of [[CUSTOM_BROLL_DIR, "image"], [CUSTOM_COVERS_DIR, "image"], [CUSTOM_VIDEOS_DIR, "video"]]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (fs.statSync(full).isFile()) {
        images.push({ name: f, theme: "Ma Librairie", brollKey: full, path: full, mediaType });
      }
    }
  }
  return images;
}

function saveEditingScriptFromState(esPath, state) {
  const script = readJsonSafe(esPath) || {
    schemaVersion: 1,
    rev: 1,
    generator: "Studio Montage V2",
    meta: {},
    source: {
      path: state.cleanSourceVideo || state.sourceVideo || "",
      duration: Math.round((state.durationSec || 30) * 1000),
    },
  };
  script.aspectRatio = state.aspect || "9:16";
  script.meta = script.meta || {};
  script.meta.title = state.title || script.meta.title || "Vidéo sans titre";
  script.meta.speaker = state.speaker || script.meta.speaker || "Dany Laviedhom";

  const newCaptions = (state.subtitles || []).map((s, idx) => {
    const tIn = Math.round((s.startSec || 0) * 1000);
    const tOut = Math.round((s.endSec || 0) * 1000);
    const words = String(s.text || "").trim().split(/\s+/).filter(Boolean);
    const step = words.length ? (tOut - tIn) / words.length : 0;
    return {
      id: `sec-${String(idx + 1).padStart(3, "0")}`,
      kind: "paragraph",
      segments: [
        {
          id: s.id || `seg-${String(idx + 1).padStart(3, "0")}`,
          cueType: "subtitle",
          timelineIn: tIn,
          timelineOut: tOut,
          emphasisWord: s.emphasisWord || "",
          positionY: s.positionY || 1360,
          ...(s.posX !== undefined ? { posX: s.posX } : {}),
          ...(s.posY !== undefined ? { posY: s.posY } : {}),
          words: words.map((w, wi) => ({
            id: `w-${idx}-${wi}`,
            text: w,
            srcStart: Math.round(tIn + wi * step),
            srcEnd: Math.round(tIn + (wi + 1) * step),
            timelineIn: Math.round(tIn + wi * step),
            timelineOut: Math.round(tIn + (wi + 1) * step),
          })),
        },
      ],
    };
  });

  const newVisuals = [];
  for (const sh of state.shots || []) {
    newVisuals.push({
      id: sh.id,
      kind: sh.layout === "split" ? "split_2up" : "zoom",
      timelineIn: Math.round((sh.startSec || 0) * 1000),
      timelineOut: Math.round((sh.endSec || 0) * 1000),
      speakerEffect: {
        layout: sh.layout,
        scale: sh.zoom || 1.04,
        origin: `${sh.panX ?? 50}% ${sh.panY ?? 30}%`,
      },
    });
  }
  if (state.hookRibbon?.enabled) {
    newVisuals.push({
      id: "hook-ribbon",
      kind: "overlay",
      overlayType: "hookRibbon",
      timelineIn: Math.round((state.hookRibbon.startSec ?? 0.15) * 1000),
      timelineOut: Math.round((state.hookRibbon.endSec ?? 3.0) * 1000),
      meta: state.hookRibbon,
    });
  }
  if (state.insertCard?.enabled) {
    newVisuals.push({
      id: "insert-card",
      kind: "fullscreen",
      overlayType: "insertCard",
      timelineIn: Math.round((state.insertCard.startSec ?? 4.5) * 1000),
      timelineOut: Math.round((state.insertCard.endSec ?? 7.2) * 1000),
      hidesCaptions: true,
      meta: state.insertCard,
    });
  }
  for (let i = 0; i < (state.brolls || []).length; i++) {
    const b = state.brolls[i];
    newVisuals.push({
      id: b.id || `broll-${i + 1}`,
      kind: b.mode === "card_overlay" ? "overlay" : "fullscreen",
      overlayType: "broll",
      timelineIn: Math.round((b.startSec || 0) * 1000),
      timelineOut: Math.round((b.endSec || 0) * 1000),
      meta: b,
    });
  }
  for (let i = 0; i < (state.textOverlays || []).length; i++) {
    const ov = state.textOverlays[i];
    newVisuals.push({
      id: ov.id || `txt-ov-${i + 1}`,
      kind: "overlay",
      overlayType: "textOverlay",
      timelineIn: Math.round((ov.startSec || 0) * 1000),
      timelineOut: Math.round((ov.endSec || 3.5) * 1000),
      meta: ov,
    });
  }

  const sfx = [];
  if (state.music?.enabled && state.music?.path) {
    const durMs = script?.source?.duration || Math.round((state.durationSec || 30) * 1000);
    sfx.push({
      id: "bg-music",
      sourceUri: state.music.path,
      srcStart: Math.round((state.music.startSec || 0) * 1000),
      srcEnd: Math.round((state.music.startSec || 0) * 1000) + durMs,
      timelineIn: 0,
      timelineOut: durMs,
      gainDb: state.music.volumeDb ?? -19,
      token: path.basename(state.music.path),
    });
  }

  script.tracks = [
    { id: "t-captions", type: "captions", items: newCaptions },
    ...(script.tracks || []).filter((t) => t.type === "av"),
    { id: "t-sfx", type: "sfx", items: sfx },
    { id: "t-visual-effects", type: "visualEffects", items: newVisuals },
  ];
  writeJsonPretty(esPath, script);
}

function resolveBeaBrollSpecKey(b) {
  const beaBrollRoot = path.resolve(BEA_ENGINE, "assets", "broll");
  if (b.imagePath) {
    const absImg = path.resolve(b.imagePath);
    if (absImg.toLowerCase().startsWith(beaBrollRoot.toLowerCase())) {
      return path.relative(beaBrollRoot, absImg).replace(/\\/g, "/");
    }
    return b.imagePath;
  }
  return b.brollKey || "";
}

function saveProjectState(state) {
  if (!state || !state.projectDir) {
    throw new Error("Projet invalide : projectDir manquant");
  }
  const savedStudioPath = path.join(state.projectDir, `studio-state-${state.shortId || "main"}.json`);
  writeJsonPretty(savedStudioPath, state);

  if (state.kind === "laviedhom-short" || state.kind === "custom-video") {
    const esPath = path.join(state.projectDir, "editing-script.json");
    saveEditingScriptFromState(esPath, state);
    return;
  }

  if (state.kind === "bea-short") {
    const specPath = path.join(state.projectDir, "spec.json");
    const plansPath = path.join(state.projectDir, "plans.json");
    const spec = readJsonSafe(specPath);
    const plans = readJsonSafe(plansPath);
    const pl = Array.isArray(plans) ? plans.find((p) => p.id === state.shortId) : null;

    if (spec && Array.isArray(spec.shorts)) {
      const sh = spec.shorts.find((s) => s.id === state.shortId);
      if (sh) {
        sh.titre = state.title || sh.titre;
        if (Array.isArray(state.hookLines) && state.hookLines.length > 0) sh.hook = state.hookLines;
        if (state.hookSurtitre) sh.hook_surtitre = state.hookSurtitre;
        if (state.descriptions) sh.descriptions = state.descriptions;

        // 1. Sauvegarde complète et fidèle de sh.cartes (B-rolls / titres / horaires / suppressions / ajouts)
        if (Array.isArray(state.brolls)) {
          const prevCartes = Array.isArray(sh.cartes) ? sh.cartes : [];
          sh.cartes = state.brolls
            .filter((b) => Number(b.endSec ?? 0) > Number(b.startSec ?? 0))
            .map((b) => {
              const baseCard =
                b.cardIndex !== undefined && prevCartes[b.cardIndex]
                  ? { ...prevCartes[b.cardIndex] }
                  : {};
              const brollVal = resolveBeaBrollSpecKey(b);
              const nextType = baseCard.type || b.cardType || (brollVal ? "photo" : "titre");
              const updated = {
                ...baseCard,
                type: nextType,
                debut: Number(Number(b.startSec || 0).toFixed(2)),
                fin: Number(Number(b.endSec || 3).toFixed(2)),
                surtitre: b.surtitre ?? baseCard.surtitre ?? "",
                titre: b.caption ?? baseCard.titre ?? "",
              };
              if (b.sousTitre !== undefined || baseCard.sous_titre !== undefined) {
                updated.sous_titre = b.sousTitre ?? baseCard.sous_titre ?? "";
              }
              if (brollVal) {
                updated.broll = brollVal;
              } else if (nextType === "photo" && !brollVal) {
                delete updated.broll;
              }
              return updated;
            });
        }

        // 2. Sauvegarde fidèle de sh.cadrage_fix [[shotIndex, "tight"|"wide"|"split"]]
        if (Array.isArray(state.shots)) {
          const fixes = [];
          state.shots.forEach((shot, i) => {
            const idx = shot.shotIndex !== undefined ? Number(shot.shotIndex) : i;
            const rawLay = String(shot.layout || "").toLowerCase();
            let beaFrame = null;
            if (rawLay === "split" || rawLay === "split_2up") beaFrame = "split";
            else if (rawLay === "tight") beaFrame = "tight";
            else if (rawLay === "wide") beaFrame = "wide";
            else if (rawLay === "fill") {
              beaFrame = Number(shot.zoom || 1) >= 1.12 ? "tight" : (shot.origBeaFrame === "tight" ? "tight" : "wide");
            }
            if (beaFrame && (!shot.origBeaFrame || beaFrame !== shot.origBeaFrame)) {
              fixes.push([idx, beaFrame]);
            }
          });
          if (fixes.length > 0) {
            sh.cadrage_fix = fixes;
          } else if (Array.isArray(sh.cadrage_fix)) {
            sh.cadrage_fix = [];
          }
        }

        writeJsonPretty(specPath, spec);
      }
    }

    // 3. Synchronisation complète des sous-titres dans plans.json (ajouts, modifications ET suppressions)
    if (pl && Array.isArray(state.subtitles)) {
      const defaultSpk = pl.words?.[0]?.spk || "A";
      const nextWords = [];
      for (const s of state.subtitles) {
        const s0 = Number(s.startSec || 0);
        const s1 = Math.max(s0 + 0.15, Number(s.endSec || s0 + 0.5));
        const tokens = String(s.text || "").trim().split(/\s+/).filter(Boolean);
        if (!tokens.length) continue;
        const step = (s1 - s0) / tokens.length;
        tokens.forEach((tok, ti) => {
          nextWords.push({
            t: tok,
            a: Number((s0 + ti * step).toFixed(3)),
            b: Number((s0 + (ti + 1) * step).toFixed(3)),
            spk: s.speaker || defaultSpk,
          });
        });
      }
      pl.words = nextWords;
      writeJsonPretty(plansPath, plans);
    }
    return;
  }

  // Podcast Long Laviedhom ou Vidéo Longue béa
  const planPath = path.join(state.projectDir, "podcast-plan.json");
  const esV1Path = path.join(state.projectDir, "editing-script.json");
  const plBeaPath = path.join(state.projectDir, "projet-long.json");

  if (fs.existsSync(planPath)) {
    const plan = readJsonSafe(planPath) || {};
    plan.title = state.title || plan.title;
    plan.studioSubtitles = state.subtitles || [];
    if (plan.coldOpen && Array.isArray(plan.coldOpen.captions) && Array.isArray(state.subtitles)) {
      plan.coldOpen.captions = state.subtitles.map((s) => ({
        start: s.startSec,
        end: s.endSec,
        text: s.text,
      }));
    }
    if (state.music) {
      plan.teaserMusic = {
        ...(plan.teaserMusic || {}),
        enabled: Boolean(state.music.enabled),
        file: state.music.path || "",
        volumeDb: state.music.volumeDb ?? -18,
        startSec: state.music.startSec ?? 0,
      };
    }
    writeJsonPretty(planPath, plan);
  } else if (fs.existsSync(plBeaPath)) {
    const pl = readJsonSafe(plBeaPath) || {};
    pl.titre = state.title || pl.titre;
    pl.sous_titres = (state.subtitles || []).map((s) => ({
      debut: s.startSec,
      fin: s.endSec,
      texte: s.text,
    }));
    writeJsonPretty(plBeaPath, pl);
  } else if (fs.existsSync(esV1Path)) {
    const es = readJsonSafe(esV1Path) || {};
    es.title = state.title || es.title;
    es.studioSubtitles = state.subtitles || [];
    writeJsonPretty(esV1Path, es);
  }
}

function createProjectFromLocalVideo({ videoPath, title, aspect, brand, speaker }) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error(`Fichier vidéo introuvable : ${videoPath}`);
  }
  const info = probeMedia(videoPath);
  const durSec = Math.max(0.5, Number((info.duration || 30).toFixed(2)));
  const inferredAspect = ASPECT_DIMENSIONS[aspect]
    ? aspect
    : (info.w >= info.h ? "16:9" : "9:16");

  const rawTitle = String(title || path.basename(videoPath, path.extname(videoPath)))
    .replace(/^\d{10,}_/, "")
    .replace(/[_-]+/g, " ")
    .trim() || "Nouvelle vidéo";

  let slug = slugifyName(rawTitle);
  let projectDir = path.join(CUSTOM_PROJECTS_DIR, slug);
  if (fs.existsSync(projectDir)) {
    slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    projectDir = path.join(CUSTOM_PROJECTS_DIR, slug);
  }
  fs.mkdirSync(projectDir, { recursive: true });

  const script = {
    schemaVersion: 1,
    rev: 1,
    generator: "Studio Montage V2 (Import local)",
    aspectRatio: inferredAspect,
    meta: {
      id: slug,
      title: rawTitle,
      speaker: speaker || "Dany Laviedhom",
      style: "studio_v2_custom",
    },
    brand: {
      name: brand || "Importé",
      accentColorExclusive: "#004E7E",
      navyColor: "#0A1520",
      font: "Montserrat ExtraBold",
    },
    source: {
      path: videoPath,
      duration: Math.round(durSec * 1000),
      width: info.w,
      height: info.h,
      isHDR: Boolean(info.isHDR),
    },
    tracks: [
      { id: "t-captions", type: "captions", items: [] },
      { id: "t-sfx", type: "sfx", items: [] },
      {
        id: "t-visual-effects",
        type: "visualEffects",
        items: [
          {
            id: "shot-1",
            kind: "zoom",
            timelineIn: 0,
            timelineOut: Math.round(durSec * 1000),
            speakerEffect: {
              layout: "fill",
              scale: 1.0,
              origin: "50% 30%",
            },
          },
        ],
      },
    ],
  };

  writeJsonPretty(path.join(projectDir, "editing-script.json"), script);
  const uid = `custom-video::${slug}`;
  const project = loadProjectState(uid);
  saveProjectState(project);
  return { uid, project };
}

function addWordToLexique(wrongWord, rightWord) {
  const cleanKey = String(wrongWord || "").trim().toLowerCase().replace(/[.,!?;:«»"…]+$/g, "");
  const cleanVal = String(rightWord || "").trim();
  if (!cleanKey || !cleanVal) return;

  const glob = readJsonSafe(GLOBAL_LEXIQUE_PATH) || { mots: {} };
  glob.mots = glob.mots || {};
  glob.mots[cleanKey] = cleanVal;
  writeJsonPretty(GLOBAL_LEXIQUE_PATH, glob);

  const beaLexPath = path.join(BEA_ENGINE, "config", "lexique.json");
  const beaLex = readJsonSafe(beaLexPath);
  if (beaLex && beaLex.mots) {
    beaLex.mots[cleanKey] = cleanVal;
    writeJsonPretty(beaLexPath, beaLex);
  }

  const soloCfgPath = path.join(SOLO_ENGINE, "config.json");
  const soloCfg = readJsonSafe(soloCfgPath);
  if (soloCfg && Array.isArray(soloCfg.replace)) {
    const idx = soloCfg.replace.findIndex(([k]) => String(k).toLowerCase() === cleanKey);
    if (idx >= 0) soloCfg.replace[idx][1] = cleanVal;
    else soloCfg.replace.push([cleanKey, cleanVal]);
    writeJsonPretty(soloCfgPath, soloCfg);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/api/projects") {
      return sendJson(res, 200, { projects: discoverProjects() });
    }

    if (req.method === "GET" && pathname === "/api/project") {
      const uid = url.searchParams.get("uid");
      return sendJson(res, 200, { project: loadProjectState(uid) });
    }

    if (req.method === "POST" && pathname === "/api/projects/create-from-video") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const { uid, project } = createProjectFromLocalVideo(body);
      return sendJson(res, 200, { ok: true, uid, project, projects: discoverProjects() });
    }

    if (req.method === "POST" && pathname === "/api/transcribe") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      let videoPath = body.videoPath || "";
      if (!videoPath && body.projectUid) {
        const prj = loadProjectState(body.projectUid);
        videoPath = prj.cleanSourceVideo || prj.sourceVideo || prj.previewVideo || "";
      }
      const result = transcribeMedia({
        videoPath,
        language: body.language || "fr",
        maxWordsPerCue: Number(body.maxWordsPerCue || 3),
        globalLexiquePath: GLOBAL_LEXIQUE_PATH,
      });
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && pathname === "/api/timeline-assets") {
      const videoPath = url.searchParams.get("path") || "";
      return sendJson(res, 200, { ok: true, ...buildTimelineAssets(videoPath, TIMELINE_CACHE_DIR) });
    }

    if (req.method === "GET" && pathname === "/api/libraries") {
      const lex = readJsonSafe(GLOBAL_LEXIQUE_PATH) || { mots: {} };
      const brandKits = readJsonSafe(BRAND_KITS_PATH) || [];
      return sendJson(res, 200, {
        music: listMusicTracks(),
        brolls: listBrollLibrary(),
        brandKits,
        captionPresets: CAPTION_PRESETS,
        aspectDimensions: ASPECT_DIMENSIONS,
        lexique: lex.mots || {},
        defaults: {
          danyPortrait: fs.existsSync(DEFAULT_DANY_PORTRAIT) ? DEFAULT_DANY_PORTRAIT : "",
          beaLogo: fs.existsSync(DEFAULT_BEA_LOGO) ? DEFAULT_BEA_LOGO : "",
        },
      });
    }

    if (req.method === "POST" && pathname === "/api/brand-kits") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const kits = readJsonSafe(BRAND_KITS_PATH) || [];
      kits.push({ id: `kit_${Date.now()}`, ...body });
      writeJsonPretty(BRAND_KITS_PATH, kits);
      return sendJson(res, 200, { ok: true, brandKits: kits });
    }

    if (req.method === "POST" && pathname === "/api/export-subtitles") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const content = exportSubtitlesText(body.subtitles || [], body.format || "srt");
      return sendJson(res, 200, { ok: true, content });
    }

    // ==================== CALENDRIER SOCIAL & PUBLICATION ====================
    if (req.method === "GET" && pathname === "/api/calendar") {
      const config = loadSchedulerConfig(SCHEDULER_CONFIG_PATH, IS_PORTABLE_REPO);
      const posts = loadScheduledPosts(SCHEDULED_POSTS_PATH);
      return sendJson(res, 200, { ok: true, config, posts });
    }

    if (req.method === "POST" && pathname === "/api/calendar/config") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const saved = saveSchedulerConfig(SCHEDULER_CONFIG_PATH, body.config);
      return sendJson(res, 200, { ok: true, config: saved });
    }

    if (req.method === "POST" && pathname === "/api/calendar/generate-copy") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      return sendJson(res, 200, { ok: true, copy: generatePlatformCopy(body) });
    }

    if (req.method === "POST" && pathname === "/api/calendar/schedule") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const config = loadSchedulerConfig(SCHEDULER_CONFIG_PATH, IS_PORTABLE_REPO);
      const post = await scheduleOrPublishPost({
        postInput: body.post,
        config,
        postsPath: SCHEDULED_POSTS_PATH,
        localFallbackOutDir: SCHEDULED_PACKAGES_DIR,
      });
      return sendJson(res, 200, { ok: true, post, posts: loadScheduledPosts(SCHEDULED_POSTS_PATH) });
    }

    if (req.method === "POST" && pathname === "/api/calendar/delete") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const next = loadScheduledPosts(SCHEDULED_POSTS_PATH).filter((p) => p.id !== body.id);
      saveScheduledPosts(SCHEDULED_POSTS_PATH, next);
      return sendJson(res, 200, { ok: true, posts: next });
    }

    // ==================== MÉDIAS & RENDUS ====================
    if (req.method === "GET" && pathname === "/api/media") {
      return streamLocalFile(req, res, url.searchParams.get("path"));
    }

    if (req.method === "POST" && pathname === "/api/upload") {
      const filename = path.basename(url.searchParams.get("filename") || `upload_${Date.now()}.bin`).replace(/[^a-zA-Z0-9._-]/g, "_");
      const kind = url.searchParams.get("kind") || "broll";
      const targetDir =
        kind === "music" ? CUSTOM_MUSIC_DIR :
        kind === "cover" ? CUSTOM_COVERS_DIR :
        kind === "video" ? CUSTOM_VIDEOS_DIR :
        CUSTOM_BROLL_DIR;
      const outPath = path.join(targetDir, `${Date.now()}_${filename}`);
      const buf = await readBody(req);
      fs.writeFileSync(outPath, buf);
      return sendJson(res, 200, { ok: true, path: outPath, filename: path.basename(outPath) });
    }

    if (req.method === "POST" && pathname === "/api/extract-frame") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const outPng = path.join(CUSTOM_COVERS_DIR, `frame_${Date.now()}.png`);
      extractVideoFrame(body.videoPath, body.timeSec || 0, outPng);
      return sendJson(res, 200, { ok: true, imagePath: outPng });
    }

    if (req.method === "GET" && pathname === "/api/brand-kits") {
      const kits = readJsonSafe(BRAND_KITS_PATH) || [];
      return sendJson(res, 200, { ok: true, brandKits: kits });
    }

    if (req.method === "GET" && pathname === "/api/lexique") {
      const lex = readJsonSafe(GLOBAL_LEXIQUE_PATH) || { mots: {} };
      return sendJson(res, 200, { ok: true, lexique: lex.mots || {} });
    }

    if (req.method === "POST" && pathname === "/api/clean-cuts") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const words = Array.isArray(body.words) ? body.words : [];
      const plan = await buildCleanPlan({
        videoPath: body.videoPath || null,
        words,
        totalDuration: Number(body.duration || 0),
        apiKey: body.apiKey || process.env.GEMINI_API_KEY,
        model: body.model || process.env.GEMINI_MODEL || "gemini-4-hydrogen",
      });
      return sendJson(res, 200, { ok: true, plan });
    }

    if (req.method === "POST" && pathname === "/api/lexique") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      addWordToLexique(body.wrongWord, body.rightWord);
      const lex = readJsonSafe(GLOBAL_LEXIQUE_PATH) || { mots: {} };
      return sendJson(res, 200, { ok: true, lexique: lex.mots });
    }

    if (req.method === "POST" && pathname === "/api/save") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      saveProjectState(body.project);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "POST" && pathname === "/api/render-cover") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const format = body.format === "16:9" ? "16:9" : "9:16";
      const saveFinal = Boolean(body.saveFinal);
      const prjDir = body.projectDir || PREVIEWS_DIR;
      const fileName = saveFinal
        ? (format === "16:9" ? "cover_16x9.jpg" : "cover_short_9x16.jpg")
        : `preview_cover_${format === "16:9" ? "16x9" : "9x16"}_${Date.now()}.jpg`;
      const outPath = path.join(saveFinal ? prjDir : PREVIEWS_DIR, fileName);

      if (format === "16:9") generateLongCover16x9(body.spec, outPath);
      else generateShortCover9x16(body.spec, outPath);
      return sendJson(res, 200, { ok: true, coverPath: outPath });
    }

    if (req.method === "POST" && pathname === "/api/render-video") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const state = body.project;
      saveProjectState(state);

      let outVideo = "";
      if (state.kind === "bea-short") {
        const sDir = path.join(state.projectDir, "build", `s${String(state.shortId).padStart(2, "0")}`);
        const previewOut = path.join(sDir, "studio_preview.mp4");
        outVideo = renderBeaShort(state.projectDir, state.shortId, state, previewOut);
        if (body.overwriteFinal && state.renderedTarget && fs.existsSync(path.dirname(state.renderedTarget))) {
          fs.copyFileSync(outVideo, state.renderedTarget);
        }
      } else {
        const previewOut = path.join(state.projectDir, "studio_preview.mp4");
        outVideo = renderStudioVideoFromState(state.projectDir, state, previewOut);
        if (body.overwriteFinal && state.renderedTarget && fs.existsSync(path.dirname(state.renderedTarget))) {
          fs.copyFileSync(outVideo, state.renderedTarget);
        }
      }

      return sendJson(res, 200, { ok: true, videoPath: outVideo });
    }

    const rel = pathname === "/" ? "index.html" : pathname.slice(1);
    const staticPath = path.resolve(PUBLIC_DIR, rel);
    if (staticPath.startsWith(PUBLIC_DIR) && fs.existsSync(staticPath) && fs.statSync(staticPath).isFile()) {
      return streamLocalFile(req, res, staticPath);
    }

    res.writeHead(404);
    res.end("Not found");
  } catch (err) {
    console.error("[Studio V2 Error]", err);
    sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

const PORT = Number(process.env.STUDIO_PORT || 3456);
server.listen(PORT, "127.0.0.1", () => {
  console.log(`\n==================================================`);
  console.log(`  VIDEO STUDIO CORE — Studio Montage Local`);
  console.log(`  Ouvert sur : http://localhost:${PORT}`);
  console.log(`==================================================\n`);
});
