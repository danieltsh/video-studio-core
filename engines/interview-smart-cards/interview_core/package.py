# -*- coding: utf-8 -*-
"""Livraison : un sous-dossier par short, `NN - Titre/` avec
`NN - Titre.mp4`, `NN - Hook.png`, `NN - Descriptions.txt`.

Par défaut, aucun fichier existant n'est écrasé (--force pour remplacer).
"""
import io, os, shutil
from . import util

SEP = "=" * 46


def descriptions_text(spec, sh):
    d = sh["descriptions"]
    tags = spec.get("hashtags", {})
    head = sh.get("descriptions_entete") or spec.get("descriptions_entete", "")
    parts = [sh["titre"], head, "",
             SEP, "LINKEDIN (ton professionnel)", SEP, d["linkedin"], "", tags.get("linkedin", ""), "",
             SEP, "TIKTOK (ton viral)", SEP, d["tiktok"], "", tags.get("tiktok", ""), "",
             SEP, "INSTAGRAM & YOUTUBE SHORTS (personal branding)", SEP, d["instagram_youtube"], "",
             (tags.get("instagram_youtube", "") + " #shorts").strip(), ""]
    return "\n".join(parts)


def copy(src, dst, force, log):
    if os.path.exists(dst) and not force:
        log("  existe déjà, conservé : %s" % dst)
        return False
    shutil.copyfile(src, dst + ".tmp")
    os.replace(dst + ".tmp", dst)
    return True


def package(prj, only=None, sortie=None, force=False, log=print):
    spec = prj.spec()
    dest = prj.sortie(sortie)
    os.makedirs(dest, exist_ok=True)
    done = []
    for sh in spec["shorts"]:
        if only and sh["id"] not in only:
            continue
        d = os.path.join(prj.build, "s%02d" % sh["id"])
        name = "%02d - %s" % (sh["id"], util.safe_name(sh["titre"]))
        folder = os.path.join(dest, name)
        os.makedirs(folder, exist_ok=True)
        mp4 = os.path.join(d, "short_%02d.mp4" % sh["id"])
        if os.path.exists(mp4):
            copy(mp4, os.path.join(folder, name + ".mp4"), force, log)
        else:
            log("  %02d : vidéo absente (lancer render)" % sh["id"])
        hook = os.path.join(d, "hook.png")
        if os.path.exists(hook):
            copy(hook, os.path.join(folder, "%02d - Hook.png" % sh["id"]), force, log)
        if sh.get("descriptions"):
            txt = os.path.join(d, "descriptions.txt")
            io.open(txt, "w", encoding="utf-8-sig").write(descriptions_text(spec, sh))
            copy(txt, os.path.join(folder, "%02d - Descriptions.txt" % sh["id"]), force, log)
        done.append(folder)
        log("livré : %s" % folder)
    return done
