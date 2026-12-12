# -*- coding: utf-8 -*-
"""Cadrages et chaîne de filtres (repris de reference-claude/shorts/geom.py).

Règle permanente absolue (verrouillée 2026-12-01) : aucune colorimétrie par défaut.
Aucun tone-mapping (tonemap=hable/mobius/desat), aucun eq=, aucune LUT ni unsharp.
Si la source est HDR (HLG arib-std-b67 / PQ smpte2084 / bt2020), conservation stricte
en passthrough 10-bit (yuv420p10le, high10, bt2020nc, bt2020) ; sinon SDR (yuv420p, bt709).

Chaque crop est centré sur le visage mesuré pour le plan. Aucun cadrage
n'atteint les jambes : le plus large s'arrête à la taille.
Les tailles de crop de la charte sont exprimées pour une source de 3840 px
de large et mises à l'échelle pour les autres résolutions.
"""
from . import util

SDR = "format=yuv420p"
HDR_10BIT = "format=yuv420p10le"


def is_hdr(src):
    if not src:
        return False
    tr = (src.get("transfer") or "").lower()
    pr = (src.get("primaries") or "").lower()
    return tr in ("arib-std-b67", "smpte2084") or pr == "bt2020" or bool(src.get("hdr"))


def pix_fmt(src):
    return "yuv420p10le" if is_hdr(src) else "yuv420p"


def color_filter(src, eight_bit=False):
    """Aucun tone-mapping ni filtre colorimétrique : simple format pixel cible."""
    if eight_bit or not is_hdr(src):
        return SDR
    return HDR_10BIT


def color_args(src):
    """Arguments FFmpeg d'espace colorimétrique et profil H.264 (passthrough 10-bit HDR ou SDR)."""
    if is_hdr(src):
        tr = (src.get("transfer") or "").lower()
        trc = tr if tr in ("arib-std-b67", "smpte2084") else "arib-std-b67"
        return ["-profile:v", "high10", "-pix_fmt", "yuv420p10le",
                "-colorspace", "bt2020nc", "-color_primaries", "bt2020", "-color_trc", trc]
    return ["-profile:v", "high", "-pix_fmt", "yuv420p",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]


def tonemap(src):
    """Conservé par compatibilité d'appel : renvoie uniquement le format pixel sans tone-mapping."""
    return color_filter(src)


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


def default_face(spk, speakers, sw, sh):
    """visage par défaut : spec.speakers[spk].visage (pixels source) sinon tiers gauche/droit"""
    sp = speakers.get(spk, {})
    if sp.get("visage"):
        return tuple(sp["visage"])
    side = sp.get("cote", "gauche")
    return (int(sw * (0.41 if side == "gauche" else 0.74)), int(sh * 0.25))


def box(spk, frame, face, speakers, sw, sh):
    fx, fy = (face or {}).get(spk) or default_face(spk, speakers, sw, sh)
    if frame == "wide":
        frame = "medium"
    k = sw / 3840.0
    w0, h0, at = util.charte()["cadrages"][frame]
    w, h = int(w0 * k) // 2 * 2, int(h0 * k) // 2 * 2
    x = clamp(int(fx - w / 2), 0, sw - w) // 2 * 2
    y = clamp(int(fy - at * h), 0, sh - h) // 2 * 2
    return w, h, x, y


def top_bottom(speakers):
    """split : personne de gauche en haut, de droite en bas"""
    g = [k for k, v in speakers.items() if v.get("cote") == "gauche"]
    d = [k for k, v in speakers.items() if v.get("cote") == "droite"]
    return (g[0] if g else list(speakers)[0]), (d[0] if d else list(speakers)[-1])


def vchain(spk, frame, face, speakers, src, eight_bit=False):
    """corps de filter_complex de [0:v] à [v] (1080x1920, passthrough 10-bit HDR ou SDR, 29,97)"""
    sw, sh = src["width"], src["height"]
    W, H = util.charte()["format"]["largeur"], util.charte()["format"]["hauteur"]
    cf = color_filter(src, eight_bit=eight_bit)
    head = "[0:v]fps=%s" % util.fps_str()
    if frame == "split":
        top, bot = top_bottom(speakers)
        wa, ha, xa, ya = box(top, "half", face, speakers, sw, sh)
        wd, hd, xd, yd = box(bot, "half", face, speakers, sw, sh)
        hh = H // 2
        return (head + ",split=2[a][b];"
                "[a]crop=%d:%d:%d:%d,scale=%d:%d:flags=lanczos,%s[ta];"
                "[b]crop=%d:%d:%d:%d,scale=%d:%d:flags=lanczos,%s[tb];"
                "[ta][tb]vstack,drawbox=x=0:y=%d:w=%d:h=4:color=black@0.45:t=fill,setsar=1[v]"
                % (wa, ha, xa, ya, W, hh, cf, wd, hd, xd, yd, W, hh, cf, hh - 2, W))
    w, h, x, y = box(spk, frame, face, speakers, sw, sh)
    return (head + ",crop=%d:%d:%d:%d,scale=%d:%d:flags=lanczos," % (w, h, x, y, W, H)
            + cf + ",setsar=1[v]")
