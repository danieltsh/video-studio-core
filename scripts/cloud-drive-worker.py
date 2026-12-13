#!/usr/bin/env python3
"""
scripts/cloud-drive-worker.py
Worker autonome PC eteint (GitHub Actions / Linux Cloud) :
- Connecte Google Drive via rclone (OAuth2 personnel -> utilise ton quota Drive 2 To, zero erreur Service Account)
- Telecharge 1 video non encore montee (ou un fichier cible precis)
- Transcrit via openai-whisper (WAV 16 kHz NumPy, zero faster-whisper / PyAV)
- Nettoie reprises (gemini-4-hydrogen) + silences de fin via core/clean_cuts.py
- Rend la video FFmpeg (100 % colorimetrie naturelle HDR HLG / SDR, voix pure -14 LUFS, zero musique)
- Uploade le dossier complet dans Google Drive (normalisation Unicode NFC)
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import unicodedata
import wave
from pathlib import Path

import numpy as np
import whisper

REPO_ROOT = Path(__file__).resolve().parent.parent
WORK_DIR = Path("/tmp/cloud_video_work")
VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".m4v"}


def norm(s: str) -> str:
    return unicodedata.normalize("NFC", str(s or "")).strip().lower()


def run_cmd(cmd: list[str], capture: bool = False) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        check=True,
        capture_output=capture,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def list_drive_videos(remote_dir: str) -> list[dict]:
    res = run_cmd(["rclone", "lsjson", "--files-only", f"gdrive:{remote_dir}"], capture=True)
    items = json.loads(res.stdout or "[]")
    vids = [it for it in items if Path(it["Name"]).suffix.lower() in VIDEO_EXTS]
    vids.sort(key=lambda x: x.get("ModTime", ""), reverse=True)
    return vids


def list_done_folders(remote_out_dir: str) -> set[str]:
    try:
        res = run_cmd(["rclone", "lsjson", "--dirs-only", f"gdrive:{remote_out_dir}"], capture=True)
        items = json.loads(res.stdout or "[]")
        return {norm(it["Name"]) for it in items}
    except subprocess.CalledProcessError:
        return set()


def probe_video(video_path: Path) -> dict:
    res = run_cmd(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,color_space,color_transfer,color_primaries,pix_fmt",
            "-show_entries",
            "stream_side_data=rotation",
            "-of",
            "json",
            str(video_path),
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


def render_clean_video(
    local_vid: Path,
    plan: dict,
    engine: str,
    quality: str,
    out_mp4: Path,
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

    keep_segments = plan.get("keepSegments", [])
    if not keep_segments:
        raise RuntimeError("Aucun segment garde dans clean-plan.json")

    segs_dir = WORK_DIR / "segs"
    segs_dir.mkdir(parents=True, exist_ok=True)
    concat_lines = []

    for idx, seg in enumerate(keep_segments):
        st = float(seg["start"])
        en = float(seg["end"])
        dur = max(0.15, en - st)
        is_last = idx == len(keep_segments) - 1

        if is_vertical_engine:
            vf = f"scale={target_w}:{target_h}:force_original_aspect_ratio=increase,crop={target_w}:{target_h},setsar=1"
        else:
            use_zoom = (idx % 2 == 1) and (dur >= 1.8) and (target_w >= target_h)
            if use_zoom:
                vf = f"crop=iw/1.05:ih/1.05:(iw-iw/1.05)/2:(ih-ih/1.05)/2,scale={target_w}:{target_h}:flags=lanczos,setsar=1"
            else:
                vf = f"scale={target_w}:{target_h}:flags=lanczos,setsar=1"

        hp = "highpass=f=85" if engine == "youtube-long-4k" else "highpass=f=75"
        fade_out_d = 0.08 if is_last else 0.02
        fade_out_st = max(0.0, dur - fade_out_d)
        af = (
            f"{hp},acompressor=threshold=-20dB:ratio=3:attack=5:release=60,alimiter=limit=0.95,"
            f"afade=t=in:st=0:d=0.015,afade=t=out:st={fade_out_st:.3f}:d={fade_out_d:.3f}"
        )

        seg_out = segs_dir / f"seg_{idx:04d}.mp4"
        pre_seek = max(0.0, st - 2.0)
        post_seek = st - pre_seek
        run_cmd(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-ss", f"{pre_seek:.3f}", "-i", str(local_vid),
                "-ss", f"{post_seek:.3f}", "-t", f"{dur:.3f}",
                "-vf", vf, "-af", af,
                *v_encode,
                "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                str(seg_out),
            ]
        )
        concat_lines.append(f"file '{seg_out.as_posix()}'")
        if (idx + 1) % 5 == 0 or is_last:
            print(f"Rendu segments : {idx + 1}/{len(keep_segments)}", flush=True)

    concat_txt = WORK_DIR / "concat.txt"
    concat_txt.write_text("\n".join(concat_lines), encoding="utf-8")
    merged = WORK_DIR / "merged.mp4"
    run_cmd(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-f", "concat", "-safe", "0", "-i", str(concat_txt),
            "-c", "copy", str(merged),
        ]
    )

    print("Normalisation audio finale -14 LUFS (video copy sans perte)...", flush=True)
    run_cmd(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(merged),
            "-c:v", "copy",
            "-af", "loudnorm=I=-14:TP=-1.5:LRA=11",
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
            "-movflags", "+faststart",
            str(out_mp4),
        ]
    )
    return {**info, "target_w": target_w, "target_h": target_h}


def main() -> int:
    engine = os.environ.get("TARGET_ENGINE", "solo-facecam-short").strip()
    quality = os.environ.get("OUTPUT_QUALITY", "1080p").strip()
    whisper_model_name = os.environ.get("WHISPER_MODEL", "small").strip()
    target_file = os.environ.get("TARGET_FILE", "").strip()
    input_dir = os.environ.get("GDRIVE_INPUT_DIR", "").strip()
    output_dir = os.environ.get("GDRIVE_OUTPUT_DIR", "").strip()

    if not input_dir or not output_dir:
        print("Variables GDRIVE_INPUT_DIR / GDRIVE_OUTPUT_DIR non definies : arret propre.")
        return 0

    print(f"Scan Drive source : gdrive:{input_dir}", flush=True)
    videos = list_drive_videos(input_dir)
    if not videos:
        print("Aucune video trouvee dans le dossier source.")
        return 0

    done = list_done_folders(output_dir)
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
            stem = Path(v["Name"]).stem
            if norm(stem) not in done:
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
    run_cmd(["rclone", "copyto", f"gdrive:{input_dir}/{vid_name}", str(local_vid)])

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
    words_file = out_bundle / "words.json"
    words_file.write_text(json.dumps(words, indent=2, ensure_ascii=False), encoding="utf-8")

    plan_file = out_bundle / "clean-plan.json"
    run_cmd([
        sys.executable, str(REPO_ROOT / "core" / "clean_cuts.py"),
        "--words", str(words_file),
        "--video", str(local_wav),
        "--duration", str(dur_sec),
        "--out", str(plan_file),
    ])
    plan = json.loads(plan_file.read_text(encoding="utf-8"))
    kept_dur = sum(s["end"] - s["start"] for s in plan.get("keepSegments", []))

    suffix = "youtube" if engine == "youtube-long-4k" else "short"
    out_mp4 = out_bundle / f"{stem}_{suffix}.mp4"
    meta = render_clean_video(local_vid, plan, engine=engine, quality=quality, out_mp4=out_mp4)

    retakes = plan.get("retakesRemoved", [])
    summary = [
        f"Video source : {vid_name} ({meta['width']}x{meta['height']}, HDR_HLG={meta['is_hlg_hdr']})",
        f"Export ({engine}) : {out_mp4.name} ({meta['target_w']}x{meta['target_h']})",
        f"Duree brute : {dur_sec:.1f}s -> Duree montee : {kept_dur:.1f}s (gain : {dur_sec - kept_dur:.1f}s)",
        f"Gemini utilise : {plan.get('usedGemini')} | Reprises retirees : {len(retakes)}",
        "",
    ]
    for r in retakes:
        summary.append(f"- [{r.get('start')}s - {r.get('end')}s] Retire : {r.get('removed_text')} ({r.get('reason')})")
    (out_bundle / "resume_montage.txt").write_text("\n".join(summary), encoding="utf-8")

    dest_remote = f"gdrive:{output_dir}/{stem}"
    print(f"Upload vers {dest_remote}...", flush=True)
    run_cmd(["rclone", "copy", str(out_bundle), dest_remote])
    print(f"=== MONTAGE PC ETEINT TERMINE : {dest_remote}/{out_mp4.name} ===", flush=True)
    shutil.rmtree(WORK_DIR, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
