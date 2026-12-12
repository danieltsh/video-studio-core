/**
 * core/clean-cuts.mjs
 * Module commun (Node.js, zero dependance externe) pour tous les moteurs video :
 * 1. Suppression intelligente des reprises / bafouillages (API Gemini 2.5 Flash + fallback local)
 * 2. Coupe stricte des silences de debut, milieu (> 0.6s) et fin (dernier mot + 0.35-0.45s + silencedetect)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Normalise un texte pour comparaison (minuscules, sans accents ni ponctuation).
 */
export function normalizeText(str = "") {
  return String(str)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Execute FFmpeg silencedetect sur un fichier media.
 * Retourne [{ start, end, duration }].
 */
export function detectSilencesFFmpeg(videoPath, { noiseDb = -32, minDuration = 0.55 } = {}) {
  if (!videoPath || !fs.existsSync(videoPath)) return [];
  try {
    const out = execFileSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-i", videoPath,
        "-af", `silencedetect=noise=${noiseDb}dB:d=${minDuration}`,
        "-f", "null",
        "-"
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 20 * 1024 * 1024 }
    );
    return parseSilenceLog(out);
  } catch (err) {
    // FFmpeg ecrit silencedetect sur stderr meme quand tout va bien ou en cas d'exit non-zero partiel
    const stderr = err?.stderr ? String(err.stderr) : "";
    if (stderr.includes("silence_start")) return parseSilenceLog(stderr);
    return [];
  }
}

export function parseSilenceLog(logText = "") {
  const silences = [];
  let currentStart = null;
  for (const line of String(logText).split(/\r?\n/)) {
    const mStart = line.match(/silence_start:\s*([0-9.]+)/);
    if (mStart) {
      currentStart = parseFloat(mStart[1]);
      continue;
    }
    const mEnd = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
    if (mEnd && currentStart !== null) {
      silences.push({
        start: Number(currentStart.toFixed(3)),
        end: Number(parseFloat(mEnd[1]).toFixed(3)),
        duration: Number(parseFloat(mEnd[2]).toFixed(3))
      });
      currentStart = null;
    }
  }
  return silences;
}

/**
 * Regroupe les mots horodates [{ word, start, end }] en clauses/phrases.
 */
export function groupWordsIntoUtterances(words = [], { pauseThreshold = 0.45 } = {}) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const utterances = [];
  let cur = [];

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const text = (w.word ?? w.text ?? "").trim();
    if (!text) continue;
    const item = { word: text, start: Number(w.start), end: Number(w.end) };

    if (cur.length > 0) {
      const prev = cur[cur.length - 1];
      const gap = item.start - prev.end;
      const endsSentence = /[.!?…]$/.test(prev.word);
      if (gap >= pauseThreshold || (endsSentence && cur.length >= 3)) {
        utterances.push({
          index: utterances.length,
          start: cur[0].start,
          end: prev.end,
          text: cur.map((x) => x.word).join(" "),
          words: cur
        });
        cur = [];
      }
    }
    cur.push(item);
  }

  if (cur.length > 0) {
    utterances.push({
      index: utterances.length,
      start: cur[0].start,
      end: cur[cur.length - 1].end,
      text: cur.map((x) => x.word).join(" "),
      words: cur
    });
  }
  return utterances;
}

/**
 * Fallback algorithmique local (sans cle API) pour detecter les reprises / faux departs.
 */
export function detectRetakesFallback(utterances = [], { maxGapSec = 4.0 } = {}) {
  const retakes = [];
  for (let i = 0; i < utterances.length - 1; i++) {
    const a = utterances[i];
    const b = utterances[i + 1];
    const gap = b.start - a.end;
    if (gap > maxGapSec) continue;

    const tokA = normalizeText(a.text).split(" ").filter(Boolean);
    const tokB = normalizeText(b.text).split(" ").filter(Boolean);
    if (tokA.length === 0 || tokB.length === 0) continue;

    // 1. Meme debut de phrase (>= 2 premiers mots identiques) et b est plus long ou plus propre
    const prefixLen = Math.min(3, tokA.length, tokB.length);
    let samePrefix = 0;
    for (let k = 0; k < prefixLen; k++) {
      if (tokA[k] === tokB[k]) samePrefix++;
      else break;
    }

    // 2. Similarite lexicale globale (Jaccard sur les mots de a presents dans b)
    const setB = new Set(tokB);
    const overlap = tokA.filter((t) => setB.has(t)).length / tokA.length;

    const isStumbleStart = samePrefix >= 2 && tokB.length >= tokA.length;
    const isNearDuplicate = overlap >= 0.72 && tokA.length >= 2 && tokB.length >= tokA.length;

    if (isStumbleStart || isNearDuplicate) {
      retakes.push({
        start: Number(a.start.toFixed(3)),
        end: Number(a.end.toFixed(3)),
        removed_text: a.text,
        kept_text: b.text,
        reason: isStumbleStart ? "faux_depart_prefixe_identique" : "reprise_phrase_similaire",
        source: "fallback_local"
      });
    }
  }
  return retakes;
}

/**
 * Detection intelligente des reprises / bafouillages via API Gemini 2.5 Flash.
 * Envoie uniquement la liste legere des segments texte horodates (cout < 0.005 $/Short).
 */
export async function detectRetakesWithGemini(
  utterances = [],
  { apiKey = process.env.GEMINI_API_KEY, model = process.env.GEMINI_MODEL || "gemini-4-hydrogen", language = "fr" } = {}
) {
  if (!utterances.length) return { retakes: [], usedGemini: false };
  if (!apiKey) {
    return { retakes: detectRetakesFallback(utterances), usedGemini: false };
  }

  const compact = utterances.map((u) => ({
    id: u.index,
    start: Number(u.start.toFixed(2)),
    end: Number(u.end.toFixed(2)),
    text: u.text
  }));

  const prompt = [
    `Tu es un monteur video professionnel (${language}).`,
    "Voici les segments horodates d'une prise brute face camera ou interview.",
    "TACHE : identifie UNIQUEMENT les prises ratees a supprimer : faux departs, bafouillages, mots mal prononces suivis d'une correction, phrases interrompues puis recommencees.",
    "REGLES STRICTES :",
    "1. Conserve TOUJOURS la derniere prise propre et complete.",
    "2. NE SUPPRIME JAMAIS une repetition volontaire d'effet oratoire / insistance (ex: 'jamais, jamais, jamais' ou une anaphore voulue).",
    "3. En cas de doute, conserve le segment.",
    "Reponds UNIQUEMENT en JSON valide de la forme :",
    '{"retakes":[{"id":0,"start":1.2,"end":3.4,"removed_text":"...","kept_text":"...","reason":"bafouillage ou faux depart"}]}',
    "Segments :",
    JSON.stringify(compact)
  ].join("\n");

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json"
        }
      })
    });

    if (!resp.ok) {
      return { retakes: detectRetakesFallback(utterances), usedGemini: false, error: `HTTP ${resp.status}` };
    }
    const data = await resp.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const parsed = JSON.parse(rawText);
    const list = Array.isArray(parsed?.retakes) ? parsed.retakes : [];
    const retakes = list
      .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start)
      .map((r) => ({
        start: Number(r.start),
        end: Number(r.end),
        removed_text: r.removed_text || "",
        kept_text: r.kept_text || "",
        reason: r.reason || "reprise_detectee_gemini",
        source: model
      }));
    return { retakes, usedGemini: true };
  } catch (err) {
    return { retakes: detectRetakesFallback(utterances), usedGemini: false, error: err.message };
  }
}

/**
 * Construit les intervalles propres a conserver [start, end] en retirant :
 * - le silence avant le premier mot
 * - le silence apres le dernier mot (marge stricte 0.35-0.45s, zero queue morte)
 * - les pauses internes > maxInternalSilence
 * - les reprises/bafouillages detectes
 */
export function buildKeepSegments({
  words = [],
  totalDuration = 0,
  silences = [],
  retakes = [],
  leadMargin = 0.12,
  tailMargin = 0.40,
  maxInternalSilence = 0.60,
  minSegmentDuration = 0.25
} = {}) {
  if (!words.length) {
    // Pas de mots Whisper : on retire au moins les silences audio FFmpeg
    if (!totalDuration) return [];
    let ranges = [{ start: 0, end: totalDuration }];
    for (const s of silences) {
      if (s.duration >= maxInternalSilence) {
        ranges = subtractRange(ranges, s.start + 0.08, s.end - 0.08);
      }
    }
    return ranges.filter((r) => r.end - r.start >= minSegmentDuration);
  }

  // Filtrer les mots qui tombent dans une reprise supprimee
  const keptWords = words.filter((w) => {
    const mid = (Number(w.start) + Number(w.end)) / 2;
    return !retakes.some((r) => mid >= r.start - 0.03 && mid <= r.end + 0.03);
  });

  if (!keptWords.length) return [];

  const firstStart = Math.max(0, Number(keptWords[0].start) - leadMargin);
  const lastEndRaw = Number(keptWords[keptWords.length - 1].end) + tailMargin;
  const clipEnd = totalDuration > 0 ? Math.min(totalDuration, lastEndRaw) : lastEndRaw;

  // Construire les blocs paroles en coupant les silences internes > maxInternalSilence
  const segments = [];
  let segStart = firstStart;
  let prevEnd = Number(keptWords[0].end);

  for (let i = 1; i < keptWords.length; i++) {
    const wStart = Number(keptWords[i].start);
    const wEnd = Number(keptWords[i].end);
    const gap = wStart - prevEnd;

    // Verifier si une reprise a ete retiree entre prevEnd et wStart
    const hasRemovedRetakeBetween = retakes.some((r) => r.start >= prevEnd - 0.05 && r.end <= wStart + 0.05);

    if (gap > maxInternalSilence || hasRemovedRetakeBetween) {
      const cutOut = prevEnd + Math.min(0.18, gap / 3);
      const cutIn = Math.max(cutOut, wStart - Math.min(0.12, gap / 3));
      if (cutOut - segStart >= minSegmentDuration) {
        segments.push({ start: Number(segStart.toFixed(3)), end: Number(cutOut.toFixed(3)) });
      }
      segStart = cutIn;
    }
    prevEnd = Math.max(prevEnd, wEnd);
  }

  // Cloture stricte sur le dernier mot + tailMargin (verifiee contre silencedetect de fin)
  let finalEnd = Math.min(clipEnd, prevEnd + tailMargin);
  const trailingSilence = silences.find((s) => s.start >= prevEnd - 0.05 && s.start <= finalEnd + 0.25);
  if (trailingSilence) {
    finalEnd = Math.min(finalEnd, Math.max(prevEnd + 0.35, trailingSilence.start + 0.35));
  }

  if (finalEnd - segStart >= minSegmentDuration) {
    segments.push({ start: Number(segStart.toFixed(3)), end: Number(finalEnd.toFixed(3)) });
  }

  return segments;
}

function subtractRange(ranges, cutStart, cutEnd) {
  if (cutEnd <= cutStart) return ranges;
  const out = [];
  for (const r of ranges) {
    if (cutEnd <= r.start || cutStart >= r.end) {
      out.push(r);
    } else {
      if (cutStart > r.start) out.push({ start: r.start, end: cutStart });
      if (cutEnd < r.end) out.push({ start: cutEnd, end: r.end });
    }
  }
  return out;
}

/**
 * Pipeline complet pret a l'emploi pour tous les moteurs Node.js.
 */
export async function buildCleanPlan({
  videoPath,
  words = [],
  totalDuration = 0,
  apiKey = process.env.GEMINI_API_KEY,
  model = process.env.GEMINI_MODEL || "gemini-4-hydrogen",
  noiseDb = -32,
  minSilenceDuration = 0.55,
  maxInternalSilence = 0.60,
  tailMargin = 0.40
} = {}) {
  const silences = videoPath ? detectSilencesFFmpeg(videoPath, { noiseDb, minDuration: minSilenceDuration }) : [];
  const utterances = groupWordsIntoUtterances(words);
  const retakeResult = await detectRetakesWithGemini(utterances, { apiKey, model });
  const keepSegments = buildKeepSegments({
    words,
    totalDuration,
    silences,
    retakes: retakeResult.retakes,
    maxInternalSilence,
    tailMargin
  });

  return {
    usedGemini: retakeResult.usedGemini,
    retakesRemoved: retakeResult.retakes,
    silencesDetected: silences,
    keepSegments,
    audioFadeOutSec: 0.08
  };
}

// Execution directe en CLI : node core/clean-cuts.mjs --words words.json [--video video.mp4] [--out clean-plan.json]
if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/")}`) {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : null;
  };
  const wordsPath = getArg("--words");
  const videoPath = getArg("--video");
  const outPath = getArg("--out");
  const dur = Number(getArg("--duration") || 0);

  if (!wordsPath) {
    console.error("Usage: node core/clean-cuts.mjs --words <words.json> [--video <in.mp4>] [--out <plan.json>] [--duration <sec>]");
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(wordsPath, "utf8").replace(/^\uFEFF/, ""));
  const words = Array.isArray(raw) ? raw : (raw.words || []);
  const plan = await buildCleanPlan({ videoPath, words, totalDuration: dur });
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(plan, null, 2), "utf8");
    console.log(`Plan propre ecrit : ${outPath} (${plan.keepSegments.length} segments, ${plan.retakesRemoved.length} reprises retirees)`);
  } else {
    console.log(JSON.stringify(plan, null, 2));
  }
}
