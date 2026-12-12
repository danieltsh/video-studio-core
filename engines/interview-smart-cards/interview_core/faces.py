# -*- coding: utf-8 -*-
"""Position réelle du visage de chaque speaker, plan par plan (YuNet sur les proxys).

Port de reference-claude/shorts/detect.py : 6 images par plan (3 si < 3 s),
plus grand visage de chaque côté (gauche / droite), médiane, en pixels source.
Repli : médiane du short, puis visage par défaut de la spec. Les replis sont
notés dans face_ok pour le rapport QC.
"""
import statistics as st
from . import util, geom


class Detector:
    def __init__(self, prj, media, score=0.55):
        import cv2
        self.cv2 = cv2
        self._prj = prj
        self.media = media
        self.caps = {}
        self.score = score
        self.dets = {}

    def cap(self, idx):
        if idx not in self.caps:
            path = self.prj_proxy(idx)
            c = self.cv2.VideoCapture(path)
            if not c.isOpened():
                raise SystemExit("proxy illisible : %s (relancer ingest)" % path)
            self.caps[idx] = c
        return self.caps[idx]

    def prj_proxy(self, idx):
        return self._prj.p(self.media["sources"][idx]["proxy"])

    def det(self, w, h):
        k = (w, h)
        if k not in self.dets:
            self.dets[k] = self.cv2.FaceDetectorYN.create(util.asset("assets/models/yunet.onnx"), "",
                                                          (w, h), self.score, 0.3, 50)
        return self.dets[k]

    def frame(self, t_merged, second=False):
        idx, ft = util.to_file(self.media, t_merged)
        c = self.cap(idx)
        c.set(self.cv2.CAP_PROP_POS_MSEC, ft * 1000.0)
        ok, img = c.read()
        if not ok:
            return idx, None, None
        img2 = None
        if second:
            ok2, img2 = c.read()
            if not ok2:
                img2 = None
        return idx, img, img2

    def faces(self, img):
        """liste brute YuNet (x, y, w, h, 5 points, score) sur l'image proxy"""
        h, w = img.shape[:2]
        _, res = self.det(w, h).detect(img)
        return [] if res is None else list(res)

    def best_by_side(self, img, idx):
        """{côté: (cx, cy, aire)} en pixels source"""
        src = self.media["sources"][idx]
        h, w = img.shape[:2]
        k = src["width"] / float(w)
        best = {}
        for r in self.faces(img):
            x, y, fw, fh = r[:4]
            cx, cy = x + fw / 2, y + fh / 2
            side = "gauche" if cx < w / 2 else "droite"
            if side not in best or fw * fh > best[side][2]:
                best[side] = (cx * k, cy * k, fw * fh)
        return best


def make(prj, media):
    return Detector(prj, media)


def detect(prj, only=None, log=print):
    spec, media = prj.spec(), prj.media()
    speakers = spec["speakers"]
    side_of = {k: v.get("cote", "gauche") for k, v in speakers.items()}
    plans = prj.plans()
    D = make(prj, media)
    miss_total = 0
    for p in plans:
        if only and p["id"] not in only:
            continue
        allpts = {k: [] for k in speakers}
        for s in p["shots"]:
            pts = {k: [] for k in speakers}
            n = 6 if s["dur"] > 3 else 3
            for k in range(n):
                t = s["src"] + s["dur"] * (k + 0.5) / n
                idx, img, _ = D.frame(t)
                if img is None:
                    continue
                best = D.best_by_side(img, idx)
                for spk, side in side_of.items():
                    if side in best:
                        pts[spk].append(best[side][:2])
            s["face"], s["face_ok"] = {}, {}
            for spk in speakers:
                if pts[spk]:
                    s["face"][spk] = (int(st.median(v[0] for v in pts[spk])), int(st.median(v[1] for v in pts[spk])))
                    s["face_ok"][spk] = True
                    allpts[spk].append(s["face"][spk])
        for s in p["shots"]:
            src = media["sources"][s["src_index"]]
            for spk in speakers:
                if spk not in s["face"]:
                    s["face_ok"][spk] = False
                    if allpts[spk]:
                        s["face"][spk] = (int(st.median(v[0] for v in allpts[spk])),
                                          int(st.median(v[1] for v in allpts[spk])))
                    else:
                        s["face"][spk] = geom.default_face(spk, speakers, src["width"], src["height"])
                    shown = s["frame"] == "split" or s["spk"] == spk
                    if shown:
                        miss_total += 1
        log("%02d visages : %s" % (p["id"], " ".join(
            "%s%s" % (s["spk"], "" if s["face_ok"].get(s["spk"]) else "?") for s in p["shots"])))
    util.save_json(plans, prj.p("plans.json"))
    log("visages manqués sur des plans montrés (repli) : %d" % miss_total)
    return plans
