# -*- coding: utf-8 -*-
"""Extraits -> plans : tours de parole, split, serré / moyen, punch-ins, sous-titres.

Port de reference-claude/shorts/plan.py. Tous les temps d'entrée (words.json,
spec.extraits) sont sur l'horloge fusionnée des rushs. Les sorties (plans,
mots des sous-titres, cartes) sont sur l'horloge du short.
"""
import os
from . import util


def apply_fixes(words, fixes):
    """spec.speaker_fix : [[t0, t1, "A"], ...] sur l'horloge fusionnée"""
    if not fixes:
        return words
    out = []
    for w in words:
        for a, b, spk in fixes:
            if a <= w["s"] < b:
                w = dict(w, spk=spk)
        out.append(w)
    return out


def plan_short(sh, words, media, spec):
    C = util.charte()["plan"]
    F = util.fps()
    q = util.q
    hide = set(util.lexique().get("mots_masques", []))
    inter = spec.get("intervieweur")
    allow_split = sh.get("split_questions", True) and inter is not None

    # ---- pièces : un extrait = un passage continu des rushs
    pieces = []
    for a, b in sh["extraits"]:
        ws = [dict(w) for w in words if a - 0.05 <= w["s"] < b - 0.02]
        if not ws:
            raise SystemExit("short %s : aucun mot dans l'extrait [%.2f, %.2f]" % (sh["id"], a, b))
        pieces.append((a, b, ws))

    t = 0.0
    shots, cues_words, pmeta = [], [], []
    for pi, (a, b, pw) in enumerate(pieces):
        lo = max(a, pw[0]["s"] - C["marge_debut"])
        hi = min(b, pw[-1]["e"] + C["marge_fin"])
        dur = q(hi - lo)
        pmeta.append(dict(t0=q(t), dur=dur, src=lo))

        # ---- tours ; les interjections courtes se fondent dans le tour voisin
        turns = []
        for w in pw:
            if turns and turns[-1]["spk"] == w["spk"]:
                turns[-1]["w"].append(w)
            else:
                turns.append(dict(spk=w["spk"], w=[w]))
        merged = []
        for tn in turns:
            span = tn["w"][-1]["e"] - tn["w"][0]["s"]
            if merged and span < C["interjection_max"]:
                for w in tn["w"]:
                    w["_hide"] = True
                merged[-1]["w"].extend(tn["w"])
            else:
                merged.append(tn)
        if len(merged) > 1 and merged[0]["w"][-1]["e"] - merged[0]["w"][0]["s"] < C["interjection_max"]:
            for w in merged[0]["w"]:
                w["_hide"] = True
            merged[1]["w"] = merged[0]["w"] + merged[1]["w"]
            merged = merged[1:]

        # ---- limites des plans (horloge de la pièce) et mises en page
        bounds = [0.0]
        for k in range(1, len(merged)):
            prev_end = merged[k - 1]["w"][-1]["e"]
            nxt = merged[k]["w"][0]["s"]
            bounds.append(q(max(prev_end, nxt - C["coupe_avance"]) - lo))
        bounds.append(dur)
        for k, tn in enumerate(merged):
            ta, tb = bounds[k], bounds[k + 1]
            spk = tn["spk"]
            text = " ".join(w["t"] for w in tn["w"])
            is_q = text.rstrip().endswith("?")
            lay = "split" if (allow_split and spk == inter and (is_q or tb - ta < C["split_tour_max"])) else "solo"
            cuts = [ta]
            if lay == "solo" and tb - ta > C["solo_long"]:
                last = ta
                for w in tn["w"]:
                    end = w["e"] - lo + 0.08
                    if (w["t"].endswith((".", "?", "!", ",")) and end - last >= C["punch_ecart_min"]
                            and tb - end >= C["punch_reste_min"]):
                        cuts.append(q(end)); last = end
            cuts.append(tb)
            for j in range(len(cuts) - 1):
                if cuts[j + 1] - cuts[j] < C["plan_min"]:
                    continue
                shots.append(dict(piece=pi, t0=q(t + cuts[j]), dur=q(cuts[j + 1] - cuts[j]),
                                  src=lo + cuts[j], spk=spk, layout=lay))

        for w in pw:
            if w.get("_hide") or w["t"].lower().strip(",.!?-") in hide:
                continue
            cues_words.append(dict(t=w["t"], a=t + (w["s"] - lo), b=t + (w["e"] - lo), spk=w["spk"]))
        t += dur

    # ---- cadrage : alterner serré / moyen
    last, prev = {}, None
    for s in shots:
        if s["layout"] == "split":
            s["frame"] = "split"
        else:
            f = "tight" if last.get(s["spk"]) != "tight" else "wide"
            if prev and prev.get("frame") == f and prev["spk"] == s["spk"]:
                f = "wide" if f == "tight" else "tight"
            s["frame"] = f
            last[s["spk"]] = f
        prev = s
    if shots and shots[0]["frame"] == "wide":
        shots[0]["frame"] = "tight"
    for fix in sh.get("cadrage_fix", []):          # [[index_plan, "tight"|"wide"|"split"]]
        if 0 <= fix[0] < len(shots):
            shots[fix[0]]["frame"] = fix[1]

    out = []
    for s in shots:
        if out and out[-1]["frame"] == s["frame"] and out[-1]["spk"] == s["spk"] and out[-1]["piece"] == s["piece"]:
            out[-1]["dur"] = q(out[-1]["dur"] + s["dur"])
        else:
            out.append(s)
    shots = out

    # ---- fichier source de chaque plan (coupé aux jonctions entre rushs)
    final = []
    for s in shots:
        acc = s["t0"]
        for idx, fsrc, pd in util.split_at_joins(media, s["src"], s["dur"]):
            pd = q(pd)
            final.append(dict(s, src_index=idx, file=media["sources"][idx]["name"], fsrc=round(fsrc, 4),
                              t0=acc, dur=pd, frames=int(round(pd * F)), face={}))
            acc = q(acc + pd)
    audio = []
    for p in pmeta:
        for idx, fsrc, pd in util.split_at_joins(media, p["src"], p["dur"]):
            audio.append(dict(src_index=idx, file=media["sources"][idx]["name"],
                              fsrc=round(fsrc, 4), dur=round(pd, 4)))

    for a, b in sh.get("masquer_sous_titres", []):  # [[début, fin]] horloge du short : mots non sous-titrés
        cues_words = [w for w in cues_words if not (a <= w["a"] < b)]
    total = round(sum(p["dur"] for p in pmeta), 2)
    return dict(id=sh["id"], titre=sh["titre"], slug=util.slug(sh["titre"]), total=total,
                shots=final, audio=audio, words=cues_words,
                layouts=[(s["t0"], s["t0"] + s["dur"], s["frame"]) for s in final])


def plan(prj, only=None, log=print):
    spec, media = prj.spec(), prj.media()
    words = apply_fixes(prj.words(), spec.get("speaker_fix"))
    old = {}
    if os.path.exists(prj.p("plans.json")):
        old = {p["id"]: p for p in prj.plans()}
    plans = []
    for sh in spec["shorts"]:
        if only and sh["id"] not in only:
            if sh["id"] in old:
                plans.append(old[sh["id"]])
            continue
        p = plan_short(sh, words, media, spec)
        # conserve les visages déjà mesurés si les plans n'ont pas bougé
        o = old.get(sh["id"])
        if o and [(s["fsrc"], s["dur"], s["src_index"]) for s in o["shots"]] == \
                [(s["fsrc"], s["dur"], s["src_index"]) for s in p["shots"]]:
            for s, so in zip(p["shots"], o["shots"]):
                s["face"], s["face_ok"] = so.get("face", {}), so.get("face_ok", {})
        plans.append(p)
    util.save_json(plans, prj.p("plans.json"))
    write_words_txt(prj, plans, spec)
    for p in plans:
        fr = {}
        for s in p["shots"]:
            fr[s["frame"]] = fr.get(s["frame"], 0) + 1
        log("%02d %-46s %5.1fs  plans:%2d  %s  mots:%d" % (
            p["id"], p["slug"][:46], p["total"], len(p["shots"]),
            " ".join("%s=%d" % kv for kv in sorted(fr.items())), len(p["words"])))
    return plans


def write_words_txt(prj, plans, spec):
    """plans_mots.txt : les mots de chaque short sur SON horloge, pour caler les cartes sans calcul"""
    lines = ["# Mots de chaque short, temps en secondes sur l'horloge du short (à utiliser pour cartes.debut/fin/at)"]
    for p in plans:
        lines.append("")
        lines.append("== %02d  %s  (%.2fs)" % (p["id"], p["titre"], p["total"]))
        cur, t0 = [], None
        for w in p["words"]:
            if t0 is None:
                t0 = w["a"]
            cur.append("%s" % w["t"])
            if len(cur) >= 8 or w["t"].endswith((".", "?", "!")):
                lines.append("[%6.2f] %s" % (t0, " ".join(cur)))
                cur, t0 = [], None
        if cur:
            lines.append("[%6.2f] %s" % (t0, " ".join(cur)))
    with open(prj.p("plans_mots.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
