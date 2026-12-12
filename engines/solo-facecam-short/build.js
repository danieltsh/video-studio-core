// Build edit plan (V2 data-driven): fullscreen 9:16, fast jump cuts, 2.8s punch-ins, #004E7E emphasis captions, 0-3s top hook card (no UI collision).
const fs = require('fs');
const path = require('path');

const A = path.join(__dirname, 'analysis');
const W = path.join(__dirname, 'work');
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));

const EMPHASIS_WORDS = new Set([
  'JAMAIS', 'TOUJOURS', 'PEUR', 'LIMITES', 'RESPECT', 'ARGENT', 'ACTION', 'DISCIPLINE',
  'PROIE', 'SEUL', 'SEULE', 'MENT', 'ÉCHEC', 'SUCCÈS', 'TRAHISON', 'GENTIL', 'FAIBLESSE',
  'IMPOSTEUR', 'REGARD', 'CRITIQUE', 'CRITIQUES', 'ENTOURAGE', 'CONTRÔLE', 'TEMPS', 'VÉRITÉ',
  'CONFLIT', 'POUVOIR', 'OBLIGÉ', 'MEURT', 'STOP', 'ERREUR', 'BUSINESS', 'ANALYST', 'CARRIÈRE',
]);

// ---------- words ----------
function loadWords(file, offsetMs, minMs, maxMs) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)
    .map(l => {
      const m = l.match(/"start":(\d+),"end":(\d+),"text":"(.*)"\}\s*$/);
      return m ? { start: +m[1], end: +m[2], text: m[3].replace(/\\"/g, '').replace(/"/g, '') } : null;
    }).filter(Boolean)
    .map(w => ({ s: (w.start + offsetMs) / 1000, e: (w.end + offsetMs) / 1000, t: w.text.trim() }))
    .filter(w => w.t && w.s * 1000 >= minMs && w.s * 1000 < maxMs);
}

const split = cfg.transcriptSplitMs;
let words = [
  ...loadWords(path.join(A, 'words.json'), 0, 0, split),
  ...loadWords(path.join(A, 'words2.json'), cfg.words2OffsetMs, split, 1e12),
];
for (const w of words) for (const [a, b] of cfg.replace) if (w.t.toLowerCase() === a) w.t = b;

// ---------- speech intervals from silencedetect ----------
const sil = fs.readFileSync(path.join(A, 'silences.txt'), 'utf8').split(/\r?\n/);
const silences = [];
let cur = null;
for (const l of sil) {
  let m;
  if ((m = l.match(/silence_start: ([\d.]+)/))) cur = +m[1];
  if ((m = l.match(/silence_end: ([\d.]+)/)) && cur !== null) { silences.push([cur, +m[1]]); cur = null; }
}
const DUR = cfg.duration;
let speech = [];
let last = 0;
for (const [a, b] of silences) { if (a > last) speech.push([last, a]); last = b; }
if (last < DUR) speech.push([last, DUR]);
speech = speech.map(([a, b]) => [Math.max(0, a - cfg.padBefore), Math.min(DUR, b + cfg.padAfter)]);
const merged = [];
for (const s of speech) {
  const p = merged[merged.length - 1];
  if (p && s[0] - p[1] < cfg.mergeGap) p[1] = Math.max(p[1], s[1]); else merged.push([...s]);
}
let segs = merged;
for (const [xa, xb] of cfg.exclude) {
  const out = [];
  for (const [a, b] of segs) {
    if (b <= xa || a >= xb) out.push([a, b]);
    else { if (a < xa) out.push([a, xa]); if (b > xb) out.push([xb, b]); }
  }
  segs = out;
}
segs = segs.filter(([a, b]) => b - a > 0.12);

// map source time -> output time
const map = [];
let acc = 0;
for (const [a, b] of segs) { map.push({ a, b, o: acc }); acc += b - a; }
const OUT = acc;
function toOut(t) {
  for (const m of map) if (t >= m.a - 1e-6 && t <= m.b + 1e-6) return m.o + (t - m.a);
  return null;
}

// ---------- zoom toggles (punch-in every >= 2.8s, first punch-in within 3s) ----------
const zoomInterval = cfg.zoomMinInterval || 2.8;
const zoomRanges = [];
let zoomed = false, lastToggle = 0, zStart = 0;
for (let i = 1; i < map.length; i++) {
  const t = map[i].o;
  if (t - lastToggle >= zoomInterval) {
    if (!zoomed) zStart = t; else zoomRanges.push([zStart, t]);
    zoomed = !zoomed; lastToggle = t;
  }
}
if (zoomed) zoomRanges.push([zStart, OUT]);

// ---------- captions: 1-3 words chunks, uppercase, Laviedhom #004E7E emphasis ----------
let kept = [];
const cutWords = path.join(W, 'words_cut.json');
if (fs.existsSync(cutWords)) {
  kept = loadWords(cutWords, 0, 0, 1e12).map(w => ({ t: w.t, s: w.s, e: w.e }));
  for (const w of kept) for (const [a, b] of cfg.replace) if (w.t.toLowerCase().replace(/[.,!?]/g, '') === a) w.t = b;
} else for (const w of words) {
  const mid = (w.s + w.e) / 2;
  const os = toOut(Math.max(w.s, mid - 0.01));
  if (os === null) continue;
  const oe = toOut(w.e);
  kept.push({ t: w.t, s: toOut(w.s) ?? os, e: oe ?? os + 0.2 });
}

// QC guard: print first 10 words so Whisper glitches or filler starts are caught before render
console.log('[QC-OPENING-10-WORDS]', kept.slice(0, 10).map(w => w.t).join(' '));
if (kept.length && /^(et|mais|donc|alors|bonjour|salut|aujourd)/i.test(kept[0].t)) {
  console.warn('[QC-WARNING] Faux depart verbal detecte au mot 1:', kept[0].t, '-> couper avant le premier mot fort.');
}

const chunks = [];
let c = null;
const strong = /[.,!?;:]$/;
for (const w of kept) {
  const txt = w.t.replace(/[.,!?;:…"\u00AB\u00BB]+/g, '').toUpperCase();
  if (!txt) continue;
  if (c && (c.words.length >= 3 || (c.text + ' ' + txt).length > cfg.maxChars || w.s - c.e > 0.6 || c.brk)) { chunks.push(c); c = null; }
  if (!c) c = { words: [], text: '', s: w.s, e: w.e };
  c.words.push(txt); c.text = c.words.join(' '); c.e = w.e; c.brk = strong.test(w.t);
}
if (c) chunks.push(c);
for (let i = 0; i < chunks.length; i++) {
  const n = chunks[i + 1];
  if (n && n.s - chunks[i].e < 0.6) chunks[i].e = n.s;
  chunks[i].e = Math.min(chunks[i].e, OUT);
}

function ts(t) {
  t = Math.max(0, t);
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = (t % 60);
  return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

function rrect(x, y, w, h, r) {
  const k = Math.round(r * 0.5523);
  return `m ${x + r} ${y} l ${x + w - r} ${y} b ${x + w - r + k} ${y} ${x + w} ${y + r - k} ${x + w} ${y + r} ` +
    `l ${x + w} ${y + h - r} b ${x + w} ${y + h - r + k} ${x + w - r + k} ${y + h} ${x + w - r} ${y + h} ` +
    `l ${x + r} ${y + h} b ${x + r - k} ${y + h} ${x} ${y + h - r + k} ${x} ${y + h - r} ` +
    `l ${x} ${y + r} b ${x} ${y + r - k} ${x + r - k} ${y} ${x + r} ${y}`;
}

const L = cfg.layout;
const outlineAss = L.outlineColorAss || '&H0020150A&';
const empAss = L.emphasisColorAss || '&H007E4E00&';
const titleDur = Math.min(OUT, cfg.titleDurationSec || 3.0);

const ass = [
  '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1080', 'PlayResY: 1920', 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  `Style: Cap,Montserrat ExtraBold,${L.capSize},&H00FFFFFF,&H00FFFFFF,${outlineAss},&H64000000,0,0,0,0,100,100,0,0,1,${L.capOutline},${L.capShadow},5,80,80,0,1`,
  `Style: CapPill,Montserrat ExtraBold,${L.capSize},&H00FFFFFF,&H00FFFFFF,${empAss},${empAss},0,0,0,0,100,100,0,0,3,14,0,5,80,80,0,1`,
  `Style: Title,Montserrat ExtraBold,${L.titleSize},&H0020150A,&H0020150A,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
  `Style: Box,Montserrat,20,&H00FFFFFF,&H00FFFFFF,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
  '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
];

// Top hook card: instant at t=0.00 (no fade-in loss), clean exit at titleDur (3.0s)
ass.push(`Dialogue: 1,${ts(0)},${ts(titleDur)},Box,,0,0,0,,{\\an7\\pos(${L.boxX},${L.boxY})\\p1\\bord0\\shad0\\fad(0,150)}${rrect(0, 0, L.boxW, L.boxH, L.boxR)}{\\p0}`);
ass.push(`Dialogue: 2,${ts(0)},${ts(titleDur)},Title,,0,0,0,,{\\an5\\pos(540,${L.boxY + L.boxH / 2})\\fsp0\\q2\\fad(0,150)}${cfg.title.join('\\N')}`);

for (const ch of chunks) {
  const hasEmp = ch.words.some(w => EMPHASIS_WORDS.has(w));
  const styleName = hasEmp ? 'CapPill' : 'Cap';
  ass.push(`Dialogue: 3,${ts(ch.s)},${ts(ch.e)},${styleName},,0,0,0,,{\\an5\\pos(540,${L.capY})\\fscx94\\fscy94\\t(0,80,\\fscx100\\fscy100)}${ch.text}`);
}

fs.mkdirSync(W, { recursive: true });
fs.writeFileSync(path.join(W, 'subs.ass'), '\ufeff' + ass.join('\r\n') + '\r\n', 'utf8');

// ---------- select expressions ----------
const between = segs.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+');
fs.writeFileSync(path.join(W, 'select_v.txt'), `fps=30,select='${between}',setpts=N/30/TB`);
fs.writeFileSync(path.join(W, 'select_a.txt'), `aselect='${between}',asetpts=N/SR/TB`);
const zexpr = zoomRanges.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+') || '0';
fs.writeFileSync(path.join(W, 'zoom_expr.txt'), zexpr);

fs.writeFileSync(path.join(W, 'plan.json'), JSON.stringify({ OUT, segs, zoomRanges, chunks: chunks.map(c => [c.s.toFixed(2), c.e.toFixed(2), c.text]) }, null, 1));
console.log(`segments=${segs.length} output=${OUT.toFixed(1)}s zooms=${zoomRanges.length} captions=${chunks.length}`);
