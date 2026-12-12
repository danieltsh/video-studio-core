# -*- coding: utf-8 -*-
"""Transcription locale mot à mot + attribution des speakers, sans service externe.

1. faster-whisper (fr, word_timestamps) sur l'audio des proxys, fichier par fichier.
2. Corrections du lexique (config/lexique.json).
3. Speaker de chaque mot = côté (gauche / droite) dont la bouche bouge le plus
   pendant le mot : YuNet donne coins de bouche et nez ; on mesure la
   différence d'image dans la zone bouche, moins celle du visage entier
   (mouvement de tête), normalisée par côté, puis décodage de Viterbi à deux
   états (changer de speaker coûte cher, moins après un silence). Mesuré sur
   Speed Meeting : 90,7 % des mots bien attribués. Les erreurs restantes se corrigent dans la spec
   (`speaker_fix`).

Sorties dans le projet :
  words.json      [{t, s, e, spk, p}] temps sur l'horloge fusionnée
  transcript.txt  texte compact, une ligne par phrase : [début-fin] SPK: texte
"""
import io, os, re
import numpy as np
from . import util


# ---------------------------------------------------------------- lexique
def make_fixer():
    lx = util.lexique()
    table = {k.lower(): v for k, v in lx.get("mots", {}).items()}
    exact = lx.get("mots_casse_exacte", {})         # ex. « ECHEC » -> ICHEC sans toucher « échec »

    def fix(t):
        head = t.rstrip(" ,.;:!?»\"')")
        tail = t[len(head):]
        lead = ""
        if head[:2].lower() in ("l'", "d'"):
            lead, head = head[:2], head[2:]
        r = exact.get(head) or table.get(head.lower())
        return lead + r + tail if r else t
    return fix, lx.get("remplacements_phrases", {})


def apply_phrases(words, phrases):
    for src, dst in phrases.items():
        a, b = src.lower().split(), dst.split()
        if len(a) != len(b):
            continue
        for i in range(len(words) - len(a) + 1):
            if [re.sub(r"[^\w'-]", "", w["t"]).lower() for w in words[i:i + len(a)]] == a:
                for k in range(len(a)):
                    tail = re.sub(r"^[\w'-]+", "", words[i + k]["t"])
                    words[i + k]["t"] = b[k] + tail
    return words


# ---------------------------------------------------------------- whisper
def whisper_words(wav, model, log, language="fr", prompt=None):
    from faster_whisper import WhisperModel
    import wave
    m = WhisperModel(model, device="auto", compute_type="int8")
    with wave.open(wav, "rb") as wf:                  # WAV 16 kHz mono lu sans PyAV (versions incompatibles)
        audio = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    segs, info = m.transcribe(audio, language=language, word_timestamps=True, vad_filter=True,
                              initial_prompt=prompt, beam_size=5, condition_on_previous_text=False)
    out = []
    for seg in segs:
        for w in seg.words or []:
            t = w.word.strip()
            if not t:
                continue
            if out and (t[0] in "'’-" or out[-1]["t"].endswith(("'", "’"))) and float(w.start) - out[-1]["e"] < 0.3:
                out[-1]["t"] += t                     # « c » + « 'est » -> « c'est »
                out[-1]["e"] = float(w.end)
                continue
            out.append(dict(t=t, s=float(w.start), e=float(w.end), p=round(float(w.probability), 3)))
        log("  %6.1fs  %s" % (seg.end, seg.text.strip()[:70]))
    return out


# ---------------------------------------------------------------- lèvres
def lip_track(proxy, step=3, log=print):
    """série temporelle de mouvement de bouche par côté, ~10 mesures / s.
    Renvoie (temps[n], mouv[n, 2]) ; NaN si pas de visage de ce côté."""
    import cv2
    cap = cv2.VideoCapture(proxy)
    fps = cap.get(cv2.CAP_PROP_FPS) or 29.97
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    sw, sh = W // 2, H // 2
    det = cv2.FaceDetectorYN.create(util.asset("assets/models/yunet.onnx"), "", (sw, sh), 0.5, 0.3, 50)
    times, vals = [], []
    prev = [None, None]
    i = 0
    while True:
        ok = cap.grab()
        if not ok:
            break
        if i % step:
            i += 1
            continue
        ok, img = cap.retrieve()
        if not ok:
            break
        small = cv2.resize(img, (sw, sh))
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        _, res = det.detect(small)
        best = [None, None]
        for r in (res if res is not None else []):
            side = 0 if r[0] + r[2] / 2 < sw / 2 else 1
            if best[side] is None or r[2] * r[3] > best[side][2] * best[side][3]:
                best[side] = r
        row = [np.nan, np.nan]
        for side in (0, 1):
            r = best[side]
            if r is None:
                prev[side] = None
                continue
            x, y, w, h = r[:4]
            nose, ml, mr = r[8:10], r[10:12], r[12:14]
            mw = max(8.0, mr[0] - ml[0])
            mx0, mx1 = int(ml[0] - 0.25 * mw), int(mr[0] + 0.25 * mw)
            my0, my1 = int(nose[1] + 0.15 * h * 0.3), int((ml[1] + mr[1]) / 2 + 0.22 * h)
            fx0, fy0, fx1, fy1 = int(x), int(y), int(x + w), int(y + h)
            if mx1 - mx0 < 4 or my1 - my0 < 4:
                prev[side] = None
                continue
            mouth = cv2.resize(gray[max(0, my0):my1, max(0, mx0):mx1], (32, 24)).astype(np.float32)
            face = cv2.resize(gray[max(0, fy0):fy1, max(0, fx0):fx1], (32, 32)).astype(np.float32)
            if prev[side] is not None:
                pm, pf = prev[side]
                row[side] = float(np.mean(np.abs(mouth - pm)) - 0.5 * np.mean(np.abs(face - pf)))
            prev[side] = (mouth, face)
        times.append(i / fps)
        vals.append(row)
        i += 1
        if i % (step * 3000) == 0:
            log("  lèvres : %.0f s analysées" % (i / fps))
    cap.release()
    return np.array(times), np.array(vals, dtype=np.float64)


def merge_apostrophes(ws):
    """« c » + « 'est » -> « c'est » (découpage des mots de whisper)"""
    out = []
    for w in ws:
        if out and (w["t"][0] in "'’-" or out[-1]["t"].endswith(("'", "’"))) and w["s"] - out[-1]["e"] < 0.3:
            out[-1] = dict(out[-1], t=out[-1]["t"] + w["t"], e=w["e"])
        else:
            out.append(dict(w))
    return out


def assign_speakers(words, times, vals, side_to_spk, win=0.1, penalty=16.0, gap_k=2.0):
    """mot -> speaker ; renvoie aussi la marge de décision (pour le rapport)"""
    v = vals.copy()
    for k in (0, 1):                                   # normalisation par côté (z-score robuste)
        col = v[:, k]
        ok = ~np.isnan(col)
        if ok.sum() > 10:
            m, s = np.median(col[ok]), np.median(np.abs(col[ok] - np.median(col[ok]))) * 1.4826 + 1e-6
            v[:, k] = (col - m) / s
    raw = []
    for w in words:
        a, b = np.searchsorted(times, w["s"] - win), np.searchsorted(times, w["e"] + win)
        seg = v[a:max(b, a + 1)]
        L = np.nanmean(seg[:, 0]) if seg.size and not np.all(np.isnan(seg[:, 0])) else np.nan
        R = np.nanmean(seg[:, 1]) if seg.size and not np.all(np.isnan(seg[:, 1])) else np.nan
        if np.isnan(L) and np.isnan(R):
            raw.append(0.0)
        elif np.isnan(L):
            raw.append(-1.0)
        elif np.isnan(R):
            raw.append(1.0)
        else:
            raw.append(float(L - R))
    raw = np.array(raw)
    states = viterbi(raw, words, penalty, gap_k)
    for w, st in zip(words, states):
        w["spk"] = side_to_spk["gauche"] if st == 0 else side_to_spk["droite"]
    return raw


def viterbi(raw, words, penalty=16.0, gap_k=2.0):
    """2 états (0 = gauche parle, 1 = droite) ; changer de speaker coûte `penalty`,
    moins après un silence. Réglé sur Speed Meeting : 90,7 % de mots corrects contre 79 %
    avec un simple filtre médian."""
    n = len(raw)
    if n == 0:
        return []
    cost = np.zeros((n, 2)); back = np.zeros((n, 2), dtype=int)
    cost[0] = [-raw[0], raw[0]]
    for i in range(1, n):
        pen = penalty / (1.0 + gap_k * max(0.0, words[i]["s"] - words[i - 1]["e"]))
        for s in (0, 1):
            c = [cost[i - 1][p] + (pen if p != s else 0.0) for p in (0, 1)]
            back[i][s] = int(np.argmin(c))
            cost[i][s] = min(c) + (-raw[i] if s == 0 else raw[i])
    st = [int(np.argmin(cost[-1]))]
    for i in range(n - 1, 0, -1):
        st.append(back[i][st[-1]])
    return st[::-1]


# ---------------------------------------------------------------- transcript.txt
def write_transcript(prj, words, media, speakers):
    names = {k: v.get("nom", k) for k, v in speakers.items()}
    lines = ["# %s | horloge fusionnée (s) : %s" % (
        os.path.basename(prj.dir), "  ".join("%s=%.2f" % (s["name"], s["offset"]) for s in media["sources"])),
             "# speakers : %s" % "  ".join("%s=%s (%s)" % (k, names[k], v.get("cote", "?")) for k, v in speakers.items()),
             "# format : [début-fin] SPK: phrase   (extraits de spec.json = [début, fin] sur cette horloge)", ""]
    cur = []

    def flush():
        if cur:
            lines.append("[%.2f-%.2f] %s: %s" % (cur[0]["s"], cur[-1]["e"], cur[0]["spk"], " ".join(w["t"] for w in cur)))
    for w in words:
        if cur and (w["spk"] != cur[-1]["spk"] or w["s"] - cur[-1]["e"] > 1.0 or len(cur) >= 30):
            flush(); cur = []
        cur.append(w)
        if w["t"].endswith((".", "?", "!")) and len(cur) >= 4:
            flush(); cur = []
    flush()
    io.open(prj.p("transcript.txt"), "w", encoding="utf-8").write("\n".join(lines) + "\n")


def transcribe(prj, model="large-v3-turbo", log=print, eval_ref=None):
    media = prj.media()
    speakers = media.get("speakers")
    if not speakers:
        raise SystemExit("speakers inconnus : relancer ingest avec --speakers A=Adelin:gauche D=Daniel:droite")
    side_to_spk = {v["cote"]: k for k, v in speakers.items()}
    fix, phrases = make_fixer()
    prompt = util.lexique().get("prompt_whisper")
    all_words = []
    for i, src in enumerate(media["sources"]):
        proxy = prj.p(src["proxy"])
        cache = prj.p("build", "whisper_%02d.json" % i)
        if os.path.exists(cache):
            ws = merge_apostrophes(util.load_json(cache))
            log("source %d : transcription en cache (%d mots)" % (i, len(ws)))
        else:
            wav = prj.p("build", "audio16k_%02d.wav" % i)
            os.makedirs(os.path.dirname(wav), exist_ok=True)
            util.ffmpeg(["-i", proxy, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], "wav 16k")
            log("source %d : whisper %s ..." % (i, model))
            ws = whisper_words(wav, model, log, prompt=prompt)
            util.save_json(ws, cache, indent=None)
        lcache = prj.p("build", "levres_%02d.npz" % i)
        if os.path.exists(lcache):
            z = np.load(lcache); times, vals = z["t"], z["v"]
        else:
            log("source %d : mouvement des lèvres ..." % i)
            times, vals = lip_track(proxy, log=log)
            np.savez(lcache, t=times, v=vals)
        for w in ws:
            w["t"] = fix(w["t"])
        assign_speakers(ws, times, vals, side_to_spk)
        for w in ws:
            all_words.append(dict(t=w["t"], s=round(w["s"] + src["offset"], 3), e=round(w["e"] + src["offset"], 3),
                                  spk=w["spk"], p=w.get("p", 1.0)))
    apply_phrases(all_words, phrases)
    util.save_json(all_words, prj.p("words.json"), indent=None)
    write_transcript(prj, all_words, media, speakers)
    log("mots : %d  ->  words.json, transcript.txt" % len(all_words))
    if eval_ref:
        evaluate_speakers(prj, eval_ref, log)
    return all_words


def evaluate_speakers(prj, ref_words_path, log=print):
    """compare l'attribution par lèvres à des mots de référence {t, s, e, spk} (horloge fusionnée)"""
    media = prj.media()
    side_to_spk = {v["cote"]: k for k, v in media["speakers"].items()}
    ref = util.load_json(ref_words_path)
    good = tot = 0
    for i, src in enumerate(media["sources"]):
        z = np.load(prj.p("build", "levres_%02d.npz" % i))
        lo, hi = src["offset"], src["offset"] + src["duration"]
        ws = [dict(w, s=w["s"] - lo, e=w["e"] - lo) for w in ref if lo <= w["s"] < hi]
        truth = [w["spk"] for w in ws]
        assign_speakers(ws, z["t"], z["v"], side_to_spk)
        good += sum(1 for w, t in zip(ws, truth) if w["spk"] == t)
        tot += len(ws)
    acc = good / max(tot, 1)
    log("speakers par lèvres : %d/%d mots corrects (%.1f %%)" % (good, tot, 100 * acc))
    return acc
