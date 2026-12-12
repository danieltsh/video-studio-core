# -*- coding: utf-8 -*-
"""B-roll optionnel : télécharge des photos libres de droits Pexels dans assets/broll/<theme>/.

  set PEXELS_API_KEY=...   (clé personnelle gratuite, https://www.pexels.com/api/ ; jamais dans le code)
  python broll_pexels.py bureau "laptop desk" --n 3
  python broll_pexels.py logistique "warehouse" --orientation landscape

Les cartes `photo` de spec.json référencent ensuite "bureau" (premier fichier du
thème), "bureau/pexels-12345.jpg" ou un nom de fichier sans extension.
Un fichier SOURCES.txt par thème garde l'auteur et l'URL de chaque photo.
Sans clé : déposer ses propres images dans assets/broll/<theme>/.
"""
import argparse, io, json, os, sys, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("theme", help="sous-dossier de assets/broll/")
    ap.add_argument("requete", help="mots-clés de recherche (anglais conseillé)")
    ap.add_argument("--n", type=int, default=3)
    ap.add_argument("--orientation", default="landscape", choices=["landscape", "portrait", "square"])
    a = ap.parse_args()
    key = os.environ.get("PEXELS_API_KEY")
    if not key:
        sys.exit("PEXELS_API_KEY absente : définir la variable d'environnement, ou déposer les images à la main.")
    url = "https://api.pexels.com/v1/search?" + urllib.parse.urlencode(
        dict(query=a.requete, per_page=a.n, orientation=a.orientation))
    req = urllib.request.Request(url, headers={"Authorization": key, "User-Agent": "interview-smart-cards/1.0"})
    data = json.loads(urllib.request.urlopen(req, timeout=30).read().decode("utf-8"))
    d = os.path.join(ROOT, "assets", "broll", a.theme)
    os.makedirs(d, exist_ok=True)
    log = io.open(os.path.join(d, "SOURCES.txt"), "a", encoding="utf-8")
    for ph in data.get("photos", []):
        dst = os.path.join(d, "pexels-%d.jpg" % ph["id"])
        if os.path.exists(dst):
            continue
        src = ph["src"].get("large2x") or ph["src"]["original"]
        req = urllib.request.Request(src, headers={"User-Agent": "interview-smart-cards/1.0"})
        with open(dst, "wb") as f:
            f.write(urllib.request.urlopen(req, timeout=60).read())
        log.write("%s  %s  %s\n" % (os.path.basename(dst), ph.get("photographer", ""), ph.get("url", "")))
        print("ok", dst)
    if not data.get("photos"):
        print("aucun résultat pour", a.requete)


if __name__ == "__main__":
    main()
