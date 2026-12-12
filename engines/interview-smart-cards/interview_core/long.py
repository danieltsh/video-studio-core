# -*- coding: utf-8 -*-
"""Vidéo longue 16:9 & review : projet-long.json <-> AI Producer de Opus (https://producer.opus.pro).

  import_opus(editing-script.json)    -> projet-long.json (coupes, zooms, sous-titres, cartes, sfx)
  export_opus(prj)                    -> ai-producer/editing-script.json + handoff.json
  prepare_ai_producer_review(prj)     -> ai-producer/handoff.json (shorts + vidéo longue) + ouverture producer.opus.pro
La review et les retouches manuelles se font dans AI Producer de Opus (MCP ai-producer / opusclip).
"""
import os, re, webbrowser
from . import util

AI_PRODUCER_URL = "https://producer.opus.pro"
AI_PRODUCER_MCP_URL = "https://producer.opus.pro/api/mcp"
OPUSCLIP_MCP_URL = "https://mcp.opus.pro/mcp"

# Contenu des 13 cartes du projet AI Producer C1NF8DSFSBEX (v01-v13.html), traduit en données.
# Chaque carte garde ses temps d'animation GSAP (secondes relatives au début de la carte).
CARTES_OPUS = {
    "v01": dict(type="titre", surtitre="Partage d'expérience d'Adelin", titre="Trouver son\n*alternance*",
                taille=122, haut=210, anim=dict(sortie=4.52)),
    "v02": dict(type="liste", surtitre="La recherche", titre="Trouver qui *recrute*",
                lignes=["Chercher les anciens du master", "Repérer leurs entreprises", "En faire une base de données"],
                anim=dict(items=0.66, intervalle=0.42, sortie=4.5)),
    "v03": dict(type="compteur", surtitre="Candidatures spontanées", valeur=60, suffixe="+",
                label="CV envoyés par mail", anim=dict(compteur=0.34, duree_compteur=1.1, sortie=2.55)),
    "v04": dict(type="flux", surtitre="Le Speed Meeting", titre="Organisé par *l'école*",
                etapes=["Vos CV\nà l'école", "Envoyés aux\nentreprises", "Elles vous\nsélectionnent", "Entretien\nde 5 minutes"],
                anim=dict(items=0.6, intervalle=1.0, sortie=6.42)),
    "v05": dict(type="calcul", surtitre="Le jour J",
                cellules=[dict(valeur="5", label="entretiens", compteur=True), dict(op="×"),
                          dict(valeur="5", label="minutes"), dict(op="="),
                          dict(valeur="25", label="minutes en tout", accent=True)],
                anim=dict(items=0.3, intervalle=0.5, resultat=1.7, sortie=4.5)),
    "v06": dict(type="colonnes", surtitre="Ce qu'ils testent",
                colonnes=[dict(titre="Soft skills", items=["Communication", "Réaction au stress", "Relationnel"], actif=True),
                          dict(titre="Hard skills", items=["Pas encore attendues", "Ils sont là pour former"], actif=False)],
                anim=dict(items=0.78, intervalle=0.55, sortie=5.46)),
    "v07": dict(type="pastilles", surtitre="À Bruxelles", pastilles=["Néerlandais", "Anglais"],
                anim=dict(items=0.2, intervalle=0.22, sortie=2.16)),
    "v08": dict(type="numeros", surtitre="Sur le CV", titre="Ce qui compte *vraiment*",
                lignes=["Vos expériences", "Vos langues", "Vos certifications", "Un design simple"],
                anim=dict(items=0.6, intervalle=1.05, sortie=6.42)),
    "v09": dict(type="cv_scan", surtitre="Avant un humain", titre="Votre CV est lu\npar une *machine*",
                texte="Les mots-clés du poste comptent\nplus que la mise en page.",
                anim=dict(scan=0.6, duree_scan=2.4, intervalle=0.62, sortie=5.42)),
    "v10": dict(type="grille", surtitre="Les entreprises rencontrées",
                cases=[dict(nom="Arcwide", sous_titre="Conseil"),
                       dict(nom="Agitech", sous_titre="Implémentation\nOdoo · ERP"),
                       dict(nom="Start-up", sous_titre="Belge, produit\npour l'allaitement"),
                       dict(nom="Wabee", sous_titre="Business analysis", choisi=True, tag="Choisie")],
                anim=dict(items=0.32, intervalle=0.78, tag=3.3, sortie=5.42)),
    "v11": dict(type="missions", surtitre="Être consultant", titre="Une mission, puis *une autre*",
                missions=[dict(titre="Entreprise de logistique", barre="6 mois · moderniser les systèmes", largeur=0.42),
                          dict(titre="Agroalimentaire", barre="12 mois · implémentation d'un ERP", largeur=0.78)],
                anim=dict(items=0.6, intervalle=2.0, sortie=7.42)),
    "v12": dict(type="podium", surtitre="Ce qui fait la différence",
                piliers=[dict(texte="Compétences\ntechniques", hauteur=170), dict(texte="Compétences\nhumaines", hauteur=330, actif=True)],
                anim=dict(items=0.36, intervalle=0.54, sortie=5.42)),
    "v13": dict(type="fin", texte="ASBL BÉA · Business Analysis", sous_texte="Daniel & Adelin",
                logo="images/bea-blanc.png", anim=dict(sortie=99)),
}

# mots mis en corail dans les sous-titres du long (relevés dans c006, c032... ; liste éditable)
ACCENTS = ["entreprises", "alternants", "alternance", "machines", "mots", "Speed Meeting", "soft skills", "Wabee",
           "LinkedIn", "valeurs", "humain", "humaines", "consultant", "néerlandais", "anglais"]

REMPLACEMENTS = [(r"\bspeed[- ]meeting\b", "Speed Meeting"), (r"\bspeed[- ]dating\b", "Speed Meeting"),
                 (r"\bICHEC\s*(?:et|&|x)\s*ÉCAM\b", "ICHEC × ÉCAM")]


def _pipes(o):
    """retours à la ligne -> « | » (les champs texte d'une ligne de Studio ne gardent pas les retours)"""
    if isinstance(o, str):
        return o.replace("\n", "|")
    if isinstance(o, list):
        return [_pipes(x) for x in o]
    if isinstance(o, dict):
        return {k: _pipes(v) for k, v in o.items()}
    return o


def _cues(words, cards, max_words=4, max_chars=26, gap=0.4):
    """mots (timeline, s) -> cues de 1 à 4 mots, coupées aux fins de phrase et aux silences"""
    for i in range(len(words) - 1):                  # « speed meeting / dating » -> « Speed Meeting »
        a, b = words[i], words[i + 1]
        if a["t"].lower() == "speed" and re.match(r"(?i)(meeting|dating)", b["t"]):
            a["t"] = "Speed"
            b["t"] = re.sub(r"(?i)^(meeting|dating)", "Meeting", b["t"])
            b["_colle"] = True
    cues, cur = [], []
    for w in words:
        if cur and not w.get("_colle"):
            chars = sum(len(x["t"]) + 1 for x in cur) + len(w["t"])
            if (len(cur) >= max_words or chars > max_chars or cur[-1]["t"].endswith((".", "?", "!"))
                    or w["a"] - cur[-1]["b"] > gap):
                cues.append(cur); cur = []
        cur.append(w)
    if cur:
        cues.append(cur)
    out = []
    for i, c in enumerate(cues):
        a = round(c[0]["a"] - 0.04, 3)
        b = c[-1]["b"] + 0.02
        if i + 1 < len(cues):
            nxt = cues[i + 1][0]["a"] - 0.04
            if nxt - b < 0.25:
                b = nxt - 0.01
        txt = " ".join(x["t"] for x in c)
        for pat, rep in REMPLACEMENTS:
            txt = re.sub(pat, rep, txt, flags=re.I)
        for acc in ACCENTS:
            txt = re.sub(r"(?<![\w*])(%s[.,!?]?)(?![\w*])" % re.escape(acc), r"*\1*", txt, count=1)
        out.append(dict(debut=a, fin=round(b, 3), texte=txt))
    return out


def import_opus(script_path, out_path, sources, fix=None):
    """editing-script.json (AI Producer) -> projet-long.json"""
    d = util.load_json(script_path)
    tr = {t["type"]: t for t in d["tracks"]}
    av = tr["av"]["items"]
    coupes = [dict(id=c["id"], debut=c["srcStart"] / 1000.0, fin=c["srcEnd"] / 1000.0) for c in av]
    ve = tr["visualEffects"]["items"]
    cartes, zooms = [], []
    for v in ve:
        if v["kind"] == "zoom":
            se = v["speakerEffect"]
            ox, oy = [float(x.strip("%")) / 100 for x in se["origin"].split()]
            zooms.append(dict(id=v["id"], debut=v["timelineIn"] / 1000.0, fin=v["timelineOut"] / 1000.0,
                              echelle=se["scale"], origine=[ox, oy], entree=se["inMs"] / 1000.0, sortie=se["outMs"] / 1000.0))
        elif re.match(r"compositions/v\d+\.html", v["content"]):
            cid = v["id"]
            cartes.append(_pipes(dict(id=cid, debut=v["timelineIn"] / 1000.0, fin=v["timelineOut"] / 1000.0, **CARTES_OPUS[cid])))
    cartes.sort(key=lambda c: c["debut"])
    words = []
    for sec in tr["captions"]["items"]:
        for seg in sec["segments"]:
            for w in seg["words"]:
                t = (w.get("text") or "").strip()
                if t and t.lower().strip(",.!?") not in ("euh", "heu", "hum"):
                    words.append(dict(t=fix(t) if fix else t, a=w["timelineIn"] / 1000.0, b=w["timelineOut"] / 1000.0))
    words.sort(key=lambda w: w["a"])
    st = _cues(words, [(c["debut"], c["fin"]) for c in cartes])
    sfx = [dict(fichier="sfx/" + os.path.basename(s["sourceUri"]), debut=s["timelineIn"] / 1000.0,
                duree=(s["srcEnd"] - s["srcStart"]) / 1000.0, gain_db=s.get("gainDb", 0), nom=s.get("token", ""))
           for s in tr["sfx"]["items"]]
    total = av[-1]["timelineOut"] / 1000.0
    projet = {
        "_doc": "Source unique de la vidéo longue. Temps des coupes : horloge fusionnée des rushs (s). "
                "Temps des zooms, sous-titres, cartes, sfx : horloge de la vidéo (s). Texte *entre astérisques* = corail, | = retour à la ligne. "
                "Exportable et éditable dans AI Producer de Opus (python interview_engine.py long-export-opus).",
        "titre": "Trouver son alternance : partage d'expérience d'Adelin",
        "duree": total,
        "sources": sources,
        "coupes": coupes,
        "zooms": zooms,
        "sous_titres": st,
        "cartes": cartes,
        "sfx": sfx,
        "sous_titres_sur_cartes": True,   # comme la vidéo livrée par AI Producer ; false = masqués pendant les cartes
    }
    util.save_json(projet, out_path)
    return projet


def _ms(sec):
    return max(0, int(round(float(sec or 0) * 1000)))


def export_opus(prj, log=print):
    """projet-long.json -> ai-producer/editing-script.json + handoff.json pour AI Producer (Opus)."""
    pl_path = prj.p("projet-long.json")
    if not os.path.exists(pl_path):
        raise SystemExit("projet-long.json introuvable : %s" % pl_path)
    p = util.load_json(pl_path)
    out_dir = prj.p("ai-producer")
    os.makedirs(out_dir, exist_ok=True)

    av_items = []
    cursor_ms = 0
    for i, c in enumerate(p.get("coupes", [])):
        s_ms, e_ms = _ms(c["debut"]), _ms(c["fin"])
        dur_ms = max(0, e_ms - s_ms)
        av_items.append(dict(
            id=c.get("id") or ("s%02d" % i),
            srcStart=s_ms,
            srcEnd=e_ms,
            timelineIn=cursor_ms,
            timelineOut=cursor_ms + dur_ms,
        ))
        cursor_ms += dur_ms

    visual_items = []
    for i, z in enumerate(p.get("zooms", [])):
        ox, oy = z.get("origine", [0.5, 0.5])
        visual_items.append(dict(
            id=z.get("id") or ("z%03d" % (i + 1)),
            kind="zoom",
            timelineIn=_ms(z["debut"]),
            timelineOut=_ms(z["fin"]),
            speakerEffect=dict(
                scale=z.get("echelle", 1.15),
                origin="%d%% %d%%" % (round(ox * 100), round(oy * 100)),
                inMs=_ms(z.get("entree", 0.2)),
                outMs=_ms(z.get("sortie", 0.2)),
            ),
        ))
    for i, c in enumerate(p.get("cartes", [])):
        visual_items.append(dict(
            id=c.get("id") or ("v%02d" % (i + 1)),
            kind="fullscreen",
            timelineIn=_ms(c["debut"]),
            timelineOut=_ms(c["fin"]),
            hidesCaptions=not p.get("sous_titres_sur_cartes", True),
            meta={k: v for k, v in c.items() if k not in ("id", "debut", "fin")},
        ))

    caption_items = []
    for i, st in enumerate(p.get("sous_titres", [])):
        t_in, t_out = _ms(st["debut"]), _ms(st["fin"])
        words = [w for w in str(st.get("texte", "")).split() if w]
        step = (t_out - t_in) / len(words) if words else 0
        caption_items.append(dict(
            id="sec-%03d" % (i + 1),
            kind="paragraph",
            segments=[dict(
                id="seg-%03d" % (i + 1),
                cueType="subtitle",
                timelineIn=t_in,
                timelineOut=t_out,
                words=[dict(
                    id="w-%d-%d" % (i, wi),
                    text=w,
                    timelineIn=int(round(t_in + wi * step)),
                    timelineOut=int(round(t_in + (wi + 1) * step)),
                ) for wi, w in enumerate(words)],
            )],
        ))

    sfx_items = [dict(
        id="sfx-%02d" % (i + 1),
        sourceUri=s.get("fichier", ""),
        srcStart=0,
        srcEnd=_ms(s.get("duree", 1.0)),
        timelineIn=_ms(s.get("debut", 0)),
        timelineOut=_ms(s.get("debut", 0)) + _ms(s.get("duree", 1.0)),
        gainDb=s.get("gain_db", 0),
        token=s.get("nom", ""),
    ) for i, s in enumerate(p.get("sfx", []))]

    editing_script = {
        "schemaVersion": 1,
        "rev": 1,
        "generator": "interview-smart-cards -> AI Producer (Opus)",
        "aspectRatio": "16:9",
        "title": p.get("titre", ""),
        "brand": {
            "name": "ASBL béa",
            "accentColor": "#F27360",
            "navyGradient": ["#1B3A55", "#0F2436", "#0B1C2B"],
            "font": "Poppins ExtraBold",
            "forbidBlueSubtitles": True,
        },
        "source": {
            "sources": p.get("sources", []),
            "duration": cursor_ms or _ms(p.get("duree", 0)),
        },
        "tracks": [
            {"id": "t-captions", "type": "captions", "items": caption_items},
            {"id": "t-av", "type": "av", "items": av_items},
            {"id": "t-sfx", "type": "sfx", "items": sfx_items},
            {"id": "t-visual-effects", "type": "visualEffects", "items": visual_items},
        ],
    }

    out_script = os.path.join(out_dir, "editing-script.json")
    util.save_json(editing_script, out_script)

    handoff = {
        "platform": "AI Producer (Opus)",
        "webUrl": AI_PRODUCER_URL,
        "mcpPrimary": {"server": "ai-producer", "url": AI_PRODUCER_MCP_URL},
        "mcpFallback": {"server": "opusclip", "url": OPUSCLIP_MCP_URL},
        "projectDir": prj.root,
        "longVideo": {
            "title": p.get("titre", ""),
            "projetLongJson": pl_path,
            "editingScriptPath": out_script,
            "sources": p.get("sources", []),
        },
    }
    out_handoff = os.path.join(out_dir, "handoff.json")
    util.save_json(handoff, out_handoff)
    log("export AI Producer terminé : %d coupes, %d effets/cartes, %d sous-titres" % (len(av_items), len(visual_items), len(caption_items)))
    return out_script, out_handoff


def prepare_ai_producer_review(prj, only=None, open_browser=True, log=print):
    """Prépare le manifeste AI Producer pour tous les shorts rendus (et la vidéo longue si présente)."""
    out_dir = prj.p("ai-producer")
    os.makedirs(out_dir, exist_ok=True)
    shorts_list = []
    if os.path.exists(prj.spec_path):
        spec = prj.spec()
        for sh in spec.get("shorts", []):
            sid = sh.get("id")
            if only and sid not in only:
                continue
            mp4 = os.path.join(prj.build, "s%02d" % sid, "short_%02d.mp4" % sid)
            hook = os.path.join(prj.build, "s%02d" % sid, "hook.png")
            shorts_list.append(dict(
                id=sid,
                titre=sh.get("titre", ""),
                videoPath=mp4 if os.path.exists(mp4) else "",
                hookPath=hook if os.path.exists(hook) else "",
                aspectRatio="portrait",
            ))

    long_script = ""
    if os.path.exists(prj.p("projet-long.json")):
        long_script, _ = export_opus(prj, log=log)

    handoff = {
        "platform": "AI Producer (Opus)",
        "webUrl": AI_PRODUCER_URL,
        "mcpPrimary": {"server": "ai-producer", "url": AI_PRODUCER_MCP_URL},
        "mcpFallback": {"server": "opusclip", "url": OPUSCLIP_MCP_URL},
        "projectDir": prj.root,
        "shorts": shorts_list,
        "longEditingScriptPath": long_script,
    }
    out_handoff = os.path.join(out_dir, "handoff.json")
    util.save_json(handoff, out_handoff)
    log("AI Producer review : %d short(s) prêts%s -> %s" % (
        len(shorts_list),
        " + vidéo longue" if long_script else "",
        AI_PRODUCER_URL,
    ))
    if open_browser:
        try:
            webbrowser.open(AI_PRODUCER_URL)
        except Exception:
            pass
    return out_handoff
