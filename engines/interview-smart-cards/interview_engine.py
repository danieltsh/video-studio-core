# -*- coding: utf-8 -*-
"""Moteur générique d'interviews 2 personnes avec détection visages/lèvres YuNet et cartes animées (9:16 + 16:9).

  python interview_engine.py ingest     projets/<nom> --sources A.mov B.mov --speakers A=Invite:gauche B=Hote:droite
  python interview_engine.py transcribe projets/<nom> [--model large-v3-turbo]
      -> projets/<nom>/transcript.txt
  python interview_engine.py clean      projets/<nom>   -> nettoyage reprises (Gemini) + silences de fin stricts
  (ecrire projets/<nom>/spec.json)
  python interview_engine.py plan       projets/<nom>   -> plans.json + plans_mots.txt (+ détection des visages)
  python interview_engine.py render     projets/<nom>
  python interview_engine.py hooks      projets/<nom>
  python interview_engine.py package    projets/<nom> [--sortie DOSSIER] [--force]
  python interview_engine.py qc         projets/<nom>   -> build/qc.txt
  python interview_engine.py run        projets/<nom>   (plan + render + hooks + package + qc)

Options communes : --only 1,3  (ids des shorts)
Lancer avec `python` (pas `python -I`) : OpenCV est dans le site utilisateur.
"""
import argparse, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from interview_core import util  # noqa: E402


def parse_speakers(items):
    sp = {}
    for it in items or []:
        k, v = it.split("=", 1)
        nom, _, cote = v.partition(":")
        sp[k] = dict(nom=nom, cote=cote or ("gauche" if not sp else "droite"))
    return sp


def main(argv=None):
    ap = argparse.ArgumentParser(prog="interview_engine.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["ingest", "transcribe", "clean", "plan", "render", "hooks", "package", "qc", "run"])
    ap.add_argument("projet", help="dossier projets/<nom> ou chemin de spec.json")
    ap.add_argument("--sources", nargs="+", help="ingest : rushs dans l'ordre de l'horloge fusionnée")
    ap.add_argument("--speakers", nargs="+", help="ingest : CODE=Nom:gauche|droite")
    ap.add_argument("--no-proxy", action="store_true")
    ap.add_argument("--model", default="large-v3-turbo", help="transcribe : modèle faster-whisper")
    ap.add_argument("--eval-speakers", help="transcribe : words.json de référence pour mesurer l'attribution")
    ap.add_argument("--only", help="ids des shorts, ex. 1,3")
    ap.add_argument("--sortie", help="package/run : dossier de livraison (défaut : spec.sortie)")
    ap.add_argument("--force", action="store_true", help="package : écraser les fichiers livrés existants")
    ap.add_argument("--no-package", action="store_true", help="run : ne pas livrer")
    ap.add_argument("--no-loudness", action="store_true", help="qc : sauter la mesure de loudness")
    a = ap.parse_args(argv)

    prj = util.Project(a.projet)
    only = [int(x) for x in a.only.split(",")] if a.only else None
    log = util.Log(os.path.join(prj.build, "engine.log"))
    t0 = time.time()

    if a.cmd == "ingest":
        from interview_core import ingest
        if not a.sources:
            spec = prj.spec()
            a.sources = spec["sources"]
        sp = parse_speakers(a.speakers) or (prj.spec()["speakers"] if os.path.exists(prj.spec_path) else None)
        ingest.ingest(prj, a.sources, sp, proxy=not a.no_proxy, log=log)
    elif a.cmd == "transcribe":
        from interview_core import transcribe
        transcribe.transcribe(prj, model=a.model, log=log, eval_ref=a.eval_speakers)
    elif a.cmd == "clean":
        import json as _json
        sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "core")))
        import clean_cuts  # noqa: E402
        words_path = os.path.join(prj.build, "words.json")
        if not os.path.exists(words_path):
            raise FileNotFoundError(f"words.json introuvable : {words_path} (lancer transcribe d'abord)")
        raw_words = _json.loads(open(words_path, encoding="utf-8").read())
        words = raw_words if isinstance(raw_words, list) else raw_words.get("words", [])
        media = prj.media() if os.path.exists(prj.p("media.json")) else {}
        first_src = prj.p(media["sources"][0]["proxy"]) if media.get("sources") else None
        plan_out = clean_cuts.build_clean_plan(first_src, words)
        out_file = os.path.join(prj.build, "clean-plan.json")
        open(out_file, "w", encoding="utf-8").write(_json.dumps(plan_out, indent=2, ensure_ascii=False))
        log("clean-plan.json : %d segments gardes, %d reprises retirees (gemini=%s)" % (
            len(plan_out["keepSegments"]), len(plan_out["retakesRemoved"]), plan_out["usedGemini"]
        ))
    elif a.cmd == "plan":
        do_plan(prj, only, log)
    elif a.cmd == "render":
        from interview_core import render
        render.render(prj, only, log)
    elif a.cmd == "hooks":
        from interview_core import hooks
        hooks.hooks(prj, only, log)
    elif a.cmd == "package":
        from interview_core import package
        package.package(prj, only, a.sortie, a.force, log)
    elif a.cmd == "qc":
        from interview_core import qc
        qc.qc(prj, only, log, loud=not a.no_loudness)
    elif a.cmd == "run":
        from interview_core import render, hooks, package, qc
        check_spec(prj)
        do_plan(prj, only, log)
        render.render(prj, only, log)
        hooks.hooks(prj, only, log)
        if not a.no_package:
            package.package(prj, only, a.sortie, a.force, log)
        qc.qc(prj, only, log, loud=not a.no_loudness)
    log("terminé en %.0fs" % (time.time() - t0))


def do_long(prj, a, log):
    from interview_core import long, transcribe
    pl = prj.p("projet-long.json")
    if a.cmd == "long-import":
        media = prj.media()
        src = [dict(fichier="sources/%02d.mp4" % i, offset=s["offset"], duree=s["duration"]) for i, s in enumerate(media["sources"])]
        fix, _ = transcribe.make_fixer()
        p = long.import_opus(a.opus, pl, src, fix)
        log("projet-long.json : %.1fs, %d coupes, %d cartes, %d sous-titres" % (p["duree"], len(p["coupes"]), len(p["cartes"]), len(p["sous_titres"])))
    elif a.cmd == "long-export-opus":
        out_script, out_handoff = long.export_opus(prj, log=log)
        log("AI Producer editing-script.json : %s" % out_script)
        log("AI Producer handoff.json        : %s" % out_handoff)


def do_plan(prj, only, log):
    from interview_core import plan, faces
    check_spec(prj)
    plans = plan.plan(prj, only, log)
    need = [p["id"] for p in plans if (not only or p["id"] in only) and any(not s.get("face") for s in p["shots"])]
    if need:
        faces.detect(prj, need, log)


def check_spec(prj):
    """validation minimale de spec.json, messages lisibles pour l'agent"""
    spec = prj.spec()
    errs = []
    for k in ("speakers", "shorts"):
        if k not in spec:
            errs.append("champ manquant : %s" % k)
    media = prj.media()
    for sh in spec.get("shorts", []):
        sid = sh.get("id")
        for k in ("id", "titre", "extraits", "hook"):
            if k not in sh:
                errs.append("short %s : champ manquant %s" % (sid, k))
        tot = 0
        for e in sh.get("extraits", []):
            if len(e) != 2 or e[1] <= e[0]:
                errs.append("short %s : extrait invalide %s" % (sid, e))
                continue
            if e[1] > media["total"] + 0.5:
                errs.append("short %s : extrait %s au-delà des rushs (%.1fs)" % (sid, e, media["total"]))
            tot += e[1] - e[0]
        if tot > util.charte()["duree_max_short"] + 1:
            errs.append("short %s : %.1fs d'extraits, max %ds" % (sid, tot, util.charte()["duree_max_short"]))
        for c in sh.get("cartes", []):
            if c.get("fin", 0) <= c.get("debut", 0):
                errs.append("short %s : carte avec fin <= debut" % sid)
    ids = [s.get("id") for s in spec.get("shorts", [])]
    if len(ids) != len(set(ids)):
        errs.append("ids de shorts en double")
    if errs:
        raise SystemExit("spec.json invalide :\n  " + "\n  ".join(errs))


if __name__ == "__main__":
    main()
