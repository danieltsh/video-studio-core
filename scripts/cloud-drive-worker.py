#!/usr/bin/env python3
"""
scripts/cloud-drive-worker.py
Worker autonome PC eteint (GitHub Actions / Linux Cloud) :
- Connecte Google Drive via rclone (OAuth2 personnel -> quota Drive 2 To)
- Modes supportes :
  - podcast-youtube-odoo : Pack complet Odoo/YouTube 16:9 (Cold Open, Lower-Third,
    coupe reprises/silences, MP4 naturel HDR/SDR -14 LUFS, cover 16:9,
    description_youtube.txt avec chapitres + liens invite/projet, subtitles.srt)
  - youtube-long-4k : Vlog / facecam YouTube 16:9 nettoye
  - solo-facecam-short / multicam-podcast-and-reels / interview-smart-cards : Shorts 9:16
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
import urllib.parse
import urllib.request
import wave
from pathlib import Path
from typing import Any

import numpy as np
import whisper
from PIL import Image, ImageDraw, ImageFont

REPO_ROOT = Path(__file__).resolve().parent.parent
WORK_DIR = Path("/tmp/cloud_video_work")
VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".m4v"}
FONT_BOLD = REPO_ROOT / "assets" / "fonts" / "Poppins-Bold.ttf"
FONT_EXTRABOLD = REPO_ROOT / "assets" / "fonts" / "Poppins-ExtraBold.ttf"
BRAND_BLUE = (0, 78, 126)  # #004E7E


def norm(s: str) -> str:
    return unicodedata.normalize("NFC", str(s or "")).strip().lower()


def slugify(s: str) -> str:
    nfd = unicodedata.normalize("NFD", str(s or ""))
    no_acc = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    return re.sub(r"[^a-zA-Z0-9]+", "_", no_acc).strip("_")


def run_cmd(cmd: list[str], capture: bool = False) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        check=True,
        capture_output=capture,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def fmt_srt_time(sec: float) -> str:
    t = max(0.0, float(sec))
    h = int(t // 3600)
    m = int((t % 3600) // 60)
    s = int(t % 60)
    ms = int(round((t - int(t)) * 1000))
    if ms >= 1000:
        s += 1
        ms -= 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def fmt_chapter_time(sec: float) -> str:
    t = max(0, int(round(sec)))
    h = t // 3600
    m = (t % 3600) // 60
    s = t % 60
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def rclone_target(folder_id: str, folder_path: str, subpath: str = "") -> tuple[list[str], str]:
    sub = subpath.strip("/")
    if folder_id:
        return ["--drive-root-folder-id", folder_id], f"gdrive:{sub}"
    base = folder_path.strip("/")
    full = f"{base}/{sub}" if (base and sub) else (base or sub)
    return [], f"gdrive:{full}"


def list_drive_videos(remote_dir: str, folder_id: str = "") -> list[dict]:
    flags, target = rclone_target(folder_id, remote_dir)
    res = run_cmd(["rclone", "lsjson", "--files-only", *flags, target], capture=True)
    items = json.loads(res.stdout or "[]")
    vids = [it for it in items if Path(it["Name"]).suffix.lower() in VIDEO_EXTS]
    vids.sort(key=lambda x: x.get("ModTime", ""), reverse=True)
    return vids


def list_done_folders(remote_out_dir: str, folder_id: str = "") -> set[str]:
    try:
        flags, target = rclone_target(folder_id, remote_out_dir)
        res = run_cmd(["rclone", "lsjson", "--dirs-only", *flags, target], capture=True)
        items = json.loads(res.stdout or "[]")
        return {norm(it["Name"]) for it in items}
    except subprocess.CalledProcessError:
        return set()


def probe_video(video_path: Path) -> dict:
    res = run_cmd(
        [
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height,color_space,color_transfer,color_primaries,pix_fmt",
            "-show_entries", "stream_side_data=rotation",
            "-of", "json", str(video_path),
        ],
        capture=True,
    )
    stream = json.loads(res.stdout)["streams"][0]
    w, h = int(stream["width"]), int(stream["height"])
    rot = 0
    for sd in stream.get("side_data_list", []):
        if "rotation" in sd:
            rot = abs(int(float(sd["rotation"])))
    if rot in (90, 270):
        w, h = h, w
    is_hlg_hdr = (
        stream.get("color_transfer") == "arib-std-b67"
        or stream.get("color_primaries") == "bt2020"
        or "10le" in str(stream.get("pix_fmt", ""))
    )
    return {"width": w, "height": h, "is_hlg_hdr": is_hlg_hdr, "pix_fmt": stream.get("pix_fmt", "")}


def call_gemini_editorial_odoo(
    words: list[dict],
    keep_segments: list[dict],
    guest_name: str,
    guest_project: str,
) -> dict[str, Any]:
    """Demande a gemini-4-hydrogen le cold open, les chapitres, le titre cover et la description Odoo."""
    transcript_lines = []
    cur_chunk = []
    chunk_start = words[0]["start"] if words else 0.0
    for w in words:
        if cur_chunk and (w["start"] - chunk_start >= 15.0):
            transcript_lines.append(f"[{chunk_start:.1f}s] " + " ".join(cur_chunk))
            cur_chunk = []
            chunk_start = w["start"]
        cur_chunk.append(w["word"])
    if cur_chunk:
        transcript_lines.append(f"[{chunk_start:.1f}s] " + " ".join(cur_chunk))

    fallback_cold_start = float(keep_segments[0]["start"]) if keep_segments else 0.0
    fallback_cold_end = min(
        float(keep_segments[0]["end"]) if keep_segments else 10.0,
        fallback_cold_start + 10.0,
    )
    default_ed = {
        "cold_open_start": fallback_cold_start,
        "cold_open_end": fallback_cold_end,
        "youtube_title": f"French Talk Laviedhom x Odoo : {guest_name or 'Invite'} — « {guest_project or 'Parcours & Entrepreneuriat'} »",
        "cover_title": (guest_project or guest_name or "FRENCH TALK").upper()[:28],
        "description_p1": f"Interview au coeur d'Odoo Experience Bruxelles avec {guest_name or 'notre invite'}"
        + (f" ({guest_project})." if guest_project else "."),
        "description_p2": "Un echange authentique sur son parcours, ses projets, sa vision et son passage a l'action.",
        "chapters": [
            {"raw_start": fallback_cold_start, "title": f"Rencontre avec {guest_name or 'l invite'} a Odoo Experience"}
        ],
    }

    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    model = os.environ.get("GEMINI_MODEL", "gemini-4-hydrogen").strip()
    if not api_key or not words:
        return default_ed

    prompt = (
        "Tu es le producteur editorial de la chaine YouTube Laviedhom (style French Talk Laviedhom x Odoo).\n"
        f"Invite : {guest_name or 'Non precise'} | Projet : {guest_project or 'Non precise'}\n"
        "A partir de la transcription horodatee ci-dessous, retourne UNIQUEMENT un JSON valide avec ces cles :\n"
        "- cold_open_start (float, seconde dans la video brute du meilleur extrait choc de 8 a 13 secondes)\n"
        "- cold_open_end (float, fin de cet extrait choc, 8 a 13 secondes apres cold_open_start)\n"
        "- youtube_title (string, format exact : French Talk Laviedhom x Odoo : <Invite> — « <Accroche courte> »)\n"
        "- cover_title (string, 2 a 4 mots CHOC en MAJUSCULES pour la miniature YouTube, max 26 caracteres)\n"
        "- description_p1 (string, 1 paragraphe court presentant l'invite et son projet a Odoo Experience Bruxelles)\n"
        "- description_p2 (string, 1 paragraphe court resumant les 2-3 idees fortes abordees)\n"
        "- chapters (liste de 3 a 6 objets {\"raw_start\": float, \"title\": string} couvrant chronologiquement l'interview)\n\n"
        "Transcription horodatee :\n"
        + "\n".join(transcript_lines[:180])
    )
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{urllib.parse.quote(model)}:generateContent?key={urllib.parse.quote(api_key)}"
    )
    payload = json.dumps(
        {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.3, "responseMimeType": "application/json"},
        }
    ).encode("utf-8")
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        parsed = json.loads(data["candidates"][0]["content"]["parts"][0]["text"])
        cs = float(parsed.get("cold_open_start", fallback_cold_start))
        ce = float(parsed.get("cold_open_end", fallback_cold_end))
        if ce - cs < 5.0 or ce - cs > 16.0:
            cs, ce = fallback_cold_start, fallback_cold_end
        return {
            "cold_open_start": cs,
            "cold_open_end": ce,
            "youtube_title": parsed.get("youtube_title") or default_ed["youtube_title"],
            "cover_title": str(parsed.get("cover_title") or default_ed["cover_title"]).upper()[:32],
            "description_p1": parsed.get("description_p1") or default_ed["description_p1"],
            "description_p2": parsed.get("description_p2") or default_ed["description_p2"],
            "chapters": parsed.get("chapters") or default_ed["chapters"],
        }
    except Exception as exc:
        print(f"Info Gemini editorial fallback : {exc}", flush=True)
        return default_ed


def load_font(path: Path, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    try:
        if path.exists():
            return ImageFont.truetype(str(path), size)
    except Exception:
        pass
    return ImageFont.load_default()


def generate_lower_third_png(out_png: Path, guest_name: str, guest_project: str, guest_handle: str, width: int, height: int) -> None:
    """Genere un bandeau Lower-Third transparent PNG propre (bleu officiel Laviedhom #004E7E)."""
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    scale = width / 1920.0
    pad_x = int(72 * scale)
    box_h = int(118 * scale)
    box_y = height - int(175 * scale)
    title = (guest_name or "INVITE").upper()
    sub_parts = [p for p in [guest_project, guest_handle] if p]
    subtitle = "  •  ".join(sub_parts) if sub_parts else "French Talk Laviedhom x Odoo"

    f_title = load_font(FONT_EXTRABOLD, max(20, int(42 * scale)))
    f_sub = load_font(FONT_BOLD, max(14, int(24 * scale)))
    tw = max(draw.textlength(title, font=f_title), draw.textlength(subtitle, font=f_sub))
    box_w = int(tw + 76 * scale)
    bar_w = int(12 * scale)

    # Fond sombre translucide + barre verticale bleue Laviedhom
    draw.rounded_rectangle(
        [pad_x, box_y, pad_x + box_w, box_y + box_h],
        radius=int(14 * scale),
        fill=(12, 18, 28, 215),
    )
    draw.rounded_rectangle(
        [pad_x, box_y, pad_x + bar_w, box_y + box_h],
        radius=int(6 * scale),
        fill=(*BRAND_BLUE, 255),
    )
    draw.text((pad_x + int(32 * scale), box_y + int(16 * scale)), title, font=f_title, fill=(255, 255, 255, 255))
    draw.text((pad_x + int(32 * scale), box_y + int(70 * scale)), subtitle, font=f_sub, fill=(185, 222, 248, 255))
    img.save(out_png)


def generate_cover_jpg(
    local_vid: Path,
    dur_sec: float,
    out_jpg: Path,
    cover_title: str,
    guest_name: str,
    guest_project: str,
) -> None:
    """Extrait une frame naturelle 16:9 (zero filtre couleur) et compose la miniature YouTube 1280x720."""
    frame_png = WORK_DIR / "cover_frame.png"
    sample_t = max(2.0, min(dur_sec * 0.22, dur_sec - 2.0))
    run_cmd([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-ss", f"{sample_t:.2f}", "-i", str(local_vid),
        "-frames:v", "1", "-vf", "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720",
        str(frame_png),
    ])
    base = Image.open(frame_png).convert("RGBA")
    overlay = Image.new("RGBA", (1280, 720), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    # Degrade sombre subtil en bas uniquement (visages 100 % naturels au-dessus)
    for y in range(410, 720):
        alpha = int(215 * ((y - 410) / 310.0) ** 1.4)
        draw.line([(0, y), (1280, y)], fill=(8, 14, 24, alpha))

    f_badge = load_font(FONT_BOLD, 24)
    f_main = load_font(FONT_EXTRABOLD, 72)
    f_sub = load_font(FONT_BOLD, 32)

    badge_txt = "FRENCH TALK  •  LAVIEDHOM x ODOO"
    bw = int(draw.textlength(badge_txt, font=f_badge)) + 40
    draw.rounded_rectangle([56, 48, 56 + bw, 98], radius=10, fill=(*BRAND_BLUE, 235))
    draw.text((76, 58), badge_txt, font=f_badge, fill=(255, 255, 255, 255))

    # Titre principal + ombre portee
    title_txt = (cover_title or "FRENCH TALK ODOO").upper()
    draw.text((60, 524), title_txt, font=f_main, fill=(0, 0, 0, 200))
    draw.text((56, 520), title_txt, font=f_main, fill=(255, 255, 255, 255))

    sub_txt = f"{guest_name}" + (f"  —  {guest_project}" if guest_project else "")
    if sub_txt.strip():
        draw.text((58, 616), sub_txt, font=f_sub, fill=(168, 218, 252, 255))

    final_img = Image.alpha_composite(base, overlay).convert("RGB")
    final_img.save(out_jpg, quality=92)


def build_remapped_srt(
    words: list[dict],
    timeline_segments: list[dict],
    out_srt: Path,
) -> None:
    """Genere subtitles.srt parfaitement recale sur la timeline finale (Cold Open + coupes)."""
    mapped_words = []
    out_cursor = 0.0
    for seg in timeline_segments:
        st, en = float(seg["start"]), float(seg["end"])
        seg_dur = max(0.0, en - st)
        for w in words:
            mid = (float(w["start"]) + float(w["end"])) / 2.0
            if st <= mid <= en:
                new_s = out_cursor + max(0.0, float(w["start"]) - st)
                new_e = out_cursor + min(seg_dur, float(w["end"]) - st)
                if new_e > new_s:
                    mapped_words.append({"word": w["word"], "start": new_s, "end": new_e})
        out_cursor += seg_dur

    blocks = []
    cur: list[dict] = []
    for w in mapped_words:
        if cur:
            gap = w["start"] - cur[-1]["end"]
            dur = w["end"] - cur[0]["start"]
            chars = sum(len(x["word"]) + 1 for x in cur)
            if gap > 0.75 or dur > 3.6 or chars + len(w["word"]) > 44 or len(cur) >= 8:
                blocks.append((cur[0]["start"], cur[-1]["end"], " ".join(x["word"] for x in cur)))
                cur = []
        cur.append(w)
    if cur:
        blocks.append((cur[0]["start"], cur[-1]["end"], " ".join(x["word"] for x in cur)))

    srt_lines = []
    for i, (s, e, txt) in enumerate(blocks, start=1):
        srt_lines.append(f"{i}\n{fmt_srt_time(s)} --> {fmt_srt_time(e)}\n{txt}\n")
    out_srt.write_text("\n".join(srt_lines), encoding="utf-8")


def map_raw_time_to_final(raw_t: float, keep_segments: list[dict], offset_sec: float) -> float:
    cursor = offset_sec
    for seg in keep_segments:
        st, en = float(seg["start"]), float(seg["end"])
        if raw_t <= st:
            return cursor
        if st <= raw_t <= en:
            return cursor + (raw_t - st)
        cursor += max(0.0, en - st)
    return cursor


def write_odoo_description(
    out_txt: Path,
    editorial: dict,
    keep_segments: list[dict],
    cold_dur: float,
    guest_name: str,
    guest_project: str,
    guest_instagram: str,
    project_instagram: str,
) -> None:
    lines = [
        "TITRE YOUTUBE :",
        editorial["youtube_title"],
        "",
        "DESCRIPTION :",
        editorial["description_p1"],
        "",
        editorial["description_p2"],
        "",
        "Ici c'est du brut : pas de script, juste une vraie conversation.",
        "",
        "CHAPITRES :",
        "0:00 Extrait",
    ]
    seen_ts = {0}
    for ch in editorial.get("chapters", []):
        mapped = map_raw_time_to_final(float(ch.get("raw_start", 0.0)), keep_segments, cold_dur)
        sec_int = int(round(mapped))
        if sec_int in seen_ts:
            continue
        seen_ts.add(sec_int)
        lines.append(f"{fmt_chapter_time(mapped)} {ch.get('title', '').strip()}")

    if guest_instagram or project_instagram:
        lines.extend(["", "SUIVRE L'INVITÉ & SON PROJET :"])
        if guest_instagram:
            lines.append(f"{guest_name or 'Invité'} : {guest_instagram}")
        if project_instagram:
            lines.append(f"{guest_project or 'Projet'} : {project_instagram}")

    lines.extend([
        "",
        "REJOINS LA COMMUNAUTÉ LAVIEDHOM :",
        "YouTube : https://www.youtube.com/@Laviedhom",
        "Instagram : https://www.instagram.com/dany_laviedhom",
        "TikTok : https://www.tiktok.com/@dany_laviedhom",
        "",
        "#Laviedhom #FrenchTalk #OdooExperience #Entrepreneuriat #PassageALAction #Mindset #Bruxelles",
    ])
    out_txt.write_text("\n".join(lines) + "\n", encoding="utf-8")


def render_clean_video(
    local_vid: Path,
    timeline_segments: list[dict],
    engine: str,
    quality: str,
    out_mp4: Path,
    lower_third_png: Path | None = None,
    lower_third_seg_index: int = -1,
) -> dict:
    info = probe_video(local_vid)
    src_w, src_h = info["width"], info["height"]
    is_hlg_hdr = info["is_hlg_hdr"]
    is_vertical_engine = engine in ("solo-facecam-short", "multicam-podcast-and-reels", "interview-smart-cards")

    if is_vertical_engine:
        target_w, target_h = 1080, 1920
    elif quality == "1080p" and src_w > 1920:
        target_w, target_h = 1920, 1080
    else:
        target_w, target_h = (src_w - src_w % 2), (src_h - src_h % 2)

    if is_hlg_hdr:
        v_encode = [
            "-c:v", "libx264", "-profile:v", "high10", "-pix_fmt", "yuv420p10le",
            "-colorspace", "bt2020nc", "-color_trc", "arib-std-b67", "-color_primaries", "bt2020",
            "-crf", "19", "-preset", "veryfast",
        ]
    else:
        v_encode = [
            "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-colorspace", "bt709", "-color_trc", "bt709", "-color_primaries", "bt709",
            "-crf", "19", "-preset", "veryfast",
        ]

    segs_dir = WORK_DIR / "segs"
    segs_dir.mkdir(parents=True, exist_ok=True)
    concat_lines = []

    for idx, seg in enumerate(timeline_segments):
        st = float(seg["start"])
        en = float(seg["end"])
        dur = max(0.15, en - st)
        is_last = idx == len(timeline_segments) - 1
        is_cold = bool(seg.get("is_cold_open"))

        if is_vertical_engine:
            base_vf = f"scale={target_w}:{target_h}:force_original_aspect_ratio=increase,crop={target_w}:{target_h},setsar=1"
        else:
            use_zoom = (not is_cold) and (idx % 2 == 1) and (dur >= 1.8) and (target_w >= target_h)
            if use_zoom:
                base_vf = f"crop=iw/1.05:ih/1.05:(iw-iw/1.05)/2:(ih-ih/1.05)/2,scale={target_w}:{target_h}:flags=lanczos,setsar=1"
            else:
                base_vf = f"scale={target_w}:{target_h}:flags=lanczos,setsar=1"

        hp = "highpass=f=85" if engine == "youtube-long-4k" else "highpass=f=75"
        fade_out_d = 0.25 if is_cold else (0.08 if is_last else 0.02)
        seg_out = segs_dir / f"seg_{idx:04d}.mp4"
        pre_seek = max(0.0, st - 2.0)
        post_seek = st - pre_seek
        fade_out_st = max(post_seek, post_seek + dur - fade_out_d)
        af = (
            f"{hp},acompressor=threshold=-20dB:ratio=3:attack=5:release=60,alimiter=limit=0.95,"
            f"afade=t=in:st={post_seek:.3f}:d=0.015,afade=t=out:st={fade_out_st:.3f}:d={fade_out_d:.3f}"
        )

        if lower_third_png and idx == lower_third_seg_index and dur >= 3.5:
            lt_end = min(dur - 0.5, 8.5)
            lt_start = min(2.0, lt_end - 1.5)
            fc = (
                f"[0:v]{base_vf}[bg];"
                f"[1:v]scale={target_w}:{target_h},format=rgba[lt];"
                f"[bg][lt]overlay=0:0:enable='between(t,{lt_start:.2f},{lt_end:.2f})'[vout]"
            )
            cmd = [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-ss", f"{pre_seek:.3f}", "-i", str(local_vid),
                "-loop", "1", "-i", str(lower_third_png),
                "-ss", f"{post_seek:.3f}", "-t", f"{dur:.3f}",
                "-filter_complex", fc, "-map", "[vout]", "-map", "0:a:0",
                "-af", af, *v_encode,
                "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                str(seg_out),
            ]
        else:
            cmd = [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-ss", f"{pre_seek:.3f}", "-i", str(local_vid),
                "-ss", f"{post_seek:.3f}", "-t", f"{dur:.3f}",
                "-vf", base_vf, "-af", af,
                *v_encode,
                "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                str(seg_out),
            ]
        run_cmd(cmd)
        concat_lines.append(f"file '{seg_out.as_posix()}'")
        if (idx + 1) % 5 == 0 or is_last:
            print(f"Rendu segments : {idx + 1}/{len(timeline_segments)}", flush=True)

    concat_txt = WORK_DIR / "concat.txt"
    concat_txt.write_text("\n".join(concat_lines), encoding="utf-8")
    merged = WORK_DIR / "merged.mp4"
    run_cmd([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "concat", "-safe", "0", "-i", str(concat_txt),
        "-c", "copy", str(merged),
    ])

    print("Normalisation audio finale -14 LUFS (video copy sans perte)...", flush=True)
    run_cmd([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(merged),
        "-c:v", "copy",
        "-af", "loudnorm=I=-14:TP=-1.5:LRA=11",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
        "-movflags", "+faststart",
        str(out_mp4),
    ])
    return {**info, "target_w": target_w, "target_h": target_h}


def main() -> int:
    engine = os.environ.get("TARGET_ENGINE", "solo-facecam-short").strip()
    quality = os.environ.get("OUTPUT_QUALITY", "1080p").strip()
    whisper_model_name = os.environ.get("WHISPER_MODEL", "small").strip()
    target_file = os.environ.get("TARGET_FILE", "").strip()
    input_dir = os.environ.get("GDRIVE_INPUT_DIR", "").strip()
    output_dir = os.environ.get("GDRIVE_OUTPUT_DIR", "").strip()
    input_id = os.environ.get("GDRIVE_INPUT_ID", "").strip()
    output_id = os.environ.get("GDRIVE_OUTPUT_ID", "").strip()

    guest_name = os.environ.get("GUEST_NAME", "").strip()
    guest_project = os.environ.get("GUEST_PROJECT", "").strip()
    guest_instagram = os.environ.get("GUEST_INSTAGRAM", "").strip()
    project_instagram = os.environ.get("PROJECT_INSTAGRAM", "").strip()
    episode_code = os.environ.get("EPISODE_CODE", "").strip()

    if (not input_dir and not input_id) or (not output_dir and not output_id):
        print("Variables GDRIVE_INPUT / GDRIVE_OUTPUT non definies : arret propre.")
        return 0

    print(f"Scan Drive source : id={input_id or '-'} path={input_dir or '-'}", flush=True)
    videos = list_drive_videos(input_dir, folder_id=input_id)
    if not videos:
        print("Aucune video trouvee dans le dossier source.")
        return 0

    done = list_done_folders(output_dir, folder_id=output_id)
    chosen = None
    if target_file:
        for v in videos:
            if norm(v["Name"]) == norm(target_file):
                chosen = v
                break
        if not chosen:
            print(f"Fichier cible introuvable dans {input_dir} : {target_file}")
            return 1
    else:
        for v in videos:
            if norm(Path(v["Name"]).stem) not in done:
                chosen = v
                break
        if not chosen:
            print(f"Toutes les {len(videos)} videos de {input_dir} sont deja montees dans {output_dir}.")
            return 0

    if WORK_DIR.exists():
        shutil.rmtree(WORK_DIR)
    WORK_DIR.mkdir(parents=True, exist_ok=True)

    vid_name = chosen["Name"]
    stem = Path(vid_name).stem
    local_vid = WORK_DIR / vid_name
    print(f"Telechargement Drive -> {vid_name} ({int(chosen.get('Size', 0)) / (1024**2):.1f} Mo)...", flush=True)
    in_flags, in_target = rclone_target(input_id, input_dir, vid_name)
    run_cmd(["rclone", "copyto", *in_flags, in_target, str(local_vid)])

    local_wav = WORK_DIR / "audio_16k.wav"
    run_cmd([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(local_vid), "-vn", "-ac", "1", "-ar", "16000", str(local_wav),
    ])

    print(f"Transcription OpenAI Whisper ({whisper_model_name})...", flush=True)
    model = whisper.load_model(whisper_model_name, device="cpu")
    with wave.open(str(local_wav), "rb") as wf:
        audio_np = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    dur_sec = len(audio_np) / 16000.0
    res = model.transcribe(audio_np, language="fr", word_timestamps=True, fp16=False)
    words = [
        {"word": w["word"].strip(), "start": round(float(w["start"]), 3), "end": round(float(w["end"]), 3)}
        for s in res.get("segments", []) for w in s.get("words", []) if str(w.get("word", "")).strip()
    ]

    out_bundle = WORK_DIR / "bundle"
    out_bundle.mkdir(parents=True, exist_ok=True)
    words_file = WORK_DIR / "words.json"
    words_file.write_text(json.dumps(words, indent=2, ensure_ascii=False), encoding="utf-8")

    plan_file = WORK_DIR / "clean-plan.json"
    run_cmd([
        sys.executable, str(REPO_ROOT / "core" / "clean_cuts.py"),
        "--words", str(words_file),
        "--video", str(local_wav),
        "--duration", str(dur_sec),
        "--out", str(plan_file),
    ])
    plan = json.loads(plan_file.read_text(encoding="utf-8"))
    keep_segments = plan.get("keepSegments", [])
    if not keep_segments:
        raise RuntimeError("Aucun segment garde dans clean-plan.json")

    if engine == "podcast-youtube-odoo":
        editorial = call_gemini_editorial_odoo(words, keep_segments, guest_name, guest_project)
        cold_seg = {
            "start": round(float(editorial["cold_open_start"]), 3),
            "end": round(float(editorial["cold_open_end"]), 3),
            "is_cold_open": True,
        }
        cold_dur = max(0.0, cold_seg["end"] - cold_seg["start"])
        timeline_segments = [cold_seg] + keep_segments

        label_parts = [p for p in [episode_code or "Odoo", guest_name, guest_project] if p]
        ep_slug = slugify("_".join(label_parts)) if label_parts else slugify(stem)
        folder_name = ep_slug
        out_mp4 = out_bundle / f"{ep_slug}.mp4"
        cover_jpg = out_bundle / f"cover_{ep_slug.lower()}.jpg"
        desc_txt = out_bundle / "description_youtube.txt"
        srt_file = out_bundle / "subtitles.srt"

        # Generation Lower-Third + Cover + SRT + Description YouTube
        info = probe_video(local_vid)
        tw = 1920 if (quality == "1080p" and info["width"] > 1920) else info["width"]
        th = 1080 if (quality == "1080p" and info["width"] > 1920) else info["height"]
        handle = ""
        if guest_instagram:
            handle = "@" + guest_instagram.rstrip("/").split("/")[-1].lstrip("@")
        lt_png = WORK_DIR / "lower_third.png"
        generate_lower_third_png(lt_png, guest_name or stem, guest_project, handle, tw, th)
        generate_cover_jpg(local_vid, dur_sec, cover_jpg, editorial["cover_title"], guest_name or stem, guest_project)
        build_remapped_srt(words, timeline_segments, srt_file)
        write_odoo_description(
            desc_txt, editorial, keep_segments, cold_dur,
            guest_name, guest_project, guest_instagram, project_instagram,
        )

        meta = render_clean_video(
            local_vid, timeline_segments, engine=engine, quality=quality,
            out_mp4=out_mp4, lower_third_png=lt_png, lower_third_seg_index=1,
        )
    else:
        folder_name = stem
        suffix = "youtube" if engine == "youtube-long-4k" else "short"
        out_mp4 = out_bundle / f"{stem}_{suffix}.mp4"
        shutil.copy2(plan_file, out_bundle / "clean-plan.json")
        shutil.copy2(words_file, out_bundle / "words.json")
        meta = render_clean_video(local_vid, keep_segments, engine=engine, quality=quality, out_mp4=out_mp4)

    kept_dur = sum(s["end"] - s["start"] for s in keep_segments)
    retakes = plan.get("retakesRemoved", [])
    summary = [
        f"Video source : {vid_name} ({meta['width']}x{meta['height']}, HDR_HLG={meta['is_hlg_hdr']})",
        f"Export ({engine}) : {out_mp4.name} ({meta['target_w']}x{meta['target_h']})",
        f"Duree brute : {dur_sec:.1f}s -> Duree montee (hors cold open) : {kept_dur:.1f}s (gain : {dur_sec - kept_dur:.1f}s)",
        f"Gemini utilise : {plan.get('usedGemini')} | Reprises retirees : {len(retakes)}",
        "",
    ]
    for r in retakes:
        summary.append(f"- [{r.get('start')}s - {r.get('end')}s] Retire : {r.get('removed_text')} ({r.get('reason')})")
    (out_bundle / "resume_montage.txt").write_text("\n".join(summary), encoding="utf-8")

    out_flags, dest_remote = rclone_target(output_id, output_dir, folder_name)
    print(f"Upload vers {dest_remote} (root_id={output_id or 'default'})...", flush=True)
    run_cmd(["rclone", "copy", *out_flags, str(out_bundle), dest_remote])
    print(f"=== MONTAGE PC ETEINT TERMINE : {folder_name}/{out_mp4.name} ===", flush=True)
    shutil.rmtree(WORK_DIR, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
