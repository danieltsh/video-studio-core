# -*- coding: utf-8 -*-
"""Cartes animées marine, construites depuis spec.json (port de reference-claude/shorts/cards.py).

Dégradé marine, surtitre corail en capitales espacées, titre Poppins blanc avec
*mot d'accent* corail, filet corail, lignes à puces / numéros, panneaux givrés.
Chaque élément monte de 40 px en fondu (power3.out, 0,5 s), décalé dans le
temps ; la carte entière remonte et disparaît à la fin.

Types de carte (champ "type") :
  titre  : surtitre, titre, sous_titre?, taille?(104), at?
  liste  : surtitre?, titre?, taille?(72), at?, elements[]
  photo  : broll, surtitre, titre, sous_titre?, apparitions.sous_titre?, hauteur_photo?(470), elements[]?
Éléments (champ "type") :
  ligne(texte, marque: dot|check|cross|<numéro>)  etape(num, texte)  pastille(texte, plein)
  texte(texte, taille, couleur, police, interligne)  surtitre(texte)  cv_scan(mots_cles)
  venn(gauche, droite)  entreprise(nom, sous_titre)  photo(broll, hauteur)
Chaque élément accepte "at" (apparition, horloge du short) et "gap" (px au-dessus).
"""
import glob, math, os, re, subprocess
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from . import util

_f = {}


def K():
    return util.charte()["cartes"]


def dims():
    f = util.charte()["format"]
    k = K()
    return f["largeur"], f["hauteur"], k["x0"], k["x1"], k["y_haut"], k["y_bas"]


def font(p, s):
    if (p, s) not in _f:
        _f[(p, s)] = ImageFont.truetype(p, s)
    return _f[(p, s)]


def BD():
    return util.font_path("bold")


def XB():
    return util.font_path("extrabold")


def ease_out(x):
    x = max(0.0, min(1.0, x))
    return 1 - (1 - x) ** 3


def ease_in(x):
    x = max(0.0, min(1.0, x))
    return x * x


# ---------- fond statique : dégradé + logo blanc
_bg = None


def background():
    global _bg
    if _bg is not None:
        return _bg
    W, H = dims()[:2]
    C = util.charte()["couleurs"]
    NAVY = [util.rgba(c)[:3] for c in C["marine"]]
    stop = C.get("marine_arret", 0.58)
    ang = math.radians(C.get("marine_angle_css", 150) - 90)
    dx, dy = math.cos(ang), math.sin(ang)
    span = W * abs(dx) + H * abs(dy)
    small = Image.new("RGB", (W // 4, H // 4)); sp = small.load()
    for y in range(H // 4):
        for x in range(W // 4):
            t = (x * 4 * dx + y * 4 * dy) / span
            if t < stop:
                a, b, u = NAVY[0], NAVY[1], t / stop
            else:
                a, b, u = NAVY[1], NAVY[2], (t - stop) / (1 - stop)
            sp[x, y] = tuple(int(a[i] + (b[i] - a[i]) * u) for i in range(3))
    g = small.resize((W, H), Image.BICUBIC).convert("RGBA")
    L = util.charte()["logo"]
    logo = Image.open(util.asset(L["fichier"])).convert("RGBA")
    logo = logo.resize((L["largeur"], int(L["largeur"] * logo.height / logo.width)), Image.LANCZOS)
    lp = logo.load()
    for y in range(logo.height):
        for x in range(logo.width):
            r, gg, b, a = lp[x, y]
            if a and b > r:                      # lettres marine -> blanc, accent corail conservé
                lp[x, y] = (255, 255, 255, a)
    g.alpha_composite(logo, (L["x"], L["y"]))
    _bg = g
    return g


# ---------- sprites
def rich(text, size, fp=None, color=None, maxw=None, lh=1.12, track=0):
    """texte multi-ligne, *mot* en corail ; réduit pour tenir dans maxw"""
    fp = fp or BD()
    color = color or util.color("blanc")
    CW = dims()[3] - dims()[2]
    maxw = maxw or CW
    CORAL = util.color("corail")
    lines = text.split("\n")
    while True:
        f = font(fp, size)
        d = ImageDraw.Draw(Image.new("RGBA", (4, 4)))

        def lw(l):
            return sum(d.textlength(p, font=f) for p in re.split(r"\*", l)) + track * len(l)
        if max(lw(l) for l in lines) <= maxw or size < 30:
            break
        size -= 4
    asc, desc = f.getmetrics()
    step = int(size * lh)
    w = int(max(lw(l) for l in lines)) + 4
    h = step * (len(lines) - 1) + asc + desc
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0)); d = ImageDraw.Draw(img)
    for i, l in enumerate(lines):
        x = 0
        for k, part in enumerate(re.split(r"\*", l)):
            c = CORAL if k % 2 else color
            if track:
                for ch in part:
                    d.text((x, i * step), ch, font=f, fill=c); x += d.textlength(ch, font=f) + track
            else:
                d.text((x, i * step), part, font=f, fill=c); x += d.textlength(part, font=f)
    return img


def rule(w=130, h=10):
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(img).rounded_rectangle((0, 0, w - 1, h - 1), radius=h // 2, fill=util.color("corail"))
    return img


def panel(w, h, r=22):
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(img).rounded_rectangle((0, 0, w - 1, h - 1), radius=r, fill=(255, 255, 255, 18),
                                          outline=(255, 255, 255, 41), width=2)
    return img


def row(text, mark, size=50, w=None):
    w = w or dims()[3] - dims()[2]
    CORAL, MUTED = util.color("corail"), util.color("gris_bleu")
    t = rich(text, size, color=util.color("creme"), maxw=w - 90)
    h = max(t.height, 60)
    img = Image.new("RGBA", (w, h + 8), (0, 0, 0, 0)); d = ImageDraw.Draw(img)
    cy = int(size * 0.62)
    if mark == "dot":
        d.ellipse((4, cy - 10, 24, cy + 10), fill=CORAL)
    elif mark == "check":
        d.line([(2, cy), (14, cy + 12), (36, cy - 14)], fill=CORAL, width=8, joint="curve")
    elif mark == "cross":
        d.line([(6, cy - 12), (30, cy + 12)], fill=MUTED, width=7)
        d.line([(30, cy - 12), (6, cy + 12)], fill=MUTED, width=7)
    else:
        d.text((0, cy - 22), str(mark), font=font(BD(), 40), fill=CORAL)
    img.alpha_composite(t, (70, 0))
    return img


def step_node(num, text, w=None):
    w = w or dims()[3] - dims()[2]
    box = 96
    t = rich(text, 46, color=util.color("blanc"), maxw=w - box - 36)
    h = max(box, t.height)
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    img.alpha_composite(panel(box, box, 20), (0, (h - box) // 2))
    d = ImageDraw.Draw(img)
    f = font(BD(), 44); tw = d.textlength(num, font=f)
    d.text(((box - tw) / 2, (h - box) // 2 + 18), num, font=f, fill=util.color("corail"))
    img.alpha_composite(t, (box + 36, (h - t.height) // 2))
    return img


def chip(text, filled=False):
    CORAL = util.color("corail")
    f = font(BD(), 46)
    d = ImageDraw.Draw(Image.new("RGBA", (4, 4)))
    tw = int(d.textlength(text, font=f))
    img = Image.new("RGBA", (tw + 64, 92), (0, 0, 0, 0)); d = ImageDraw.Draw(img)
    if filled:
        d.rounded_rectangle((0, 0, tw + 63, 91), radius=46, fill=CORAL)
    else:
        d.rounded_rectangle((0, 0, tw + 63, 91), radius=46, fill=(255, 255, 255, 18), outline=CORAL, width=4)
    d.text((32, 14), text, font=f, fill=util.color("blanc"))
    return img


def broll_path(name):
    """'bureau/laptop.png', 'laptop', 'bureau' (premier fichier du thème) ou chemin absolu"""
    if os.path.isabs(name) and os.path.exists(name):
        return name
    base = util.asset("assets/broll")
    p = os.path.join(base, name)
    if os.path.isfile(p):
        return p
    if os.path.isdir(p):
        fs = sorted(f for f in glob.glob(os.path.join(p, "*")) if f.lower().endswith((".jpg", ".jpeg", ".png", ".webp")))
        if fs:
            return fs[0]
    for f in glob.glob(os.path.join(base, "**", "*"), recursive=True):
        if os.path.splitext(os.path.basename(f))[0].lower() == name.lower():
            return f
    raise SystemExit("B-roll introuvable : %s (assets/broll/<theme>/ ou broll_pexels.py)" % name)


def photo_frame(path, w, h):
    im = Image.open(path).convert("RGB")
    s = max(w * 1.08 / im.width, h * 1.08 / im.height)
    return im.resize((int(im.width * s), int(im.height * s)), Image.LANCZOS)


def rounded(img, r=26):
    m = Image.new("L", img.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, img.width - 1, img.height - 1), radius=r, fill=255)
    out = img.convert("RGBA"); out.putalpha(m)
    return out


def company(name, sub):
    CW = dims()[3] - dims()[2]
    t = rich(name, 64)
    s = rich(sub, 36, color=util.color("gris_bleu")) if sub else None
    h = 64 + t.height + (s.height + 12 if s else 0)
    img = panel(CW, h)
    img.alpha_composite(t, (36, 26))
    if s:
        img.alpha_composite(s, (38, 26 + t.height + 8))
    return img


def venn(left="Toi", right="L'entreprise"):
    CORAL, WHITE = util.color("corail"), util.color("blanc")
    w, h = dims()[3] - dims()[2], 360
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0)); d = ImageDraw.Draw(img)
    r, off = 165, 105
    c1, c2 = w / 2 - off, w / 2 + off
    d.ellipse((c1 - r, 10, c1 + r, 10 + 2 * r), fill=(255, 255, 255, 22), outline=(255, 255, 255, 140), width=6)
    d.ellipse((c2 - r, 10, c2 + r, 10 + 2 * r), fill=(242, 115, 96, 40), outline=CORAL, width=6)
    f = font(BD(), 36)
    for txt, cx in ((left, c1 - 70), (right, c2 + 48)):
        tw = d.textlength(txt, font=f); d.text((cx - tw / 2, 10 + r - 24), txt, font=f, fill=WHITE)
    d.ellipse((w / 2 - 12, 10 + r - 12, w / 2 + 12, 10 + r + 12), fill=CORAL)
    return img


# ---------- carte = liste d'éléments placés
class Card:
    def __init__(self, t0, t1):
        self.t0, self.t1 = t0, t1
        self.els = []

    def add(self, img, at, x=None, kind="up", gap=24, draw=None, h=None):
        x = dims()[2] if x is None else x
        self.els.append(dict(img=img, at=at, x=x, kind=kind, gap=gap, draw=draw,
                             h=h if h is not None else img.height,
                             w=img.width if img is not None else dims()[3] - dims()[2]))
        return self

    def layout(self):
        YTOP, YBOT = dims()[4], dims()[5]
        total = sum(e["h"] for e in self.els) + sum(e["gap"] for e in self.els[1:])
        y = YTOP + max(0, (YBOT - YTOP - total) // 2)
        for i, e in enumerate(self.els):
            if i:
                y += e["gap"]
            e["y"] = y
            y += e["h"]
        self.bottom = y
        return self

    def frame(self, t, bg):
        W, H = dims()[:2]
        k = K()
        rel = t - self.t0
        out_k = ease_in((t - (self.t1 - k["sortie_s"])) / k["sortie_s"])
        bg_a = min(1.0, ease_out(rel / k["fond_entree_s"])) * (1 - ease_in((t - (self.t1 - k["fond_sortie_s"])) / k["fond_sortie_s"]))
        img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        b = bg.copy()
        if bg_a < 1:
            b.putalpha(int(255 * bg_a))
        img.alpha_composite(b)
        for e in self.els:
            p = ease_out((t - e["at"]) / k["entree_s"])
            if p <= 0:
                continue
            a = p * (1 - out_k)
            dy = (1 - p) * k["montee_px"] - out_k * 26
            spr = e["draw"](t - e["at"]) if e["draw"] else e["img"]
            if e["kind"] == "scalex":
                pw = max(1, int(spr.width * ease_out((t - e["at"]) / k["entree_s"])))
                spr = spr.crop((0, 0, pw, spr.height)); dy = -out_k * 26
            if a < 0.999:
                spr = spr.copy(); al = spr.getchannel("A").point(lambda v: int(v * a)); spr.putalpha(al)
            img.alpha_composite(spr, (int(e["x"]), int(e["y"] + dy)))
        return img


# ---------- briques
def _title(c, eyebrow, head, sub=None, size=104, at=None):
    a = c.t0 + 0.15 if at is None else at
    c.add(rich(eyebrow.upper(), 34, color=util.color("corail"), track=6), a, gap=0)
    c.add(rich(head, size, fp=BD(), lh=1.06), a + 0.12, gap=26)
    if sub:
        c.add(rich(sub, 40, color=util.color("gris_bleu")), a + 0.35, gap=26)
    c.add(rule(), a + 0.45, kind="scalex", gap=34)
    return c


def _header(c, eyebrow, head, size=72, at=None):
    a = c.t0 + 0.15 if at is None else at
    if eyebrow:
        c.add(rich(eyebrow.upper(), 34, color=util.color("corail"), track=6), a, gap=0)
    if head:
        c.add(rich(head, size, lh=1.1), a + 0.12, gap=20 if eyebrow else 0)
    return c


def _photo_draw(path, h, t0, t1):
    CW = dims()[3] - dims()[2]
    zoom = K()["photo_zoom"]
    base = photo_frame(path, CW, h)

    def draw(rel):
        z = 1.0 + zoom * max(0.0, min(1.0, rel / max(0.1, t1 - t0)))
        s = 1.0 / 1.08 * z
        iw, ih = int(base.width * s), int(base.height * s)
        im = base.resize((iw, ih), Image.BILINEAR)
        x, y = (iw - CW) // 2, (ih - h) // 2
        return rounded(im.crop((x, y, x + CW, y + h)))
    return draw


def _cv_scan(c, at, keywords=(1, 3, 5), gap=40):
    CORAL = util.color("corail")
    w, h = dims()[3] - dims()[2], 430
    widths = [.52, .74, .88, .63, .80, .46]

    def draw(rel):
        img = panel(w, h, 20); d = ImageDraw.Draw(img)
        sy = 36 + (h - 72) * max(0.0, min(1.0, (rel - 0.3) / 2.2))
        for i, fw in enumerate(widths):
            y = 46 + i * 60
            on = i in keywords and sy > y + 8
            d.rounded_rectangle((36, y, 36 + int((w - 72) * fw), y + 18), radius=9,
                                fill=CORAL if on else (255, 255, 255, 56))
        if 0.3 < rel < 2.9:
            glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
            ImageDraw.Draw(glow).rectangle((0, sy - 6, w, sy + 6), fill=(242, 115, 96, 150))
            img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(10)))
            d.rectangle((0, sy - 2, w, sy + 2), fill=CORAL)
        return img
    c.add(None, at, draw=draw, gap=gap, h=h)
    return c


COLORS = {"blanc": "blanc", "creme": "creme", "gris_bleu": "gris_bleu", "corail": "corail", "muted": "gris_bleu"}


def add_element(c, e, at, first):
    typ = e["type"]
    gap = e.get("gap", 48 if first else 26)
    if typ == "ligne":
        c.add(row(e["texte"], e.get("marque", "dot"), size=e.get("taille", 50)), at, gap=gap)
    elif typ == "etape":
        c.add(step_node(str(e["num"]), e["texte"]), at, gap=e.get("gap", 56 if first else 34))
    elif typ == "pastille":
        c.add(chip(e["texte"], e.get("plein", True)), at, gap=e.get("gap", 34 if first else 20))
    elif typ == "texte":
        fp = XB() if e.get("police") == "extrabold" else BD()
        col = util.color(COLORS[e.get("couleur", "blanc")])
        c.add(rich(e["texte"], e.get("taille", 46), fp=fp, color=col, lh=e.get("interligne", 1.12),
                   track=e.get("espacement", 0)), at, gap=gap)
    elif typ == "surtitre":
        c.add(rich(e["texte"].upper(), 34, color=util.color("corail"), track=6), at, gap=e.get("gap", 0))
    elif typ == "cv_scan":
        _cv_scan(c, at, tuple(e.get("mots_cles", (1, 3, 5))), gap=e.get("gap", 40))
    elif typ == "venn":
        c.add(venn(e.get("gauche", "Toi"), e.get("droite", "L'entreprise")), at, gap=e.get("gap", 50))
    elif typ == "entreprise":
        c.add(company(e["nom"], e.get("sous_titre")), at, gap=e.get("gap", 48 if first else 24))
    elif typ == "photo":
        h = e.get("hauteur", K()["photo_hauteur"])
        c.add(None, at, draw=_photo_draw(broll_path(e["broll"]), h, c.t0, c.t1), gap=e.get("gap", 34), h=h)
    else:
        raise SystemExit("type d'élément de carte inconnu : %s" % typ)


def build(spec_card):
    """carte de la spec -> Card (non mise en page)"""
    s = spec_card
    c = Card(float(s["debut"]), float(s["fin"]))
    typ = s.get("type", "liste")
    last_at = c.t0 + 0.15
    if typ == "titre":
        _title(c, s.get("surtitre", ""), s["titre"], s.get("sous_titre"), s.get("taille", 104), s.get("at"))
        last_at = c.els[-1]["at"]
    elif typ == "photo":
        _header(c, s.get("surtitre"), s.get("titre"), size=s.get("taille", 96), at=s.get("at"))
        h = s.get("hauteur_photo", K()["photo_hauteur"])
        c.add(None, c.t0 + 0.3, draw=_photo_draw(broll_path(s["broll"]), h, c.t0, c.t1), gap=34, h=h)
        if s.get("sous_titre"):
            at_sub = (s.get("apparitions") or {}).get("sous_titre") or c.t0 + 0.6
            c.add(rich(s["sous_titre"], 42, color=util.color("creme")), at_sub, gap=26)
        last_at = c.els[-1]["at"]
    elif typ == "liste":
        _header(c, s.get("surtitre"), s.get("titre"), size=s.get("taille", 72), at=s.get("at"))
        if c.els:
            last_at = c.els[-1]["at"] + 0.3
    else:
        raise SystemExit("type de carte inconnu : %s" % typ)
    for i, e in enumerate(s.get("elements", [])):
        at = e.get("at")
        if at is None:
            at = last_at + 0.4
        add_element(c, e, at, first=(i == 0 and typ != "photo"))
        last_at = at
    return c


def check(card):
    """alertes de mise en page : débordement de la zone de contenu"""
    W, H, X0, X1, YTOP, YBOT = dims()
    al = []
    if card.bottom > YBOT + 1:
        al.append("contenu trop haut (%d px sous y=%d)" % (card.bottom - YBOT, YBOT))
    for e in card.els:
        if e["x"] + e["w"] > X1 + 4:
            al.append("élément trop large (%d px)" % (e["x"] + e["w"] - X1))
        if e["at"] > card.t1 - 0.5:
            al.append("élément apparaît %.2fs avant la fin" % (card.t1 - e["at"]))
    if card.t1 - card.t0 < 2.0:
        al.append("carte courte (%.1fs)" % (card.t1 - card.t0))
    return al


def render(card, dst, log=None):
    """images RGBA -> .mov qtrle (alpha), via un tube vers ffmpeg"""
    W, H = dims()[:2]
    F = util.fps()
    bg = background()
    n = int(round((card.t1 - card.t0) * F))
    tmp = dst + ".tmp.mov"
    p = subprocess.Popen([util.ffbin()[0], "-hide_banner", "-loglevel", "error", "-y",
                          "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "%dx%d" % (W, H), "-r", util.fps_str(),
                          "-i", "-", "-c:v", "qtrle", "-pix_fmt", "argb", tmp], stdin=subprocess.PIPE)
    for i in range(n):
        p.stdin.write(card.frame(card.t0 + i / F, bg).tobytes())
    p.stdin.close()
    if p.wait() != 0:
        raise RuntimeError("rendu carte " + dst)
    os.replace(tmp, dst)
    return dst


def preview(card, path):
    """image fixe, carte entièrement révélée (pour vérification visuelle)"""
    t = min(card.t1 - 0.45, max(e["at"] for e in card.els) + 0.6)
    card.frame(t, background()).convert("RGB").resize((360, 640)).save(path, quality=85)
