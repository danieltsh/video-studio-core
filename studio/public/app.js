let allProjects = [];
let currentProject = null;
let libraries = { music: [], brolls: [], brandKits: [], captionPresets: {}, lexique: {}, defaults: {} };
let timelineData = { duration: 30, filmstripPath: "", peaks: [] };
let selectedShotIdx = 0;

// Mode d'affichage du stage central : "video" (WYSIWYG interactif), "rendered" (MP4 FFmpeg), "cover"
let activeStageMode = "video";

// État de l'éditeur inline flottant sur le canevas (style OpusClip / Canva)
let inlineEditState = { type: null, index: -1 };
let lastTransitionShotIdx = -1;
let canvasRafId = null;

// Undo / Redo
let undoStack = [];
let redoStack = [];

// Covers
let activeCoverFormat = "9:16";
let coverDebounceTimer = null;
let activeBrollModalTargetIdx = null;
let activeMusicMood = "all";
let activeLibFilter = "all";

// Calendrier Social
let calendarConfig = { timezone: "Europe/Brussels", timezoneLabel: "GMT+01", accounts: [] };
let scheduledPosts = [];
let calViewDate = new Date();
let editingPostId = null;
let selectedSchedAccountIds = new Set();
let schedCustomCoverPath = "";
let schedCustomVideoPath = "";
let expandedCalDays = new Set();

const $ = (id) => document.getElementById(id);

const ASPECT_RATIOS = {
  "9:16": { w: 1080, h: 1920, ratio: 9 / 16, cls: "ratio-9-16" },
  "1:1": { w: 1080, h: 1080, ratio: 1, cls: "ratio-1-1" },
  "16:9": { w: 1920, h: 1080, ratio: 16 / 9, cls: "ratio-16-9" },
  "4:5": { w: 1080, h: 1350, ratio: 4 / 5, cls: "ratio-4-5" },
};

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clamp(min, max, val) {
  return Math.max(min, Math.min(max, Number(val) || 0));
}

function setStatus(text, busy = false) {
  const el = $("statusBadge");
  if (!el) return;
  el.textContent = text;
  el.title = text;
  el.classList.toggle("busy", busy);
}

function mediaUrl(localPath, bust = false) {
  if (!localPath) return "";
  return `/api/media?path=${encodeURIComponent(localPath)}${bust ? `&_t=${Date.now()}` : ""}`;
}

function fmtTimecode(sec) {
  const s = Math.max(0, Number(sec || 0));
  const m = Math.floor(s / 60);
  const r = (s % 60).toFixed(2).padStart(5, "0");
  return `${String(m).padStart(2, "0")}:${r}`;
}

async function apiGet(url) {
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || "Erreur API");
  return data;
}

async function apiPost(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || "Erreur serveur");
  return data;
}

async function uploadFile(file, kind) {
  setStatus(`Import ${file.name}...`, true);
  const res = await fetch(`/api/upload?kind=${encodeURIComponent(kind)}&filename=${encodeURIComponent(file.name)}`, {
    method: "POST",
    body: file,
  });
  const data = await res.json();
  setStatus("Prêt");
  if (!res.ok || !data.ok) throw new Error(data.error || "Échec import");
  return data.path;
}

function pushUndoSnapshot() {
  if (!currentProject) return;
  const snap = JSON.stringify(currentProject);
  if (undoStack.length > 0 && undoStack[undoStack.length - 1] === snap) return;
  undoStack.push(snap);
  if (undoStack.length > 45) undoStack.shift();
  redoStack = [];
  updateUndoButtons();
}

function updateUndoButtons() {
  $("btnUndo").disabled = undoStack.length === 0;
  $("btnRedo").disabled = redoStack.length === 0;
}

function getTimelineDuration() {
  if (!currentProject) return 30;
  const shots = currentProject.shots || [];
  const maxShotEnd = shots.reduce((mx, s) => Math.max(mx, Number(s.endSec || 0)), 0);
  const vidDur = Number($("videoPlayer")?.duration || 0);
  return Math.max(1, maxShotEnd || currentProject.durationSec || vidDur || timelineData.duration || 30);
}

/**
 * Retourne la vidéo brute non brûlée (quand disponible et de même découpage) pour l'édition WYSIWYG propre
 * afin d'éviter les doubles sous-titres fantômes lors de la modification ou suppression !
 */
function getCleanEditableVideoPath(project) {
  if (!project) return "";
  if ((project.kind === "laviedhom-short" || project.kind === "custom-video") && project.sourceVideo) {
    return project.sourceVideo;
  }
  return project.previewVideo || project.sourceVideo || "";
}

function syncStageRenderedButtonVisibility() {
  const btn = $("btnStageRendered");
  if (!btn || !currentProject) return;
  const cleanVid = getCleanEditableVideoPath(currentProject);
  const hasDistinctRendered = Boolean(
    currentProject.previewVideo &&
    cleanVid &&
    currentProject.previewVideo !== cleanVid
  );
  btn.classList.toggle("hidden", !hasDistinctRendered);
}

/* ==================== INIT ==================== */
async function init() {
  setStatus("Chargement Studio V2...", true);
  const [prjRes, libRes, calRes] = await Promise.all([
    apiGet("/api/projects"),
    apiGet("/api/libraries"),
    apiGet("/api/calendar"),
  ]);
  allProjects = prjRes.projects || [];
  libraries = libRes;
  calendarConfig = calRes.config || calendarConfig;
  scheduledPosts = calRes.posts || [];
  updateCalendarBadge();

  populateProjectSelect();
  renderCaptionPresets();
  renderBrandKits();
  bindGlobalEvents();
  setupCanvasResizeObserver();
  renderCalendarMonth();

  if (allProjects.length > 0) {
    await selectProject(allProjects[0].uid);
  } else {
    updateCanvasGeometry();
    setStatus("Prêt — Importe une vidéo pour démarrer");
  }
}

function updateCalendarBadge() {
  const n = (scheduledPosts || []).filter((p) => p.status === "scheduled").length;
  $("calBadgeCount").textContent = String(n);
}

function populateProjectSelect() {
  const filter = $("filterBrand").value;
  const sel = $("projectSelect");
  sel.innerHTML = "";
  const filtered = allProjects.filter((p) => filter === "all" || p.kind === filter);
  for (const p of filtered) {
    const opt = document.createElement("option");
    opt.value = p.uid;
    opt.textContent = `[${p.brand} • ${p.aspect}] ${p.title}`;
    sel.appendChild(opt);
  }
}

async function selectProject(uid) {
  if (!uid) return;
  setStatus("Ouverture du clip...", true);
  closeInlineCanvasEditor();
  const { project } = await apiGet(`/api/project?uid=${encodeURIComponent(uid)}`);
  currentProject = ensureProjectDefaults(project);
  selectedShotIdx = 0;
  lastTransitionShotIdx = -1;
  undoStack = [];
  redoStack = [];
  updateUndoButtons();
  $("projectSelect").value = uid;

  syncStageRenderedButtonVisibility();

  const vid = $("videoPlayer");
  const targetVid = getCleanEditableVideoPath(currentProject);
  if (targetVid) {
    vid.src = mediaUrl(targetVid, true);
    try {
      const tl = await apiGet(`/api/timeline-assets?path=${encodeURIComponent(targetVid)}`);
      timelineData = tl;
    } catch {
      timelineData = { duration: currentProject.durationSec || 30, filmstripPath: "", peaks: Array(90).fill(0.25) };
    }
  } else {
    vid.removeAttribute("src");
    timelineData = { duration: currentProject.durationSec || 30, filmstripPath: "", peaks: Array(90).fill(0.25) };
  }

  setCoverFormat(currentProject.aspect === "16:9" ? "16:9" : "9:16", false);
  setStageMode("video");
  refreshAllEditorViews();
  setStatus("Prêt");
}

function ensureProjectDefaults(p) {
  if (!p) return p;
  p.aspect = ASPECT_RATIOS[p.aspect] ? p.aspect : "9:16";
  p.subtitles = Array.isArray(p.subtitles) ? p.subtitles : [];
  p.brolls = Array.isArray(p.brolls) ? p.brolls : [];
  p.textOverlays = Array.isArray(p.textOverlays) ? p.textOverlays : [];
  p.shots = Array.isArray(p.shots) && p.shots.length > 0
    ? p.shots
    : [{ id: "shot-1", startSec: 0, endSec: p.durationSec || 30, layout: "fill", zoom: 1.04, panX: 50, panY: 30 }];
  p.background = p.background || { style: "none", color: "#0A1520", blurAmount: 24, cornerRadius: 0, padding: 0 };
  p.captionStyle = p.captionStyle || {
    showCaptions: true,
    preset: p.brand === "béa" ? "bea_coral" : "laviedhom_pill",
    font: p.brand === "béa" ? "Poppins ExtraBold" : "Montserrat ExtraBold",
    size: 72,
    uppercase: p.brand !== "béa",
    position: "auto",
  };
  p.brandKit = p.brandKit || {
    id: p.brand === "béa" ? "bea" : "laviedhom",
    accentColor: p.brand === "béa" ? "#F27360" : "#004E7E",
    watermarkTop: p.brand === "béa" ? "ASBL BÉA" : "FRENCH TALK",
    watermarkBottom: p.brand === "béa" ? "ICHEC × ÉCAM" : "LAVIEDHOM",
  };
  p.graphics = p.graphics || { showWatermark: true, posX: 88, posY: 7.5 };
  p.transitions = p.transitions || { auto: false, style: "none", durationSec: 0.22 };
  p.hookRibbon = p.hookRibbon || {
    enabled: false,
    hookStyle: "slanted",
    name: p.speaker || "Dany Laviedhom",
    role: p.title || "",
    startSec: 0.15,
    endSec: 3.0,
  };
  p.insertCard = p.insertCard || {
    enabled: false,
    startSec: 4.5,
    endSec: 7.2,
    eyebrow: "À RETENIR",
    line1: "",
    emphasis: "",
    line2: "",
  };
  p.music = p.music || { enabled: false, path: "", volumeDb: -19, startSec: 0 };
  p.coverShort = p.coverShort || {
    brandStyle: p.brand === "béa" ? "bea" : "laviedhom",
    eyebrow: p.brand === "béa" ? "ASBL BÉA" : "LAVIEDHOM",
    lines: `${(p.title || "TITRE DU SHORT").slice(0, 26)}\n*À RETENIR*`,
    accentColor: p.brand === "béa" ? "#F27360" : "#004E7E",
    bgImage: "",
    centerY: 1260,
    crop: { zoom: 1.05, focusX: 0.5, focusY: 0.32 },
  };
  p.coverLong = p.coverLong || {
    mode: "duo",
    headline: p.title || "TITRE DE LA VIDÉO",
    topics: "MINDSET • ACTION • RÉSILIENCE",
    series: "THE FRENCH TALK",
    byline: "by Daniel",
    accentColor: "#6892AD",
    duoImage: "",
    leftImage: libraries.defaults?.danyPortrait || "",
    rightImage: "",
    duoCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.35 },
    leftCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.32 },
    rightCrop: { zoom: 1.0, focusX: 0.5, focusY: 0.32 },
  };
  return p;
}

function refreshAllEditorViews() {
  if (!currentProject) return;
  syncCanvasToolbarLabels();
  renderCaptionsPane();
  renderMyLibraryPane();
  renderBrandKits();
  renderBrollPane();
  renderHookPane();
  renderTransitionsPane();
  renderTextPane();
  renderGraphicsPane();
  renderAudioPane();
  populateCoverEditors();
  renderBottomTimeline();
  updateCanvasGeometry();
  updateLiveCanvasAll();
}

/* ==================== IMPORT DE VIDÉO BRUTE & CRÉATION PROJET ==================== */
async function createAndOpenProjectFromVideoPath(videoPath, rawName = "") {
  const cleanTitle = String(rawName || videoPath.split(/[\\/]/).pop() || "Nouvelle vidéo")
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .trim();
  setStatus("Création du projet vidéo...", true);
  const res = await apiPost("/api/projects/create-from-video", {
    videoPath,
    title: cleanTitle || "Nouvelle vidéo importée",
    aspect: "9:16",
  });
  if (Array.isArray(res.projects)) {
    allProjects = res.projects;
  } else {
    const prjRes = await apiGet("/api/projects");
    allProjects = prjRes.projects || [];
  }
  const newUid = res.uid || res.project?.uid;
  if ($("filterBrand").value !== "all" && $("filterBrand").value !== "custom-video") {
    $("filterBrand").value = "all";
  }
  populateProjectSelect();
  if (newUid) {
    await selectProject(newUid);
  }
  activateLeftPanel("captions");
  setStatus("Vidéo importée ! Génère les sous-titres Whisper ou clique sur la vidéo.");
}

async function handleImportVideoFile(file) {
  if (!file) return;
  try {
    const uploadedPath = await uploadFile(file, "video");
    libraries = await apiGet("/api/libraries");
    await createAndOpenProjectFromVideoPath(uploadedPath, file.name);
  } catch (err) {
    setStatus("Erreur import vidéo", true);
    alert(`Impossible d'importer la vidéo : ${err.message}`);
  }
}

/* ==================== CANEVAS GÉOMÉTRIE, RATIOS, 8 LAYOUTS & APERÇU LIVE ==================== */
function setupCanvasResizeObserver() {
  const vp = $("canvasViewport");
  if (!vp || typeof ResizeObserver === "undefined") {
    window.addEventListener("resize", () => {
      updateCanvasGeometry();
      updateLiveCanvasAll();
    });
    return;
  }
  const ro = new ResizeObserver(() => {
    updateCanvasGeometry();
    updateLiveCanvasAll();
  });
  ro.observe(vp);
}

function getStageScaleFactor() {
  const wrap = $("videoWrap");
  const aspectCfg = ASPECT_RATIOS[currentProject?.aspect] || ASPECT_RATIOS["9:16"];
  const w = wrap?.clientWidth || 340;
  return w / aspectCfg.w;
}

function updateCanvasGeometry() {
  const wrap = $("videoWrap");
  const vp = $("canvasViewport");
  if (!wrap || !vp) return;

  const aspectKey = ASPECT_RATIOS[currentProject?.aspect] ? currentProject.aspect : "9:16";
  const cfg = ASPECT_RATIOS[aspectKey];

  Object.values(ASPECT_RATIOS).forEach((a) => wrap.classList.remove(a.cls));
  wrap.classList.add(cfg.cls);
  wrap.dataset.aspect = aspectKey;

  const availW = Math.max(220, vp.clientWidth - 28);
  const availH = Math.max(220, vp.clientHeight - 28);

  let w = availH * cfg.ratio;
  let h = availH;
  if (w > availW) {
    w = availW;
    h = availW / cfg.ratio;
  }
  wrap.style.width = `${Math.round(w)}px`;
  wrap.style.height = `${Math.round(h)}px`;
}

function getActiveShotAtTime(t) {
  const shots = currentProject?.shots || [];
  if (!shots.length) return { layout: "fill", panX: 50, panY: 30, zoom: 1.05, idx: 0 };
  const foundIdx = shots.findIndex((s) => t >= Number(s.startSec || 0) && t <= Number(s.endSec || 0) + 0.04);
  if (foundIdx >= 0) return { ...shots[foundIdx], idx: foundIdx };
  const fallbackIdx = clamp(0, shots.length - 1, selectedShotIdx);
  return { ...shots[fallbackIdx], idx: fallbackIdx };
}

/**
 * Applique en direct sur #videoWrap : Background (none/blur/color), Corner, Padding,
 * Color correction, Crop (PanX/PanY/Zoom) et les 8 Layouts OpusClip !
 */
function updateLiveVideoFrameVisuals() {
  if (!currentProject) return;
  const vid = $("videoPlayer");
  const bgLayer = $("canvasBgLayer");
  const blurCvs = $("videoBlurCanvas");
  const inner = $("videoFrameInner");
  const multiCvs = $("multiLayoutCanvas");
  const guideOv = $("layoutGuideOverlay");

  // En mode "MP4 Rendu", on affiche directement la vidéo rendue telle quelle
  if (activeStageMode === "rendered") {
    bgLayer.style.background = "#000";
    blurCvs.classList.add("hidden");
    inner.style.inset = "0px";
    inner.style.borderRadius = "10px";
    vid.style.objectFit = "contain";
    vid.style.objectPosition = "50% 50%";
    vid.style.transform = "none";
    vid.style.filter = "none";
    vid.style.opacity = "1";
    multiCvs.classList.add("hidden");
    guideOv.classList.add("hidden");
    $("canvasInteractiveStage").classList.add("hidden");
    $("liveBrollOverlay").classList.add("hidden");
    return;
  }

  $("canvasInteractiveStage").classList.remove("hidden");

  const scale = getStageScaleFactor();
  const bg = currentProject.background || { style: "none", color: "#0A1520", blurAmount: 24, cornerRadius: 0, padding: 0 };
  const t = vid.currentTime || 0;
  const shot = getActiveShotAtTime(t);
  const rawLayout = String(shot.layout || "fill").toLowerCase();
  const layout = rawLayout === "solo" ? "fill" : (rawLayout === "split_2up" ? "split" : rawLayout);

  const rawPad = Number(shot.padding ?? bg.padding ?? 0);
  const padPx = Math.round(rawPad * scale);
  const radPx = Math.round(Number(bg.cornerRadius || 0) * scale);

  inner.style.inset = `${padPx}px`;
  inner.style.borderRadius = `${radPx > 0 ? radPx : (padPx > 0 ? 6 : 10)}px`;

  // Background layer (None / Color / Blur)
  if (bg.style === "color") {
    bgLayer.style.background = bg.color || "#0A1520";
    blurCvs.classList.add("hidden");
  } else if (bg.style === "blur") {
    bgLayer.style.background = "#05080c";
    const needBgVisible = padPx > 0 || layout === "fit";
    blurCvs.classList.toggle("hidden", !needBgVisible);
    if (needBgVisible) {
      const cssBlur = Math.max(4, Math.round(Number(bg.blurAmount || 24) * 0.45));
      blurCvs.style.filter = `blur(${cssBlur}px) brightness(0.82)`;
      drawBlurCanvasFrame(vid, blurCvs);
    }
  } else {
    bgLayer.style.background = "#05080c";
    blurCvs.classList.add("hidden");
  }

  // Color Correction preview (OFF par défaut = HDR 10-bit natif intact)
  const ccFilter = currentProject.colorCorrection ? "contrast(1.06) brightness(1.02) saturate(1.10)" : "none";
  vid.style.filter = ccFilter;
  multiCvs.style.filter = ccFilter;

  const panX = clamp(0, 100, shot.panX ?? 50);
  const panY = clamp(0, 100, shot.panY ?? 30);
  const zoom = clamp(1.0, 2.5, shot.zoom || 1.05);

  const isMultiLayout = ["split", "three", "four", "pip", "screenshare", "gameplay"].includes(layout);

  if (!isMultiLayout) {
    multiCvs.classList.add("hidden");
    vid.style.opacity = "1";
    if (layout === "fit") {
      vid.style.objectFit = "contain";
      vid.style.objectPosition = "50% 50%";
      vid.style.transformOrigin = `${panX}% ${panY}%`;
      vid.style.transform = zoom > 1.06 ? `scale(${zoom})` : "none";
      inner.style.background = bg.style === "blur" ? "transparent" : (bg.style === "color" ? (bg.color || "#0A1520") : "#05080c");
      renderLayoutGuideOverlay("fit");
    } else {
      vid.style.objectFit = "cover";
      vid.style.objectPosition = `${panX}% ${panY}%`;
      vid.style.transformOrigin = `${panX}% ${panY}%`;
      vid.style.transform = `scale(${zoom})`;
      inner.style.background = "#000";
      guideOv.classList.add("hidden");
    }
  } else {
    inner.style.background = "#05080c";
    const drawn = drawMultiLayoutCanvas(vid, multiCvs, layout, shot, bg);
    multiCvs.classList.toggle("hidden", !drawn);
    vid.style.opacity = drawn ? "0.001" : "1";
    renderLayoutGuideOverlay(layout);
  }
}

function drawBlurCanvasFrame(vid, cvs) {
  if (!vid || vid.readyState < 2 || !vid.videoWidth) return;
  if (cvs.width !== 160 || cvs.height !== 160) {
    cvs.width = 160;
    cvs.height = 160;
  }
  const ctx = cvs.getContext("2d");
  if (!ctx) return;
  try {
    ctx.drawImage(vid, 0, 0, cvs.width, cvs.height);
  } catch {
    // ignore cross-frame read race
  }
}

function drawCroppedRegion(ctx, vid, dx, dy, dw, dh, fx = 0.5, fy = 0.3, zoom = 1.05) {
  const sw = vid.videoWidth;
  const sh = vid.videoHeight;
  if (!sw || !sh || dw <= 0 || dh <= 0) return;
  const targetRatio = dw / dh;
  let baseW, baseH;
  if (sw / sh > targetRatio) {
    baseH = sh;
    baseW = sh * targetRatio;
  } else {
    baseW = sw;
    baseH = sw / targetRatio;
  }
  const cw = Math.max(8, Math.min(sw, baseW / zoom));
  const ch = Math.max(8, Math.min(sh, baseH / zoom));
  const cx = clamp(0, sw - cw, (sw - cw) * fx);
  const cy = clamp(0, sh - ch, (sh - ch) * fy);
  ctx.drawImage(vid, cx, cy, cw, ch, dx, dy, dw, dh);
}

function drawMultiLayoutCanvas(vid, cvs, layout, shot, bg) {
  if (!vid || vid.readyState < 2 || !vid.videoWidth) return false;
  const w = Math.max(200, cvs.clientWidth * (window.devicePixelRatio > 1 ? 1.5 : 1));
  const h = Math.max(200, cvs.clientHeight * (window.devicePixelRatio > 1 ? 1.5 : 1));
  if (cvs.width !== Math.round(w) || cvs.height !== Math.round(h)) {
    cvs.width = Math.round(w);
    cvs.height = Math.round(h);
  }
  const ctx = cvs.getContext("2d");
  if (!ctx) return false;
  const W = cvs.width;
  const H = cvs.height;
  const panX = clamp(0, 100, shot.panX ?? 50) / 100;
  const panY = clamp(0, 100, shot.panY ?? 30) / 100;
  const zoom = clamp(1.0, 2.5, shot.zoom || 1.05);
  const sepColor = bg?.style === "color" ? (bg.color || "#004E7E") : (currentProject?.brandKit?.accentColor || "#004E7E");

  ctx.fillStyle = "#080e16";
  ctx.fillRect(0, 0, W, H);

  try {
    if (layout === "split") {
      const gap = 4;
      const hPane = Math.floor((H - gap) / 2);
      const fx1 = Number(shot.splitLeftX ?? 26) / 100;
      const fx2 = Number(shot.splitRightX ?? 74) / 100;
      drawCroppedRegion(ctx, vid, 0, 0, W, hPane, fx1, 0.28, zoom);
      ctx.fillStyle = sepColor;
      ctx.fillRect(0, hPane, W, gap);
      drawCroppedRegion(ctx, vid, 0, hPane + gap, W, H - hPane - gap, fx2, 0.28, zoom);
    } else if (layout === "three") {
      const h1 = Math.floor(H / 3);
      drawCroppedRegion(ctx, vid, 0, 0, W, h1 - 1, 0.22, 0.28, 1.12);
      drawCroppedRegion(ctx, vid, 0, h1 + 1, W, h1 - 2, 0.50, 0.32, 1.02);
      drawCroppedRegion(ctx, vid, 0, h1 * 2 + 1, W, H - h1 * 2 - 1, 0.78, 0.28, 1.12);
    } else if (layout === "four") {
      const qw = Math.floor(W / 2);
      const qh = Math.floor(H / 2);
      drawCroppedRegion(ctx, vid, 0, 0, qw - 1, qh - 1, 0.20, 0.25, 1.18);
      drawCroppedRegion(ctx, vid, qw + 1, 0, W - qw - 1, qh - 1, 0.80, 0.25, 1.18);
      drawCroppedRegion(ctx, vid, 0, qh + 1, qw - 1, H - qh - 1, 0.35, 0.40, 1.05);
      drawCroppedRegion(ctx, vid, qw + 1, qh + 1, W - qw - 1, H - qh - 1, 0.65, 0.40, 1.05);
    } else if (layout === "pip") {
      drawCroppedRegion(ctx, vid, 0, 0, W, H, 0.5, 0.4, 1.0);
      const pipW = Math.round(W * 0.34);
      const pipH = Math.round(pipW * 1.15);
      const px = W - pipW - Math.round(W * 0.04);
      const py = H - pipH - Math.round(H * 0.18);
      ctx.fillStyle = sepColor;
      ctx.fillRect(px - 3, py - 3, pipW + 6, pipH + 6);
      drawCroppedRegion(ctx, vid, px, py, pipW, pipH, panX, panY, 1.35);
    } else if (layout === "screenshare") {
      const topH = Math.round(H * 0.62);
      const sw = vid.videoWidth;
      const sh = vid.videoHeight;
      const sRatio = Math.min(W / sw, topH / sh);
      const dw = sw * sRatio;
      const dh = sh * sRatio;
      ctx.drawImage(vid, 0, 0, sw, sh, (W - dw) / 2, (topH - dh) / 2, dw, dh);
      ctx.fillStyle = sepColor;
      ctx.fillRect(0, topH - 2, W, 3);
      drawCroppedRegion(ctx, vid, 0, topH + 1, W, H - topH - 1, panX, 0.28, 1.25);
    } else if (layout === "gameplay") {
      const topH = Math.round(H * 0.45);
      drawCroppedRegion(ctx, vid, 0, 0, W, topH - 1, panX, 0.26, 1.28);
      ctx.fillStyle = sepColor;
      ctx.fillRect(0, topH - 1, W, 3);
      drawCroppedRegion(ctx, vid, 0, topH + 2, W, H - topH - 2, 0.5, 0.55, 1.0);
    }
    return true;
  } catch {
    return false;
  }
}

function renderLayoutGuideOverlay(layout) {
  const guide = $("layoutGuideOverlay");
  if (!guide) return;
  if (!layout || layout === "fill") {
    guide.classList.add("hidden");
    guide.innerHTML = "";
    return;
  }
  guide.classList.remove("hidden");
  const labels = {
    fit: "FIT • Entier",
    split: "SPLIT • 2 Speakers",
    three: "THREE • 3 Bandes",
    four: "FOUR • Grille 2×2",
    pip: "PiP • Médaillon",
    screenshare: "SCREENSHARE • 62/38",
    gameplay: "GAMEPLAY • 45/55",
  };
  let linesHtml = `<span class="layout-guide-badge">${labels[layout] || layout.toUpperCase()}</span>`;
  if (layout === "split") {
    linesHtml += `<div style="position:absolute;left:0;right:0;top:50%;height:2px;background:rgba(58,160,235,0.65);"></div>`;
  } else if (layout === "three") {
    linesHtml += `<div style="position:absolute;left:0;right:0;top:33.33%;height:1.5px;background:rgba(58,160,235,0.55);"></div>
                  <div style="position:absolute;left:0;right:0;top:66.66%;height:1.5px;background:rgba(58,160,235,0.55);"></div>`;
  } else if (layout === "four") {
    linesHtml += `<div style="position:absolute;left:0;right:0;top:50%;height:1.5px;background:rgba(58,160,235,0.55);"></div>
                  <div style="position:absolute;top:0;bottom:0;left:50%;width:1.5px;background:rgba(58,160,235,0.55);"></div>`;
  } else if (layout === "pip") {
    linesHtml += `<div style="position:absolute;right:4%;bottom:18%;width:34%;height:22%;border:2px dashed rgba(58,160,235,0.75);border-radius:6px;"></div>`;
  } else if (layout === "screenshare") {
    linesHtml += `<div style="position:absolute;left:0;right:0;top:62%;height:2px;background:rgba(58,160,235,0.65);"></div>`;
  } else if (layout === "gameplay") {
    linesHtml += `<div style="position:absolute;left:0;right:0;top:45%;height:2px;background:rgba(58,160,235,0.65);"></div>`;
  }
  guide.innerHTML = linesHtml;
}

/* ==================== CALQUES INTERACTIFS WYSIWYG SUR LA VIDÉO ==================== */
function makeWysiwygInteractive(el, { getPos, setPos, onClick }) {
  el.onpointerdown = (e) => {
    if (e.button !== 0) return;
    if (e.target.isContentEditable && document.activeElement === e.target) return;
    e.stopPropagation();

    const stage = $("canvasInteractiveStage");
    const rect = stage.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = getPos();
    let moved = false;
    let snapshotSaved = false;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) {
        moved = true;
        $("videoPlayer").pause();
        if (!snapshotSaved) {
          pushUndoSnapshot();
          snapshotSaved = true;
        }
        el.classList.add("is-dragging");
      }
      if (moved) {
        const nx = Number(clamp(5, 95, orig.x + (dx / Math.max(1, rect.width)) * 100).toFixed(1));
        const ny = Number(clamp(5, 95, orig.y + (dy / Math.max(1, rect.height)) * 100).toFixed(1));
        setPos(nx, ny);
        el.style.left = `${nx}%`;
        el.style.top = `${ny}%`;
      }
    };

    const onUp = (ev) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      el.classList.remove("is-dragging");
      if (!moved && onClick) {
        onClick(ev);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
}

function updateLiveCanvasAll() {
  if (!currentProject) return;
  updateLiveVideoFrameVisuals();
  if (activeStageMode !== "rendered") {
    renderInteractiveCanvasLayers();
  }
}

function renderInteractiveCanvasLayers() {
  if (!currentProject) return;
  const vid = $("videoPlayer");
  const t = vid.currentTime || 0;
  const scale = getStageScaleFactor();
  const brandAccent = currentProject.brandKit?.accentColor || "#004E7E";

  // 0. B-Roll live preview
  const brollImg = $("liveBrollOverlay");
  const activeBrollIdx = (currentProject.brolls || []).findIndex(
    (b) => b.imagePath && t >= Number(b.startSec ?? 0) && t <= Number(b.endSec ?? 0)
  );
  if (activeBrollIdx >= 0) {
    const b = currentProject.brolls[activeBrollIdx];
    const wantSrc = mediaUrl(b.imagePath);
    if (brollImg.dataset.rawPath !== b.imagePath) {
      brollImg.src = wantSrc;
      brollImg.dataset.rawPath = b.imagePath;
    }
    brollImg.className = `live-broll-overlay ${b.mode === "card_overlay" ? "mode-card" : "mode-fullscreen"}`;
    brollImg.style.borderColor = brandAccent;
    brollImg.onclick = (e) => {
      e.stopPropagation();
      vid.pause();
      activateLeftPanel("broll");
      openInlineCanvasEditor("broll", activeBrollIdx);
    };
  } else {
    brollImg.classList.add("hidden");
  }

  // 1. Watermark cliquable & glissable
  const wmEl = $("liveWatermarkLayer");
  const showWm = currentProject.graphics?.showWatermark !== false &&
    (currentProject.brandKit?.watermarkTop || currentProject.brandKit?.watermarkBottom);
  if (showWm) {
    wmEl.classList.remove("hidden");
    const wx = currentProject.graphics?.posX ?? 86;
    const wy = currentProject.graphics?.posY ?? 8;
    wmEl.style.left = `${wx}%`;
    wmEl.style.top = `${wy}%`;
    wmEl.classList.toggle("is-selected", inlineEditState.type === "watermark");
    if (!wmEl.contains(document.activeElement)) {
      const fTop = Math.max(9, Math.round(23 * scale));
      const fBot = Math.max(8, Math.round(17 * scale));
      wmEl.innerHTML = `
        <div class="wm-line-top" style="font-size:${fTop}px;">${escHtml(currentProject.brandKit?.watermarkTop || "")}</div>
        ${currentProject.brandKit?.watermarkBottom ? `<div class="wm-line-bot" style="font-size:${fBot}px;">${escHtml(currentProject.brandKit.watermarkBottom)}</div>` : ""}
      `;
    }
    makeWysiwygInteractive(wmEl, {
      getPos: () => ({ x: currentProject.graphics?.posX ?? 86, y: currentProject.graphics?.posY ?? 8 }),
      setPos: (nx, ny) => {
        currentProject.graphics = { ...(currentProject.graphics || {}), posX: nx, posY: ny };
      },
      onClick: () => {
        vid.pause();
        activateLeftPanel("graphics");
        openInlineCanvasEditor("watermark", 0);
      },
    });
  } else {
    wmEl.classList.add("hidden");
  }

  // 2. Hook Ribbon (0-3s) cliquable & glissable
  const hookEl = $("liveHookLayer");
  const isBea = currentProject.kind === "bea-short";
  const hr = currentProject.hookRibbon || {};
  const showLvhHook = !isBea && hr.enabled && (hr.name || hr.role) &&
    ((t >= Number(hr.startSec ?? 0.15) && t <= Number(hr.endSec ?? 3.0)) || inlineEditState.type === "hook");
  const showBeaHook = isBea && (currentProject.hookLines || []).length > 0 &&
    (t <= 2.8 || inlineEditState.type === "hook");

  if (showLvhHook || showBeaHook) {
    hookEl.classList.remove("hidden");
    const defaultHx = hr.hookStyle === "slanted" && !isBea ? 38 : 50;
    const hx = hr.posX ?? defaultHx;
    const hy = hr.posY ?? 12;
    hookEl.style.left = `${hx}%`;
    hookEl.style.top = `${hy}%`;
    hookEl.classList.toggle("is-selected", inlineEditState.type === "hook");

    if (!hookEl.contains(document.activeElement)) {
      if (isBea) {
        const fBea = Math.max(12, Math.round(42 * scale));
        const htmlLines = (currentProject.hookLines || []).map((ln) =>
          escHtml(ln).replace(/\*([^*]+)\*/g, `<span style="background:#F27360;color:#fff;padding:1px 6px;border-radius:5px;">$1</span>`)
        ).join("<br/>");
        hookEl.innerHTML = `<div class="hook-glass-wrap" style="border-color:#F27360;font-size:${fBea}px;font-weight:900;color:#fff;line-height:1.2;">${htmlLines}</div>`;
      } else {
        const fMain = Math.max(11, Math.round(36 * scale));
        const fSub = Math.max(9, Math.round(21 * scale));
        const st = hr.hookStyle || "slanted";
        if (st === "glass") {
          hookEl.innerHTML = `
            <div class="hook-glass-wrap" style="border-color:${brandAccent};">
              <div style="color:#fff;font-weight:900;font-size:${fMain}px;text-transform:uppercase;">${escHtml(hr.name)}</div>
              ${hr.role ? `<div style="color:#9ec8e8;font-weight:700;font-size:${fSub}px;text-transform:uppercase;margin-top:2px;">${escHtml(hr.role)}</div>` : ""}
            </div>
          `;
        } else if (st === "highlighter") {
          hookEl.innerHTML = `
            <div class="hook-highlighter-wrap">
              <div class="hook-hl-pill" style="background:${brandAccent};font-size:${fMain}px;">${escHtml(hr.name)}</div>
              ${hr.role ? `<div class="hook-hl-sub" style="font-size:${fSub}px;">${escHtml(hr.role)}</div>` : ""}
            </div>
          `;
        } else {
          hookEl.innerHTML = `
            <div class="hook-slanted-wrap">
              <div class="hook-slanted-top" style="font-size:${fMain}px;">${escHtml(hr.name)}</div>
              ${hr.role ? `<div class="hook-slanted-bot" style="background:${brandAccent};font-size:${fSub}px;">${escHtml(hr.role)}</div>` : ""}
            </div>
          `;
        }
      }
    }

    makeWysiwygInteractive(hookEl, {
      getPos: () => ({ x: hr.posX ?? defaultHx, y: hr.posY ?? 12 }),
      setPos: (nx, ny) => {
        currentProject.hookRibbon = { ...(currentProject.hookRibbon || {}), posX: nx, posY: ny };
      },
      onClick: () => {
        vid.pause();
        activateLeftPanel("hook");
        openInlineCanvasEditor("hook", 0);
      },
    });
  } else {
    hookEl.classList.add("hidden");
  }

  // 3. Text Overlays cliquables & glissables
  const tovContainer = $("liveTextOverlaysContainer");
  if (!tovContainer.contains(document.activeElement)) {
    tovContainer.innerHTML = "";
    (currentProject.textOverlays || []).forEach((ov, idx) => {
      const isEditingThis = inlineEditState.type === "textOverlay" && inlineEditState.index === idx;
      const inTime = t >= Number(ov.startSec ?? 0) && t <= Number(ov.endSec ?? 4);
      if (!ov.text && !isEditingThis) return;
      if (!inTime && !isEditingThis) return;

      const el = document.createElement("div");
      el.className = `wysiwyg-item wysiwyg-text-ov ${isEditingThis ? "is-selected" : ""}`;
      const defX = ov.preset === "nametag" ? 34 : 50;
      const ox = ov.posX ?? defX;
      const oy = ov.posY ?? 22;
      el.style.left = `${ox}%`;
      el.style.top = `${oy}%`;
      const col = ov.color || brandAccent;
      const baseSz = Number(ov.fontSize || (ov.preset === "nametag" ? 30 : ov.preset === "location" ? 24 : 40));
      const pxSz = Math.max(11, Math.round(baseSz * scale));
      const fontFam = ov.fontFamily || "Montserrat, Inter, sans-serif";

      if (ov.preset === "nametag") {
        el.innerHTML = `
          <div class="tov-nametag" style="font-family:${fontFam};">
            <div class="tov-nametag-bar" style="background:${col};"></div>
            <div class="tov-nametag-body">
              <div style="color:#fff;font-weight:900;font-size:${pxSz}px;text-transform:uppercase;">${escHtml(ov.text || "NOM")}</div>
              ${ov.subtext ? `<div style="color:#a7c1d1;font-weight:600;font-size:${Math.max(9, Math.round(pxSz * 0.66))}px;">${escHtml(ov.subtext)}</div>` : ""}
            </div>
          </div>
        `;
      } else if (ov.preset === "location") {
        el.innerHTML = `
          <div class="tov-location" style="border-color:${col};font-size:${pxSz}px;font-family:${fontFam};">
            <span class="tov-loc-dot" style="background:${col};"></span>
            <span>${escHtml(ov.text || "LIEU")}</span>
          </div>
        `;
      } else {
        el.innerHTML = `
          <div class="tov-headline" style="background:${col};font-size:${pxSz}px;font-family:${fontFam};">
            ${escHtml(ov.text || "TEXTE")}
          </div>
        `;
      }

      makeWysiwygInteractive(el, {
        getPos: () => ({ x: ov.posX ?? defX, y: ov.posY ?? 22 }),
        setPos: (nx, ny) => { ov.posX = nx; ov.posY = ny; },
        onClick: () => {
          vid.pause();
          activateLeftPanel("text");
          openInlineCanvasEditor("textOverlay", idx);
        },
      });
      tovContainer.appendChild(el);
    });
  }

  // 4. Carte Insert Plein Écran cliquable
  const insEl = $("liveInsertCardLayer");
  const ins = currentProject.insertCard || {};
  const insActive = ins.enabled && (
    (t >= Number(ins.startSec ?? 4.5) && t <= Number(ins.endSec ?? 7.2)) ||
    inlineEditState.type === "insert"
  );
  if (insActive) {
    insEl.classList.remove("hidden");
    if (!insEl.contains(document.activeElement)) {
      const fEye = Math.max(9, Math.round(25 * scale));
      const fL1 = Math.max(14, Math.round(52 * scale));
      const fEmp = Math.max(16, Math.round(60 * scale));
      const fL2 = Math.max(12, Math.round(44 * scale));
      insEl.innerHTML = `
        <div class="ins-bar-top" style="background:${brandAccent};"></div>
        <div style="display:flex;flex-direction:column;align-items:center;gap:${Math.max(4, Math.round(10 * scale))}px;">
          <div style="color:#a7c1d1;font-weight:800;font-size:${fEye}px;letter-spacing:3px;text-transform:uppercase;">${escHtml(ins.eyebrow || "À RETENIR")}</div>
          <div style="width:${Math.max(36, Math.round(110 * scale))}px;height:3px;border-radius:2px;background:${brandAccent};"></div>
          ${ins.line1 ? `<div style="color:#fff;font-weight:900;font-size:${fL1}px;text-transform:uppercase;margin-top:4px;">${escHtml(ins.line1)}</div>` : ""}
          ${ins.emphasis ? `<div style="background:${brandAccent};color:#fff;font-weight:900;font-size:${fEmp}px;padding:4px 16px;border-radius:9px;text-transform:uppercase;">${escHtml(ins.emphasis)}</div>` : ""}
          ${ins.line2 ? `<div style="color:#fff;font-weight:800;font-size:${fL2}px;text-transform:uppercase;">${escHtml(ins.line2)}</div>` : ""}
        </div>
        <div class="ins-bar-bot" style="background:${brandAccent};"></div>
      `;
    }
    insEl.onclick = (e) => {
      e.stopPropagation();
      vid.pause();
      activateLeftPanel("text");
      openInlineCanvasEditor("insert", 0);
    };
  } else {
    insEl.classList.add("hidden");
  }

  // 5. Sous-titre actif WYSIWYG (cliquable pour édition directe + glissable verticalement/horizontalement)
  const banner = $("liveSubBanner");
  const addSubHoverBtn = $("btnAddSubAtTimeHover");
  const subs = currentProject.subtitles || [];
  const activeIdx = subs.findIndex((s) => t >= Number(s.startSec ?? 0) && t <= Number(s.endSec ?? 0));
  const showCaps = currentProject.captionStyle?.showCaptions !== false;

  if (showCaps && !insActive && activeIdx >= 0) {
    const sub = subs[activeIdx];
    const cs = currentProject.captionStyle || {};
    const presetCfg = {
      ...(libraries.captionPresets?.[cs.preset] || {
        font: "Montserrat ExtraBold",
        size: 72,
        textColor: "#FFFFFF",
        outlineColor: "#0A1520",
        outlinePx: 5,
        uppercase: true,
        boxMode: "word_pill",
      }),
      ...cs,
    };

    const shot = getActiveShotAtTime(t);
    const inSplit = (shot.layout === "split" || shot.layout === "split_2up") && (presetCfg.position || "auto") === "auto";
    const defaultY = presetCfg.position === "top"
      ? 22
      : presetCfg.position === "middle"
        ? 52
        : (presetCfg.position === "custom" && presetCfg.customY != null)
          ? Number(presetCfg.customY)
          : (inSplit ? 53.5 : 71);

    const sx = sub.posX ?? presetCfg.customX ?? 50;
    const sy = sub.posY ?? defaultY;
    banner.style.left = `${sx}%`;
    banner.style.top = `${sy}%`;

    const fontPx = Math.max(13, Math.round(Number(presetCfg.size || 72) * scale * 0.78));
    const fontFam = String(presetCfg.font || "").toLowerCase().includes("poppins")
      ? '"Poppins", Inter, sans-serif'
      : '"Montserrat", Inter, sans-serif';
    banner.style.fontFamily = fontFam;
    banner.style.fontSize = `${fontPx}px`;
    banner.style.color = presetCfg.textColor || "#FFFFFF";

    const outCol = presetCfg.outlineColor || "#0A1520";
    const isBackdrop = presetCfg.boxMode === "full_backdrop";
    banner.classList.toggle("has-backdrop", isBackdrop);
    banner.style.textShadow = isBackdrop
      ? "none"
      : `-2px -2px 0 ${outCol}, 2px -2px 0 ${outCol}, -2px 2px 0 ${outCol}, 2px 2px 0 ${outCol}, 0 3px 8px rgba(0,0,0,0.65)`;

    const isSelectedSub = inlineEditState.type === "subtitle" && inlineEditState.index === activeIdx;
    banner.classList.toggle("is-selected", isSelectedSub);

    if (!banner.contains(document.activeElement)) {
      let rawText = String(sub.text || "");
      if (presetCfg.uppercase !== false) rawText = rawText.toUpperCase();
      const words = rawText.trim().split(/\s+/).filter(Boolean);
      const empClean = String(sub.emphasisWord || "").toUpperCase().replace(/[.,!?;:«»"…]/g, "").trim();

      banner.innerHTML = words.map((w) => {
        const wClean = w.toUpperCase().replace(/[.,!?;:«»"…]/g, "").trim();
        const isEmp = Boolean(empClean && wClean === empClean);
        if (isEmp && presetCfg.boxMode === "word_pill") {
          return `<span class="sub-word-token pill-accent" style="background:${brandAccent};color:#fff;">${escHtml(w)}</span>`;
        }
        if (isEmp && presetCfg.boxMode === "word_color") {
          return `<span class="sub-word-token" style="color:${brandAccent};">${escHtml(w)}</span>`;
        }
        return `<span class="sub-word-token">${escHtml(w)}</span>`;
      }).join(" ");
    }

    banner.classList.remove("hidden");
    addSubHoverBtn.classList.add("hidden");

    makeWysiwygInteractive(banner, {
      getPos: () => ({ x: sx, y: sy }),
      setPos: (nx, ny) => {
        currentProject.captionStyle = {
          ...(currentProject.captionStyle || {}),
          position: "custom",
          customX: nx,
          customY: ny,
        };
        $("capPosSelect").value = "custom";
      },
      onClick: () => {
        vid.pause();
        activateLeftPanel("captions");
        scrollSubtitleRowIntoView(activeIdx);
        openInlineCanvasEditor("subtitle", activeIdx);
      },
    });
  } else {
    banner.classList.add("hidden");
    if (showCaps && !insActive) {
      addSubHoverBtn.classList.remove("hidden");
      addSubHoverBtn.classList.toggle("always-visible", subs.length === 0 || vid.paused);
    } else {
      addSubHoverBtn.classList.add("hidden");
    }
  }

  // Highlight de la ligne active dans la liste et la timeline
  document.querySelectorAll(".sub-row").forEach((r) => {
    r.classList.toggle("active-cue", Number(r.dataset.subIdx) === activeIdx);
  });
  document.querySelectorAll(".tl-sub-pill").forEach((p) => {
    p.classList.toggle("active", Number(p.dataset.subIdx) === activeIdx);
  });
}

/* ==================== ÉDITEUR INLINE DIRECT SUR LA VIDÉO (STYLE OPUSCLIP) ==================== */
function closeInlineCanvasEditor() {
  inlineEditState = { type: null, index: -1 };
  const box = $("inlineCanvasEditor");
  if (box) {
    box.classList.add("hidden");
    box.innerHTML = "";
  }
  updateLiveCanvasAll();
}

function openInlineCanvasEditor(type, index = 0) {
  if (!currentProject) return;
  inlineEditState = { type, index };
  const box = $("inlineCanvasEditor");
  box.classList.remove("hidden");
  box.onclick = (e) => e.stopPropagation();

  if (type === "subtitle") {
    const sub = currentProject.subtitles?.[index];
    if (!sub) return closeInlineCanvasEditor();
    const accent = currentProject.brandKit?.accentColor || "#004E7E";

    box.innerHTML = `
      <div class="inline-editor-head">
        <span>✎ Sous-titre (${fmtTimecode(sub.startSec)} – ${fmtTimecode(sub.endSec)})</span>
        <button type="button" class="btn btn-ghost btn-xs" id="inlCloseBtn">✕</button>
      </div>
      <input type="text" class="input" id="inlSubText" value="${escHtml(sub.text || "")}" placeholder="Texte du sous-titre..." />
      <div>
        <div style="font-size:10px;color:#8ea3ba;margin-bottom:4px;">Clique sur un mot pour activer la pilule couleur :</div>
        <div id="inlSubPills" class="sub-words-pills"></div>
      </div>
      <div class="row-between">
        <div class="row-gap">
          <input type="color" id="inlSubAccent" class="color-picker" style="width:36px;height:28px;" value="${accent}" title="Couleur pilule" />
          <input type="number" id="inlSubSize" class="sub-num-inp" min="36" max="110" value="${currentProject.captionStyle?.size || 72}" title="Taille police (px)" />
        </div>
        <div class="row-gap">
          <button type="button" class="btn btn-secondary btn-xs" id="inlAddSubAfter">+ Après</button>
          <button type="button" class="btn btn-danger btn-xs" id="inlDeleteSub">🗑 Supprimer</button>
        </div>
      </div>
    `;

    const pillsDiv = $("inlSubPills");
    const refreshInlPills = () => {
      renderWordPills(pillsDiv, sub, () => {
        renderSubtitlesList();
        updateLiveCanvasAll();
        refreshInlPills();
      });
    };
    refreshInlPills();

    const txtInp = $("inlSubText");
    txtInp.onfocus = () => pushUndoSnapshot();
    txtInp.oninput = (e) => {
      sub.text = e.target.value;
      renderSubtitlesList();
      renderBottomTimeline();
      updateLiveCanvasAll();
      refreshInlPills();
    };
    txtInp.onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); closeInlineCanvasEditor(); }
      if (e.key === "Escape") { e.preventDefault(); closeInlineCanvasEditor(); }
    };

    $("inlSubAccent").oninput = (e) => {
      currentProject.brandKit = { ...(currentProject.brandKit || {}), accentColor: e.target.value };
      $("capAccentColor").value = e.target.value;
      updateLiveCanvasAll();
    };
    $("inlSubSize").oninput = (e) => {
      const sz = clamp(36, 110, e.target.value);
      currentProject.captionStyle = { ...(currentProject.captionStyle || {}), size: sz };
      $("capSizeInput").value = sz;
      updateLiveCanvasAll();
    };
    $("inlAddSubAfter").onclick = () => {
      const newIdx = insertSubtitleAtTime(Number((Number(sub.endSec || 0) + 0.05).toFixed(2)), "SUITE DU TEXTE");
      seekVideo(currentProject.subtitles[newIdx].startSec + 0.05);
      openInlineCanvasEditor("subtitle", newIdx);
    };
    $("inlDeleteSub").onclick = () => {
      deleteSubtitleByIndex(index);
      closeInlineCanvasEditor();
    };
    $("inlCloseBtn").onclick = closeInlineCanvasEditor;

    updateLiveCanvasAll();
    setTimeout(() => { txtInp.focus(); txtInp.select(); }, 20);
    return;
  }

  if (type === "hook") {
    const isBea = currentProject.kind === "bea-short";
    if (isBea) {
      box.innerHTML = `
        <div class="inline-editor-head">
          <span>⚡ Hook ASBL béa (*mot* = corail)</span>
          <button type="button" class="btn btn-ghost btn-xs" id="inlCloseBtn">✕</button>
        </div>
        <textarea id="inlBeaHookTxt" rows="2" class="input">${escHtml((currentProject.hookLines || []).join("\n"))}</textarea>
      `;
      const ta = $("inlBeaHookTxt");
      ta.onfocus = () => pushUndoSnapshot();
      ta.oninput = (e) => {
        currentProject.hookLines = e.target.value.split(/\r?\n/).filter(Boolean);
        renderHookPane();
        updateLiveCanvasAll();
      };
      $("inlCloseBtn").onclick = closeInlineCanvasEditor;
      setTimeout(() => ta.focus(), 20);
      return;
    }

    const hr = currentProject.hookRibbon;
    box.innerHTML = `
      <div class="inline-editor-head">
        <span>⚡ Éditer le Hook sur la vidéo</span>
        <button type="button" class="btn btn-ghost btn-xs" id="inlCloseBtn">✕</button>
      </div>
      <input type="text" class="input" id="inlHookName" value="${escHtml(hr.name || "")}" placeholder="Ligne principale" />
      <input type="text" class="input" id="inlHookRole" value="${escHtml(hr.role || "")}" placeholder="Sous-titre / Rôle" />
      <div class="row-between">
        <select id="inlHookStyle" class="select-compact">
          <option value="slanted" ${hr.hookStyle === "slanted" ? "selected" : ""}>Slanted</option>
          <option value="highlighter" ${hr.hookStyle === "highlighter" ? "selected" : ""}>Highlighter</option>
          <option value="glass" ${hr.hookStyle === "glass" ? "selected" : ""}>Glass Card</option>
        </select>
        <input type="color" id="inlHookColor" class="color-picker" style="width:36px;height:28px;" value="${currentProject.brandKit?.accentColor || "#004E7E"}" />
        <button type="button" class="btn btn-danger btn-xs" id="inlHookDel">🗑 Masquer</button>
      </div>
    `;
    $("inlHookName").onfocus = () => pushUndoSnapshot();
    $("inlHookName").oninput = (e) => {
      hr.name = e.target.value;
      renderHookPane();
      renderBottomTimeline();
      updateLiveCanvasAll();
    };
    $("inlHookRole").onfocus = () => pushUndoSnapshot();
    $("inlHookRole").oninput = (e) => {
      hr.role = e.target.value;
      renderHookPane();
      updateLiveCanvasAll();
    };
    $("inlHookStyle").onchange = (e) => {
      pushUndoSnapshot();
      hr.hookStyle = e.target.value;
      renderHookPane();
      updateLiveCanvasAll();
    };
    $("inlHookColor").oninput = (e) => {
      currentProject.brandKit.accentColor = e.target.value;
      $("capAccentColor").value = e.target.value;
      updateLiveCanvasAll();
    };
    $("inlHookDel").onclick = () => {
      pushUndoSnapshot();
      hr.enabled = false;
      renderHookPane();
      renderBottomTimeline();
      closeInlineCanvasEditor();
    };
    $("inlCloseBtn").onclick = closeInlineCanvasEditor;
    updateLiveCanvasAll();
    setTimeout(() => $("inlHookName").focus(), 20);
    return;
  }

  if (type === "textOverlay") {
    const ov = currentProject.textOverlays?.[index];
    if (!ov) return closeInlineCanvasEditor();
    const col = ov.color || currentProject.brandKit?.accentColor || "#004E7E";

    box.innerHTML = `
      <div class="inline-editor-head">
        <span>T Bandeau Texte (${fmtTimecode(ov.startSec)} – ${fmtTimecode(ov.endSec)})</span>
        <button type="button" class="btn btn-ghost btn-xs" id="inlCloseBtn">✕</button>
      </div>
      <input type="text" class="input" id="inlOvText" value="${escHtml(ov.text || "")}" placeholder="Texte principal" />
      <input type="text" class="input ${ov.preset === "nametag" ? "" : "hidden"}" id="inlOvSub" value="${escHtml(ov.subtext || "")}" placeholder="Sous-titre (Name tag)" />
      <div class="row-between">
        <div class="row-gap">
          <select id="inlOvPreset" class="select-compact">
            <option value="headline" ${ov.preset === "headline" ? "selected" : ""}>Headline</option>
            <option value="nametag" ${ov.preset === "nametag" ? "selected" : ""}>Name tag</option>
            <option value="location" ${ov.preset === "location" ? "selected" : ""}>Location</option>
          </select>
          <select id="inlOvFont" class="select-compact" title="Police">
            <option value="Montserrat, sans-serif" ${(ov.fontFamily || "").includes("Poppins") ? "" : "selected"}>Montserrat</option>
            <option value="Poppins, sans-serif" ${(ov.fontFamily || "").includes("Poppins") ? "selected" : ""}>Poppins</option>
          </select>
          <input type="color" id="inlOvColor" class="color-picker" style="width:34px;height:28px;" value="${col}" />
        </div>
        <button type="button" class="btn btn-danger btn-xs" id="inlOvDel">🗑 Suppr</button>
      </div>
    `;
    $("inlOvText").onfocus = () => pushUndoSnapshot();
    $("inlOvText").oninput = (e) => {
      ov.text = e.target.value;
      renderTextPane();
      renderBottomTimeline();
      updateLiveCanvasAll();
    };
    $("inlOvSub").oninput = (e) => {
      ov.subtext = e.target.value;
      renderTextPane();
      updateLiveCanvasAll();
    };
    $("inlOvPreset").onchange = (e) => {
      pushUndoSnapshot();
      ov.preset = e.target.value;
      $("inlOvSub").classList.toggle("hidden", ov.preset !== "nametag");
      renderTextPane();
      updateLiveCanvasAll();
    };
    $("inlOvFont").onchange = (e) => {
      ov.fontFamily = e.target.value;
      updateLiveCanvasAll();
    };
    $("inlOvColor").oninput = (e) => {
      ov.color = e.target.value;
      renderTextPane();
      updateLiveCanvasAll();
    };
    $("inlOvDel").onclick = () => {
      pushUndoSnapshot();
      currentProject.textOverlays.splice(index, 1);
      renderTextPane();
      renderBottomTimeline();
      closeInlineCanvasEditor();
    };
    $("inlCloseBtn").onclick = closeInlineCanvasEditor;
    updateLiveCanvasAll();
    setTimeout(() => { $("inlOvText").focus(); $("inlOvText").select(); }, 20);
    return;
  }

  if (type === "insert") {
    const ins = currentProject.insertCard;
    box.innerHTML = `
      <div class="inline-editor-head">
        <span>▣ Carte Insert Plein Écran</span>
        <button type="button" class="btn btn-ghost btn-xs" id="inlCloseBtn">✕</button>
      </div>
      <div class="row-gap">
        <input type="text" class="input flex-1" id="inlInsEye" value="${escHtml(ins.eyebrow || "")}" placeholder="Surtitre" />
        <button type="button" class="btn btn-danger btn-xs" id="inlInsDel">🗑 Désactiver</button>
      </div>
      <input type="text" class="input" id="inlInsL1" value="${escHtml(ins.line1 || "")}" placeholder="Ligne 1" />
      <input type="text" class="input" id="inlInsEmp" value="${escHtml(ins.emphasis || "")}" placeholder="Mot pilule accentué" />
      <input type="text" class="input" id="inlInsL2" value="${escHtml(ins.line2 || "")}" placeholder="Ligne 2" />
    `;
    const syncIns = () => {
      ins.eyebrow = $("inlInsEye").value;
      ins.line1 = $("inlInsL1").value;
      ins.emphasis = $("inlInsEmp").value;
      ins.line2 = $("inlInsL2").value;
      renderTextPane();
      renderBottomTimeline();
      updateLiveCanvasAll();
    };
    ["inlInsEye", "inlInsL1", "inlInsEmp", "inlInsL2"].forEach((id) => {
      $(id).onfocus = () => pushUndoSnapshot();
      $(id).oninput = syncIns;
    });
    $("inlInsDel").onclick = () => {
      pushUndoSnapshot();
      ins.enabled = false;
      renderTextPane();
      renderBottomTimeline();
      closeInlineCanvasEditor();
    };
    $("inlCloseBtn").onclick = closeInlineCanvasEditor;
    updateLiveCanvasAll();
    setTimeout(() => $("inlInsEmp").focus(), 20);
    return;
  }

  if (type === "watermark") {
    box.innerHTML = `
      <div class="inline-editor-head">
        <span>◎ Watermark</span>
        <button type="button" class="btn btn-ghost btn-xs" id="inlCloseBtn">✕</button>
      </div>
      <div class="row-gap">
        <input type="text" class="input flex-1" id="inlWmTop" value="${escHtml(currentProject.brandKit?.watermarkTop || "")}" placeholder="Ligne 1" />
        <input type="text" class="input flex-1" id="inlWmBot" value="${escHtml(currentProject.brandKit?.watermarkBottom || "")}" placeholder="Ligne 2" />
      </div>
      <div class="row-between">
        <span class="card-hint">Glisse le texte pour le repositionner</span>
        <button type="button" class="btn btn-danger btn-xs" id="inlWmDel">🗑 Masquer</button>
      </div>
    `;
    $("inlWmTop").onfocus = () => pushUndoSnapshot();
    $("inlWmTop").oninput = (e) => {
      currentProject.brandKit.watermarkTop = e.target.value;
      renderGraphicsPane();
      updateLiveCanvasAll();
    };
    $("inlWmBot").onfocus = () => pushUndoSnapshot();
    $("inlWmBot").oninput = (e) => {
      currentProject.brandKit.watermarkBottom = e.target.value;
      renderGraphicsPane();
      updateLiveCanvasAll();
    };
    $("inlWmDel").onclick = () => {
      pushUndoSnapshot();
      currentProject.graphics.showWatermark = false;
      renderGraphicsPane();
      closeInlineCanvasEditor();
    };
    $("inlCloseBtn").onclick = closeInlineCanvasEditor;
    setTimeout(() => $("inlWmTop").focus(), 20);
    return;
  }

  if (type === "broll") {
    const b = currentProject.brolls?.[index];
    if (!b) return closeInlineCanvasEditor();
    box.innerHTML = `
      <div class="inline-editor-head">
        <span>▣ B-Roll (${fmtTimecode(b.startSec)} – ${fmtTimecode(b.endSec)})</span>
        <button type="button" class="btn btn-ghost btn-xs" id="inlCloseBtn">✕</button>
      </div>
      <div class="row-between">
        <select id="inlBrollMode" class="select-compact">
          <option value="fullscreen" ${b.mode === "fullscreen" ? "selected" : ""}>Plein écran</option>
          <option value="card_overlay" ${b.mode !== "fullscreen" ? "selected" : ""}>Carte flottante</option>
        </select>
        <div class="row-gap">
          <button type="button" class="btn btn-secondary btn-xs" id="inlBrollGal">Changer image</button>
          <button type="button" class="btn btn-danger btn-xs" id="inlBrollDel">🗑 Supprimer</button>
        </div>
      </div>
    `;
    $("inlBrollMode").onchange = (e) => {
      pushUndoSnapshot();
      b.mode = e.target.value;
      renderBrollPane();
      updateLiveCanvasAll();
    };
    $("inlBrollGal").onclick = () => openBrollGalleryModalForIndex(index);
    $("inlBrollDel").onclick = () => {
      pushUndoSnapshot();
      currentProject.brolls.splice(index, 1);
      renderBrollPane();
      renderBottomTimeline();
      closeInlineCanvasEditor();
    };
    $("inlCloseBtn").onclick = closeInlineCanvasEditor;
  }
}

/* ==================== BARRE HAUTE DU CANEVAS ==================== */
function syncCanvasToolbarLabels() {
  const p = currentProject;
  if (!p) return;
  $("lblCurrentAspect").textContent = p.aspect || "9:16";
  document.querySelectorAll("#aspectPopoverMenu .pop-option").forEach((b) => {
    b.classList.toggle("active", b.dataset.aspect === (p.aspect || "9:16"));
  });

  const activeShot = p.shots?.[selectedShotIdx] || p.shots?.[0] || { layout: "fill", panX: 50, panY: 30, zoom: 1.05 };
  const lay = activeShot.layout || "fill";
  $("lblCurrentLayout").textContent = lay.charAt(0).toUpperCase() + lay.slice(1);
  document.querySelectorAll("#layoutOptionsList .pop-option").forEach((b) => {
    b.classList.toggle("active", b.dataset.layout === lay);
  });

  $("segPanXSlider").value = activeShot.panX ?? 50;
  $("segPanXVal").textContent = `${activeShot.panX ?? 50}%`;
  $("segPanYSlider").value = activeShot.panY ?? 30;
  $("segPanYVal").textContent = `${activeShot.panY ?? 30}%`;
  $("segZoomSlider").value = Math.round((activeShot.zoom || 1.05) * 100);
  $("segZoomVal").textContent = `${(activeShot.zoom || 1.05).toFixed(2)}x`;

  const bg = p.background || { style: "none", color: "#0A1520", blurAmount: 24, cornerRadius: 0, padding: 0 };
  $("bgStyleSelect").value = bg.style || "none";
  $("bgColorRow").classList.toggle("hidden", bg.style !== "color");
  $("bgBlurRow").classList.toggle("hidden", bg.style !== "blur");
  $("bgColorInput").value = bg.color || "#0A1520";
  $("bgBlurSlider").value = bg.blurAmount ?? 24;
  $("bgBlurVal").textContent = String(bg.blurAmount ?? 24);
  $("bgCornerSlider").value = bg.cornerRadius ?? 0;
  $("bgCornerVal").textContent = `${bg.cornerRadius ?? 0} px`;
  $("bgPaddingSlider").value = bg.padding ?? 0;
  $("bgPaddingVal").textContent = `${bg.padding ?? 0} px`;

  $("lblColorCorr").textContent = p.colorCorrection ? "ON" : "OFF";
}

function setStageMode(mode) {
  activeStageMode = mode;
  document.querySelectorAll("#stageViewToggle .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.stage === mode);
  });
  const isCover = mode === "cover";
  $("videoWrap").classList.toggle("hidden", isCover);
  $("coverWrap").classList.toggle("hidden", !isCover);

  if (!isCover && currentProject) {
    const vid = $("videoPlayer");
    const wantPath = mode === "rendered"
      ? (currentProject.previewVideo || currentProject.sourceVideo)
      : getCleanEditableVideoPath(currentProject);
    if (wantPath && vid.dataset.loadedPath !== wantPath) {
      const curT = vid.currentTime || 0;
      const wasPlaying = !vid.paused;
      vid.src = mediaUrl(wantPath, true);
      vid.dataset.loadedPath = wantPath;
      vid.onloadedmetadata = () => {
        vid.currentTime = Math.min(curT, vid.duration || curT);
        if (wasPlaying) vid.play().catch(() => {});
        updateLiveCanvasAll();
      };
    }
    updateCanvasGeometry();
    updateLiveCanvasAll();
  }
}

function seekVideo(sec) {
  if (activeStageMode === "cover") setStageMode("video");
  const vid = $("videoPlayer");
  const dur = getTimelineDuration();
  const clamped = clamp(0, dur, sec);
  try {
    vid.currentTime = clamped;
  } catch {
    // ignore if media not ready yet
  }
  updatePlayheadAndTimecode(clamped);
  updateLiveCanvasAll();
}

function updatePlayheadAndTimecode(t) {
  const dur = getTimelineDuration();
  $("timeDisplay").textContent = `${fmtTimecode(t)} / ${fmtTimecode(dur)}`;
  const mainTrack = $("tlMainTrack");
  const inner = $("tlInner");
  if (mainTrack && inner && inner.clientWidth > 0) {
    const trackLeft = mainTrack.offsetLeft;
    const trackW = mainTrack.clientWidth;
    const px = trackLeft + Math.min(1, Math.max(0, t / dur)) * trackW;
    $("tlPlayhead").style.left = `${px}px`;
  } else {
    $("tlPlayhead").style.left = `${Math.min(100, (t / dur) * 100)}%`;
  }
}

/* ==================== GESTION COMPLÈTE DES SOUS-TITRES & WHISPER ==================== */
function sortSubtitlesChronologically() {
  if (!currentProject?.subtitles) return;
  currentProject.subtitles.sort((a, b) => Number(a.startSec || 0) - Number(b.startSec || 0));
}

function insertSubtitleAtTime(atSec = null, initialText = "NOUVEAU SOUS-TITRE") {
  if (!currentProject) return -1;
  pushUndoSnapshot();
  currentProject.subtitles = currentProject.subtitles || [];
  currentProject.captionStyle = { ...(currentProject.captionStyle || {}), showCaptions: true };
  $("chkShowCaptions").checked = true;

  const dur = getTimelineDuration();
  const t = atSec != null ? Number(atSec) : Number(($("videoPlayer").currentTime || 0).toFixed(2));
  const startSec = Number(clamp(0, Math.max(0, dur - 0.4), t).toFixed(2));
  const endSec = Number(Math.min(dur, startSec + 2.5).toFixed(2));
  const newId = `sub-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

  const newSub = {
    id: newId,
    startSec,
    endSec: endSec > startSec ? endSec : Number((startSec + 1.5).toFixed(2)),
    text: initialText,
    emphasisWord: "",
  };
  currentProject.subtitles.push(newSub);
  sortSubtitlesChronologically();

  const newIdx = currentProject.subtitles.findIndex((s) => s.id === newId);
  renderCaptionsPane();
  renderBottomTimeline();
  updateLiveCanvasAll();
  scrollSubtitleRowIntoView(newIdx);
  setStatus(`Sous-titre ajouté à ${fmtTimecode(startSec)}`);
  return newIdx;
}

function deleteSubtitleByIndex(idx) {
  if (!currentProject?.subtitles || idx < 0 || idx >= currentProject.subtitles.length) return;
  pushUndoSnapshot();
  currentProject.subtitles.splice(idx, 1);
  renderCaptionsPane();
  renderBottomTimeline();
  updateLiveCanvasAll();
  setStatus("Sous-titre supprimé");
}

function clearAllSubtitles() {
  if (!currentProject?.subtitles?.length) {
    setStatus("Aucun sous-titre à supprimer");
    return;
  }
  if (!window.confirm(`Supprimer les ${currentProject.subtitles.length} sous-titres de cette vidéo ? (Annulable avec Ctrl+Z)`)) {
    return;
  }
  pushUndoSnapshot();
  closeInlineCanvasEditor();
  currentProject.subtitles = [];
  renderCaptionsPane();
  renderBottomTimeline();
  updateLiveCanvasAll();
  setStatus("Tous les sous-titres ont été supprimés");
}

async function runWhisperTranscription() {
  if (!currentProject) return;
  const videoPath = currentProject.sourceVideo || currentProject.previewVideo;
  if (!videoPath) {
    alert("Aucune vidéo source associée à ce projet.");
    return;
  }
  const btn = $("btnTranscribeWhisper");
  const origLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = "⏳ Transcription Whisper IA en cours...";
  setStatus("Transcription Whisper IA mot-à-mot...", true);

  try {
    const res = await apiPost("/api/transcribe", {
      videoPath,
      projectUid: currentProject.uid,
      language: $("whisperLangSelect").value || "fr",
      maxWordsPerCue: Number($("whisperMaxWordsSelect").value || 3),
    });
    pushUndoSnapshot();
    currentProject.subtitles = Array.isArray(res.subtitles) ? res.subtitles : [];
    currentProject.captionStyle = { ...(currentProject.captionStyle || {}), showCaptions: true };
    $("chkShowCaptions").checked = true;
    if (activeStageMode !== "video") setStageMode("video");
    renderCaptionsPane();
    renderBottomTimeline();
    updateLiveCanvasAll();
    setStatus(`${currentProject.subtitles.length} sous-titres générés avec Whisper !`);
  } catch (err) {
    setStatus("Erreur Whisper", true);
    alert(`Échec de la transcription Whisper : ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = origLabel;
  }
}

function scrollSubtitleRowIntoView(idx) {
  const row = document.querySelector(`.sub-row[data-sub-idx="${idx}"]`);
  if (row) row.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/* ==================== LEFT PANELS ==================== */
function renderCaptionPresets() {
  const grid = $("captionPresetsGrid");
  grid.innerHTML = "";
  for (const [key, cfg] of Object.entries(libraries.captionPresets || {})) {
    const btn = document.createElement("button");
    btn.className = "preset-card";
    btn.dataset.preset = key;
    btn.innerHTML = `<span style="color:${cfg.accentColor};">■</span> ${escHtml(cfg.label)}`;
    btn.onclick = () => {
      if (!currentProject) return;
      pushUndoSnapshot();
      currentProject.captionStyle = {
        ...currentProject.captionStyle,
        preset: key,
        font: cfg.font,
        size: cfg.size,
        textColor: cfg.textColor,
        outlineColor: cfg.outlineColor,
        outlinePx: cfg.outlinePx,
        uppercase: cfg.uppercase,
        boxMode: cfg.boxMode,
      };
      currentProject.brandKit = { ...(currentProject.brandKit || {}), accentColor: cfg.accentColor };
      renderCaptionsPane();
      updateLiveCanvasAll();
    };
    grid.appendChild(btn);
  }
}

function renderCaptionsPane() {
  if (!currentProject) return;
  const cs = currentProject.captionStyle || {};
  $("chkShowCaptions").checked = cs.showCaptions !== false;
  $("capSizeInput").value = cs.size || 72;
  $("capPosSelect").value = cs.position || "auto";
  $("capAccentColor").value = currentProject.brandKit?.accentColor || "#004E7E";

  document.querySelectorAll("#captionPresetsGrid .preset-card").forEach((b) => {
    b.classList.toggle("active", b.dataset.preset === cs.preset);
  });

  renderSubtitlesList();
}

function renderSubtitlesList() {
  const filter = ($("subFilterInput").value || "").trim().toLowerCase();
  const list = $("subtitlesList");
  list.innerHTML = "";
  const subs = currentProject?.subtitles || [];
  $("subCount").textContent = String(subs.length);
  $("btnClearAllSubtitles").disabled = subs.length === 0;

  if (subs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-subs-callout";
    empty.innerHTML = `
      <div style="font-weight:800;font-size:12.5px;color:#dbe8f5;">Aucun sous-titre sur cette vidéo</div>
      <div class="card-hint">Génère-les automatiquement avec Whisper IA, clique sur « + Ajouter au curseur » ou clique directement sur l'aperçu vidéo.</div>
      <div class="row-gap" style="justify-content:center;margin-top:4px;">
        <button type="button" class="btn btn-primary btn-sm" id="btnEmptyWhisper">✨ Générer auto (Whisper)</button>
        <button type="button" class="btn btn-secondary btn-sm" id="btnEmptyAddManual">+ Ajouter un sous-titre</button>
      </div>
    `;
    list.appendChild(empty);
    $("btnEmptyWhisper").onclick = runWhisperTranscription;
    $("btnEmptyAddManual").onclick = () => {
      const idx = insertSubtitleAtTime(null, "MON PREMIER SOUS-TITRE");
      if (idx >= 0) openInlineCanvasEditor("subtitle", idx);
    };
    return;
  }

  subs.forEach((sub, idx) => {
    if (filter && !String(sub.text || "").toLowerCase().includes(filter)) return;
    const row = document.createElement("div");
    row.className = "sub-row";
    row.dataset.subIdx = idx;

    // Barre timings + actions individuelles
    const timeBar = document.createElement("div");
    timeBar.className = "sub-time-bar";

    const timeBtn = document.createElement("button");
    timeBtn.type = "button";
    timeBtn.className = "sub-time";
    timeBtn.title = "Aller à ce sous-titre et l'éditer sur la vidéo";
    timeBtn.textContent = `▶ ${fmtTimecode(sub.startSec)}`;
    timeBtn.onclick = () => {
      $("videoPlayer").pause();
      seekVideo(Number(sub.startSec || 0) + 0.02);
      openInlineCanvasEditor("subtitle", idx);
    };

    const timingWrap = document.createElement("div");
    timingWrap.className = "sub-timing-inputs";
    const startInp = document.createElement("input");
    startInp.type = "number";
    startInp.step = "0.1";
    startInp.min = "0";
    startInp.className = "sub-num-inp";
    startInp.title = "Début (secondes)";
    startInp.value = Number(sub.startSec ?? 0).toFixed(2);
    startInp.onfocus = () => pushUndoSnapshot();
    startInp.onchange = (e) => {
      sub.startSec = Math.max(0, Number(e.target.value || 0));
      if (sub.endSec <= sub.startSec) sub.endSec = Number((sub.startSec + 0.8).toFixed(2));
      sortSubtitlesChronologically();
      renderSubtitlesList();
      renderBottomTimeline();
      updateLiveCanvasAll();
    };

    const sepSpan = document.createElement("span");
    sepSpan.textContent = "→";

    const endInp = document.createElement("input");
    endInp.type = "number";
    endInp.step = "0.1";
    endInp.min = "0.1";
    endInp.className = "sub-num-inp";
    endInp.title = "Fin (secondes)";
    endInp.value = Number(sub.endSec ?? 1).toFixed(2);
    endInp.onfocus = () => pushUndoSnapshot();
    endInp.onchange = (e) => {
      sub.endSec = Math.max(Number(sub.startSec || 0) + 0.15, Number(e.target.value || 0.5));
      renderBottomTimeline();
      updateLiveCanvasAll();
    };
    timingWrap.append(startInp, sepSpan, endInp);

    const rowActions = document.createElement("div");
    rowActions.className = "row-gap";
    const addAfterBtn = document.createElement("button");
    addAfterBtn.type = "button";
    addAfterBtn.className = "btn btn-ghost btn-xs";
    addAfterBtn.title = "Insérer un sous-titre juste après";
    addAfterBtn.textContent = "+";
    addAfterBtn.onclick = () => {
      const nIdx = insertSubtitleAtTime(Number((Number(sub.endSec || 0) + 0.05).toFixed(2)), "NOUVEAU SOUS-TITRE");
      seekVideo(currentProject.subtitles[nIdx].startSec + 0.02);
      openInlineCanvasEditor("subtitle", nIdx);
    };

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-xs";
    delBtn.title = "Supprimer ce sous-titre";
    delBtn.textContent = "🗑";
    delBtn.onclick = () => deleteSubtitleByIndex(idx);

    rowActions.append(addAfterBtn, delBtn);
    timeBar.append(timeBtn, timingWrap, rowActions);
    row.appendChild(timeBar);

    // Champ texte principal
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "input";
    inp.value = sub.text || "";
    inp.placeholder = "Texte du sous-titre...";
    inp.onfocus = () => pushUndoSnapshot();
    inp.oninput = (e) => {
      sub.text = e.target.value;
      renderWordPills(pillsWrap, sub, () => updateLiveCanvasAll());
      renderBottomTimeline();
      updateLiveCanvasAll();
    };
    row.appendChild(inp);

    const pillsWrap = document.createElement("div");
    pillsWrap.className = "sub-words-pills";
    renderWordPills(pillsWrap, sub, () => updateLiveCanvasAll());
    row.appendChild(pillsWrap);

    list.appendChild(row);
  });
}

function renderWordPills(container, sub, onAfterToggle = null) {
  container.innerHTML = "";
  const words = String(sub.text || "").trim().split(/\s+/).filter(Boolean);
  const cleanEmp = String(sub.emphasisWord || "").toUpperCase().replace(/[.,!?;:«»"…]/g, "");
  for (const w of words) {
    const cleanW = w.toUpperCase().replace(/[.,!?;:«»"…]/g, "");
    const chip = document.createElement("span");
    chip.className = `word-chip ${cleanEmp && cleanW === cleanEmp ? "emphasized" : ""}`;
    chip.textContent = w;
    chip.title = "Cliquer pour mettre/retirer la pilule couleur sur ce mot";
    chip.onclick = () => {
      pushUndoSnapshot();
      sub.emphasisWord = cleanEmp === cleanW ? "" : cleanW;
      renderWordPills(container, sub, onAfterToggle);
      if (onAfterToggle) onAfterToggle();
    };
    container.appendChild(chip);
  }
}

function renderMyLibraryPane() {
  const grid = $("myLibraryGrid");
  grid.innerHTML = "";
  const items = [];
  for (const b of libraries.brolls || []) {
    const isVid = b.mediaType === "video";
    if (isVid && (activeLibFilter === "all" || activeLibFilter === "video")) {
      items.push({ ...b, kind: "video" });
    } else if (!isVid && (activeLibFilter === "all" || activeLibFilter === "image")) {
      items.push({ ...b, kind: "image" });
    }
  }
  if (activeLibFilter === "all" || activeLibFilter === "audio") {
    for (const m of libraries.music || []) items.push({ ...m, kind: "audio" });
  }

  for (const item of items) {
    const c = document.createElement("div");
    c.className = "gallery-card";
    if (item.kind === "image") {
      c.innerHTML = `<img src="${mediaUrl(item.path)}" alt="" /><div class="gal-title">${escHtml(item.name)}</div>`;
      c.title = "Cliquer pour ajouter comme B-roll au curseur";
      c.onclick = () => {
        if (!currentProject) return;
        pushUndoSnapshot();
        const t = Number(($("videoPlayer").currentTime || 3).toFixed(1));
        currentProject.brolls.push({
          id: `broll-${Date.now()}`,
          startSec: t,
          endSec: Number((t + 3.2).toFixed(1)),
          mode: "fullscreen",
          imagePath: item.path,
          brollKey: item.brollKey || item.path,
          caption: item.name,
        });
        renderBrollPane();
        renderBottomTimeline();
        updateLiveCanvasAll();
        setStatus("B-Roll ajouté au curseur");
      };
    } else if (item.kind === "video") {
      c.innerHTML = `<div style="height:90px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#0c1622;border-radius:5px;font-size:22px;color:#7cc4fa;">🎬<span style="font-size:10px;margin-top:4px;color:#9ec8e8;">Monter ce clip</span></div><div class="gal-title">${escHtml(item.name)}</div>`;
      c.title = "Cliquer pour ouvrir et monter cette vidéo dans l'éditeur";
      c.onclick = () => createAndOpenProjectFromVideoPath(item.path, item.name);
    } else {
      c.innerHTML = `<div style="height:90px;display:flex;align-items:center;justify-content:center;background:#0c141d;border-radius:5px;font-size:24px;">♫</div><div class="gal-title">${escHtml(item.name)}</div>`;
      c.title = "Cliquer pour utiliser comme musique de fond";
      c.onclick = () => {
        if (!currentProject) return;
        pushUndoSnapshot();
        currentProject.music.path = item.path;
        currentProject.music.enabled = true;
        renderAudioPane();
        setStatus(`Musique sélectionnée : ${item.name}`);
      };
    }
    grid.appendChild(c);
  }
}

function renderBrandKits() {
  const box = $("brandKitsList");
  box.innerHTML = "";
  for (const kit of libraries.brandKits || []) {
    const active = currentProject?.brandKit?.id === kit.id;
    const card = document.createElement("div");
    card.className = "subcard row-between";
    if (active) card.style.borderColor = "#3aa0eb";
    card.innerHTML = `
      <div class="row-gap">
        <span style="width:22px;height:22px;border-radius:6px;background:${kit.accentColor};display:inline-block;"></span>
        <div>
          <div style="font-weight:700;font-size:12.5px;">${escHtml(kit.name)}</div>
          <div style="font-size:11px;color:#8ea3ba;">${escHtml(kit.font || "")} • ${escHtml(kit.watermarkTop || "")}</div>
        </div>
      </div>
      <button class="btn ${active ? "btn-primary" : "btn-secondary"} btn-sm">${active ? "Actif" : "Appliquer"}</button>
    `;
    card.querySelector("button").onclick = () => {
      if (!currentProject) return;
      pushUndoSnapshot();
      currentProject.brandKit = {
        id: kit.id,
        accentColor: kit.accentColor,
        watermarkTop: kit.watermarkTop,
        watermarkBottom: kit.watermarkBottom,
      };
      if (kit.captionPreset && libraries.captionPresets?.[kit.captionPreset]) {
        const cp = libraries.captionPresets[kit.captionPreset];
        currentProject.captionStyle = {
          ...currentProject.captionStyle,
          preset: kit.captionPreset,
          font: cp.font,
          uppercase: cp.uppercase,
          boxMode: cp.boxMode,
        };
      }
      refreshAllEditorViews();
      setStatus(`Brand kit « ${kit.name} » appliqué`);
    };
    box.appendChild(card);
  }
}

function openBrollGalleryModalForIndex(idx) {
  activeBrollModalTargetIdx = idx;
  const b = currentProject?.brolls?.[idx];
  if (!b) return;
  const grid = $("brollGalleryGrid");
  grid.innerHTML = "";
  for (const it of libraries.brolls || []) {
    if (it.mediaType !== "image") continue;
    const c = document.createElement("div");
    c.className = "gallery-card";
    c.innerHTML = `<img src="${mediaUrl(it.path)}" alt="" /><div class="gal-title">${escHtml(it.name)}</div>`;
    c.onclick = () => {
      pushUndoSnapshot();
      b.imagePath = it.path;
      b.brollKey = it.brollKey || it.path;
      if (!b.caption || b.caption === "B-Roll") b.caption = it.name;
      $("brollModal").classList.add("hidden");
      renderBrollPane();
      renderBottomTimeline();
      updateLiveCanvasAll();
    };
    grid.appendChild(c);
  }
  $("brollModal").classList.remove("hidden");
}

function renderBrollPane() {
  const bList = $("brollsList");
  bList.innerHTML = "";
  const brolls = currentProject?.brolls || [];
  $("brollCount").textContent = String(brolls.length);

  brolls.forEach((b, idx) => {
    const item = document.createElement("div");
    item.className = "broll-item";
    const img = document.createElement("img");
    img.className = "broll-thumb";
    img.src = b.imagePath
      ? mediaUrl(b.imagePath)
      : "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='80' height='100'><rect width='100%' height='100%' fill='%230e1620'/><text x='50%' y='52%' fill='%238ea3ba' font-size='10' text-anchor='middle'>Image ?</text></svg>";
    img.title = "Cliquer pour placer la vidéo sur ce B-roll";
    img.onclick = () => seekVideo(Number(b.startSec || 0) + 0.05);

    const right = document.createElement("div");
    right.innerHTML = `
      <div class="row-between">
        <div class="row-gap">
          <input type="number" step="0.1" class="input input-xs b-start" value="${b.startSec ?? 0}" />
          <span>-</span>
          <input type="number" step="0.1" class="input input-xs b-end" value="${b.endSec ?? 3}" />
        </div>
        <button class="btn btn-danger btn-sm b-del" title="Supprimer ce B-roll">✕</button>
      </div>
      <input type="text" class="input mt-6 b-cap" placeholder="Titre / Légende B-roll" value="${escHtml(b.caption || "")}" />
      <select class="input mt-6 b-mode" style="width:100%;">
        <option value="fullscreen" ${b.mode === "fullscreen" ? "selected" : ""}>Plein écran</option>
        <option value="card_overlay" ${b.mode !== "fullscreen" ? "selected" : ""}>Carte flottante</option>
      </select>
      <div class="row-gap mt-6">
        <label class="btn btn-secondary btn-sm file-btn">PC<input type="file" class="b-upload" accept="image/*" hidden /></label>
        <button class="btn btn-ghost btn-sm b-gal">Galerie</button>
      </div>
    `;
    right.querySelector(".b-start").onfocus = () => pushUndoSnapshot();
    right.querySelector(".b-start").oninput = (e) => { b.startSec = Number(e.target.value); renderBottomTimeline(); updateLiveCanvasAll(); };
    right.querySelector(".b-end").onfocus = () => pushUndoSnapshot();
    right.querySelector(".b-end").oninput = (e) => { b.endSec = Number(e.target.value); renderBottomTimeline(); updateLiveCanvasAll(); };
    right.querySelector(".b-cap").onfocus = () => pushUndoSnapshot();
    right.querySelector(".b-cap").oninput = (e) => { b.caption = e.target.value; renderBottomTimeline(); };
    right.querySelector(".b-mode").onchange = (e) => { pushUndoSnapshot(); b.mode = e.target.value; updateLiveCanvasAll(); };
    right.querySelector(".b-del").onclick = () => {
      pushUndoSnapshot();
      currentProject.brolls.splice(idx, 1);
      renderBrollPane();
      renderBottomTimeline();
      updateLiveCanvasAll();
    };
    right.querySelector(".b-upload").onchange = async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      pushUndoSnapshot();
      const p = await uploadFile(f, "broll");
      b.imagePath = p;
      b.brollKey = p;
      libraries = await apiGet("/api/libraries");
      renderBrollPane();
      updateLiveCanvasAll();
    };
    right.querySelector(".b-gal").onclick = () => openBrollGalleryModalForIndex(idx);

    item.append(img, right);
    bList.appendChild(item);
  });
}

function renderHookPane() {
  const p = currentProject;
  if (!p) return;
  const isBea = p.kind === "bea-short";
  $("lvhHookEditor").classList.toggle("hidden", isBea);
  $("beaHookEditor").classList.toggle("hidden", !isBea);

  if (!isBea) {
    $("chkRibbonEnabled").checked = Boolean(p.hookRibbon?.enabled);
    $("ribbonStartInput").value = p.hookRibbon?.startSec ?? 0.15;
    $("ribbonEndInput").value = p.hookRibbon?.endSec ?? 3.0;
    $("hookStyleSelect").value = p.hookRibbon?.hookStyle || "slanted";
    $("ribbonNameInput").value = p.hookRibbon?.name || "";
    $("ribbonRoleInput").value = p.hookRibbon?.role || "";
  } else {
    $("beaHookTextarea").value = (p.hookLines || []).join("\n");
  }
}

function renderTransitionsPane() {
  const tr = currentProject?.transitions || { auto: false, style: "none", durationSec: 0.22 };
  $("chkAutoTransitions").checked = Boolean(tr.auto);
  $("trDurSlider").value = Math.round((tr.durationSec || 0.22) * 100);
  $("trDurLabel").textContent = `${(tr.durationSec || 0.22).toFixed(2)} s`;
  document.querySelectorAll("#transitionsGrid .preset-card").forEach((b) => {
    b.classList.toggle("active", b.dataset.tr === (tr.style || "none"));
  });
}

function renderTextPane() {
  const p = currentProject;
  if (!p) return;
  $("projectTitleInput").value = p.title || "";
  $("chkInsertEnabled").checked = Boolean(p.insertCard?.enabled);
  $("insStartInput").value = p.insertCard?.startSec ?? 4.5;
  $("insEndInput").value = p.insertCard?.endSec ?? 7.2;
  $("insEyebrowInput").value = p.insertCard?.eyebrow || "";
  $("insLine1Input").value = p.insertCard?.line1 || "";
  $("insEmphasisInput").value = p.insertCard?.emphasis || "";
  $("insLine2Input").value = p.insertCard?.line2 || "";

  const list = $("textOverlaysList");
  list.innerHTML = "";
  (p.textOverlays || []).forEach((ov, idx) => {
    const d = document.createElement("div");
    d.className = "subcard";
    const col = ov.color || p.brandKit?.accentColor || "#004E7E";
    d.innerHTML = `
      <div class="row-between">
        <div class="row-gap">
          <button type="button" class="sub-time ov-seek" title="Voir sur la vidéo">▶</button>
          <select class="select-compact ov-preset">
            <option value="headline" ${ov.preset === "headline" ? "selected" : ""}>Headline</option>
            <option value="nametag" ${ov.preset === "nametag" ? "selected" : ""}>Name tag</option>
            <option value="location" ${ov.preset === "location" ? "selected" : ""}>Location</option>
          </select>
          <input type="color" class="color-picker ov-col" style="width:32px;height:28px;" value="${col}" title="Couleur" />
        </div>
        <div class="row-gap">
          <input type="number" step="0.1" class="sub-num-inp ov-s" value="${ov.startSec}" title="Début (s)" />
          <input type="number" step="0.1" class="sub-num-inp ov-e" value="${ov.endSec}" title="Fin (s)" />
          <button type="button" class="btn btn-danger btn-xs ov-del" title="Supprimer">✕</button>
        </div>
      </div>
      <input type="text" class="input mt-6 ov-txt" placeholder="Texte bandeau" value="${escHtml(ov.text || "")}" />
      <input type="text" class="input mt-4 ov-sub" placeholder="Sous-texte (Name tag)" value="${escHtml(ov.subtext || "")}" />
    `;
    d.querySelector(".ov-seek").onclick = () => {
      $("videoPlayer").pause();
      seekVideo(Number(ov.startSec || 0) + 0.05);
      openInlineCanvasEditor("textOverlay", idx);
    };
    d.querySelector(".ov-preset").onchange = (e) => { pushUndoSnapshot(); ov.preset = e.target.value; updateLiveCanvasAll(); };
    d.querySelector(".ov-col").oninput = (e) => { ov.color = e.target.value; updateLiveCanvasAll(); };
    d.querySelector(".ov-s").onfocus = () => pushUndoSnapshot();
    d.querySelector(".ov-s").oninput = (e) => { ov.startSec = Number(e.target.value); renderBottomTimeline(); updateLiveCanvasAll(); };
    d.querySelector(".ov-e").onfocus = () => pushUndoSnapshot();
    d.querySelector(".ov-e").oninput = (e) => { ov.endSec = Number(e.target.value); renderBottomTimeline(); updateLiveCanvasAll(); };
    d.querySelector(".ov-txt").onfocus = () => pushUndoSnapshot();
    d.querySelector(".ov-txt").oninput = (e) => { ov.text = e.target.value; renderBottomTimeline(); updateLiveCanvasAll(); };
    d.querySelector(".ov-sub").onfocus = () => pushUndoSnapshot();
    d.querySelector(".ov-sub").oninput = (e) => { ov.subtext = e.target.value; updateLiveCanvasAll(); };
    d.querySelector(".ov-del").onclick = () => {
      pushUndoSnapshot();
      p.textOverlays.splice(idx, 1);
      if (inlineEditState.type === "textOverlay" && inlineEditState.index === idx) closeInlineCanvasEditor();
      renderTextPane();
      renderBottomTimeline();
      updateLiveCanvasAll();
    };
    list.appendChild(d);
  });
}

function renderGraphicsPane() {
  if (!currentProject) return;
  $("chkShowWatermark").checked = currentProject.graphics?.showWatermark !== false;
  $("wmTopInput").value = currentProject.brandKit?.watermarkTop || "";
  $("wmBotInput").value = currentProject.brandKit?.watermarkBottom || "";
}

function renderAudioPane() {
  if (!currentProject) return;
  const m = currentProject.music || { enabled: false, path: "", volumeDb: -19, startSec: 0 };
  currentProject.music = m;
  $("chkMusicEnabled").checked = Boolean(m.enabled);
  $("musicVolSlider").value = m.volumeDb ?? -19;
  $("musicVolLabel").textContent = `${m.volumeDb ?? -19} dB`;
  $("musicStartInput").value = m.startSec ?? 0;

  const aud = $("musicPreviewAudio");
  const list = $("musicTracksList");
  list.innerHTML = "";
  for (const t of libraries.music || []) {
    if (activeMusicMood !== "all" && t.mood !== activeMusicMood) continue;
    const isSel = Boolean(m.path && m.path.toLowerCase() === t.path.toLowerCase());
    const row = document.createElement("div");
    row.className = `music-item ${isSel ? "selected" : ""}`;
    row.innerHTML = `
      <div>
        <div style="font-weight:700;font-size:12px;text-transform:capitalize;">${escHtml(t.name)}</div>
        <div style="font-size:10.5px;color:#8ea3ba;">${escHtml(t.mood)} • ${escHtml(t.tag)}</div>
      </div>
      <div class="row-gap">
        <button type="button" class="btn btn-ghost btn-sm m-play" title="Écouter / Pause">▶</button>
        <button type="button" class="btn ${isSel && m.enabled ? "btn-primary" : "btn-secondary"} btn-sm m-pick">${isSel && m.enabled ? "Active ✓" : "Choisir"}</button>
      </div>
    `;
    const playBtn = row.querySelector(".m-play");
    playBtn.onclick = (e) => {
      e.stopPropagation();
      const targetUrl = mediaUrl(t.path);
      if (aud.dataset.trackPath === t.path && !aud.paused) {
        aud.pause();
        playBtn.textContent = "▶";
      } else {
        aud.classList.remove("hidden");
        aud.src = targetUrl;
        aud.dataset.trackPath = t.path;
        aud.play().catch(() => {});
        document.querySelectorAll("#musicTracksList .m-play").forEach((b) => { b.textContent = "▶"; });
        playBtn.textContent = "⏸";
      }
    };
    row.querySelector(".m-pick").onclick = () => {
      pushUndoSnapshot();
      if (isSel && m.enabled) {
        m.enabled = false;
      } else {
        m.path = t.path;
        m.enabled = true;
      }
      renderAudioPane();
    };
    list.appendChild(row);
  }
}

/* ==================== BOTTOM MULTI-TRACK TIMELINE (OPUS CAPTURE 4) ==================== */
function renderBottomTimeline() {
  if (!currentProject) return;
  const zoomPct = Number($("tlZoomSlider").value || 100);
  $("tlInner").style.width = `${zoomPct}%`;

  const shots = currentProject.shots || [];
  const dur = getTimelineDuration();

  // Alignement horizontal exact avec #tlMainTrack (entre les 2 tuiles '+' de 34px + 6px gap = 40px)
  const alignTrackMargins = (el) => {
    el.style.marginLeft = "40px";
    el.style.marginRight = "40px";
  };

  // 1. Règle graduée
  const ruler = $("tlRuler");
  alignTrackMargins(ruler);
  ruler.innerHTML = "";
  const stepSec = dur > 120 ? 20 : dur > 60 ? 10 : dur > 25 ? 5 : 2;
  for (let s = 0; s <= dur; s += stepSec) {
    const tick = document.createElement("span");
    tick.className = "tl-tick";
    tick.style.left = `${(s / dur) * 100}%`;
    tick.textContent = `${s}s`;
    ruler.appendChild(tick);
  }

  // 2. Piste Sous-titres cliquable
  const subTrack = $("tlSubTrack");
  alignTrackMargins(subTrack);
  subTrack.innerHTML = "";
  (currentProject.subtitles || []).forEach((sub, sIdx) => {
    const s0 = Number(sub.startSec || 0);
    const s1 = Number(sub.endSec || s0 + 0.5);
    if (s1 <= s0) return;
    const pill = document.createElement("div");
    pill.className = "tl-sub-pill";
    pill.dataset.subIdx = sIdx;
    pill.style.left = `${(s0 / dur) * 100}%`;
    pill.style.width = `${Math.max(1.2, ((s1 - s0) / dur) * 100)}%`;
    pill.textContent = sub.text || "...";
    pill.title = `[${fmtTimecode(s0)} - ${fmtTimecode(s1)}] ${sub.text}`;
    pill.onclick = (e) => {
      e.stopPropagation();
      $("videoPlayer").pause();
      activateLeftPanel("captions");
      seekVideo(s0 + 0.02);
      scrollSubtitleRowIntoView(sIdx);
      openInlineCanvasEditor("subtitle", sIdx);
    };
    subTrack.appendChild(pill);
  });

  // 3. Piste Overlays (Hook, InsertCard, B-Rolls, TextOverlays)
  const ovTrack = $("tlOverlayTrack");
  alignTrackMargins(ovTrack);
  ovTrack.innerHTML = "";
  const addPill = (start, end, label, cls, onClick) => {
    const p = document.createElement("div");
    p.className = `tl-ov-pill ${cls || ""}`;
    p.style.left = `${(start / dur) * 100}%`;
    p.style.width = `${Math.max(2, ((end - start) / dur) * 100)}%`;
    p.textContent = label;
    p.onclick = (e) => { e.stopPropagation(); onClick(); };
    ovTrack.appendChild(p);
  };

  if (currentProject.hookRibbon?.enabled) {
    const hs = currentProject.hookRibbon.startSec ?? 0.15;
    const he = currentProject.hookRibbon.endSec ?? 3.0;
    addPill(hs, he, `⚡ Hook: ${currentProject.hookRibbon.name}`, "", () => {
      $("videoPlayer").pause();
      activateLeftPanel("hook");
      seekVideo(hs + 0.05);
      openInlineCanvasEditor("hook", 0);
    });
  }
  if (currentProject.insertCard?.enabled) {
    const is0 = currentProject.insertCard.startSec ?? 4.5;
    const ie0 = currentProject.insertCard.endSec ?? 7.2;
    addPill(is0, ie0, `▣ Card: ${currentProject.insertCard.emphasis || currentProject.insertCard.line1}`, "", () => {
      $("videoPlayer").pause();
      activateLeftPanel("text");
      seekVideo(is0 + 0.05);
      openInlineCanvasEditor("insert", 0);
    });
  }
  (currentProject.brolls || []).forEach((br, bIdx) => {
    addPill(br.startSec, br.endSec, `B-Roll: ${br.caption || "Image"}`, "broll", () => {
      $("videoPlayer").pause();
      activateLeftPanel("broll");
      seekVideo(Number(br.startSec || 0) + 0.05);
      openInlineCanvasEditor("broll", bIdx);
    });
  });
  (currentProject.textOverlays || []).forEach((tov, tIdx) => {
    addPill(tov.startSec, tov.endSec, `T ${tov.text}`, "", () => {
      $("videoPlayer").pause();
      activateLeftPanel("text");
      seekVideo(Number(tov.startSec || 0) + 0.05);
      openInlineCanvasEditor("textOverlay", tIdx);
    });
  });

  // 4. Piste Vidéo Principale (Filmstrip + Waveform + Layout Badges)
  const mainTrack = $("tlMainTrack");
  mainTrack.innerHTML = "";
  const peaks = timelineData.peaks || [];
  const filmUrl = timelineData.filmstripPath ? mediaUrl(timelineData.filmstripPath) : "";

  shots.forEach((sh, idx) => {
    const seg = document.createElement("div");
    seg.className = `tl-seg ${idx === selectedShotIdx ? "selected" : ""}`;
    const leftPct = (sh.startSec / dur) * 100;
    const widthPct = Math.max(1.2, ((sh.endSec - sh.startSec) / dur) * 100);
    seg.style.left = `${leftPct}%`;
    seg.style.width = `${widthPct}%`;
    if (filmUrl) seg.style.backgroundImage = `url("${filmUrl}")`;

    const badge = document.createElement("span");
    badge.className = "tl-seg-badge";
    badge.textContent = sh.layout || "Fill";
    seg.appendChild(badge);

    const wave = document.createElement("div");
    wave.className = "tl-wave-canvas";
    const i0 = Math.floor((sh.startSec / dur) * peaks.length);
    const i1 = Math.max(i0 + 3, Math.ceil((sh.endSec / dur) * peaks.length));
    for (let k = i0; k < Math.min(peaks.length, i1); k++) {
      const bar = document.createElement("div");
      bar.className = "tl-wave-bar";
      bar.style.height = `${Math.round((peaks[k] || 0.2) * 100)}%`;
      wave.appendChild(bar);
    }
    seg.appendChild(wave);

    seg.onclick = (e) => {
      selectedShotIdx = idx;
      syncCanvasToolbarLabels();
      renderBottomTimeline();
      const rect = mainTrack.getBoundingClientRect();
      const clickSec = clamp(sh.startSec, sh.endSec, ((e.clientX - rect.left) / Math.max(1, rect.width)) * dur);
      seekVideo(clickSec);
    };

    mainTrack.appendChild(seg);
  });

  requestAnimationFrame(() => updatePlayheadAndTimecode($("videoPlayer").currentTime || 0));
}

function bindTimelineScrubbing() {
  const scrubFromClientX = (clientX) => {
    const mainTrack = $("tlMainTrack");
    const ruler = $("tlRuler");
    const refEl = mainTrack?.clientWidth > 20 ? mainTrack : ruler;
    if (!refEl) return;
    const rect = refEl.getBoundingClientRect();
    const ratio = clamp(0, 1, (clientX - rect.left) / Math.max(1, rect.width));
    seekVideo(ratio * getTimelineDuration());
  };

  const startScrub = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    scrubFromClientX(e.clientX);
    const onMove = (ev) => scrubFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  $("tlRuler").addEventListener("pointerdown", startScrub);
  $("tlPlayhead").addEventListener("pointerdown", startScrub);
  $("tlSubTrack").addEventListener("pointerdown", (e) => {
    if (e.target === $("tlSubTrack")) startScrub(e);
  });
  $("tlOverlayTrack").addEventListener("pointerdown", (e) => {
    if (e.target === $("tlOverlayTrack")) startScrub(e);
  });
}

function splitSegmentAtPlayhead() {
  if (!currentProject?.shots?.length) return;
  const t = Number(($("videoPlayer").currentTime || 0).toFixed(2));
  const idx = currentProject.shots.findIndex((s) => t > s.startSec + 0.25 && t < s.endSec - 0.25);
  if (idx === -1) {
    setStatus("Place le curseur à l'intérieur d'un segment pour couper");
    return;
  }
  pushUndoSnapshot();
  const orig = currentProject.shots[idx];
  const first = { ...orig, id: `shot-${Date.now()}-a`, endSec: t };
  const second = { ...orig, id: `shot-${Date.now()}-b`, startSec: t };
  currentProject.shots.splice(idx, 1, first, second);
  selectedShotIdx = idx + 1;
  renderBottomTimeline();
  syncCanvasToolbarLabels();
  updateLiveCanvasAll();
  setStatus(`Plan coupé à ${fmtTimecode(t)}`);
}

function mergeSelectedSegment() {
  if (!currentProject?.shots || currentProject.shots.length < 2) {
    setStatus("Au moins 2 segments requis pour fusionner");
    return;
  }
  const idx = Math.min(selectedShotIdx, currentProject.shots.length - 2);
  pushUndoSnapshot();
  currentProject.shots[idx].endSec = currentProject.shots[idx + 1].endSec;
  currentProject.shots.splice(idx + 1, 1);
  selectedShotIdx = idx;
  renderBottomTimeline();
  syncCanvasToolbarLabels();
  updateLiveCanvasAll();
  setStatus("Segments fusionnés");
}

function deleteSelectedSegment() {
  if (!currentProject?.shots || currentProject.shots.length <= 1) {
    setStatus("Impossible de supprimer l'unique plan");
    return;
  }
  pushUndoSnapshot();
  currentProject.shots.splice(selectedShotIdx, 1);
  selectedShotIdx = Math.max(0, selectedShotIdx - 1);
  renderBottomTimeline();
  syncCanvasToolbarLabels();
  updateLiveCanvasAll();
  setStatus("Segment supprimé");
}

/* ==================== COVERS 9:16 & 16:9 ==================== */
function setCoverFormat(fmt, refresh = true) {
  activeCoverFormat = fmt;
  document.querySelectorAll("#coverFormatSwitch .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.cformat === fmt);
  });
  $("coverShortEditor").classList.toggle("hidden", fmt !== "9:16");
  $("coverLongEditor").classList.toggle("hidden", fmt !== "16:9");
  $("safeZoneGuide").classList.toggle("hidden", !(fmt === "9:16" && $("chkShowSafeGrid").checked));
  if (refresh) scheduleCoverPreview();
}

function updateCoverSliderLabels() {
  $("csFxVal").textContent = `${$("csFocusX").value}%`;
  $("csFyVal").textContent = `${$("csFocusY").value}%`;
  $("csZoomVal").textContent = `${(Number($("csZoom").value) / 100).toFixed(2)}x`;
  $("csCenterYVal").textContent = `${$("csCenterY").value}`;

  $("clDuoFxVal").textContent = `${$("clDuoFocusX").value}%`;
  $("clDuoFyVal").textContent = `${$("clDuoFocusY").value}%`;
  $("clDuoZoomVal").textContent = `${(Number($("clDuoZoom").value) / 100).toFixed(2)}x`;

  $("clLeftFxVal").textContent = `${$("clLeftFocusX").value}%`;
  $("clLeftFyVal").textContent = `${$("clLeftFocusY").value}%`;
  $("clLeftZoomVal").textContent = `${(Number($("clLeftZoom").value) / 100).toFixed(2)}x`;

  $("clRightFxVal").textContent = `${$("clRightFocusX").value}%`;
  $("clRightFyVal").textContent = `${$("clRightFocusY").value}%`;
  $("clRightZoomVal").textContent = `${(Number($("clRightZoom").value) / 100).toFixed(2)}x`;
}

function populateCoverEditors() {
  if (!currentProject) return;
  const cs = currentProject.coverShort || {};
  $("csBrandSelect").value = cs.brandStyle || "laviedhom";
  $("csAccentInput").value = cs.accentColor || "#004E7E";
  $("csEyebrowInput").value = cs.eyebrow || "";
  $("csLinesTextarea").value = Array.isArray(cs.lines) ? cs.lines.join("\n") : (cs.lines || "");
  $("csCenterY").value = cs.centerY || 1260;
  const sc = cs.crop || { focusX: 0.5, focusY: 0.32, zoom: 1.05 };
  $("csFocusX").value = Math.round((sc.focusX ?? 0.5) * 100);
  $("csFocusY").value = Math.round((sc.focusY ?? 0.32) * 100);
  $("csZoom").value = Math.round((sc.zoom ?? 1.05) * 100);

  const cl = currentProject.coverLong || {};
  $("clModeSelect").value = cl.mode || "duo";
  $("clAccentInput").value = cl.accentColor || "#6892AD";
  $("clHeadlineInput").value = cl.headline || "";
  $("clTopicsInput").value = cl.topics || "";
  $("clSeriesInput").value = cl.series ?? "THE FRENCH TALK";
  $("clBylineInput").value = cl.byline ?? "";
  $("clDuoBox").classList.toggle("hidden", cl.mode === "split");
  $("clSplitBox").classList.toggle("hidden", cl.mode !== "split");

  const dc = cl.duoCrop || { focusX: 0.5, focusY: 0.35, zoom: 1.0 };
  $("clDuoFocusX").value = Math.round((dc.focusX ?? 0.5) * 100);
  $("clDuoFocusY").value = Math.round((dc.focusY ?? 0.35) * 100);
  $("clDuoZoom").value = Math.round((dc.zoom ?? 1.0) * 100);

  const lc = cl.leftCrop || { focusX: 0.5, focusY: 0.32, zoom: 1.0 };
  $("clLeftFocusX").value = Math.round((lc.focusX ?? 0.5) * 100);
  $("clLeftFocusY").value = Math.round((lc.focusY ?? 0.32) * 100);
  $("clLeftZoom").value = Math.round((lc.zoom ?? 1.0) * 100);

  const rc = cl.rightCrop || { focusX: 0.5, focusY: 0.32, zoom: 1.0 };
  $("clRightFocusX").value = Math.round((rc.focusX ?? 0.5) * 100);
  $("clRightFocusY").value = Math.round((rc.focusY ?? 0.32) * 100);
  $("clRightZoom").value = Math.round((rc.zoom ?? 1.0) * 100);

  updateCoverSliderLabels();
}

function collectCoverSpec() {
  if (activeCoverFormat === "9:16") {
    const cs = currentProject.coverShort;
    cs.brandStyle = $("csBrandSelect").value;
    cs.accentColor = $("csAccentInput").value;
    cs.eyebrow = $("csEyebrowInput").value;
    cs.lines = $("csLinesTextarea").value;
    cs.centerY = Number($("csCenterY").value);
    cs.crop = {
      focusX: Number($("csFocusX").value) / 100,
      focusY: Number($("csFocusY").value) / 100,
      zoom: Number($("csZoom").value) / 100,
    };
    return cs;
  }
  const cl = currentProject.coverLong;
  cl.mode = $("clModeSelect").value;
  cl.accentColor = $("clAccentInput").value;
  cl.headline = $("clHeadlineInput").value;
  cl.topics = $("clTopicsInput").value;
  cl.series = $("clSeriesInput").value;
  cl.byline = $("clBylineInput").value;
  cl.duoCrop = {
    focusX: Number($("clDuoFocusX").value) / 100,
    focusY: Number($("clDuoFocusY").value) / 100,
    zoom: Number($("clDuoZoom").value) / 100,
  };
  cl.leftCrop = {
    focusX: Number($("clLeftFocusX").value) / 100,
    focusY: Number($("clLeftFocusY").value) / 100,
    zoom: Number($("clLeftZoom").value) / 100,
  };
  cl.rightCrop = {
    focusX: Number($("clRightFocusX").value) / 100,
    focusY: Number($("clRightFocusY").value) / 100,
    zoom: Number($("clRightZoom").value) / 100,
  };
  return cl;
}

function scheduleCoverPreview() {
  updateCoverSliderLabels();
  clearTimeout(coverDebounceTimer);
  coverDebounceTimer = setTimeout(() => renderCoverPreview(false), 260);
}

async function captureCurrentVideoFrame() {
  const videoPath = currentProject?.sourceVideo || currentProject?.previewVideo;
  if (!videoPath) return null;
  const t = $("videoPlayer").currentTime || 1.2;
  setStatus(`Capture frame ${t.toFixed(2)}s...`, true);
  const res = await apiPost("/api/extract-frame", { videoPath, timeSec: t });
  setStatus("Frame capturée (HDR/SDR sans filtre)");
  return res.imagePath;
}

async function renderCoverPreview(saveFinal = false) {
  if (!currentProject) return;
  const spec = collectCoverSpec();
  try {
    if (activeCoverFormat === "9:16" && !spec.bgImage) {
      spec.bgImage = await captureCurrentVideoFrame();
      if (!spec.bgImage) return;
    }
    if (activeCoverFormat === "16:9") {
      if (spec.mode === "duo" && !spec.duoImage) spec.duoImage = await captureCurrentVideoFrame();
      if (spec.mode === "split" && !spec.rightImage) spec.rightImage = await captureCurrentVideoFrame();
    }
    setStatus(saveFinal ? "Export Cover HD..." : "Aperçu Cover...", true);
    const res = await apiPost("/api/render-cover", {
      format: activeCoverFormat,
      spec,
      saveFinal,
      projectDir: currentProject.projectDir,
    });
    $("coverPreviewImg").src = mediaUrl(res.coverPath, true);
    $("coverEmptyHint").classList.add("hidden");
    setStageMode("cover");
    if (saveFinal) {
      currentProject.savedCoverPath = res.coverPath;
      const a = document.createElement("a");
      a.href = mediaUrl(res.coverPath);
      a.download = activeCoverFormat === "16:9" ? "cover_16x9.jpg" : "cover_short_9x16.jpg";
      a.click();
      setStatus("Cover HD enregistrée !");
    } else {
      setStatus("Cover à jour");
    }
  } catch (err) {
    setStatus("Erreur Cover", true);
    alert(err.message);
  }
}

/* ==================== SOCIAL CALENDAR & SCHEDULE MODAL ==================== */
function renderCalendarMonth() {
  const year = calViewDate.getFullYear();
  const month = calViewDate.getMonth();
  const monthNames = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
  $("calMonthLabel").textContent = `${monthNames[month]} ${year}`;
  $("calTzBadge").textContent = `${calendarConfig.timezoneLabel || "GMT+01"} • ${calendarConfig.timezone || "Europe/Brussels"}`;

  const grid = $("calGrid");
  grid.innerHTML = "";

  const firstDay = new Date(year, month, 1);
  const startOffset = firstDay.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  for (let i = 0; i < totalCells; i++) {
    const cellDate = new Date(year, month, 1 - startOffset + i);
    const yyyy = cellDate.getFullYear();
    const mm = String(cellDate.getMonth() + 1).padStart(2, "0");
    const dd = String(cellDate.getDate()).padStart(2, "0");
    const dayKey = `${yyyy}-${mm}-${dd}`;
    const isCurrentMonth = cellDate.getMonth() === month;

    const cell = document.createElement("div");
    cell.className = `cal-day ${!isCurrentMonth ? "other-month" : ""} ${dayKey === todayStr ? "today" : ""}`;

    const head = document.createElement("div");
    head.className = "cal-day-head";
    head.innerHTML = `<span>${dayKey === todayStr ? "• " : ""}${cellDate.getDate()}</span>`;
    const addBtn = document.createElement("button");
    addBtn.className = "cal-add-btn";
    addBtn.textContent = "+ Post";
    addBtn.onclick = () => openScheduleModal({ defaultDayKey: dayKey });
    head.appendChild(addBtn);
    cell.appendChild(head);

    const dayPosts = (scheduledPosts || []).filter((p) => p.dayKey === dayKey);
    const showAll = expandedCalDays.has(dayKey);
    const visiblePosts = showAll ? dayPosts : dayPosts.slice(0, 4);

    for (const post of visiblePosts) {
      const card = document.createElement("div");
      card.className = "cal-post-card";
      const timeStr = new Date(post.publishAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
      const plats = (post.accountIds || []).map((id) => {
        if (id.startsWith("yt")) return "YT";
        if (id.startsWith("tt")) return "TT";
        if (id.startsWith("ig")) return "IG";
        return "LI";
      }).join(" · ");
      card.innerHTML = `
        <div class="row-between">
          <strong>${timeStr}</strong>
          <span class="cal-status-pill ${post.status === "scheduled" ? "scheduled" : ""}">• ${post.status === "posted" ? "Publié" : "Programmé"}</span>
        </div>
        <div style="color:#b8cbe0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">[${escHtml(plats)}] ${escHtml(post.title)}</div>
      `;
      card.onclick = () => openScheduleModal({ existingPost: post });
      cell.appendChild(card);
    }
    if (!showAll && dayPosts.length > 4) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "btn btn-ghost btn-xs";
      more.textContent = `+ Voir ${dayPosts.length - 4} de plus`;
      more.onclick = () => {
        expandedCalDays.add(dayKey);
        renderCalendarMonth();
      };
      cell.appendChild(more);
    }

    grid.appendChild(cell);
  }
}

async function openScheduleModal({ defaultDayKey = "", existingPost = null, customVideo = "" } = {}) {
  editingPostId = existingPost?.id || null;
  schedCustomVideoPath = customVideo || "";
  schedCustomCoverPath = existingPost?.coverPath || currentProject?.savedCoverPath || "";

  const sel = $("schedProjectSelect");
  sel.innerHTML = "";
  if (schedCustomVideoPath) {
    const opt = document.createElement("option");
    opt.value = "__custom__";
    opt.textContent = `Vidéo importée : ${schedCustomVideoPath.split(/[\\/]/).pop()}`;
    sel.appendChild(opt);
  }
  for (const p of allProjects) {
    const opt = document.createElement("option");
    opt.value = p.uid;
    opt.textContent = `[${p.brand}] ${p.title}`;
    sel.appendChild(opt);
  }
  if (!schedCustomVideoPath && (existingPost?.projectUid || currentProject?.uid)) {
    sel.value = existingPost?.projectUid || currentProject.uid;
  }

  selectedSchedAccountIds = new Set(
    existingPost?.accountIds ||
    (calendarConfig.accounts || []).filter((a) => a.enabled).map((a) => a.id)
  );
  renderScheduleAccountsBar();

  const updateModalMedia = () => {
    const chosenPrj = allProjects.find((p) => p.uid === sel.value);
    const vPath = schedCustomVideoPath || existingPost?.videoPath || chosenPrj?.videoPath || currentProject?.previewVideo || currentProject?.sourceVideo || "";
    $("schedVideoPreview").src = vPath ? mediaUrl(vPath, true) : "";
    const cImg = $("schedCoverPreview");
    if (schedCustomCoverPath) {
      cImg.src = mediaUrl(schedCustomCoverPath, true);
      cImg.classList.remove("hidden");
    } else {
      cImg.classList.add("hidden");
    }
  };
  sel.onchange = updateModalMedia;
  updateModalMedia();

  if (existingPost?.platforms) {
    fillPlatformInputs(existingPost.platforms);
  } else {
    await autoFillScheduleCopy();
  }

  if (existingPost?.publishAt) {
    $("schedDateTimeInput").value = existingPost.publishAt.slice(0, 16);
  } else {
    const d = defaultDayKey || new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    $("schedDateTimeInput").value = `${d}T18:30`;
  }

  $("btnDeleteScheduledPost").classList.toggle("hidden", !existingPost);
  $("scheduleModal").classList.remove("hidden");
}

function renderScheduleAccountsBar() {
  const bar = $("schedAccountsBar");
  bar.innerHTML = "";
  for (const acc of calendarConfig.accounts || []) {
    const on = selectedSchedAccountIds.has(acc.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `acc-pill ${on ? "selected" : ""}`;
    btn.textContent = `${acc.platform.toUpperCase()} • ${acc.handle}`;
    btn.onclick = () => {
      if (selectedSchedAccountIds.has(acc.id)) selectedSchedAccountIds.delete(acc.id);
      else selectedSchedAccountIds.add(acc.id);
      renderScheduleAccountsBar();
    };
    bar.appendChild(btn);
  }
}

function fillPlatformInputs(platforms) {
  $("schedYtTitle").value = platforms.youtube?.title || "";
  $("schedYtDesc").value = platforms.youtube?.description || "";
  $("schedYtVis").value = platforms.youtube?.visibility || "public";
  $("schedTtCap").value = platforms.tiktok?.caption || "";
  $("schedIgCap").value = platforms.instagram?.caption || "";
  $("schedLiCap").value = platforms.linkedin?.caption || "";
  updateCharCounters();
}

function updateCharCounters() {
  $("cntYt").textContent = `${$("schedYtDesc").value.length} / 5000`;
  $("cntTt").textContent = `${$("schedTtCap").value.length} / 2200`;
  $("cntIg").textContent = `${$("schedIgCap").value.length} / 2200`;
  $("cntLi").textContent = `${$("schedLiCap").value.length} / 3000`;
}

async function autoFillScheduleCopy() {
  try {
    const uid = $("schedProjectSelect").value;
    const prj = uid === currentProject?.uid ? currentProject : allProjects.find((p) => p.uid === uid);
    const res = await apiPost("/api/calendar/generate-copy", {
      title: prj?.title || "Nouveau Short",
      speaker: prj?.speaker || "Dany Laviedhom",
      subtitles: prj?.subtitles || [],
      brand: prj?.brand || "Laviedhom",
    });
    fillPlatformInputs(res.copy);
  } catch (err) {
    setStatus("Erreur génération textes", true);
    alert(err.message);
  }
}

async function submitSchedule(immediate = false) {
  const uid = $("schedProjectSelect").value;
  const prj = allProjects.find((p) => p.uid === uid);
  const videoPath = schedCustomVideoPath || (uid === currentProject?.uid ? (currentProject?.previewVideo || currentProject?.sourceVideo) : prj?.videoPath) || "";
  const dtVal = $("schedDateTimeInput").value;
  if (!immediate && !dtVal) {
    alert("Choisis une date et une heure de programmation.");
    return;
  }

  setStatus(immediate ? "Publication en cours..." : "Programmation Drive + N8N...", true);
  try {
    const res = await apiPost("/api/calendar/schedule", {
      post: {
        id: editingPostId,
        projectUid: uid === "__custom__" ? "" : uid,
        title: $("schedYtTitle").value || prj?.title || "Short",
        videoPath,
        coverPath: schedCustomCoverPath,
        accountIds: [...selectedSchedAccountIds],
        publishAt: immediate ? null : new Date(dtVal).toISOString(),
        platforms: {
          youtube: {
            title: $("schedYtTitle").value,
            description: $("schedYtDesc").value,
            visibility: $("schedYtVis").value,
          },
          tiktok: { caption: $("schedTtCap").value },
          instagram: { caption: $("schedIgCap").value },
          linkedin: { caption: $("schedLiCap").value },
        },
      },
    });

    scheduledPosts = res.posts || [];
    updateCalendarBadge();
    renderCalendarMonth();
    $("scheduleModal").classList.add("hidden");
    setStatus(immediate ? "Dossier de publication livré !" : "Post programmé dans le Calendrier + Drive !");
  } catch (err) {
    setStatus("Erreur programmation", true);
    alert(err.message);
  }
}

/* ==================== SYNCHRONISATION AVANT RENDU ==================== */
function syncFormToState() {
  if (!currentProject) return;
  currentProject.title = $("projectTitleInput").value || currentProject.title;
  const posVal = $("capPosSelect").value;
  currentProject.captionStyle = {
    ...(currentProject.captionStyle || {}),
    showCaptions: $("chkShowCaptions").checked,
    size: Number($("capSizeInput").value || 72),
    position: posVal,
  };
  if (posVal !== "custom") {
    delete currentProject.captionStyle.customY;
  }
  currentProject.brandKit = {
    ...(currentProject.brandKit || {}),
    accentColor: $("capAccentColor").value,
    watermarkTop: $("wmTopInput").value,
    watermarkBottom: $("wmBotInput").value,
  };
  currentProject.graphics = {
    ...(currentProject.graphics || {}),
    showWatermark: $("chkShowWatermark").checked,
  };
  currentProject.transitions = {
    auto: $("chkAutoTransitions").checked,
    style: document.querySelector("#transitionsGrid .preset-card.active")?.dataset.tr || "none",
    durationSec: Number($("trDurSlider").value || 22) / 100,
  };

  if (currentProject.kind !== "bea-short") {
    currentProject.hookRibbon = {
      ...(currentProject.hookRibbon || {}),
      enabled: $("chkRibbonEnabled").checked,
      hookStyle: $("hookStyleSelect").value,
      name: $("ribbonNameInput").value,
      role: $("ribbonRoleInput").value,
      startSec: Number($("ribbonStartInput").value || 0.15),
      endSec: Number($("ribbonEndInput").value || 3.0),
    };
    currentProject.insertCard = {
      ...(currentProject.insertCard || {}),
      enabled: $("chkInsertEnabled").checked,
      startSec: Number($("insStartInput").value || 4.5),
      endSec: Number($("insEndInput").value || 7.2),
      eyebrow: $("insEyebrowInput").value,
      line1: $("insLine1Input").value,
      emphasis: $("insEmphasisInput").value,
      line2: $("insLine2Input").value,
    };
  } else {
    currentProject.hookLines = $("beaHookTextarea").value.split(/\r?\n/).filter(Boolean);
  }

  currentProject.music = {
    ...(currentProject.music || {}),
    enabled: $("chkMusicEnabled").checked,
    volumeDb: Number($("musicVolSlider").value),
    startSec: Number($("musicStartInput").value || 0),
  };
  collectCoverSpec();
}

function activateLeftPanel(panelName) {
  document.querySelectorAll("#leftIconRail .rail-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.panel === panelName);
  });
  document.querySelectorAll(".tool-pane").forEach((p) => {
    p.classList.toggle("active", p.id === `pane-${panelName}`);
  });
  if (panelName === "covers") {
    setStageMode("cover");
    renderCoverPreview(false);
  } else if (activeStageMode === "cover") {
    setStageMode("video");
  }
}

function closeAllPopovers() {
  ["bgPopoverMenu", "aspectPopoverMenu", "layoutPopoverMenu", "cropPopoverMenu"].forEach((id) => {
    $(id).classList.add("hidden");
  });
}

/* ==================== BOUCLE ANIMATION LECTURE LIVE (60 FPS) ==================== */
function startPlaybackRaf() {
  cancelAnimationFrame(canvasRafId);
  const tick = () => {
    const vid = $("videoPlayer");
    if (!vid.paused && !vid.ended) {
      handleVideoTimeTick();
      canvasRafId = requestAnimationFrame(tick);
    }
  };
  canvasRafId = requestAnimationFrame(tick);
}

function handleVideoTimeTick() {
  if (!currentProject) return;
  const vid = $("videoPlayer");
  const t = vid.currentTime || 0;

  // Saut non-destructif des portions coupées/supprimées entre plans pendant la lecture live
  if (activeStageMode === "video" && !vid.paused && Array.isArray(currentProject.shots) && currentProject.shots.length > 0) {
    const shots = currentProject.shots;
    const inAny = shots.some((s) => t >= s.startSec - 0.04 && t <= s.endSec + 0.04);
    if (!inAny) {
      const nextShot = shots.find((s) => s.startSec > t);
      if (nextShot) {
        vid.currentTime = nextShot.startSec;
      } else if (t > shots[shots.length - 1].endSec + 0.06) {
        vid.pause();
        vid.currentTime = shots[shots.length - 1].endSec;
      }
    }
  }

  // Effet visuel de transition live aux coupures entre plans
  const curShot = getActiveShotAtTime(t);
  if (!vid.paused && curShot.idx !== lastTransitionShotIdx) {
    if (lastTransitionShotIdx !== -1 && currentProject.transitions?.auto && currentProject.transitions?.style !== "none") {
      const flash = $("transitionFlashOverlay");
      flash.style.background = currentProject.transitions.style === "flash_white" ? "#ffffff" : "#000000";
      flash.style.opacity = "0.82";
      setTimeout(() => { flash.style.opacity = "0"; }, Math.round((currentProject.transitions.durationSec || 0.22) * 650));
    }
    lastTransitionShotIdx = curShot.idx;
  }

  updatePlayheadAndTimecode(t);
  updateLiveCanvasAll();
}

/* ==================== GLOBAL EVENTS ==================== */
function bindGlobalEvents() {
  // Switch Éditeur <-> Calendrier Social
  document.querySelectorAll("#mainAppViewSwitch .nav-pill").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll("#mainAppViewSwitch .nav-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const isCal = btn.dataset.appview === "calendar";
      $("appViewEditor").classList.toggle("hidden", isCal);
      $("appViewCalendar").classList.toggle("hidden", !isCal);
      $("editorProjectPicker").classList.toggle("hidden", isCal);
      if (isCal) renderCalendarMonth();
      else {
        updateCanvasGeometry();
        updateLiveCanvasAll();
      }
    };
  });

  $("filterBrand").onchange = () => {
    populateProjectSelect();
    if ($("projectSelect").options.length > 0) selectProject($("projectSelect").value);
  };
  $("projectSelect").onchange = (e) => selectProject(e.target.value);

  // Import d'une nouvelle vidéo à monter (Barre du haut)
  $("topImportVideoInput").onchange = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) await handleImportVideoFile(f);
  };

  // Undo / Redo
  $("btnUndo").onclick = () => {
    if (!undoStack.length) return;
    redoStack.push(JSON.stringify(currentProject));
    currentProject = ensureProjectDefaults(JSON.parse(undoStack.pop()));
    closeInlineCanvasEditor();
    updateUndoButtons();
    refreshAllEditorViews();
  };
  $("btnRedo").onclick = () => {
    if (!redoStack.length) return;
    undoStack.push(JSON.stringify(currentProject));
    currentProject = ensureProjectDefaults(JSON.parse(redoStack.pop()));
    closeInlineCanvasEditor();
    updateUndoButtons();
    refreshAllEditorViews();
  };

  // Raccourcis clavier (Espace = Play/Pause, S = Split, Ctrl+Z = Undo, Ctrl+Y = Redo, Esc = Fermer éditeur inline)
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && inlineEditState.type) {
      closeInlineCanvasEditor();
      return;
    }
    const ae = document.activeElement;
    if (ae && (["INPUT", "TEXTAREA", "SELECT"].includes(ae.tagName) || ae.isContentEditable)) return;

    if (e.code === "Space") {
      e.preventDefault();
      const v = $("videoPlayer");
      if (v.paused) v.play().catch(() => {}); else v.pause();
    } else if (e.key === "s" || e.key === "S") {
      e.preventDefault();
      splitSegmentAtPlayhead();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
      e.preventDefault();
      $("btnUndo").click();
    } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
      e.preventDefault();
      $("btnRedo").click();
    }
  });

  // Left Icon Rail
  document.querySelectorAll("#leftIconRail .rail-btn").forEach((btn) => {
    btn.onclick = () => activateLeftPanel(btn.dataset.panel);
  });

  // Popovers barre haute canevas
  const togglePop = (menuId) => {
    const wasHidden = $(menuId).classList.contains("hidden");
    closeAllPopovers();
    if (wasHidden) $(menuId).classList.remove("hidden");
  };
  $("btnBgPopover").onclick = (e) => { e.stopPropagation(); togglePop("bgPopoverMenu"); };
  $("btnAspectPopover").onclick = (e) => { e.stopPropagation(); togglePop("aspectPopoverMenu"); };
  $("btnLayoutPopover").onclick = (e) => { e.stopPropagation(); togglePop("layoutPopoverMenu"); };
  $("btnCropPopover").onclick = (e) => { e.stopPropagation(); togglePop("cropPopoverMenu"); };
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".popover-anchor")) closeAllPopovers();
  });

  // Clic sur le fond vide du canevas vidéo -> ferme l'éditeur inline ou Play/Pause
  $("canvasInteractiveStage").onclick = (e) => {
    if (e.target !== $("canvasInteractiveStage")) return;
    if (inlineEditState.type) {
      closeInlineCanvasEditor();
    } else {
      const v = $("videoPlayer");
      if (v.paused) v.play().catch(() => {}); else v.pause();
    }
  };

  // Boutons rapides sur le canevas (+ Sous-titre / + Texte)
  const triggerAddSubOnCanvas = (e) => {
    e?.stopPropagation();
    if (!currentProject) return;
    $("videoPlayer").pause();
    if (activeStageMode !== "video") setStageMode("video");
    activateLeftPanel("captions");
    const idx = insertSubtitleAtTime(null, "NOUVEAU SOUS-TITRE");
    if (idx >= 0) {
      seekVideo(currentProject.subtitles[idx].startSec + 0.02);
      openInlineCanvasEditor("subtitle", idx);
    }
  };
  $("btnAddSubAtTimeHover").onclick = triggerAddSubOnCanvas;
  $("btnQuickAddSubCanvas").onclick = triggerAddSubOnCanvas;

  $("btnQuickAddTextCanvas").onclick = () => {
    if (!currentProject) return;
    $("videoPlayer").pause();
    if (activeStageMode !== "video") setStageMode("video");
    activateLeftPanel("text");
    $("btnAddTextOverlay").click();
    const lastIdx = (currentProject.textOverlays || []).length - 1;
    if (lastIdx >= 0) openInlineCanvasEditor("textOverlay", lastIdx);
  };

  // Aspect Ratio selection (APERÇU INSTANTANÉ SUR #videoWrap !)
  document.querySelectorAll("#aspectPopoverMenu .pop-option").forEach((btn) => {
    btn.onclick = () => {
      if (!currentProject) return;
      pushUndoSnapshot();
      currentProject.aspect = btn.dataset.aspect;
      if (activeStageMode === "rendered") setStageMode("video");
      syncCanvasToolbarLabels();
      updateCanvasGeometry();
      updateLiveCanvasAll();
      closeAllPopovers();
      setStatus(`Format ${btn.dataset.aspect} appliqué en direct`);
    };
  });

  // Layout selection (8 layouts OpusClip — APERÇU INSTANTANÉ !)
  document.querySelectorAll("#layoutOptionsList .pop-option").forEach((btn) => {
    btn.onclick = () => {
      if (!currentProject?.shots?.length) return;
      pushUndoSnapshot();
      if (activeStageMode === "rendered") setStageMode("video");
      const lay = btn.dataset.layout;
      if ($("chkLayoutGlobal").checked) {
        currentProject.shots.forEach((s) => { s.layout = lay; });
      } else {
        const curT = $("videoPlayer").currentTime || 0;
        const activeAtT = getActiveShotAtTime(curT);
        selectedShotIdx = activeAtT.idx;
        currentProject.shots[selectedShotIdx].layout = lay;
      }
      syncCanvasToolbarLabels();
      renderBottomTimeline();
      updateLiveCanvasAll();
      closeAllPopovers();
      setStatus(`Layout ${lay} appliqué en direct`);
    };
  });

  // Background / Corner / Padding controls (APERÇU CSS/CANVAS INSTANTANÉ !)
  $("bgStyleSelect").onchange = (e) => {
    if (!currentProject) return;
    pushUndoSnapshot();
    if (activeStageMode === "rendered") setStageMode("video");
    currentProject.background.style = e.target.value;
    if ((e.target.value === "blur" || e.target.value === "color") && !currentProject.background.padding) {
      const sh = getActiveShotAtTime($("videoPlayer").currentTime || 0);
      if (sh.layout !== "fit") {
        currentProject.background.padding = 24;
      }
    }
    syncCanvasToolbarLabels();
    updateLiveCanvasAll();
  };
  $("bgColorInput").oninput = (e) => {
    if (!currentProject) return;
    currentProject.background.color = e.target.value;
    updateLiveCanvasAll();
  };
  $("bgBlurSlider").oninput = (e) => {
    if (!currentProject) return;
    currentProject.background.blurAmount = Number(e.target.value);
    $("bgBlurVal").textContent = e.target.value;
    updateLiveCanvasAll();
  };
  $("bgCornerSlider").oninput = (e) => {
    if (!currentProject) return;
    currentProject.background.cornerRadius = Number(e.target.value);
    $("bgCornerVal").textContent = `${e.target.value} px`;
    updateLiveCanvasAll();
  };
  $("bgPaddingSlider").oninput = (e) => {
    if (!currentProject) return;
    currentProject.background.padding = Number(e.target.value);
    $("bgPaddingVal").textContent = `${e.target.value} px`;
    updateLiveCanvasAll();
  };
  $("btnApplyBgAll").onclick = () => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.shots.forEach((s) => { s.padding = currentProject.background.padding; });
    closeAllPopovers();
    updateLiveCanvasAll();
    setStatus("Background & Padding appliqués à tous les plans");
  };
  $("btnResetBg").onclick = () => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.background = { style: "none", color: "#0A1520", blurAmount: 24, cornerRadius: 0, padding: 0 };
    currentProject.shots.forEach((s) => { delete s.padding; });
    syncCanvasToolbarLabels();
    updateLiveCanvasAll();
  };

  // Crop segment sliders (APERÇU INSTANTANÉ !)
  $("segPanXSlider").onfocus = () => pushUndoSnapshot();
  $("segPanXSlider").oninput = (e) => {
    const sh = currentProject?.shots?.[selectedShotIdx];
    if (sh) {
      sh.panX = Number(e.target.value);
      $("segPanXVal").textContent = `${e.target.value}%`;
      updateLiveCanvasAll();
    }
  };
  $("segPanYSlider").onfocus = () => pushUndoSnapshot();
  $("segPanYSlider").oninput = (e) => {
    const sh = currentProject?.shots?.[selectedShotIdx];
    if (sh) {
      sh.panY = Number(e.target.value);
      $("segPanYVal").textContent = `${e.target.value}%`;
      updateLiveCanvasAll();
    }
  };
  $("segZoomSlider").onfocus = () => pushUndoSnapshot();
  $("segZoomSlider").oninput = (e) => {
    const sh = currentProject?.shots?.[selectedShotIdx];
    if (sh) {
      sh.zoom = Number(e.target.value) / 100;
      $("segZoomVal").textContent = `${sh.zoom.toFixed(2)}x`;
      updateLiveCanvasAll();
    }
  };

  // Color correction toggle (APERÇU INSTANTANÉ !)
  $("btnColorCorrection").onclick = () => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.colorCorrection = !currentProject.colorCorrection;
    syncCanvasToolbarLabels();
    updateLiveCanvasAll();
  };

  // Stage Vidéo / Rendu MP4 / Cover switch
  document.querySelectorAll("#stageViewToggle .seg-btn").forEach((b) => {
    b.onclick = () => setStageMode(b.dataset.stage);
  });

  // Lecteur vidéo -> Playhead + Calques WYSIWYG live
  const vid = $("videoPlayer");
  vid.onplay = () => {
    $("btnPlayPause").textContent = "⏸";
    closeInlineCanvasEditor();
    startPlaybackRaf();
  };
  vid.onpause = () => {
    $("btnPlayPause").textContent = "▶";
    cancelAnimationFrame(canvasRafId);
    updateLiveCanvasAll();
  };
  vid.onloadeddata = () => {
    updateCanvasGeometry();
    updatePlayheadAndTimecode(vid.currentTime || 0);
    updateLiveCanvasAll();
  };
  vid.onseeked = () => handleVideoTimeTick();
  vid.ontimeupdate = () => handleVideoTimeTick();

  // Timeline toolbar & scrubbing
  $("btnPlayPause").onclick = () => { if (vid.paused) vid.play().catch(() => {}); else vid.pause(); };
  $("btnSeekStart").onclick = () => seekVideo(0);
  $("btnSeekEnd").onclick = () => seekVideo(getTimelineDuration());
  $("btnSplitAtPlayhead").onclick = splitSegmentAtPlayhead;
  $("btnMergeSegment").onclick = mergeSelectedSegment;
  $("btnDeleteSegment").onclick = deleteSelectedSegment;
  $("tlZoomSlider").oninput = () => renderBottomTimeline();
  $("btnIntroTile").onclick = () => {
    activateLeftPanel("hook");
    if (currentProject?.kind !== "bea-short" && currentProject?.hookRibbon) {
      currentProject.hookRibbon.enabled = true;
      renderHookPane();
      renderBottomTimeline();
      seekVideo(currentProject.hookRibbon.startSec ?? 0.15);
      openInlineCanvasEditor("hook", 0);
    }
  };
  $("btnOutroTile").onclick = () => {
    activateLeftPanel("text");
    $("btnAddTextOverlay").click();
  };
  bindTimelineScrubbing();

  // ==================== LISTENERS PANNEAU 1 : CAPTIONS ====================
  $("btnTranscribeWhisper").onclick = runWhisperTranscription;
  $("btnAddSubtitlePlayhead").onclick = () => {
    vid.pause();
    const idx = insertSubtitleAtTime(null, "NOUVEAU SOUS-TITRE");
    if (idx >= 0) {
      seekVideo(currentProject.subtitles[idx].startSec + 0.02);
      openInlineCanvasEditor("subtitle", idx);
    }
  };
  $("btnClearAllSubtitles").onclick = clearAllSubtitles;

  $("chkShowCaptions").onchange = (e) => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.captionStyle = { ...(currentProject.captionStyle || {}), showCaptions: e.target.checked };
    updateLiveCanvasAll();
  };
  $("capSizeInput").oninput = (e) => {
    if (!currentProject) return;
    currentProject.captionStyle = { ...(currentProject.captionStyle || {}), size: clamp(36, 110, e.target.value) };
    updateLiveCanvasAll();
  };
  $("capPosSelect").onchange = (e) => {
    if (!currentProject) return;
    pushUndoSnapshot();
    const pos = e.target.value;
    currentProject.captionStyle = { ...(currentProject.captionStyle || {}), position: pos };
    if (pos !== "custom") delete currentProject.captionStyle.customY;
    updateLiveCanvasAll();
  };
  $("capAccentColor").oninput = (e) => {
    if (!currentProject) return;
    currentProject.brandKit = { ...(currentProject.brandKit || {}), accentColor: e.target.value };
    updateLiveCanvasAll();
  };

  $("exportSubSelect").onchange = async (e) => {
    const fmt = e.target.value;
    if (!fmt || !currentProject) return;
    e.target.value = "";
    try {
      const res = await apiPost("/api/export-subtitles", { subtitles: currentProject.subtitles, format: fmt });
      const blob = new Blob([res.content], { type: "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(currentProject.title || "subtitles").slice(0, 40)}.${fmt}`;
      a.click();
    } catch (err) {
      alert(err.message);
    }
  };

  $("btnReplaceAllWords").onclick = async () => {
    const wrong = $("findWordInput").value.trim();
    const right = $("replaceWordInput").value.trim();
    if (!wrong || !right || !currentProject) return;
    pushUndoSnapshot();
    const rx = new RegExp(wrong.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    let count = 0;
    for (const s of currentProject.subtitles || []) {
      if (rx.test(s.text)) {
        s.text = s.text.replace(rx, right);
        count++;
        rx.lastIndex = 0;
      }
    }
    if ($("chkSaveLexique").checked) {
      await apiPost("/api/lexique", { wrongWord: wrong, rightWord: right });
    }
    renderSubtitlesList();
    renderBottomTimeline();
    updateLiveCanvasAll();
    setStatus(`${count} occurrence(s) corrigée(s)`);
  };
  $("subFilterInput").oninput = () => renderSubtitlesList();

  // ==================== LISTENERS PANNEAU 2 : MY LIBRARY ====================
  document.querySelectorAll("#libFilterTabs .seg-btn").forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll("#libFilterTabs .seg-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      activeLibFilter = b.dataset.ltype;
      renderMyLibraryPane();
    };
  });
  $("libUploadInput").onchange = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    if (f.type.startsWith("video/")) {
      await handleImportVideoFile(f);
      return;
    }
    const kind = f.type.startsWith("audio/") ? "music" : "broll";
    await uploadFile(f, kind);
    libraries = await apiGet("/api/libraries");
    renderMyLibraryPane();
    renderAudioPane();
  };

  // ==================== LISTENERS PANNEAU 3 : BRAND KIT ====================
  $("btnCreateBrandKit").onclick = async () => {
    const name = $("newKitName").value.trim();
    if (!name) return;
    const res = await apiPost("/api/brand-kits", {
      name,
      accentColor: $("newKitAccent").value,
      font: "Montserrat ExtraBold",
      captionPreset: "laviedhom_pill",
      watermarkTop: $("newKitWmTop").value.trim() || name.toUpperCase(),
      watermarkBottom: "",
    });
    libraries.brandKits = res.brandKits;
    $("newKitName").value = "";
    renderBrandKits();
    setStatus(`Brand kit « ${name} » créé`);
  };

  // ==================== LISTENERS PANNEAU 4 : B-ROLL ====================
  $("btnAddBrollPlayhead").onclick = () => {
    if (!currentProject) return;
    pushUndoSnapshot();
    const t = Number(($("videoPlayer").currentTime || 4).toFixed(1));
    const defaultImg = (libraries.brolls || []).find((it) => it.mediaType === "image");
    currentProject.brolls.push({
      id: `broll-${Date.now()}`,
      startSec: t,
      endSec: Number((t + 3.2).toFixed(1)),
      mode: "fullscreen",
      imagePath: defaultImg?.path || "",
      brollKey: defaultImg?.brollKey || defaultImg?.path || "",
      caption: defaultImg?.name || "B-Roll",
    });
    renderBrollPane();
    renderBottomTimeline();
    updateLiveCanvasAll();
    openBrollGalleryModalForIndex(currentProject.brolls.length - 1);
  };
  $("btnCloseBrollModal").onclick = () => $("brollModal").classList.add("hidden");

  // ==================== LISTENERS PANNEAU 5 : HOOK ====================
  $("chkRibbonEnabled").onchange = (e) => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.hookRibbon.enabled = e.target.checked;
    if (e.target.checked) seekVideo(currentProject.hookRibbon.startSec ?? 0.15);
    renderBottomTimeline();
    updateLiveCanvasAll();
  };
  $("ribbonStartInput").oninput = (e) => {
    if (!currentProject) return;
    currentProject.hookRibbon.startSec = Math.max(0, Number(e.target.value || 0));
    renderBottomTimeline();
    updateLiveCanvasAll();
  };
  $("ribbonEndInput").oninput = (e) => {
    if (!currentProject) return;
    currentProject.hookRibbon.endSec = Math.max(0.4, Number(e.target.value || 3));
    renderBottomTimeline();
    updateLiveCanvasAll();
  };
  $("btnPreviewHook").onclick = () => {
    if (!currentProject) return;
    $("videoPlayer").pause();
    seekVideo(Number(currentProject.hookRibbon?.startSec ?? 0.15) + 0.05);
  };
  $("hookStyleSelect").onchange = (e) => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.hookRibbon.hookStyle = e.target.value;
    updateLiveCanvasAll();
  };
  $("ribbonNameInput").onfocus = () => pushUndoSnapshot();
  $("ribbonNameInput").oninput = (e) => {
    if (!currentProject) return;
    currentProject.hookRibbon.name = e.target.value;
    renderBottomTimeline();
    updateLiveCanvasAll();
  };
  $("ribbonRoleInput").onfocus = () => pushUndoSnapshot();
  $("ribbonRoleInput").oninput = (e) => {
    if (!currentProject) return;
    currentProject.hookRibbon.role = e.target.value;
    updateLiveCanvasAll();
  };
  $("btnResetHookPos").onclick = () => {
    if (!currentProject?.hookRibbon) return;
    pushUndoSnapshot();
    delete currentProject.hookRibbon.posX;
    delete currentProject.hookRibbon.posY;
    updateLiveCanvasAll();
  };
  $("beaHookTextarea").onfocus = () => pushUndoSnapshot();
  $("beaHookTextarea").oninput = (e) => {
    if (!currentProject) return;
    currentProject.hookLines = e.target.value.split(/\r?\n/).filter(Boolean);
    updateLiveCanvasAll();
  };

  // ==================== LISTENERS PANNEAU 6 : TRANSITIONS ====================
  $("chkAutoTransitions").onchange = (e) => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.transitions.auto = e.target.checked;
  };
  document.querySelectorAll("#transitionsGrid .preset-card").forEach((b) => {
    b.onclick = () => {
      if (!currentProject) return;
      pushUndoSnapshot();
      document.querySelectorAll("#transitionsGrid .preset-card").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      currentProject.transitions.style = b.dataset.tr;
      if (b.dataset.tr !== "none") {
        currentProject.transitions.auto = true;
        $("chkAutoTransitions").checked = true;
      }
    };
  });
  $("trDurSlider").oninput = (e) => {
    const d = Number(e.target.value) / 100;
    $("trDurLabel").textContent = `${d.toFixed(2)} s`;
    if (currentProject?.transitions) currentProject.transitions.durationSec = d;
  };

  // ==================== LISTENERS PANNEAU 7 : TEXT & INSERT CARD ====================
  $("projectTitleInput").onfocus = () => pushUndoSnapshot();
  $("projectTitleInput").oninput = (e) => {
    if (currentProject) currentProject.title = e.target.value;
  };
  $("chkInsertEnabled").onchange = (e) => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.insertCard.enabled = e.target.checked;
    if (e.target.checked) {
      if (!currentProject.insertCard.emphasis) currentProject.insertCard.emphasis = "POINT CLÉ";
      $("insEmphasisInput").value = currentProject.insertCard.emphasis;
      seekVideo(Number(currentProject.insertCard.startSec ?? 4.5) + 0.1);
    }
    renderBottomTimeline();
    updateLiveCanvasAll();
  };
  $("btnSeekInsertCard").onclick = () => {
    if (!currentProject) return;
    $("videoPlayer").pause();
    seekVideo(Number(currentProject.insertCard?.startSec ?? 4.5) + 0.1);
  };
  ["insStartInput", "insEndInput", "insEyebrowInput", "insLine1Input", "insEmphasisInput", "insLine2Input"].forEach((id) => {
    $(id).onfocus = () => pushUndoSnapshot();
    $(id).oninput = () => {
      if (!currentProject) return;
      currentProject.insertCard.startSec = Number($("insStartInput").value || 4.5);
      currentProject.insertCard.endSec = Number($("insEndInput").value || 7.2);
      currentProject.insertCard.eyebrow = $("insEyebrowInput").value;
      currentProject.insertCard.line1 = $("insLine1Input").value;
      currentProject.insertCard.emphasis = $("insEmphasisInput").value;
      currentProject.insertCard.line2 = $("insLine2Input").value;
      renderBottomTimeline();
      updateLiveCanvasAll();
    };
  });

  $("btnAddTextOverlay").onclick = () => {
    if (!currentProject) return;
    pushUndoSnapshot();
    const t = Number(($("videoPlayer").currentTime || 2).toFixed(1));
    currentProject.textOverlays = currentProject.textOverlays || [];
    currentProject.textOverlays.push({
      id: `tov-${Date.now()}`,
      preset: "headline",
      startSec: t,
      endSec: Number((t + 3.5).toFixed(1)),
      text: "POINT CLÉ",
      subtext: "",
      color: currentProject.brandKit?.accentColor || "#004E7E",
      posX: 50,
      posY: 20,
    });
    renderTextPane();
    renderBottomTimeline();
    updateLiveCanvasAll();
  };

  // ==================== LISTENERS PANNEAU 8 : GRAPHICS ====================
  $("chkShowWatermark").onchange = (e) => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.graphics = { ...(currentProject.graphics || {}), showWatermark: e.target.checked };
    updateLiveCanvasAll();
  };
  $("wmTopInput").onfocus = () => pushUndoSnapshot();
  $("wmTopInput").oninput = (e) => {
    if (!currentProject) return;
    currentProject.brandKit.watermarkTop = e.target.value;
    updateLiveCanvasAll();
  };
  $("wmBotInput").onfocus = () => pushUndoSnapshot();
  $("wmBotInput").oninput = (e) => {
    if (!currentProject) return;
    currentProject.brandKit.watermarkBottom = e.target.value;
    updateLiveCanvasAll();
  };
  $("btnResetWatermarkPos").onclick = () => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.graphics = { ...(currentProject.graphics || {}), posX: 86, posY: 8 };
    updateLiveCanvasAll();
  };

  // ==================== LISTENERS PANNEAU 9 : AUDIO ====================
  $("chkMusicEnabled").onchange = (e) => {
    if (!currentProject) return;
    pushUndoSnapshot();
    currentProject.music.enabled = e.target.checked;
    renderAudioPane();
  };
  $("musicVolSlider").oninput = (e) => {
    $("musicVolLabel").textContent = `${e.target.value} dB`;
    if (currentProject?.music) currentProject.music.volumeDb = Number(e.target.value);
  };
  $("musicStartInput").oninput = (e) => {
    if (currentProject?.music) currentProject.music.startSec = Math.max(0, Number(e.target.value || 0));
  };
  document.querySelectorAll("#musicMoodFilter .seg-btn").forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll("#musicMoodFilter .seg-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      activeMusicMood = b.dataset.mood;
      renderAudioPane();
    };
  });
  $("uploadMusicInput").onchange = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f || !currentProject) return;
    const p = await uploadFile(f, "music");
    libraries = await apiGet("/api/libraries");
    pushUndoSnapshot();
    currentProject.music.path = p;
    currentProject.music.enabled = true;
    renderAudioPane();
  };

  // ==================== LISTENERS PANNEAU 10 : COVERS ====================
  document.querySelectorAll("#coverFormatSwitch .seg-btn").forEach((b) => {
    b.onclick = () => setCoverFormat(b.dataset.cformat, true);
  });
  $("csBrandSelect").onchange = (e) => {
    $("csAccentInput").value = e.target.value === "bea" ? "#F27360" : "#004E7E";
    scheduleCoverPreview();
  };
  $("clModeSelect").onchange = (e) => {
    $("clDuoBox").classList.toggle("hidden", e.target.value === "split");
    $("clSplitBox").classList.toggle("hidden", e.target.value !== "split");
    scheduleCoverPreview();
  };
  $("chkShowSafeGrid").onchange = (e) => {
    $("safeZoneGuide").classList.toggle("hidden", !(activeCoverFormat === "9:16" && e.target.checked));
  };
  [
    "csFocusX", "csFocusY", "csZoom", "csCenterY", "csAccentInput", "csEyebrowInput", "csLinesTextarea",
    "clDuoFocusX", "clDuoFocusY", "clDuoZoom", "clLeftFocusX", "clLeftFocusY", "clLeftZoom",
    "clRightFocusX", "clRightFocusY", "clRightZoom", "clAccentInput", "clHeadlineInput", "clTopicsInput", "clSeriesInput", "clBylineInput",
  ].forEach((id) => {
    $(id).oninput = () => scheduleCoverPreview();
  });
  $("btnCsUseCurrentFrame").onclick = async () => {
    const p = await captureCurrentVideoFrame();
    if (p) { currentProject.coverShort.bgImage = p; renderCoverPreview(false); }
  };
  $("btnClUseFrameDuo").onclick = async () => {
    const p = await captureCurrentVideoFrame();
    if (p) { currentProject.coverLong.duoImage = p; renderCoverPreview(false); }
  };
  $("btnClUseFrameLeft").onclick = async () => {
    const p = await captureCurrentVideoFrame();
    if (p) { currentProject.coverLong.leftImage = p; renderCoverPreview(false); }
  };
  $("btnClUseFrameRight").onclick = async () => {
    const p = await captureCurrentVideoFrame();
    if (p) { currentProject.coverLong.rightImage = p; renderCoverPreview(false); }
  };
  $("csUploadBgInput").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (f) { currentProject.coverShort.bgImage = await uploadFile(f, "cover"); renderCoverPreview(false); }
  };
  $("clUploadDuoInput").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (f) { currentProject.coverLong.duoImage = await uploadFile(f, "cover"); renderCoverPreview(false); }
  };
  $("clUploadLeftInput").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (f) { currentProject.coverLong.leftImage = await uploadFile(f, "cover"); renderCoverPreview(false); }
  };
  $("clUploadRightInput").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (f) { currentProject.coverLong.rightImage = await uploadFile(f, "cover"); renderCoverPreview(false); }
  };
  $("btnRefreshCoverPreview").onclick = () => renderCoverPreview(false);
  $("btnSaveFinalCover").onclick = () => renderCoverPreview(true);

  // ==================== SAVE & RENDER VIDEO ====================
  $("btnSaveOnly").onclick = async () => {
    if (!currentProject) return;
    syncFormToState();
    setStatus("Sauvegarde...", true);
    try {
      await apiPost("/api/save", { project: currentProject });
      setStatus("Enregistré ✓");
    } catch (err) {
      setStatus("Erreur sauvegarde", true);
      alert(err.message);
    }
  };

  $("btnRenderVideo").onclick = async () => {
    if (!currentProject) return;
    closeInlineCanvasEditor();
    syncFormToState();
    const btn = $("btnRenderVideo");
    btn.disabled = true;
    setStatus("Rendu FFmpeg V2 (HDR 10-bit)...", true);
    try {
      const res = await apiPost("/api/render-video", {
        project: currentProject,
        overwriteFinal: $("chkOverwriteFinal").checked,
      });
      currentProject.previewVideo = res.videoPath;
      syncStageRenderedButtonVisibility();

      // Basculer sur l'aperçu du MP4 rendu tout frais (tout en gardant "Vidéo" dispo pour continuer l'édition !)
      const prevT = vid.currentTime || 0;
      const hasSeparateCleanSource = Boolean(
        currentProject.sourceVideo &&
        currentProject.sourceVideo !== res.videoPath &&
        (currentProject.kind === "laviedhom-short" || currentProject.kind === "custom-video")
      );
      if (hasSeparateCleanSource) {
        setStageMode("rendered");
      } else {
        vid.src = mediaUrl(res.videoPath, true);
        vid.dataset.loadedPath = res.videoPath;
        setStageMode("video");
      }
      vid.currentTime = prevT;
      timelineData = await apiGet(`/api/timeline-assets?path=${encodeURIComponent(res.videoPath)}`);
      renderBottomTimeline();
      setStatus("Vidéo MP4 rendue avec succès !");
    } catch (err) {
      setStatus("Erreur rendu", true);
      alert(err.message);
    } finally {
      btn.disabled = false;
    }
  };

  // ==================== CALENDAR & SCHEDULE MODAL ====================
  $("btnOpenScheduleFromEditor").onclick = () => {
    syncFormToState();
    openScheduleModal({});
  };
  $("btnNewScheduleModal").onclick = () => openScheduleModal({});
  $("btnCloseScheduleModal").onclick = () => $("scheduleModal").classList.add("hidden");
  $("btnCalPrevMonth").onclick = () => {
    calViewDate = new Date(calViewDate.getFullYear(), calViewDate.getMonth() - 1, 1);
    renderCalendarMonth();
  };
  $("btnCalNextMonth").onclick = () => {
    calViewDate = new Date(calViewDate.getFullYear(), calViewDate.getMonth() + 1, 1);
    renderCalendarMonth();
  };
  $("calUploadLocalVideo").onchange = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    const p = await uploadFile(f, "video");
    openScheduleModal({ customVideo: p });
  };
  $("schedUploadCover").onchange = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    schedCustomCoverPath = await uploadFile(f, "cover");
    $("schedCoverPreview").src = mediaUrl(schedCustomCoverPath, true);
    $("schedCoverPreview").classList.remove("hidden");
  };
  $("btnAutoGenerateCopy").onclick = () => autoFillScheduleCopy();
  ["schedYtDesc", "schedTtCap", "schedIgCap", "schedLiCap"].forEach((id) => {
    $(id).oninput = updateCharCounters;
  });
  $("btnPostNow").onclick = () => submitSchedule(true);
  $("btnConfirmSchedule").onclick = () => submitSchedule(false);
  $("btnDeleteScheduledPost").onclick = async () => {
    if (!editingPostId) return;
    try {
      const res = await apiPost("/api/calendar/delete", { id: editingPostId });
      scheduledPosts = res.posts || [];
      updateCalendarBadge();
      renderCalendarMonth();
      $("scheduleModal").classList.add("hidden");
      setStatus("Post annulé");
    } catch (err) {
      alert(err.message);
    }
  };

  // Paramètres Drive & Export
  $("btnOpenCalSettings").onclick = () => {
    $("cfgDriveSyncFolder").value = calendarConfig.driveSyncFolder || "";
    $("cfgDriveFolderId").value = calendarConfig.googleDriveFolderId || "";
    if ($("cfgSheetId")) $("cfgSheetId").value = calendarConfig.googleSheetId || "";
    if ($("cfgN8nWebhook")) $("cfgN8nWebhook").value = "";
    $("calSettingsModal").classList.remove("hidden");
  };
  $("btnCloseCalSettings").onclick = () => $("calSettingsModal").classList.add("hidden");
  $("btnSaveCalSettings").onclick = async () => {
    calendarConfig.driveSyncFolder = $("cfgDriveSyncFolder").value.trim();
    calendarConfig.googleDriveFolderId = $("cfgDriveFolderId").value.trim();
    await apiPost("/api/calendar/config", { config: calendarConfig });
    $("calSettingsModal").classList.add("hidden");
    setStatus("Paramètres Drive enregistrés");
  };

  // Nettoyage automatique reprises (Gemini) + silences de fin
  const btnCleanCuts = $("btnCleanCuts");
  if (btnCleanCuts) {
    btnCleanCuts.onclick = async () => {
      if (!currentProject) return alert("Charge d'abord un projet vidéo.");
      const subs = currentProject.subtitles || [];
      const words = subs.flatMap((s) => {
        if (Array.isArray(s.words) && s.words.length) return s.words;
        const parts = String(s.text || "").trim().split(/\s+/).filter(Boolean);
        if (!parts.length) return [];
        const dur = Math.max(0.1, Number(s.end) - Number(s.start));
        return parts.map((w, idx) => ({
          word: w,
          start: Number(s.start) + (dur * idx) / parts.length,
          end: Number(s.start) + (dur * (idx + 1)) / parts.length,
        }));
      });
      if (!words.length) return alert("Lance d'abord la transcription pour détecter les reprises et silences.");
      try {
        btnCleanCuts.disabled = true;
        setStatus("Analyse reprises + silences en cours...");
        const res = await apiPost("/api/clean-cuts", {
          videoPath: currentProject.sourceVideo || currentProject.videoPath || null,
          words,
          duration: Number(currentProject.duration || 0),
        });
        const plan = res.plan || {};
        const keep = plan.keepSegments || [];
        const retakes = plan.retakesRemoved || [];
        const msg = `${retakes.length} reprise(s) détectée(s), ${keep.length} segment(s) propre(s) (moteur: ${plan.usedGemini ? "Gemini" : "fallback local"}). Appliquer à la timeline ?`;
        if (keep.length && confirm(msg)) {
          if (typeof pushUndoState === "function") pushUndoState();
          currentProject.segments = keep.map((k, idx) => ({
            id: `clean-${idx + 1}`,
            start: k.start,
            end: k.end,
            layout: currentProject.segments?.[0]?.layout || "fill",
          }));
          if (typeof renderTimeline === "function") renderTimeline();
          setStatus(`Nettoyage appliqué : ${retakes.length} reprise(s) retirée(s)`);
        } else {
          setStatus("Analyse terminée (aucune modification appliquée)");
        }
      } catch (err) {
        alert(`Erreur nettoyage : ${err.message}`);
        setStatus("Erreur nettoyage", true);
      } finally {
        btnCleanCuts.disabled = false;
      }
    };
  }
}

init().catch((err) => {
  console.error(err);
  setStatus("Erreur chargement", true);
});
