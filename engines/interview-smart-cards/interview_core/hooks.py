# -*- coding: utf-8 -*-
"""Image de hook 1080x1920 par short : image nette du speaker principal, logo,
texte du hook avec mot d'accent sur pastille corail.

Port de hookscore.py + hookframes2.py + hook.py. Le choix de l'image est
automatique (netteté du visage, peu de mouvement, confiance, bouche) : plus de
revue visuelle. Une planche des 8 candidats est écrite dans build/sNN/ ;
la spec peut imposer `hook_candidat` (index dans la planche) ou `hook_t`
(temps sur l'horloge fusionnée).
"""
import os, re
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from . import util, geom
from .faces import Detector


def candidates(D, p, media, speakers, n=8):
    import cv2, numpy as np
    side_of = {k: v.get("cote", "gauche") for k, v in speakers.items()}
    times = {}
    for s in p["shots"]:
        if s["frame"] != "split":
            times[s["spk"]] = times.get(s["spk"], 0) + s["dur"]
    if not times:
        return None, []
    main = max(times, key=times.get)
    cands = []
    for s in p["shots"]:
        if s["frame"] == "split" or s["spk"] != main:
            continue
        t = s["src"] + 0.3
        while t < s["src"] + s["dur"] - 0.3:
            idx, a, b = D.frame(t, second=True)
            if a is not None and b is not None:
                H, W = a.shape[:2]
                best = None
                for r in D.faces(a):
                    cx = r[0] + r[2] / 2
                    if ("gauche" if cx < W / 2 else "droite") != side_of[main]:
                        continue
                    if best is None or r[2] * r[3] > best[2] * best[3]:
                        best = r
                if best is not None:
                    x, y, w, h = [int(v) for v in best[:4]]
                    g1 = cv2.cvtColor(a[max(0, y):y + h, max(0, x):x + w], cv2.COLOR_BGR2GRAY)
                    g2 = cv2.cvtColor(b[max(0, y):y + h, max(0, x):x + w], cv2.COLOR_BGR2GRAY)
                    if g1.size and g2.size and g1.shape == g2.shape:
                        eye = np.linalg.norm(best[6:8] - best[4:6])
                        cands.append(dict(t=t, shot=s, sharp=float(cv2.Laplacian(g1, cv2.CV_64F).var()),
                                          motion=float(np.mean(cv2.absdiff(g1, g2))), conf=float(best[14]),
                                          mouth=float(np.linalg.norm(best[12:14] - best[10:12]) / max(eye, 1)),
                                          box=(x, y, w, h)))
            t += 0.25
    if not cands:
        return main, []
    arr = lambda k: np.array([c[k] for c in cands])
    z = lambda v: (v - v.mean()) / (v.std() + 1e-6)
    score = 1.2 * z(arr("sharp")) - 1.0 * z(arr("motion")) + 0.6 * z(arr("conf")) + 0.5 * z(arr("mouth"))
    picked = []
    for i in np.argsort(-score):
        c = cands[i]
        c["score"] = float(score[i])
        if all(abs(c["t"] - q["t"]) > 1.5 for q in picked):
            picked.append(c)
        if len(picked) == n:
            break
    return main, picked


def contact_sheet(D, picked, path):
    import cv2, numpy as np
    tiles = []
    for k, c in enumerate(picked):
        _, a, _ = D.frame(c["t"])
        if a is None:
            continue
        H, W = a.shape[:2]
        x, y, w, h = c["box"]
        cx, cy = x + w // 2, y + h // 2
        cw, ch = 300, 534
        x0 = int(min(max(cx - cw // 2, 0), W - cw)); y0 = int(min(max(cy - int(0.42 * ch), 0), H - ch))
        tile = cv2.resize(a[y0:y0 + ch, x0:x0 + cw], (240, 427))
        cv2.putText(tile, str(k), (8, 34), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (0, 0, 255), 3)
        tiles.append(tile)
    if tiles:
        cv2.imwrite(path, np.hstack(tiles))


def runs(line):
    return [(part, i % 2 == 1) for i, part in enumerate(re.split(r"\*", line.upper())) if part]


def compose(bg_path, lines_txt, eyebrow, out_path):
    Hc = util.charte()["hook"]
    W, H = util.charte()["format"]["largeur"], util.charte()["format"]["hauteur"]
    CORAIL, WHITE = util.color("corail"), util.color("blanc")
    XB, BD = util.font_path("extrabold"), util.font_path("bold")
    MAXW, PADX, PADY, RAD = Hc["largeur_max"], Hc["pad_x"], Hc["pad_y"], Hc["rayon"]

    bg = Image.open(bg_path).convert("RGBA")
    grad = Image.new("L", (1, H))
    for y in range(H):
        a = 0
        if y > 820: a = min(200, int((y - 820) / 600 * 200))
        if y < 420: a = max(a, int((420 - y) / 420 * 110))
        grad.putpixel((0, y), a)
    shade = Image.new("RGBA", (W, H), (0, 0, 0, 255)); shade.putalpha(grad.resize((W, H)))
    img = Image.alpha_composite(bg, shade)

    L = util.charte()["logo"]
    logo = Image.open(util.asset(L["fichier"])).convert("RGBA")
    lw = L["hook_largeur"]; logo = logo.resize((lw, int(lw * logo.height / logo.width)), Image.LANCZOS)
    img.alpha_composite(logo, ((W - lw) // 2, L["hook_y"]))

    lines = [runs(l) for l in lines_txt]
    size = Hc["taille_max"]
    d0 = ImageDraw.Draw(img)
    while True:
        f = ImageFont.truetype(XB, size)
        widths = [sum(d0.textlength(t, font=f) + (2 * PADX + 8 if a else 0) for t, a in ln) for ln in lines]
        if max(widths) <= MAXW: break
        size -= 4
    asc, desc = f.getmetrics(); lh = int(size * 1.18)
    top = Hc["centre_y"] - lh * len(lines) // 2

    if eyebrow:
        eb = ImageFont.truetype(BD, 38)
        ew = d0.textlength(eyebrow, font=eb)
        ey = top - 90
        d0.rounded_rectangle(((W - 80) // 2, ey - 26, (W + 80) // 2, ey - 18), radius=4, fill=CORAIL)
        d0.text(((W - ew) / 2, ey), eyebrow, font=eb, fill=WHITE)

    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0)); sd = ImageDraw.Draw(shadow)
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(layer)
    for li, ln in enumerate(lines):
        x = (W - widths[li]) / 2; y = top + li * lh
        for t, acc in ln:
            tw = d.textlength(t, font=f)
            if acc:
                box = (x + 4, y + 14 - PADY, x + 4 + tw + 2 * PADX, y + asc + PADY + 6)
                d.rounded_rectangle(box, radius=RAD, fill=CORAIL)
                sd.rounded_rectangle((box[0], box[1] + 8, box[2], box[3] + 8), radius=RAD, fill=(0, 0, 0, 110))
                d.text((x + 4 + PADX, y), t, font=f, fill=WHITE)
                tw += 2 * PADX + 8
            else:
                sd.text((x + 3, y + 7), t, font=f, fill=(0, 0, 0, 180))
                d.text((x, y), t, font=f, fill=WHITE)
            x += tw
    img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(10)))
    img.alpha_composite(layer)
    img.convert("RGB").save(out_path)
    return max(widths)


def hooks(prj, only=None, log=print):
    spec, media = prj.spec(), prj.media()
    speakers = spec["speakers"]
    plans = {p["id"]: p for p in prj.plans()}
    D = Detector(prj, media, score=0.6)
    eyebrow_default = spec.get("hook_surtitre", util.charte()["hook"]["surtitre_defaut"])
    hj = os.path.join(prj.build, "hooks.json")
    res = {int(k): v for k, v in util.load_json(hj).items()} if os.path.exists(hj) else {}
    for sh in spec["shorts"]:
        if only and sh["id"] not in only:
            continue
        p = plans[sh["id"]]
        d = os.path.join(prj.build, "s%02d" % sh["id"])
        os.makedirs(d, exist_ok=True)
        if sh.get("hook_t") is not None:
            t = float(sh["hook_t"])
            shot = min(p["shots"], key=lambda s: 0 if s["src"] <= t < s["src"] + s["dur"] else abs(s["src"] - t))
            main = shot["spk"] if shot["frame"] != "split" else None
            main = main or max(speakers, key=lambda k: sum(s["dur"] for s in p["shots"] if s["spk"] == k))
            pick = dict(t=t, shot=shot)
        else:
            main, picked = candidates(D, p, media, speakers)
            contact_sheet(D, picked, os.path.join(d, "hook_candidats.jpg"))
            if not picked:
                solo = [s for s in p["shots"] if s["frame"] != "split"] or p["shots"]
                s = max(solo, key=lambda x: x["dur"])
                main = main or s["spk"]
                pick = dict(t=s["src"] + s["dur"] * 0.4, shot=s)
                log("%02d hook : aucun visage net trouvé, image au milieu du plan le plus long" % sh["id"])
            else:
                pick = picked[min(int(sh.get("hook_candidat", 0)), len(picked) - 1)]
        idx, fsrc = util.to_file(media, pick["t"])
        src = media["sources"][idx]
        bg = os.path.join(d, "hook_fond.png")
        fc = geom.vchain(main, "medium", pick["shot"].get("face"), speakers, src, eight_bit=True)
        util.ffmpeg(["-ss", "%.3f" % fsrc, "-i", src["path"], "-filter_complex", fc, "-map", "[v]",
                     "-frames:v", "1", bg], "fond hook %02d" % sh["id"], log)
        out = os.path.join(d, "hook.png")
        width = compose(bg, sh["hook"], sh.get("hook_surtitre", eyebrow_default), out)
        res[sh["id"]] = dict(t=round(pick["t"], 3), spk=main, largeur=int(width))
        log("%02d hook : %s @ %.2fs (horloge fusionnée)" % (sh["id"], main, pick["t"]))
    util.save_json({str(k): v for k, v in sorted(res.items())}, hj)
    return res
