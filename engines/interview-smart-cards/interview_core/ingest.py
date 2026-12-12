# -*- coding: utf-8 -*-
"""Ingest : empreinte des rushs, détection HDR, horloge fusionnée, proxys de travail 1080p (sans tone-mapping).

Les rushs sont mis bout à bout dans l'ordre donné : c'est l'« horloge fusionnée »
sur laquelle sont exprimés tous les temps de words.json, transcript.txt et
spec.json (extraits). Le décalage de chaque fichier est le nombre d'images du proxy
(29,97 i/s), comme le fichier fusionné du montage de référence.
Les rushs ne sont jamais modifiés : seuls des proxys d'analyse sont écrits dans le projet,
et le rendu final lit directement les rushs en conservant leur colorimétrie native (10-bit HDR ou SDR).
"""
import math, os
from . import util, geom


def _video(info):
    for s in info["streams"]:
        if s["codec_type"] == "video":
            return s
    raise SystemExit("pas de piste vidéo")


def ingest(prj, sources, speakers=None, proxy=True, log=print):
    F = util.fps()
    old = {}
    if os.path.exists(prj.p("media.json")):
        old = {s["path"]: s for s in prj.media()["sources"]}
    out, offset = [], 0.0
    for i, path in enumerate(sources):
        path = os.path.abspath(path)
        if not os.path.exists(path):
            raise SystemExit("rush introuvable : %s" % path)
        info = util.probe(path)
        v = _video(info)
        dur = float(info["format"]["duration"])
        num, den = v["r_frame_rate"].split("/")
        src = dict(path=path, name=os.path.basename(path), offset=round(offset, 4), duration=dur,
                   width=int(v["width"]), height=int(v["height"]), fps=float(num) / float(den),
                   transfer=v.get("color_transfer") or "", primaries=v.get("color_primaries") or "",
                   space=v.get("color_space") or "", codec=v.get("codec_name"),
                   hash=old.get(path, {}).get("hash") or util.partial_hash(path),
                   proxy=os.path.join("proxy", "%02d.mp4" % i))
        src["hdr"] = geom.is_hdr(src)
        out.append(src)
        log("source %d  %s  %.2fs  %dx%d  %s%s" % (i, src["name"], dur, src["width"], src["height"],
                                                   src["transfer"] or "sdr", "  HDR" if src["hdr"] else ""))
        offset += math.ceil(dur * F - 1e-6) / F       # nb d'images du proxy à 29,97 (fps=round:near)
    media = dict(sources=out, total=round(offset, 4))
    if speakers:
        media["speakers"] = speakers
    elif os.path.exists(prj.p("media.json")) and prj.media().get("speakers"):
        media["speakers"] = prj.media()["speakers"]
    util.save_json(media, prj.p("media.json"))
    if proxy:
        make_proxies(prj, media, log)
    return media


def make_proxies(prj, media, log=print):
    """1920x1080 (ou 1080x1920), 29,97 i/s, SDR, h264 + AAC mono : base de la détection
    des visages, de la transcription et du choix des images de hook."""
    os.makedirs(prj.p("proxy"), exist_ok=True)
    for i, s in enumerate(media["sources"]):
        dst = prj.p(s["proxy"])
        if os.path.exists(dst) and os.path.getsize(dst) > 100000:
            try:
                if abs(util.duration(dst) - s["duration"]) < 0.5:
                    log("proxy %d déjà prêt" % i)
                    continue
            except Exception:
                pass
        land = s["width"] >= s["height"]
        sc = "scale=1920:1080" if land else "scale=1080:1920"
        # Règle permanente 2026-12-01 : aucun tone-mapping (ni hable, ni mobius, ni desat)
        vf = "fps=%s,%s:flags=bicubic,format=yuv420p" % (util.fps_str(), sc)
        log("proxy %d : %s (peut prendre plusieurs minutes)" % (i, s["name"]))
        tmp = dst + ".tmp.mp4"
        base = ["-i", s["path"], "-map", "0:v:0", "-map", "0:a:0?"]
        tail = ["-c:a", "aac", "-b:a", "128k", "-ac", "1", "-movflags", "+faststart", tmp]
        try:
            util.ffmpeg(base + ["-vf", vf + ",format=nv12", "-c:v", "h264_qsv", "-global_quality", "23",
                                "-g", "60"] + tail, "proxy qsv")
        except RuntimeError:
            log("  qsv indisponible, repli libx264")
            util.ffmpeg(base + ["-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-g", "60",
                                "-pix_fmt", "yuv420p"] + tail, "proxy x264")
        os.replace(tmp, dst)
        log("  proxy %d prêt (%.0f Mo)" % (i, os.path.getsize(dst) / 1048576.0))
