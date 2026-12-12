# -*- coding: utf-8 -*-
"""Contrôle qualité automatique -> build/qc.txt (texte court, une ligne par short + alertes).

Contrôles : durée 20-45 s, vidéo = audio = plan (à une image près), loudness
-14 LUFS, visage mesuré sur chaque plan montré, sous-titres dans les zones
sûres, aucune couleur bleue dans les sous-titres, cartes dans leur zone,
hook présent et lisible, trois descriptions remplies. Une planche d'images
(milieu de chaque plan) est écrite dans build/sNN/planche.jpg : à n'ouvrir
qu'en cas d'alerte.
"""
import io, os, re
from PIL import Image
from . import util, cards as CARDS


def loudness(path):
    r = util.run([util.ffbin()[0], "-hide_banner", "-nostdin", "-i", path, "-map", "0:a:0",
                  "-af", "ebur128=peak=true", "-f", "null", "-"], "loudness")
    m = re.findall(r"I:\s+(-?[\d.]+) LUFS", r.stderr)
    p = re.findall(r"Peak:\s+(-?[\d.]+) dBFS", r.stderr)
    return (float(m[-1]) if m else None), (float(p[-1]) if p else None)


def blue_pixels(png):
    im = Image.open(png).convert("RGBA").resize((270, 480))
    n = 0
    for r, g, b, a in im.getdata():
        if a > 128 and b > r + 40 and b > g + 20:
            n += 1
    return n


def sheet(mp4, p, dst):
    tiles = []
    for k, s in enumerate(p["shots"]):
        t = s["t0"] + s["dur"] / 2
        f = dst + ".%02d.jpg" % k
        try:
            util.ffmpeg(["-ss", "%.3f" % t, "-i", mp4, "-frames:v", "1", "-vf", "scale=216:384", "-q:v", "4", f], "planche")
            tiles.append(Image.open(f).convert("RGB"))
        except Exception:
            pass
    if tiles:
        out = Image.new("RGB", (216 * len(tiles), 384))
        for i, t in enumerate(tiles):
            out.paste(t, (216 * i, 0))
        out.save(dst, quality=80)
    for k in range(len(p["shots"])):
        f = dst + ".%02d.jpg" % k
        if os.path.exists(f):
            os.remove(f)


def qc(prj, only=None, log=print, loud=True):
    C = util.charte()
    spec = prj.spec()
    plans = {p["id"]: p for p in prj.plans()}
    F = util.fps()
    Z = C["zones_sures"]
    lines = ["QC %s  (%d shorts)" % (os.path.basename(prj.dir), len(spec["shorts"])), ""]
    n_alert = 0
    for sh in spec["shorts"]:
        if only and sh["id"] not in only:
            continue
        sid = sh["id"]
        p = plans.get(sid)
        al = []
        d = os.path.join(prj.build, "s%02d" % sid)
        mp4 = os.path.join(d, "short_%02d.mp4" % sid)
        info = ""
        if p is None:
            al.append("pas de plan")
        else:
            if not (C["duree_min_short"] <= p["total"] <= C["duree_max_short"]):
                al.append("durée %.1fs hors %d-%d s" % (p["total"], C["duree_min_short"], C["duree_max_short"]))
            miss = [k for k, s in enumerate(p["shots"])
                    if (s["frame"] == "split" and not all((s.get("face_ok") or {}).values()))
                    or (s["frame"] != "split" and not (s.get("face_ok") or {}).get(s["spk"], False))]
            if miss:
                al.append("visage non détecté (repli) sur les plans %s" % ",".join(map(str, miss)))
        if os.path.exists(mp4) and p is not None:
            sd = util.stream_durations(mp4)
            v, a = sd.get("video", (0, 0))[0], sd.get("audio", (0, 0))[0]
            if abs(v - p["total"]) > 1.0 / F + 0.02 or abs(a - v) > 1.0 / F + 0.03:
                al.append("durées vidéo %.3f / audio %.3f / plan %.3f" % (v, a, p["total"]))
            info = "%.2fs" % v
            if loud:
                I, pk = loudness(mp4)
                if I is not None:
                    info += "  %.1f LUFS" % I
                    if abs(I - C["audio"]["cible_lufs"]) > C["audio"]["tolerance_lufs"]:
                        al.append("loudness %.1f LUFS (cible %d)" % (I, C["audio"]["cible_lufs"]))
                if pk is not None and pk > -0.5:
                    al.append("crête audio %.1f dBFS" % pk)
            sheet(mp4, p, os.path.join(d, "planche.jpg"))
        else:
            al.append("vidéo non rendue")
        ci = os.path.join(d, "caps", "info.json")
        if os.path.exists(ci):
            bb = util.load_json(ci)["bboxes"]
            px = C["sous_titres"]["pad_x"]       # la pastille peut déborder de son padding
            out = [b for b in bb if b[0] + px < Z["x_min"] - 1 or b[2] - px > Z["x_max"] + 1 or b[3] > Z["y_max"]]
            if out:
                al.append("%d sous-titres hors zone sûre" % len(out))
            pngs = sorted(f for f in os.listdir(os.path.join(d, "caps")) if f.startswith("c") and f.endswith(".png"))
            step = max(1, len(pngs) // 12)
            blue = sum(blue_pixels(os.path.join(d, "caps", f)) for f in pngs[::step])
            if blue > 20:
                al.append("pixels bleus dans les sous-titres (%d)" % blue)
            info += "  cues:%d" % util.load_json(ci)["cues"]
        for k, c in enumerate(sh.get("cartes", [])):
            card = CARDS.build(c).layout()
            for m in CARDS.check(card):
                al.append("carte %d : %s" % (k, m))
            if p is not None and card.t1 > p["total"] + 0.05:
                al.append("carte %d finit après la vidéo (%.2f > %.2f)" % (k, card.t1, p["total"]))
        if not os.path.exists(os.path.join(d, "hook.png")):
            al.append("hook absent")
        else:
            hj = os.path.join(prj.build, "hooks.json")
            if os.path.exists(hj):
                h = util.load_json(hj).get(str(sid))
                if h and h["largeur"] > C["hook"]["largeur_max"]:
                    al.append("hook trop large")
        desc = sh.get("descriptions") or {}
        vide = [k for k in ("linkedin", "tiktok", "instagram_youtube") if not (desc.get(k) or "").strip()]
        if vide:
            al.append("descriptions manquantes : %s" % ",".join(vide))
        n_alert += len(al)
        lines.append("%02d %-44s %s  %s" % (sid, sh["titre"][:44], "OK " if not al else "ALERTE", info))
        for m in al:
            lines.append("     - " + m)
    lines += ["", "alertes : %d" % n_alert,
              "planches : build/sNN/planche.jpg (ouvrir seulement en cas d'alerte visuelle)"]
    txt = "\n".join(lines) + "\n"
    io.open(os.path.join(prj.build, "qc.txt"), "w", encoding="utf-8").write(txt)
    log(txt)
    return n_alert
