# -*- coding: utf-8 -*-
"""Rendu des shorts : plans 9:16 depuis les rushs, audio, cartes, sous-titres, final.

Port de reference-claude/shorts/render.py + final2.py.
Ordre des calques : image > logo > cartes (avec leur logo blanc) > sous-titres.
Tout est écrit dans projets/<nom>/build/sNN/ ; la livraison est faite par package.py.
"""
import io, os, shutil, time
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
from . import util, geom, captions as CAP, cards as CARDS


def logo_png(build):
    L = util.charte()["logo"]
    dst = os.path.join(build, "logo_%d.png" % L["largeur"])
    if not os.path.exists(dst):
        logo = Image.open(util.asset(L["fichier"])).convert("RGBA")
        logo.resize((L["largeur"], int(L["largeur"] * logo.height / logo.width)), Image.LANCZOS).save(dst)
    return dst


def render_shots(prj, plans, media, speakers, log, workers=3):
    jobs = []
    for p in plans:
        d = os.path.join(prj.build, "s%02d" % p["id"])
        os.makedirs(d, exist_ok=True)
        for k, s in enumerate(p["shots"]):
            jobs.append((p["id"], k, s, os.path.join(d, "v%02d.mp4" % k)))

    def shot(j):
        sid, k, s, dst = j
        src = media["sources"][s["src_index"]]
        cmode = "hdr10" if geom.is_hdr(src) else "sdr8"
        sig = "%s|%s|%s|%s|%s|%s" % (s["src_index"], s["fsrc"], s["frames"], s["frame"],
                                     sorted((s.get("face") or {}).items()), cmode)
        if os.path.exists(dst) and os.path.getsize(dst) > 10000 and os.path.exists(dst + ".sig") \
                and io.open(dst + ".sig", encoding="utf-8").read() == sig:
            return
        util.ffmpeg(["-ss", "%.4f" % s["fsrc"], "-i", src["path"],
                     "-filter_complex", geom.vchain(s["spk"], s["frame"], s.get("face"), speakers, src),
                     "-map", "[v]", "-an", "-frames:v", str(s["frames"]), "-r", util.fps_str(),
                     "-c:v", "libx264", "-preset", "veryfast", "-crf", "15"] + geom.color_args(src) + [
                     dst + ".tmp.mp4"], "plan %02d/%02d" % (sid, k), log)
        os.replace(dst + ".tmp.mp4", dst)
        io.open(dst + ".sig", "w", encoding="utf-8").write(sig)

    t0 = time.time()
    log("plans à rendre : %d" % len(jobs))
    with ThreadPoolExecutor(workers) as ex:
        for i, _ in enumerate(ex.map(shot, jobs), 1):
            if i % 10 == 0:
                log("  plans faits : %d/%d (%.0fs)" % (i, len(jobs), time.time() - t0))
    log("plans terminés en %.0fs" % (time.time() - t0))


def render_audio(prj, p, media, log):
    d = os.path.join(prj.build, "s%02d" % p["id"])
    wavs = []
    for i, a in enumerate(p["audio"]):
        w = os.path.join(d, "a%02d.wav" % i)
        util.ffmpeg(["-ss", "%.4f" % a["fsrc"], "-i", media["sources"][a["src_index"]]["path"],
                     "-t", "%.4f" % a["dur"], "-vn", "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", w],
                    "audio %02d/%02d" % (p["id"], i), log)
        wavs.append(w)
    ins = sum((["-i", w] for w in wavs), [])
    util.ffmpeg(ins + ["-filter_complex", "".join("[%d:a]" % i for i in range(len(wavs))) +
                       "concat=n=%d:v=0:a=1[a]" % len(wavs), "-map", "[a]", "-c:a", "pcm_s16le",
                       os.path.join(d, "audio.wav")], "audio join %02d" % p["id"], log)


def render_body(prj, p, log):
    d = os.path.join(prj.build, "s%02d" % p["id"])
    io.open(os.path.join(d, "body.txt"), "w", encoding="utf-8").write(
        "".join("file 'v%02d.mp4'\n" % k for k in range(len(p["shots"]))))
    util.ffmpeg(["-f", "concat", "-safe", "0", "-i", os.path.join(d, "body.txt"), "-c", "copy",
                 os.path.join(d, "body.mp4")], "body %02d" % p["id"], log)


def short_cards(sh):
    cl = [CARDS.build(c) for c in sh.get("cartes", [])]
    for c in cl:
        c.layout()
    return cl


def render_cards(prj, shorts, log, workers=4):
    jobs = []
    for sh in shorts:
        d = os.path.join(prj.build, "s%02d" % sh["id"])
        os.makedirs(d, exist_ok=True)
        for k, c in enumerate(short_cards(sh)):
            jobs.append((sh["id"], k, c, os.path.join(d, "card%02d.mov" % k), sh["cartes"][k]))

    def job(j):
        sid, k, c, dst, sc = j
        import json
        sig = json.dumps(sc, sort_keys=True, ensure_ascii=False)
        if os.path.exists(dst) and os.path.exists(dst + ".sig") and io.open(dst + ".sig", encoding="utf-8").read() == sig:
            return
        CARDS.render(c, dst)
        CARDS.preview(c, dst.replace(".mov", ".jpg"))
        io.open(dst + ".sig", "w", encoding="utf-8").write(sig)

    t0 = time.time()
    CARDS.background()
    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(job, jobs))
    log("cartes rendues : %d en %.0fs" % (len(jobs), time.time() - t0))


def compose(prj, p, sh, media, log):
    d = os.path.join(prj.build, "s%02d" % p["id"])
    L = util.charte()["logo"]
    cl = short_cards(sh)
    wins = [(c.t0, c.t1) for c in cl]
    if os.path.isdir(os.path.join(d, "caps")):
        shutil.rmtree(os.path.join(d, "caps"))
    ncues, nev, bboxes = CAP.build(p, os.path.join(d, "caps"), cards=wins)
    util.save_json(dict(cues=ncues, events=nev, bboxes=bboxes), os.path.join(d, "caps", "info.json"))

    hdr_src = next((media["sources"][s["src_index"]] for s in p["shots"]
                    if geom.is_hdr(media["sources"][s["src_index"]])), None)
    ov_fmt = "yuv420p10" if hdr_src else "auto"
    out_pix = "yuv420p10le" if hdr_src else "yuv420p"

    ins = ["-i", os.path.join(d, "body.mp4"), "-i", logo_png(prj.build)]
    for k in range(len(cl)):
        ins += ["-i", os.path.join(d, "card%02d.mov" % k)]
    ins += ["-f", "concat", "-safe", "0", "-i", os.path.join(d, "caps", "caps.txt"), "-i", os.path.join(d, "audio.wav")]
    ncap = 2 + len(cl)
    fc = "[0:v][1:v]overlay=%d:%d:format=%s[b0];" % (L["x"], L["y"], ov_fmt)
    last = "b0"
    for k, c in enumerate(cl):
        fc += "[%d:v]format=rgba,setpts=PTS-STARTPTS+%.4f/TB[k%d];" % (2 + k, c.t0, k)
        fc += "[%s][k%d]overlay=0:0:eof_action=pass:format=%s[b%d];" % (last, k, ov_fmt, k + 1)
        last = "b%d" % (k + 1)
    fc += "[%d:v]format=rgba[cap];[%s][cap]overlay=0:0:eof_action=pass:format=%s,format=%s[v];" % (
        ncap, last, ov_fmt, out_pix)
    fc += "[%d:a]loudnorm=%s,aresample=48000,pan=stereo|c0=c0|c1=c0[a]" % (ncap + 1, util.charte()["audio"]["loudnorm"])
    out = os.path.join(d, "short_%02d.mp4" % p["id"])
    util.ffmpeg(ins + ["-filter_complex", fc, "-map", "[v]", "-map", "[a]", "-r", util.fps_str(),
                       "-c:v", "libx264", "-preset", "medium", "-crf", "18"] + geom.color_args(hdr_src) + [
                       "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
                       "-shortest", out + ".tmp.mp4"], "final %02d" % p["id"], log)
    os.replace(out + ".tmp.mp4", out)
    log("OK %02d  %.2fs  cues:%d  cartes:%d" % (p["id"], util.duration(out), ncues, len(cl)))
    return out


def render(prj, only=None, log=print):
    spec, media = prj.spec(), prj.media()
    plans = [p for p in prj.plans() if not only or p["id"] in only]
    shorts = {s["id"]: s for s in spec["shorts"]}
    for p in plans:
        if any(not s.get("face") for s in p["shots"]):
            raise SystemExit("short %02d : visages non mesurés, lancer `interview_engine.py plan` (détection incluse)." % p["id"])
    render_shots(prj, plans, media, spec["speakers"], log)
    render_cards(prj, [shorts[p["id"]] for p in plans], log)
    outs = {}
    for p in plans:
        render_audio(prj, p, media, log)
        render_body(prj, p, log)
        outs[p["id"]] = compose(prj, p, shorts[p["id"]], media, log)
    return outs
