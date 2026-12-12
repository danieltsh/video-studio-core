# -*- coding: utf-8 -*-
"""Chemins, charte, spec, ffmpeg : tout ce que les autres modules partagent."""
import glob, hashlib, io, json, os, shutil, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# ---------------------------------------------------------------- json
def load_json(path):
    with io.open(path, encoding="utf-8-sig") as f:
        return json.load(f)


def save_json(obj, path, indent=1):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp = path + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=indent)
    os.replace(tmp, path)


def asset(rel):
    """chemin relatif à la racine du moteur -> absolu"""
    return rel if os.path.isabs(rel) else os.path.join(ROOT, rel)


# ---------------------------------------------------------------- charte
_charte = None


def charte():
    global _charte
    if _charte is None:
        _charte = load_json(os.path.join(ROOT, "config", "charte.json"))
    return _charte


def lexique():
    return load_json(os.path.join(ROOT, "config", "lexique.json"))


def rgba(hexa, a=255):
    h = hexa.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def color(name, a=255):
    return rgba(charte()["couleurs"][name], a)


def fps():
    f = charte()["format"]
    return f["fps_num"] / float(f["fps_den"])


def fps_str():
    f = charte()["format"]
    return "%d/%d" % (f["fps_num"], f["fps_den"])


def q(t):
    """aligne un temps sur la grille des images"""
    F = fps()
    return round(t * F) / F


def font_path(kind="bold"):
    return asset(charte()["polices"][kind])


# ---------------------------------------------------------------- projet
class Project:
    """Dossier projets/<nom>/ : media.json, proxy/, words.json, transcript.txt,
    spec.json, plans.json, build/, sortie/."""

    def __init__(self, path):
        path = os.path.abspath(path)
        if path.lower().endswith(".json"):
            self.spec_path = path
            self.dir = os.path.dirname(path)
        else:
            self.dir = path
            self.spec_path = os.path.join(path, "spec.json")
        os.makedirs(self.dir, exist_ok=True)

    def p(self, *parts):
        return os.path.join(self.dir, *parts)

    @property
    def build(self):
        d = self.p("build")
        os.makedirs(d, exist_ok=True)
        return d

    def spec(self):
        if not os.path.exists(self.spec_path):
            raise SystemExit("spec.json introuvable : %s" % self.spec_path)
        return load_json(self.spec_path)

    def media(self):
        m = self.p("media.json")
        if not os.path.exists(m):
            raise SystemExit("media.json introuvable : lancer d'abord `interview_engine.py ingest`.")
        return load_json(m)

    def words(self):
        return load_json(self.p("words.json"))

    def plans(self):
        return load_json(self.p("plans.json"))

    def sortie(self, override=None):
        if override:
            return os.path.abspath(override)
        s = self.spec().get("sortie")
        return os.path.abspath(s) if s else self.p("sortie")


# ---------------------------------------------------------------- horloge fusionnée
def to_file(media, t):
    """temps sur l'horloge fusionnée -> (index source, temps dans le fichier)"""
    srcs = media["sources"]
    for i in range(len(srcs) - 1, -1, -1):
        if t >= srcs[i]["offset"] - 1e-6:
            return i, t - srcs[i]["offset"]
    return 0, t


def split_at_joins(media, s, d):
    """découpe [s, s+d) aux jonctions entre fichiers -> [(index, fsrc, dur)]"""
    out = []
    srcs = media["sources"]
    joins = [x["offset"] for x in srcs[1:]]
    cur, rest = s, d
    for j in joins:
        if cur < j < cur + rest:
            out.append((cur, j - cur))
            rest -= j - cur
            cur = j
    out.append((cur, rest))
    res = []
    for a, dd in out:
        i, f = to_file(media, a)
        res.append((i, f, dd))
    return res


# ---------------------------------------------------------------- ffmpeg
_ff = None


def ffbin():
    global _ff
    if _ff:
        return _ff
    cands = []
    if os.environ.get("BEA_FFMPEG_DIR"):
        cands.append(os.environ["BEA_FFMPEG_DIR"])
    cands += sorted(glob.glob(os.path.expandvars(
        r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*\ffmpeg-*full_build\bin")), reverse=True)
    w = shutil.which("ffmpeg")
    if w:
        cands.append(os.path.dirname(w))
    for d in cands:
        ff = os.path.join(d, "ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        fp = os.path.join(d, "ffprobe.exe" if os.name == "nt" else "ffprobe")
        if os.path.exists(ff) and os.path.exists(fp):
            _ff = (ff, fp)
            return _ff
    raise SystemExit("ffmpeg introuvable : définir BEA_FFMPEG_DIR.")


def run(cmd, what, log=None):
    r = subprocess.run(cmd, capture_output=True, text=True, errors="replace")
    if r.returncode != 0:
        msg = "ECHEC %s\n%s" % (what, r.stderr[-2000:])
        if log:
            log(msg)
        raise RuntimeError(msg)
    return r


def ffmpeg(args, what, log=None):
    return run([ffbin()[0], "-hide_banner", "-nostdin", "-y"] + args, what, log)


def probe(path):
    r = run([ffbin()[1], "-v", "error", "-show_entries",
             "format=duration:stream=index,codec_type,codec_name,width,height,r_frame_rate,color_space,color_transfer,"
             "color_primaries,sample_rate,channels", "-of", "json", path], "ffprobe " + path)
    return json.loads(r.stdout)


def duration(path):
    r = run([ffbin()[1], "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
            "durée " + path)
    return float(r.stdout.strip())


def stream_durations(path):
    r = run([ffbin()[1], "-v", "error", "-show_entries", "stream=codec_type,duration,nb_frames",
             "-of", "json", path], "streams " + path)
    out = {}
    for s in json.loads(r.stdout)["streams"]:
        if s["codec_type"] in ("video", "audio") and s["codec_type"] not in out:
            out[s["codec_type"]] = (float(s.get("duration") or 0), int(s.get("nb_frames") or 0))
    return out


def partial_hash(path, chunk=8 << 20):
    """empreinte rapide : taille + début + fin (les rushs font plusieurs Go sur Drive)"""
    h = hashlib.sha256()
    size = os.path.getsize(path)
    h.update(str(size).encode())
    with open(path, "rb") as f:
        h.update(f.read(chunk))
        if size > chunk:
            f.seek(max(0, size - chunk))
            h.update(f.read(chunk))
    return h.hexdigest()[:16]


# ---------------------------------------------------------------- journal
class Log:
    def __init__(self, path=None):
        self.f = io.open(path, "a", encoding="utf-8") if path else None

    def __call__(self, *a):
        msg = time.strftime("%H:%M:%S ") + " ".join(str(x) for x in a)
        try:
            print(msg, flush=True)
        except UnicodeEncodeError:
            print(msg.encode("ascii", "replace").decode(), flush=True)
        if self.f:
            self.f.write(msg + "\n")
            self.f.flush()


def slug(s):
    import unicodedata, re
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def safe_name(s):
    """nom de dossier Windows valide, accents conservés"""
    import re
    return re.sub(r'[<>:"/\\|?*]', "", s).strip().rstrip(".")
