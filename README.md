# Video Studio Core — Moteurs de montage vidéo open source + Studio Visuel local

**Un studio de montage vidéo visuel 100 % local + 3 moteurs d'automatisation FFmpeg HDR 10-bit** pour monter tes Shorts 9:16 (TikTok, Instagram Reels, YouTube Shorts), tes interviews 2 personnes et tes podcasts 16:9 sans abonnement SaaS.

Partagé gratuitement par **Dany Laviedhom** ([YouTube @Laviedhom](https://www.youtube.com/@Laviedhom) | [Instagram @dany_laviedhom](https://www.instagram.com/dany_laviedhom) | [TikTok @dany_laviedhom](https://www.tiktok.com/@dany_laviedhom)).

---

## Démarrage rapide (2 parcours au choix)

### Parcours A — Sans rien installer sur ton PC (Google Colab gratuit)
Idéal si tu débutes ou si tu ne veux pas installer FFmpeg et Node.js sur ton ordinateur :

1. Ouvre le notebook [notebooks/Video_Studio_Public_Colab.ipynb](notebooks/Video_Studio_Public_Colab.ipynb) sur Google Colab :
   `https://colab.research.google.com/github/danieltsh/video-studio-core/blob/main/notebooks/Video_Studio_Public_Colab.ipynb`
2. Connecte ton **propre Google Drive** lorsque Colab le demande.
3. *(Optionnel)* Crée ta **propre clé API gratuite** sur [Google AI Studio](https://aistudio.google.com/apikey) pour activer la détection intelligente des reprises/bafouillages (sinon le moteur utilise automatiquement la détection locale gratuite).
4. Indique le chemin de ta vidéo dans ton Drive et lance les cellules : ton Short nettoyé et monté est enregistré directement dans ton Drive.

---

### Parcours B — Installation locale (Windows, macOS, Linux)

#### 1. Prérequis gratuits
- **Node.js v20+** : [nodejs.org](https://nodejs.org/)
- **FFmpeg (avec `libass` et `ffprobe`)** :
  - Windows : `winget install Gyan.FFmpeg`
  - macOS : `brew install ffmpeg`
  - Linux : `sudo apt update && sudo apt install -y ffmpeg`
- *(Optionnel — uniquement pour le moteur Python `interview-smart-cards` et la détection visages YuNet)* **Python 3.10+**

#### 2. Installation en 3 commandes
```bash
git clone https://github.com/danieltsh/video-studio-core.git
cd video-studio-core
cd studio && npm install && cd ..
```

#### 3. Configuration de ta marque et de ta clé API (optionnelle)
1. Copie `.env.example` en `.env` :
   - Colle **ta propre clé API Google AI Studio** dans `GEMINI_API_KEY=` (aucune clé n'est fournie avec ce dépôt ; si la variable reste vide, le nettoyage fonctionne quand même en mode local).
2. Copie `brands/examples/brand.example.json` et personnalise ta couleur principale, ta police et ton handle.

#### 4. Lancer le Studio Visuel local
```bash
cd studio
node server.mjs
```
Ouvre ensuite **`http://localhost:3456`** dans ton navigateur.

---

## Ce que contient Video Studio Core

### 1. Le socle commun (`core/`) — appliqué à tous les moteurs
- **Suppression des reprises et bafouillages** (`core/clean-cuts.mjs` / `core/clean_cuts.py`) : détecte les faux départs et phrases recommencées via l'API Gemini (avec ta propre clé) ou en fallback local, tout en préservant les répétitions volontaires.
- **Coupe stricte des silences** : coupe les blancs avant le premier mot, les pauses internes > `0,6 s`, et les queues mortes en fin de vidéo (`dernier_mot + 0,40 s` + fondu audio doux `0,08 s`, vérifié via FFmpeg `silencedetect`).
- **Colorimétrie 100 % naturelle** (`core/color-audio-standards.mjs`) : zéro LUT, zéro tone-mapping destructif, zéro filtre `eq=` par défaut. Passthrough HDR 10-bit (`bt2020nc` / `arib-std-b67`) ou SDR (`bt709`).
- **Audio voix pure** : normalisation `-14 LUFS`, zéro musique de fond imposée.
- **Protection anti-visage coupé** (`core/face_guard.py`) : cadrage 9:16 sécurisé par détection faciale YuNet (`assets/models/yunet.onnx`).

### 2. Les 3 moteurs de montage (`engines/`)

| Moteur | Usage | Format |
| :--- | :--- | :--- |
| `engines/solo-facecam-short/` | Rush face caméra solo : coupe silences, punch-ins 1,12×, titre d'accroche 0–3 s, sous-titres dynamiques | 9:16 |
| `engines/multicam-podcast-and-reels/` | Podcast long multi-caméra virtuelle, Cold Open, Covers YouTube Duo/Split, Reels dynamiques avec transitions et B-roll | 16:9 & 9:16 |
| `engines/interview-smart-cards/` | Interview 2 personnes avec suivi automatique des visages et lèvres (YuNet), cartes animées, hooks, B-roll Pexels et QC | 9:16 & 16:9 |

### 3. Le Studio Visuel Local (`studio/`)
- Interface web locale (`http://localhost:3456`) avec timeline multi-pistes, 4 ratios (`9:16`, `1:1`, `16:9`, `4:5`), 8 layouts FFmpeg, sous-titres éditables, Brand Kits, B-roll, Covers et bouton **Nettoyer reprises + silences** directement dans la timeline.

---

## Exemple : monter un Talk-Show TV / Podcast 16:9 complet en 1 commande

Le moteur `engines/multicam-podcast-and-reels/scripts/render-talkshow-tv.mjs` produit un montage TV complet (Cold Open, carton titre flouté Gaussian blur, multi-caméra virtuelle 3 angles sur 4K, habillage TV minimaliste, Lower-Third couleur marque, Outro floutée, Cover 16:9 naturelle, sous-titres `.srt` recalés et **archivage automatique dans le Studio Visuel local `http://localhost:3456`**) :

```bash
# 1. Copier et adapter le plan exemple
cp engines/multicam-podcast-and-reels/presets/talkshow-tv-pro.example.json mon-episode.json

# 2. Lancer le rendu (colorimetrie 100 % naturelle HDR/SDR + voix pure -14 LUFS)
node engines/multicam-podcast-and-reels/scripts/render-talkshow-tv.mjs mon-episode.json
```

Le projet est automatiquement ajouté dans le Studio Visuel (`http://localhost:3456`) pour retoucher coupes, sous-titres ou cover à la main.

## Exemple : nettoyer une transcription en 1 commande

```bash
node core/clean-cuts.mjs --words ma_transcription.json --video mon_rush.mp4 --out clean-plan.json
```

Le fichier `clean-plan.json` liste chaque reprise supprimée (`retakesRemoved`) et les segments propres conservés (`keepSegments`).
