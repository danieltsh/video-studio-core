"""
core/clean_cuts.py
Equivalent Python du module commun clean-cuts (zero dependance pip externe) :
1. Detection/suppression des reprises & bafouillages (API Gemini 2.5 Flash + fallback local)
2. Coupe stricte des silences (debut, milieu > 0.6s, fin dernier mot + 0.40s + silencedetect FFmpeg)
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


def normalize_text(text: str) -> str:
    nfd = unicodedata.normalize("NFD", str(text or "").lower())
    no_accents = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    cleaned = re.sub(r"[^a-z0-9\s]", " ", no_accents)
    return re.sub(r"\s+", " ", cleaned).strip()


def detect_silences_ffmpeg(
    video_path: str | Path | None,
    noise_db: float = -32.0,
    min_duration: float = 0.55,
) -> list[dict[str, float]]:
    if not video_path or not Path(video_path).exists():
        return []
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-i",
        str(video_path),
        "-af",
        f"silencedetect=noise={noise_db}dB:d={min_duration}",
        "-f",
        "null",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    return parse_silence_log(proc.stderr or "")


def parse_silence_log(log_text: str) -> list[dict[str, float]]:
    silences: list[dict[str, float]] = []
    current_start: float | None = None
    for line in log_text.splitlines():
        m_start = re.search(r"silence_start:\s*([0-9.]+)", line)
        if m_start:
            current_start = float(m_start.group(1))
            continue
        m_end = re.search(r"silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)", line)
        if m_end and current_start is not None:
            silences.append(
                {
                    "start": round(current_start, 3),
                    "end": round(float(m_end.group(1)), 3),
                    "duration": round(float(m_end.group(2)), 3),
                }
            )
            current_start = None
    return silences


def group_words_into_utterances(
    words: list[dict[str, Any]], pause_threshold: float = 0.45
) -> list[dict[str, Any]]:
    utterances: list[dict[str, Any]] = []
    cur: list[dict[str, Any]] = []
    for w in words:
        text = str(w.get("word") or w.get("text") or "").strip()
        if not text:
            continue
        item = {"word": text, "start": float(w["start"]), "end": float(w["end"])}
        if cur:
            prev = cur[-1]
            gap = item["start"] - prev["end"]
            ends_sentence = bool(re.search(r"[.!?…]$", prev["word"]))
            if gap >= pause_threshold or (ends_sentence and len(cur) >= 3):
                utterances.append(
                    {
                        "index": len(utterances),
                        "start": cur[0]["start"],
                        "end": prev["end"],
                        "text": " ".join(x["word"] for x in cur),
                        "words": cur,
                    }
                )
                cur = []
        cur.append(item)
    if cur:
        utterances.append(
            {
                "index": len(utterances),
                "start": cur[0]["start"],
                "end": cur[-1]["end"],
                "text": " ".join(x["word"] for x in cur),
                "words": cur,
            }
        )
    return utterances


def detect_retakes_fallback(
    utterances: list[dict[str, Any]], max_gap_sec: float = 4.0
) -> list[dict[str, Any]]:
    retakes: list[dict[str, Any]] = []
    for i in range(len(utterances) - 1):
        a, b = utterances[i], utterances[i + 1]
        if b["start"] - a["end"] > max_gap_sec:
            continue
        tok_a = [t for t in normalize_text(a["text"]).split(" ") if t]
        tok_b = [t for t in normalize_text(b["text"]).split(" ") if t]
        if not tok_a or not tok_b:
            continue
        prefix_len = min(3, len(tok_a), len(tok_b))
        same_prefix = 0
        for k in range(prefix_len):
            if tok_a[k] == tok_b[k]:
                same_prefix += 1
            else:
                break
        set_b = set(tok_b)
        overlap = sum(1 for t in tok_a if t in set_b) / len(tok_a)
        is_stumble = same_prefix >= 2 and len(tok_b) >= len(tok_a)
        is_dup = overlap >= 0.72 and len(tok_a) >= 2 and len(tok_b) >= len(tok_a)
        if is_stumble or is_dup:
            retakes.append(
                {
                    "start": round(a["start"], 3),
                    "end": round(a["end"], 3),
                    "removed_text": a["text"],
                    "kept_text": b["text"],
                    "reason": "faux_depart_prefixe_identique" if is_stumble else "reprise_phrase_similaire",
                    "source": "fallback_local",
                }
            )
    return retakes


def detect_retakes_with_gemini(
    utterances: list[dict[str, Any]],
    api_key: str | None = None,
    model: str | None = None,
    language: str = "fr",
) -> tuple[list[dict[str, Any]], bool]:
    if not utterances:
        return [], False
    model = model or os.environ.get("GEMINI_MODEL", "gemini-4-hydrogen")
    key = api_key or os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        return detect_retakes_fallback(utterances), False

    compact = [
        {"id": u["index"], "start": round(u["start"], 2), "end": round(u["end"], 2), "text": u["text"]}
        for u in utterances
    ]
    prompt = "\n".join(
        [
            f"Tu es un monteur video professionnel ({language}).",
            "Voici les segments horodates d'une prise brute face camera ou interview.",
            "TACHE : identifie UNIQUEMENT les prises ratees a supprimer : faux departs, bafouillages, mots mal prononces suivis d'une correction, phrases interrompues puis recommencees.",
            "REGLES STRICTES :",
            "1. Conserve TOUJOURS la derniere prise propre et complete.",
            "2. NE SUPPRIME JAMAIS une repetition volontaire d'effet oratoire.",
            "3. En cas de doute, conserve le segment.",
            'Reponds UNIQUEMENT en JSON valide : {"retakes":[{"id":0,"start":1.2,"end":3.4,"removed_text":"...","kept_text":"...","reason":"..."}]}',
            "Segments :",
            json.dumps(compact, ensure_ascii=False),
        ]
    )
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{urllib.parse.quote(model)}:generateContent?key={urllib.parse.quote(key)}"
    )
    payload = json.dumps(
        {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json"},
        }
    ).encode("utf-8")

    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        raw_text = data["candidates"][0]["content"]["parts"][0]["text"]
        parsed = json.loads(raw_text)
        retakes = []
        for r in parsed.get("retakes", []):
            s, e = float(r.get("start", 0)), float(r.get("end", 0))
            if e > s:
                retakes.append(
                    {
                        "start": round(s, 3),
                        "end": round(e, 3),
                        "removed_text": r.get("removed_text", ""),
                        "kept_text": r.get("kept_text", ""),
                        "reason": r.get("reason", "reprise_detectee_gemini"),
                        "source": model,
                    }
                )
        return retakes, True
    except Exception:
        return detect_retakes_fallback(utterances), False


def build_keep_segments(
    words: list[dict[str, Any]],
    total_duration: float = 0.0,
    silences: list[dict[str, float]] | None = None,
    retakes: list[dict[str, Any]] | None = None,
    lead_margin: float = 0.12,
    tail_margin: float = 0.40,
    max_internal_silence: float = 0.60,
    min_segment_duration: float = 0.25,
) -> list[dict[str, float]]:
    silences = silences or []
    retakes = retakes or []
    if not words:
        return []

    kept_words = []
    for w in words:
        mid = (float(w["start"]) + float(w["end"])) / 2.0
        if not any(r["start"] - 0.03 <= mid <= r["end"] + 0.03 for r in retakes):
            kept_words.append(w)
    if not kept_words:
        return []

    first_start = max(0.0, float(kept_words[0]["start"]) - lead_margin)
    last_end_raw = float(kept_words[-1]["end"]) + tail_margin
    clip_end = min(total_duration, last_end_raw) if total_duration > 0 else last_end_raw

    segments: list[dict[str, float]] = []
    seg_start = first_start
    prev_end = float(kept_words[0]["end"])

    for w in kept_words[1:]:
        w_start, w_end = float(w["start"]), float(w["end"])
        gap = w_start - prev_end
        removed_between = any(r["start"] >= prev_end - 0.05 and r["end"] <= w_start + 0.05 for r in retakes)
        if gap > max_internal_silence or removed_between:
            cut_out = prev_end + min(0.18, gap / 3.0)
            cut_in = max(cut_out, w_start - min(0.12, gap / 3.0))
            if cut_out - seg_start >= min_segment_duration:
                segments.append({"start": round(seg_start, 3), "end": round(cut_out, 3)})
            seg_start = cut_in
        prev_end = max(prev_end, w_end)

    final_end = min(clip_end, prev_end + tail_margin)
    for s in silences:
        if prev_end - 0.05 <= s["start"] <= final_end + 0.25:
            final_end = min(final_end, max(prev_end + 0.35, s["start"] + 0.35))
            break

    if final_end - seg_start >= min_segment_duration:
        segments.append({"start": round(seg_start, 3), "end": round(final_end, 3)})

    return segments


def build_clean_plan(
    video_path: str | Path | None,
    words: list[dict[str, Any]],
    total_duration: float = 0.0,
    api_key: str | None = None,
    model: str | None = None,
) -> dict[str, Any]:
    silences = detect_silences_ffmpeg(video_path) if video_path else []
    utterances = group_words_into_utterances(words)
    retakes, used_gemini = detect_retakes_with_gemini(utterances, api_key=api_key, model=model)
    keep = build_keep_segments(words, total_duration=total_duration, silences=silences, retakes=retakes)
    return {
        "usedGemini": used_gemini,
        "retakesRemoved": retakes,
        "silencesDetected": silences,
        "keepSegments": keep,
        "audioFadeOutSec": 0.08,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Nettoyage reprises + silences de fin (socle commun)")
    parser.add_argument("--words", required=True, help="Fichier JSON de mots horodates")
    parser.add_argument("--video", default=None, help="Video source pour silencedetect")
    parser.add_argument("--duration", type=float, default=0.0, help="Duree totale de la video (s)")
    parser.add_argument("--out", default=None, help="Chemin du plan JSON de sortie")
    args = parser.parse_args()

    raw = json.loads(Path(args.words).read_text(encoding="utf-8-sig"))
    words = raw if isinstance(raw, list) else raw.get("words", [])
    plan = build_clean_plan(args.video, words, total_duration=args.duration)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(plan, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Plan propre ecrit : {out_path} ({len(plan['keepSegments'])} segments, {len(plan['retakesRemoved'])} reprises retirees)")
    else:
        print(json.dumps(plan, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
