import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getFfBins } from "./covers.mjs";
import { getPythonBin } from "./renderer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_GGML_MODEL =
  process.env.STUDIO_WHISPER_GGML ||
  path.join(REPO_ROOT, "engines", "solo-facecam-short", "models", "ggml-large-v3-turbo-q5_0.bin");
const DEFAULT_BEA_LEXIQUE =
  process.env.STUDIO_LEXIQUE_PATH ||
  path.join(REPO_ROOT, "engines", "interview-smart-cards", "config", "lexique.example.json");

const FRENCH_STOPWORDS = new Set([
  "ALORS", "AUSSI", "AUTRE", "AVANT", "AVEC", "AVOIR", "CETTE", "COMME", "DANS",
  "DEPUIS", "DONC", "ELLE", "ELLES", "ENTRE", "ETRE", "ÊTRE", "FAIRE", "FAIT",
  "LEUR", "LEURS", "MAIS", "MEME", "MÊME", "NOUS", "PARCE", "PLUS", "POUR",
  "QUAND", "QUEL", "QUELLE", "SANS", "SONT", "SOUS", "TOUT", "TOUS", "TRES",
  "TRÈS", "VOUS", "VOILA", "VOILÀ", "C'EST", "J'AI", "QU'ON", "D'UNE", "D'UN",
]);

const STRONG_EMPHASIS_WORDS = new Set([
  "JAMAIS", "TOUJOURS", "PEUR", "LIMITES", "RESPECT", "ARGENT", "ACTION", "DISCIPLINE",
  "PROIE", "SEUL", "SEULE", "ÉCHEC", "SUCCÈS", "TRAHISON", "FAIBLESSE", "IMPOSTEUR",
  "REGARD", "CRITIQUE", "CRITIQUES", "ENTOURAGE", "CONTRÔLE", "TEMPS", "VÉRITÉ",
  "CONFLIT", "POUVOIR", "STOP", "ERREUR", "BUSINESS", "ANALYST", "CARRIÈRE",
  "ALTERNANCE", "ENTREPRISE", "ENTREPRISES", "CONSEIL", "MÉTHODE", "OBJECTIF",
  " RÉSULTAT", "LIBERTÉ", " VALEUR", "MENTAL", "FOCUS", "SECRET", "CLÉ",
]);

function readJsonSafe(p) {
  try {
    if (!p || !fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function findLocalFasterWhisperSnapshot() {
  const roots = [
    path.join(os.homedir(), ".cache", "huggingface", "hub"),
    process.env.HF_HOME ? path.join(process.env.HF_HOME, "hub") : "",
  ].filter(Boolean);

  for (const hubDir of roots) {
    if (!fs.existsSync(hubDir)) continue;
    try {
      const dirs = fs.readdirSync(hubDir).filter((d) =>
        d.toLowerCase().includes("faster-whisper-large-v3-turbo") ||
        d.toLowerCase().includes("faster-whisper")
      );
      // Priorité à large-v3-turbo
      dirs.sort((a, b) => {
        const aTurbo = a.includes("large-v3-turbo") ? 0 : 1;
        const bTurbo = b.includes("large-v3-turbo") ? 0 : 1;
        return aTurbo - bTurbo;
      });
      for (const d of dirs) {
        const snapRoot = path.join(hubDir, d, "snapshots");
        if (!fs.existsSync(snapRoot)) continue;
        for (const s of fs.readdirSync(snapRoot)) {
          const full = path.join(snapRoot, s);
          if (fs.existsSync(path.join(full, "model.bin"))) {
            return full;
          }
        }
      }
    } catch {
      // ignore permission/sandbox errors
    }
  }
  return "";
}

function hasAudioStream(filePath) {
  const { ffprobe } = getFfBins();
  const r = spawnSync(
    ffprobe,
    [
      "-v", "error",
      "-select_streams", "a:0",
      "-show_entries", "stream=codec_type",
      "-of", "json",
      filePath,
    ],
    { encoding: "utf8" }
  );
  if (r.status !== 0) return false;
  try {
    const parsed = JSON.parse(r.stdout || "{}");
    return Array.isArray(parsed.streams) && parsed.streams.length > 0;
  } catch {
    return false;
  }
}

function mergeFrenchApostrophes(rawWords) {
  const out = [];
  for (const w of rawWords) {
    const t = String(w.text || "").trim();
    if (!t) continue;
    const start = Number(w.startSec ?? 0);
    const end = Math.max(start + 0.04, Number(w.endSec ?? start + 0.18));
    if (
      out.length > 0 &&
      (/^['’\-]/.test(t) || /['’]$/.test(out[out.length - 1].text)) &&
      start - out[out.length - 1].endSec < 0.35
    ) {
      out[out.length - 1].text += t;
      out[out.length - 1].endSec = end;
    } else {
      out.push({ text: t, startSec: start, endSec: end });
    }
  }
  return out;
}

export function applyLexiqueToWords(words, globalLexiquePath) {
  const glob = readJsonSafe(globalLexiquePath) || { mots: {} };
  const beaLex = readJsonSafe(DEFAULT_BEA_LEXIQUE) || {};

  const table = {};
  for (const [k, v] of Object.entries(beaLex.mots || {})) {
    table[String(k).toLowerCase()] = String(v);
  }
  for (const [k, v] of Object.entries(glob.mots || {})) {
    table[String(k).toLowerCase()] = String(v);
  }
  const exact = beaLex.mots_casse_exacte || {};
  const phrases = { ...(beaLex.remplacements_phrases || {}), ...(glob.phrases || {}) };

  const fixed = words.map((w) => {
    const raw = String(w.text || "");
    const m = raw.match(/^([«"(\s]*)(.*?)([.,!?;:»")\s…]*)$/);
    if (!m) return { ...w };
    const pre = m[1] || "";
    let core = m[2] || "";
    const post = m[3] || "";
    let apo = "";
    if (/^(l'|d'|qu'|n'|s'|j'|m'|t'|c'|l’|d’|qu’|n’|s’|j’|m’|t’|c’)/i.test(core)) {
      const idx = core.search(/['’]/) + 1;
      apo = core.slice(0, idx);
      core = core.slice(idx);
    }
    const rep = exact[core] || table[core.toLowerCase()];
    if (rep) {
      return { ...w, text: `${pre}${apo}${rep}${post}` };
    }
    return { ...w };
  });

  for (const [srcPhrase, dstPhrase] of Object.entries(phrases)) {
    const srcTokens = String(srcPhrase).toLowerCase().trim().split(/\s+/).filter(Boolean);
    const dstTokens = String(dstPhrase).trim().split(/\s+/).filter(Boolean);
    if (!srcTokens.length || srcTokens.length !== dstTokens.length) continue;
    for (let i = 0; i <= fixed.length - srcTokens.length; i++) {
      let match = true;
      for (let k = 0; k < srcTokens.length; k++) {
        const clean = fixed[i + k].text.replace(/[^\p{L}\p{N}'’-]/gu, "").toLowerCase();
        if (clean !== srcTokens[k]) {
          match = false;
          break;
        }
      }
      if (match) {
        for (let k = 0; k < srcTokens.length; k++) {
          const punct = (fixed[i + k].text.match(/[.,!?;:»")\s…]+$/) || [""])[0];
          fixed[i + k].text = dstTokens[k] + punct;
        }
      }
    }
  }

  return fixed;
}

function pickEmphasisWord(cueWords) {
  let bestStrong = "";
  let bestLong = "";
  for (const w of cueWords) {
    const clean = String(w.text || "")
      .replace(/[.,!?;:«»"()…]/g, "")
      .trim();
    const upper = clean.toUpperCase();
    if (!upper || upper.length < 3) continue;
    if (STRONG_EMPHASIS_WORDS.has(upper)) {
      bestStrong = upper;
      break;
    }
    if (!FRENCH_STOPWORDS.has(upper) && upper.length >= 5 && upper.length > bestLong.length) {
      bestLong = upper;
    }
  }
  return bestStrong || bestLong || "";
}

export function groupWordsIntoSubtitles(words, { maxWordsPerCue = 3, totalDuration = 0 } = {}) {
  const maxW = Math.max(1, Math.min(10, Number(maxWordsPerCue) || 3));
  const maxChars = Math.max(18, maxW * 11);
  const strongPunct = /[.,!?;:…]$/;

  const rawCues = [];
  let cur = null;

  for (const w of words) {
    const txt = String(w.text || "").trim();
    if (!txt) continue;

    if (cur) {
      const nextLen = (cur.words.map((x) => x.text).join(" ") + " " + txt).length;
      const gap = w.startSec - cur.endSec;
      if (cur.words.length >= maxW || nextLen > maxChars || gap > 0.55 || cur.endedSentence) {
        rawCues.push(cur);
        cur = null;
      }
    }

    if (!cur) {
      cur = {
        startSec: w.startSec,
        endSec: w.endSec,
        words: [],
        endedSentence: false,
      };
    }
    cur.words.push(w);
    cur.endSec = Math.max(cur.endSec, w.endSec);
    cur.endedSentence = strongPunct.test(txt);
  }
  if (cur) rawCues.push(cur);

  // Lissage léger des jonctions pour éviter le clignotement entre deux groupes proches
  for (let i = 0; i < rawCues.length; i++) {
    const cue = rawCues[i];
    const next = rawCues[i + 1];
    if (cue.endSec - cue.startSec < 0.35) {
      cue.endSec = next ? Math.min(next.startSec, cue.startSec + 0.55) : cue.startSec + 0.55;
    } else if (next && next.startSec - cue.endSec > 0 && next.startSec - cue.endSec < 0.28) {
      cue.endSec = next.startSec;
    }
    if (totalDuration > 0 && cue.endSec > totalDuration) {
      cue.endSec = Number(totalDuration.toFixed(2));
    }
  }

  return rawCues
    .map((cue, idx) => {
      const text = cue.words
        .map((w) => w.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      const startSec = Number(Math.max(0, cue.startSec).toFixed(2));
      const endSec = Number(Math.max(startSec + 0.2, cue.endSec).toFixed(2));
      return {
        id: `sub-${String(idx + 1).padStart(3, "0")}`,
        startSec,
        endSec,
        text,
        emphasisWord: pickEmphasisWord(cue.words),
        words: cue.words.map((w) => ({
          text: w.text,
          startSec: Number(w.startSec.toFixed(2)),
          endSec: Number(w.endSec.toFixed(2)),
        })),
      };
    })
    .filter((s) => s.text.length > 0 && s.endSec > s.startSec);
}

function runFasterWhisperOnWav(wavPath, language, initialPrompt, workDir) {
  const py = getPythonBin();
  const snap = findLocalFasterWhisperSnapshot();
  const outJson = path.join(workDir, `fw_${Date.now()}.json`);
  const pyScript = path.join(workDir, `run_fw_${Date.now()}.py`);

  const code = `import json, sys, wave
import numpy as np
from faster_whisper import WhisperModel

wav_path = sys.argv[1]
out_path = sys.argv[2]
lang = sys.argv[3] or None
model_ref = sys.argv[4]
prompt = sys.argv[5] or None

try:
    m = WhisperModel(model_ref, device="auto", compute_type="int8", local_files_only=True)
except Exception:
    m = WhisperModel("large-v3-turbo", device="auto", compute_type="int8")

with wave.open(wav_path, "rb") as wf:
    audio = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0

segs, info = m.transcribe(
    audio,
    language=lang if lang != "auto" else None,
    word_timestamps=True,
    vad_filter=True,
    initial_prompt=prompt,
    beam_size=5,
    condition_on_previous_text=False,
)

words = []
for seg in segs:
    if seg.words:
        for w in seg.words:
            t = (w.word or "").strip()
            if t:
                words.append({"text": t, "startSec": round(float(w.start), 3), "endSec": round(float(w.end), 3)})
    else:
        raw = (seg.text or "").strip().split()
        if raw:
            dur = max(0.2, float(seg.end) - float(seg.start))
            step = dur / len(raw)
            for idx, tok in enumerate(raw):
                words.append({
                    "text": tok,
                    "startSec": round(float(seg.start) + idx * step, 3),
                    "endSec": round(float(seg.start) + (idx + 1) * step, 3),
                })

with open(out_path, "w", encoding="utf-8") as f:
    json.dump({"language": getattr(info, "language", lang or "fr"), "words": words}, f, ensure_ascii=False)
`;

  fs.writeFileSync(pyScript, code, "utf8");
  try {
    const r = spawnSync(
      py,
      [pyScript, wavPath, outJson, language || "fr", snap || "large-v3-turbo", initialPrompt || ""],
      { encoding: "utf8", timeout: 10 * 60 * 1000 }
    );
    if (r.status !== 0 || !fs.existsSync(outJson)) {
      throw new Error((r.stderr || r.stdout || "faster-whisper failed").slice(-600));
    }
    const parsed = JSON.parse(fs.readFileSync(outJson, "utf8"));
    return {
      engine: "faster-whisper",
      language: parsed.language || language || "fr",
      words: parsed.words || [],
    };
  } finally {
    if (fs.existsSync(pyScript)) fs.unlinkSync(pyScript);
    if (fs.existsSync(outJson)) fs.unlinkSync(outJson);
  }
}

function escFfmpegFilterVal(p) {
  return path.resolve(p).replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function runFfmpegWhisperFallback(wavPath, language, workDir) {
  if (!fs.existsSync(DEFAULT_GGML_MODEL)) {
    throw new Error(`Modèle GGML introuvable pour le fallback FFmpeg : ${DEFAULT_GGML_MODEL}`);
  }
  const { ffmpeg } = getFfBins();
  const outJson = path.join(workDir, `ffw_${Date.now()}.json`);

  try {
    const filterExpr =
      `whisper=model='${escFfmpegFilterVal(DEFAULT_GGML_MODEL)}'` +
      `:language=${language || "fr"}` +
      `:format=json:max_len=1` +
      `:destination='${escFfmpegFilterVal(outJson)}'`;

    const r = spawnSync(
      ffmpeg,
      ["-hide_banner", "-v", "error", "-y", "-i", wavPath, "-af", filterExpr, "-f", "null", "-"],
      { encoding: "utf8", timeout: 10 * 60 * 1000 }
    );
    if (r.status !== 0 || !fs.existsSync(outJson)) {
      throw new Error(`FFmpeg whisper échoué: ${(r.stderr || "").slice(-600)}`);
    }

    const rawText = fs.readFileSync(outJson, "utf8").trim();
    const words = [];

    const pushSegmentOrWord = (startMsOrSec, endMsOrSec, text, isMs = true) => {
      const s0 = isMs ? Number(startMsOrSec) / 1000 : Number(startMsOrSec);
      const e0 = isMs ? Number(endMsOrSec) / 1000 : Number(endMsOrSec);
      const tokens = String(text || "").trim().split(/\s+/).filter(Boolean);
      if (!tokens.length) return;
      const dur = Math.max(0.12, e0 - s0);
      const step = dur / tokens.length;
      tokens.forEach((tok, idx) => {
        words.push({
          text: tok,
          startSec: Number((s0 + idx * step).toFixed(3)),
          endSec: Number((s0 + (idx + 1) * step).toFixed(3)),
        });
      });
    };

    // Format 1 : NDJSON (1 objet JSON par ligne, ex. {"start":120,"end":480,"text":"..."})
    let parsedWhole = null;
    try {
      parsedWhole = JSON.parse(rawText);
    } catch {
      parsedWhole = null;
    }

    if (parsedWhole && Array.isArray(parsedWhole)) {
      for (const item of parsedWhole) {
        pushSegmentOrWord(item.start ?? 0, item.end ?? 0, item.text, (item.end ?? 0) > 40 || Number.isInteger(item.start));
      }
    } else if (parsedWhole && typeof parsedWhole === "object") {
      if (parsedWhole.text !== undefined && parsedWhole.start !== undefined) {
        pushSegmentOrWord(parsedWhole.start, parsedWhole.end, parsedWhole.text, true);
      } else {
        const list = parsedWhole.segments || parsedWhole.transcription || [];
        for (const item of list) {
          const s = item.offsets?.from ?? item.start ?? 0;
          const e = item.offsets?.to ?? item.end ?? 0;
          pushSegmentOrWord(s, e, item.text, item.offsets !== undefined || s > 40);
        }
      }
    } else {
      for (const line of rawText.split(/\r?\n/)) {
        const l = line.trim();
        if (!l) continue;
        try {
          const obj = JSON.parse(l);
          pushSegmentOrWord(obj.start ?? 0, obj.end ?? 0, obj.text, true);
        } catch {
          const m = l.match(/"start"\s*:\s*(\d+)\s*,\s*"end"\s*:\s*(\d+)\s*,\s*"text"\s*:\s*"(.*)"\s*\}/);
          if (m) {
            pushSegmentOrWord(Number(m[1]), Number(m[2]), m[3].replace(/\\"/g, '"'), true);
          }
        }
      }
    }

    return {
      engine: "ffmpeg-whisper",
      language: language || "fr",
      words,
    };
  } finally {
    if (fs.existsSync(outJson)) fs.unlinkSync(outJson);
  }
}

/**
 * Transcrit une vidéo ou un audio local mot-à-mot, corrige via lexique-global.json
 * et regroupe en sous-titres prêts pour le canevas et le rendu ASS/MP4.
 */
export function transcribeMedia({
  videoPath,
  language = "fr",
  maxWordsPerCue = 3,
  globalLexiquePath = path.resolve(__dirname, "..", "lexique-global.json"),
  workDir = path.resolve(__dirname, "..", "previews", "transcribe_tmp"),
}) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error(`Fichier média introuvable : ${videoPath}`);
  }

  if (!hasAudioStream(videoPath)) {
    return {
      ok: true,
      engine: "no-audio",
      language,
      wordCount: 0,
      subtitles: [],
    };
  }

  fs.mkdirSync(workDir, { recursive: true });
  const { ffmpeg, ffprobe } = getFfBins();
  const wavPath = path.join(workDir, `audio16k_${Date.now()}.wav`);

  let totalDuration = 0;
  try {
    const pr = spawnSync(
      ffprobe,
      ["-v", "error", "-show_entries", "format=duration", "-of", "json", videoPath],
      { encoding: "utf8" }
    );
    if (pr.status === 0) {
      totalDuration = Number(JSON.parse(pr.stdout || "{}")?.format?.duration || 0);
    }
  } catch {
    totalDuration = 0;
  }

  const extRes = spawnSync(
    ffmpeg,
    [
      "-hide_banner", "-v", "error", "-y",
      "-i", videoPath,
      "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
      wavPath,
    ],
    { encoding: "utf8" }
  );
  if (extRes.status !== 0 || !fs.existsSync(wavPath)) {
    throw new Error(`Extraction audio 16 kHz échouée : ${extRes.stderr}`);
  }

  const globLex = readJsonSafe(globalLexiquePath) || { mots: {} };
  const beaLex = readJsonSafe(DEFAULT_BEA_LEXIQUE) || {};
  const vocabHint = Object.values(globLex.mots || {}).slice(0, 25).join(", ");
  const initialPrompt = [beaLex.prompt_whisper || "", vocabHint ? `Noms propres : ${vocabHint}.` : ""]
    .filter(Boolean)
    .join(" ")
    .trim();

  let rawResult;
  try {
    try {
      rawResult = runFasterWhisperOnWav(wavPath, language, initialPrompt, workDir);
    } catch (fwErr) {
      rawResult = runFfmpegWhisperFallback(wavPath, language, workDir);
      rawResult.fallbackReason = fwErr.message;
    }
  } finally {
    if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
  }

  const mergedWords = mergeFrenchApostrophes(rawResult.words || []);
  const correctedWords = applyLexiqueToWords(mergedWords, globalLexiquePath);
  const subtitles = groupWordsIntoSubtitles(correctedWords, {
    maxWordsPerCue,
    totalDuration,
  });

  return {
    ok: true,
    engine: rawResult.engine,
    language: rawResult.language || language,
    wordCount: correctedWords.length,
    subtitles,
  };
}
