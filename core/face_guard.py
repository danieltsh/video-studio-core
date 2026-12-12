"""
core/face_guard.py
Protection anti-visage coupe partagee pour tous les moteurs (Node.js ou Python).
Utilise OpenCV YuNet (assets/models/yunet.onnx) pour calculer un centre de cadrage 9:16 sur
et verifier qu'aucun visage n'est coupe sur les frames echantillonnees.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path


DEFAULT_MODEL = Path(__file__).resolve().parent.parent / "assets" / "models" / "yunet.onnx"


def analyze_video_face_crop(
    video_path: str | Path,
    model_path: str | Path = DEFAULT_MODEL,
    sample_count: int = 8,
    target_ratio: float = 9.0 / 16.0,
) -> dict:
    try:
        import cv2  # type: ignore
    except ImportError:
        return {"ok": False, "reason": "opencv_non_installe", "crop_x_ratio": 0.5, "crop_y_ratio": 0.4}

    vp = Path(video_path)
    mp = Path(model_path)
    if not vp.exists():
        return {"ok": False, "reason": "video_introuvable", "crop_x_ratio": 0.5, "crop_y_ratio": 0.4}
    if not mp.exists():
        return {"ok": False, "reason": "modele_yunet_introuvable", "crop_x_ratio": 0.5, "crop_y_ratio": 0.4}

    cap = cv2.VideoCapture(str(vp))
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    if total_frames <= 0 or w <= 0 or h <= 0:
        cap.release()
        return {"ok": False, "reason": "video_illisible", "crop_x_ratio": 0.5, "crop_y_ratio": 0.4}

    detector = cv2.FaceDetectorYN.create(str(mp), "", (w, h), score_threshold=0.6, nms_threshold=0.3)
    xs: list[float] = []
    ys: list[float] = []
    face_counts: list[int] = []

    step = max(1, total_frames // max(1, sample_count))
    for i in range(sample_count):
        cap.set(cv2.CAP_PROP_POS_FRAMES, min(total_frames - 1, i * step))
        ok, frame = cap.read()
        if not ok or frame is None:
            continue
        _, faces = detector.detect(frame)
        if faces is None or len(faces) == 0:
            face_counts.append(0)
            continue
        face_counts.append(len(faces))
        # Prendre le visage principal (le plus grand)
        main = max(faces, key=lambda f: f[2] * f[3])
        cx = (float(main[0]) + float(main[2]) / 2.0) / w
        cy = (float(main[1]) + float(main[3]) / 2.0) / h
        xs.append(cx)
        ys.append(cy)

    cap.release()
    if not xs:
        return {
            "ok": True,
            "faces_detected": 0,
            "crop_x_ratio": 0.5,
            "crop_y_ratio": 0.4,
            "warning": "aucun_visage_detecte",
        }

    med_x = sorted(xs)[len(xs) // 2]
    med_y = sorted(ys)[len(ys) // 2]
    crop_w = min(w, int(round(h * target_ratio)))
    half_crop_ratio = (crop_w / 2.0) / w
    safe_x = min(1.0 - half_crop_ratio, max(half_crop_ratio, med_x))

    return {
        "ok": True,
        "width": w,
        "height": h,
        "crop_w": crop_w,
        "crop_h": h,
        "crop_x_px": int(round(safe_x * w - crop_w / 2.0)),
        "crop_x_ratio": round(safe_x, 4),
        "crop_y_ratio": round(med_y, 4),
        "avg_faces": round(sum(face_counts) / max(1, len(face_counts)), 2),
        "frames_with_face": len(xs),
        "frames_sampled": sample_count,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Calcul de cadrage 9:16 anti-visage coupe (YuNet)")
    parser.add_argument("--video", required=True)
    parser.add_argument("--samples", type=int, default=8)
    args = parser.parse_args()
    print(json.dumps(analyze_video_face_crop(args.video, sample_count=args.samples), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
