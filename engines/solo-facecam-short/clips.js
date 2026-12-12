// Generate vertical Shorts (V2 data-driven: 25-38s punchy OR 62-85s storytelling, fullscreen 9:16, 2.8s punch-ins, #004E7E emphasis, 0-3s top hook card, ducked music).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const W = path.join(ROOT, 'work');
const OUT_DIR = path.join(ROOT, 'output', 'clips');
fs.mkdirSync(OUT_DIR, { recursive: true });

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
const plan = JSON.parse(fs.readFileSync(path.join(W, 'plan.json'), 'utf8'));

const EMPHASIS_WORDS = new Set([
  'JAMAIS', 'TOUJOURS', 'PEUR', 'LIMITES', 'RESPECT', 'ARGENT', 'ACTION', 'DISCIPLINE',
  'PROIE', 'SEUL', 'SEULE', 'MENT', 'ÉCHEC', 'SUCCÈS', 'TRAHISON', 'GENTIL', 'FAIBLESSE',
  'IMPOSTEUR', 'REGARD', 'CRITIQUE', 'CRITIQUES', 'ENTOURAGE', 'CONTRÔLE', 'TEMPS', 'VÉRITÉ',
  'CONFLIT', 'POUVOIR', 'OBLIGÉ', 'MEURT', 'STOP', 'ERREUR', 'BUSINESS', 'ANALYST', 'CARRIÈRE',
]);

// Load cut-timeline words with clean UTF-8 typo fixes
const rawWords = fs.readFileSync(path.join(W, 'words_cut.json'), 'utf8')
  .split(/\r?\n/).filter(Boolean)
  .map(l => {
    const m = l.match(/"start":(\d+),"end":(\d+),"text":"(.*)"\}\s*$/);
    return m ? { s: +m[1] / 1000, e: +m[2] / 1000, t: m[3].replace(/\\"/g, '').replace(/"/g, '').trim() } : null;
  }).filter(w => w && w.t);

const wordFixes = new Map([
  ['ya', 'y a'],
  ['induz', 'induire'],
  ["l'effet", "l'EPHEC"],
  ['câble', 'cap'],
  ['dit-on', 'dites-vous'],
]);
for (const w of rawWords) {
  const key = w.t.toLowerCase().replace(/[.,!?]+$/, '');
  if (wordFixes.has(key)) w.t = wordFixes.get(key);
}

for (let i = 0; i < rawWords.length - 1; i++) {
  const a = rawWords[i].t.toLowerCase(), b = rawWords[i + 1].t.toLowerCase();
  if (a === 'la' && b === 'priori') { rawWords[i].t = "l'a"; }
  if (a === 'gens' && b === 'et' && rawWords[i + 2]?.t.toLowerCase() === 'erroné') { rawWords[i + 1].t = 'est'; }
  if (a === 'vous' && b === 'prendre' && rawWords[i + 2]?.t.toLowerCase() === 'protéger') { rawWords[i + 1].t = ''; }
}

const segMap = [];
let acc = 0;
for (const [a, b] of plan.segs) {
  segMap.push({ a, b, o0: acc, o1: acc + (b - a) });
  acc += (b - a);
}

function getSourceSlices(oStart, oEnd) {
  const slices = [];
  for (const m of segMap) {
    if (m.o1 <= oStart || m.o0 >= oEnd) continue;
    const os = Math.max(m.o0, oStart);
    const oe = Math.min(m.o1, oEnd);
    const sa = m.a + (os - m.o0);
    const sb = m.a + (oe - m.o0);
    if (sb - sa > 0.04) slices.push([sa, sb]);
  }
  return slices;
}

function ts(t) {
  t = Math.max(0, t);
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
  return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

function rrect(x, y, w, h, r) {
  const k = Math.round(r * 0.5523);
  return `m ${x + r} ${y} l ${x + w - r} ${y} b ${x + w - r + k} ${y} ${x + w} ${y + r - k} ${x + w} ${y + r} ` +
    `l ${x + w} ${y + h - r} b ${x + w} ${y + h - r + k} ${x + w - r + k} ${y + h} ${x + w - r} ${y + h} ` +
    `l ${x + r} ${y + h} b ${x + r - k} ${y + h} ${x} ${y + h - r + k} ${x} ${y + h - r} ` +
    `l ${x} ${y + r} b ${x} ${y + r - k} ${x + r - k} ${y} ${x + r} ${y}`;
}

// Example clip list (customize per video source)
const CLIPS = [
  {
    id: 'clip1-illusion-imposteur',
    start: 0.00,
    end: 33.90,
    title: ['Voici pq tu te sens', 'comme un imposteur', 'au travail'],
    music: 'music/piano_reflections_22.mp3',
    musicStart: 2,
    musicVolDb: -19,
    mood: 'Calme / introspectif (Piano Reflections — Mixkit)',
  },
];

const L = cfg.layout;
const outlineAss = L.outlineColorAss || '&H0020150A&';
const empAss = L.emphasisColorAss || '&H007E4E00&';
const zoomInterval = cfg.zoomMinInterval || 2.8;
const titleDurCfg = cfg.titleDurationSec || 3.0;
const offsetX = Math.max(-1, Math.min(1, cfg.cropOffsetX || 0));
const onlyId = process.argv[2] || null;

// Règle permanente 2026-12-01 : détection auto HDR (HLG/PQ/bt2020) -> passthrough 10-bit sans filtre couleur
function detectSourceColor(inputPath) {
  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=color_transfer,color_primaries',
      '-of', 'json', inputPath,
    ], { cwd: ROOT, encoding: 'utf8' });
    const st = (JSON.parse(out || '{}').streams || [])[0] || {};
    const tr = String(st.color_transfer || '').toLowerCase();
    const pr = String(st.color_primaries || '').toLowerCase();
    const isHDR = tr === 'arib-std-b67' || tr === 'smpte2084' || pr === 'bt2020';
    return { isHDR, trc: (tr === 'smpte2084' ? 'smpte2084' : 'arib-std-b67') };
  } catch {
    return { isHDR: false, trc: 'bt709' };
  }
}
const srcColor = detectSourceColor('work/proxy.mov');
const ovFmt = srcColor.isHDR ? 'yuv420p10' : 'auto';
const outPixFmt = srcColor.isHDR ? 'yuv420p10le' : 'yuv420p';

for (const clip of CLIPS) {
  if (onlyId && clip.id !== onlyId) continue;
  const slices = getSourceSlices(clip.start, clip.end);
  const srcMin = Math.max(0, slices[0][0] - 0.5);
  const srcMax = slices[slices.length - 1][1] + 0.5;
  const clipDur = slices.reduce((sum, [a, b]) => sum + (b - a), 0);

  if (clipDur >= 40 && clipDur <= 59) {
    console.warn(`[QC-DURATION-WARNING] ${clip.id} dure ${clipDur.toFixed(1)}s (zone morte TikTok 40-59s). Viser 25-38s ou 62-85s.`);
  }

  const relBetween = slices
    .map(([a, b]) => `between(t,${(a - srcMin).toFixed(3)},${(b - srcMin).toFixed(3)})`)
    .join('+');

  // Dynamic punch-ins every >= 2.8s at cut boundaries
  let cAcc = 0;
  const cutTimes = [];
  for (const [a, b] of slices) {
    cutTimes.push(cAcc);
    cAcc += (b - a);
  }
  const zRanges = [];
  let zoomed = false, lastToggle = 0, zStart = 0;
  for (let i = 1; i < cutTimes.length; i++) {
    const t = cutTimes[i];
    if (t - lastToggle >= zoomInterval) {
      if (!zoomed) zStart = t; else zRanges.push([zStart, t]);
      zoomed = !zoomed; lastToggle = t;
    }
  }
  if (zoomed) zRanges.push([zStart, clipDur]);
  const zExpr = zRanges.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+') || '0';

  const kept = rawWords
    .filter(w => w.t && ((w.s + w.e) / 2) >= clip.start && ((w.s + w.e) / 2) <= clip.end)
    .map(w => ({ t: w.t, s: Math.max(0, w.s - clip.start), e: Math.min(clipDur, w.e - clip.start) }));

  console.log(`[QC-OPENING-10-WORDS] ${clip.id}:`, kept.slice(0, 10).map(w => w.t).join(' '));
  if (kept.length && /^(et|mais|donc|alors|bonjour|salut|aujourd)/i.test(kept[0].t)) {
    console.warn(`[QC-WARNING] ${clip.id} demarre sur un connecteur faible:`, kept[0].t);
  }

  const chunks = [];
  let c = null;
  const strong = /[.,!?;:]$/;
  for (const w of kept) {
    const txt = w.t.replace(/[.,!?;:…"\u00AB\u00BB]+/g, '').toUpperCase();
    if (!txt) continue;
    if (c && (c.words.length >= 3 || (c.text + ' ' + txt).length > cfg.maxChars || w.s - c.e > 0.6 || c.brk)) {
      chunks.push(c); c = null;
    }
    if (!c) c = { words: [], text: '', s: w.s, e: w.e };
    c.words.push(txt); c.text = c.words.join(' '); c.e = w.e; c.brk = strong.test(w.t);
  }
  if (c) chunks.push(c);
  for (let i = 0; i < chunks.length; i++) {
    const n = chunks[i + 1];
    if (n && n.s - chunks[i].e < 0.6) chunks[i].e = n.s;
    chunks[i].e = Math.min(chunks[i].e, clipDur);
  }

  const titleDur = Math.min(clipDur, titleDurCfg);
  const assPath = path.join(W, `${clip.id}.ass`);
  const ass = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1080', 'PlayResY: 1920', 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cap,Montserrat ExtraBold,${L.capSize},&H00FFFFFF,&H00FFFFFF,${outlineAss},&H64000000,0,0,0,0,100,100,0,0,1,${L.capOutline},${L.capShadow},5,80,80,0,1`,
    `Style: CapPill,Montserrat ExtraBold,${L.capSize},&H00FFFFFF,&H00FFFFFF,${empAss},${empAss},0,0,0,0,100,100,0,0,3,14,0,5,80,80,0,1`,
    `Style: Title,Montserrat ExtraBold,${L.titleSize},&H0020150A,&H0020150A,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
    `Style: Box,Montserrat ExtraBold,20,&H00FFFFFF,&H00FFFFFF,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    `Dialogue: 1,${ts(0)},${ts(titleDur)},Box,,0,0,0,,{\\an7\\pos(${L.boxX},${L.boxY})\\p1\\bord0\\shad0\\fad(0,150)}${rrect(0, 0, L.boxW, L.boxH, L.boxR)}{\\p0}`,
    `Dialogue: 2,${ts(0)},${ts(titleDur)},Title,,0,0,0,,{\\an5\\pos(540,${L.boxY + L.boxH / 2})\\fsp0\\q2\\fad(0,150)}${clip.title.join('\\N')}`,
    ...chunks.map(ch => {
      const styleName = ch.words.some(w => EMPHASIS_WORDS.has(w)) ? 'CapPill' : 'Cap';
      return `Dialogue: 3,${ts(ch.s)},${ts(ch.e)},${styleName},,0,0,0,,{\\an5\\pos(540,${L.capY})\\fscx94\\fscy94\\t(0,80,\\fscx100\\fscy100)}${ch.text}`;
    }),
  ];
  fs.writeFileSync(assPath, '\ufeff' + ass.join('\r\n') + '\r\n', 'utf8');

  // Fullscreen 9:16 (no 4:3 blurred bars) + 1.12x punch-in zoom
  const useMusic = cfg.backgroundMusicEnabled === true && Boolean(clip.music || cfg.musicDefault);
  const musicPath = useMusic ? (clip.music && fs.existsSync(path.join(ROOT, clip.music)) ? clip.music : cfg.musicDefault) : null;
  const fadeOutSt = Math.max(0, clipDur - 1.8).toFixed(2);
  const filterPath = path.join(W, `${clip.id}.filter.txt`);
  const xBaseExpr = `(iw-ih*9/16)/2+(${offsetX.toFixed(3)})*(iw-ih*9/16)/2`;
  const xZoomExpr = `(iw-ih*9/16/1.12)/2+(${offsetX.toFixed(3)})*(iw-ih*9/16/1.12)/2`;
  const audioFc = useMusic && musicPath
    ? [
      `[0:a]aselect='${relBetween}',asetpts=N/SR/TB,highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=10:release=200,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo,asplit=2[v_main][v_sc];`,
      `[1:a]atrim=start=${clip.musicStart || 0}:duration=${(clipDur + 0.5).toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,equalizer=f=1200:t=q:w=1.2:g=-5,equalizer=f=2800:t=q:w=1.5:g=-4,volume=${clip.musicVolDb ?? -19}dB,afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutSt}:d=1.8[bg_raw];`,
      `[bg_raw][v_sc]sidechaincompress=threshold=0.04:ratio=4:attack=30:release=350[bg_ducked];`,
      `[v_main][bg_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[a]`,
    ]
    : [
      `[0:a]aselect='${relBetween}',asetpts=N/SR/TB,highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=10:release=200,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo,alimiter=limit=0.95[a]`,
    ];
  const fc = [
    `[0:v]fps=30,select='${relBetween}',setpts=N/30/TB,split=2[c1][c2];`,
    `[c1]crop=ih*9/16:ih:${xBaseExpr}:0,scale=1080:1920:flags=lanczos[fg];`,
    `[c2]crop=ih*9/16/1.12:ih/1.12:${xZoomExpr}:(ih-ih/1.12)*0.35,scale=1080:1920:flags=lanczos[fgz];`,
    `[fg][fgz]overlay=0:0:enable='${zExpr}':format=${ovFmt},ass=work/${clip.id}.ass:fontsdir=fonts,format=${outPixFmt}[v];`,
    ...audioFc,
  ].join('\n');
  fs.writeFileSync(filterPath, fc, 'ascii');

  const outFile = path.join(OUT_DIR, `${clip.id}.mp4`);
  console.log(`\n>>> Rendering ${clip.id} (${clipDur.toFixed(1)}s) | ${useMusic && musicPath ? clip.mood : 'Voix pure (sans musique de fond)'}`);
  const ffArgs = [
    '-hide_banner', '-v', 'error', '-stats', '-y',
    '-ss', srcMin.toFixed(3), '-to', srcMax.toFixed(3), '-i', 'work/proxy.mov',
  ];
  if (useMusic && musicPath) ffArgs.push('-stream_loop', '-1', '-i', musicPath);
  ffArgs.push(
    '-/filter_complex', `work/${clip.id}.filter.txt`,
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-profile:v', srcColor.isHDR ? 'high10' : 'high', '-pix_fmt', outPixFmt, '-r', '30',
    '-colorspace', srcColor.isHDR ? 'bt2020nc' : 'bt709',
    '-color_primaries', srcColor.isHDR ? 'bt2020' : 'bt709',
    '-color_trc', srcColor.isHDR ? srcColor.trc : 'bt709',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
    outFile,
  );
  execFileSync('ffmpeg', ffArgs, { cwd: ROOT, stdio: 'inherit' });
}
console.log('\nALL CLIPS DONE');
