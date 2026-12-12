# -*- coding: utf-8 -*-
"""Sous-titres mot à mot, accent corail uniquement (port de reference-claude/shorts/captions.py).

Un ou deux mots par cue ; le mot prononcé est sur une pastille corail arrondie,
en blanc. Les autres mots sont blancs avec un contour noir neutre. Jamais de bleu.
Placement hors interface TikTok / Reels (voir charte.zones_sures).
"""
import io, os, re
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from . import util

_font = {}


def font(path, size):
    k = (path, size)
    if k not in _font:
        _font[k] = ImageFont.truetype(path, size)
    return _font[k]


def cfg():
    return util.charte()["sous_titres"]


def clean(t):
    t = t.strip()
    t = re.sub(r"^\.\.\.", "", t)
    t = t.rstrip("-").rstrip(",.;:")
    return t


def group(words, layout_at):
    c = cfg()
    cues, cur = [], []
    for w in words:
        txt = clean(w["t"])
        if not txt:
            continue
        w = dict(w, t=txt)
        if cur:
            p = cur[-1]
            chars = sum(len(x["t"]) for x in cur) + len(txt)
            if (len(cur) >= c["mots_max"] or chars > c["caracteres_max"] or p["_end"]
                    or w["a"] - p["b"] > c["pause_coupe"]
                    or layout_at(w["a"]) != layout_at(cur[0]["a"])):
                cues.append(cur); cur = []
        w["_end"] = bool(re.search(r"[.?!,]$", w["_raw"]))
        cur.append(w)
    if cur:
        cues.append(cur)
    return cues


def layout_cue(cue, fpath):
    c = cfg()
    size = c["taille"]
    while True:
        f = font(fpath, size)
        d = ImageDraw.Draw(Image.new("RGBA", (8, 8)))
        widths = [d.textlength(w["t"], font=f) for w in cue]
        if sum(widths) + c["ecart_mots"] * (len(cue) - 1) <= c["largeur_max"]:
            return f, widths, [list(range(len(cue)))]
        if max(widths) <= c["largeur_max"]:
            return f, widths, [[i] for i in range(len(cue))]
        size -= 4


def render_state(cue, active, y_center, fpath, bbox=None):
    c = cfg()
    W, H = util.charte()["format"]["largeur"], util.charte()["format"]["hauteur"]
    CORAIL, WHITE, INK = util.color("corail"), util.color("blanc"), util.color("encre")[:3]
    GAP, RAD = c["ecart_mots"], c["rayon"]
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    f, widths, lines = layout_cue(cue, fpath)
    asc, desc = f.getmetrics()
    lh = asc + desc
    block_h = lh * len(lines) + 12 * (len(lines) - 1)
    top = int(y_center - block_h / 2)
    pad_scale = f.size / c["taille"]

    pads, texts = [], []
    for li, line in enumerate(lines):
        lw = sum(widths[i] for i in line) + GAP * (len(line) - 1)
        x = (W - lw) / 2
        y = top + li * (lh + 12)
        for i in line:
            if i == active:
                px, py = c["pad_x"] * pad_scale, c["pad_y"] * pad_scale
                pads.append((x - px, y - py + 6 * pad_scale, x + widths[i] + px, y + lh + py - 10 * pad_scale))
            texts.append((x, y, i))
            x += widths[i] + GAP
        if bbox is not None:
            x0 = (W - lw) / 2
            bbox.append((x0 - c["pad_x"], y, x0 + lw + c["pad_x"], y + lh))

    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    for x, y, i in texts:
        if i != active:
            sd.text((x + 2, y + 6), cue[i]["t"], font=f, fill=INK + (c["ombre_opacite"],),
                    stroke_width=6, stroke_fill=INK + (c["ombre_opacite"],))
    for p in pads:
        sd.rounded_rectangle((p[0], p[1] + 6, p[2], p[3] + 6), radius=RAD, fill=INK + (90,))
    img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(8)))

    d = ImageDraw.Draw(img)
    for p in pads:
        d.rounded_rectangle(p, radius=RAD, fill=CORAIL)
    for x, y, i in texts:
        if i == active:
            d.text((x, y), cue[i]["t"], font=f, fill=WHITE)
        else:
            d.text((x, y), cue[i]["t"], font=f, fill=WHITE, stroke_width=c["contour"], stroke_fill=INK + (200,))
    return img


def build(plan, outdir, cards=(), fpath=None):
    """écrit les PNG et caps.txt (concat ffmpeg) ; renvoie (n_cues, n_events, bboxes)"""
    c = cfg()
    fpath = fpath or util.font_path("bold")
    W, H = util.charte()["format"]["largeur"], util.charte()["format"]["hauteur"]
    os.makedirs(outdir, exist_ok=True)
    lay = plan["layouts"]

    def layout_at(t):
        for a, b in cards:
            if a - 1e-6 <= t < b:
                return "card"
        for a, b, fr in lay:
            if a - 1e-6 <= t < b:
                return fr
        return lay[-1][2]

    words = [dict(w, _raw=w["t"]) for w in plan["words"]]
    cues = group(words, layout_at)

    blank = os.path.join(outdir, "blank.png")
    Image.new("RGBA", (W, H), (0, 0, 0, 0)).save(blank)
    events, n, bboxes = [], 0, []
    for ci, cue in enumerate(cues):
        nxt = cues[ci + 1][0]["a"] if ci + 1 < len(cues) else plan["total"]
        cue_end = min(nxt, cue[-1]["b"] + c["traine"])
        lo = layout_at(cue[0]["a"])
        y = c["y_split"] if lo == "split" else (c["y_carte"] if lo == "card" else c["y_solo"])
        for k, w in enumerate(cue):
            a = w["a"]
            b = cue[k + 1]["a"] if k + 1 < len(cue) else cue_end
            if b - a < 0.04:
                continue
            png = os.path.join(outdir, "c%04d.png" % n); n += 1
            render_state(cue, k, y, fpath, bbox=bboxes if k == 0 else None).save(png, optimize=True)
            events.append((max(0.0, a), b, png))

    lines, t = [], 0.0
    for a, b, png in sorted(events):
        if a > t + 0.001:
            lines += ["file '%s'" % blank.replace("\\", "/"), "duration %.4f" % (a - t)]
        a = max(a, t)
        lines += ["file '%s'" % png.replace("\\", "/"), "duration %.4f" % (b - a)]
        t = b
    if plan["total"] > t:
        lines += ["file '%s'" % blank.replace("\\", "/"), "duration %.4f" % (plan["total"] - t)]
    lines.append("file '%s'" % blank.replace("\\", "/"))
    io.open(os.path.join(outdir, "caps.txt"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    return len(cues), len(events), bboxes
