#!/usr/bin/env node
/**
 * build-segments.mjs
 * Construit les segments propres d'un podcast long a partir de :
 *  - analysis/probe.json
 *  - analysis/silences.json
 *  - un fichier de directives (exclusions, cameraTimeline par intervenant, maxStaticShotSec)
 *
 * Produit un tableau `mainSegments` pret pour render-podcast.mjs avec :
 *  - Compression naturelle des silences longs (sans effet hache de short)
 *  - Coupes nettes aux exclusions (faux departs, reglages)
 *  - Alternance multi-camera virtuelle (wide / left / right / tight) avec anti-monotonie (< maxStaticShotSec)
 */

import fs from "node:fs";
import path from "node:path";

export function buildMainSegments({
  duration,
  silences = [],
  exclude = [],
  trimStart = 0,
  trimEnd = null,
  minSilenceToCompress = 0.85,
  keepSilencePadBefore = 0.22,
  keepSilencePadAfter = 0.22,
  minSegmentDur = 0.35,
  cameraTimeline = [],
  defaultCam = "wide",
  maxStaticShotSec = 13,
  alternateMap = {
    wide: "wide_med",
    wide_med: "wide",
    left: "left_tight",
    left_tight: "wide",
    right: "right_tight",
    right_tight: "wide",
  },
  transcriptSegments = [],
}) {
  const endLimit = trimEnd !== null ? Math.min(duration, trimEnd) : duration;

  // 1. Start from [trimStart, endLimit] and carve out long silences (keeping natural breathing pads)
  const cutsToRemove = [...exclude];
  for (const [s0, s1] of silences) {
    const dur = s1 - s0;
    if (dur >= minSilenceToCompress) {
      const cutA = s0 + keepSilencePadBefore;
      const cutB = s1 - keepSilencePadAfter;
      if (cutB - cutA > 0.25) {
        cutsToRemove.push([cutA, cutB]);
      }
    }
  }

  // Normalize and merge intervals to remove
  cutsToRemove.sort((a, b) => a[0] - b[0]);
  const mergedCuts = [];
  for (const [a, b] of cutsToRemove) {
    if (b <= trimStart || a >= endLimit) continue;
    const ca = Math.max(trimStart, a);
    const cb = Math.min(endLimit, b);
    const prev = mergedCuts[mergedCuts.length - 1];
    if (prev && ca <= prev[1] + 0.05) {
      prev[1] = Math.max(prev[1], cb);
    } else {
      mergedCuts.push([ca, cb]);
    }
  }

  // Invert cuts -> kept speech intervals
  const rawKept = [];
  let cursor = trimStart;
  for (const [ca, cb] of mergedCuts) {
    if (ca - cursor >= minSegmentDur) {
      rawKept.push([cursor, ca]);
    }
    cursor = Math.max(cursor, cb);
  }
  if (endLimit - cursor >= minSegmentDur) {
    rawKept.push([cursor, endLimit]);
  }

  // 2. Slice kept intervals at cameraTimeline boundaries
  const camBoundaries = new Set();
  for (const c of cameraTimeline) {
    if (c.start > trimStart && c.start < endLimit) camBoundaries.add(Number(c.start.toFixed(3)));
    if (c.end > trimStart && c.end < endLimit) camBoundaries.add(Number(c.end.toFixed(3)));
  }
  const sortedBounds = [...camBoundaries].sort((a, b) => a - b);

  function camAt(t) {
    for (const c of cameraTimeline) {
      if (t >= c.start && t < c.end) return c.cam;
    }
    return defaultCam;
  }

  const camSliced = [];
  for (const [a, b] of rawKept) {
    let cur = a;
    for (const bd of sortedBounds) {
      if (bd > cur + 0.35 && bd < b - 0.35) {
        camSliced.push({ start: cur, end: bd, cam: camAt((cur + bd) / 2) });
        cur = bd;
      }
    }
    camSliced.push({ start: cur, end: b, cam: camAt((cur + b) / 2) });
  }

  // 3. Anti-monotony splitter: if consecutive shots stay on the same camera > maxStaticShotSec,
  //    split cleanly near a transcript segment boundary and alternate angle.
  const pausePoints = transcriptSegments.map((s) => s.end).filter((t) => Number.isFinite(t));
  function nearestPause(target, minT, maxT) {
    let best = target;
    let bestDist = Infinity;
    for (const p of pausePoints) {
      if (p >= minT && p <= maxT) {
        const d = Math.abs(p - target);
        if (d < bestDist) {
          bestDist = d;
          best = p;
        }
      }
    }
    return Number(best.toFixed(3));
  }

  const finalSegs = [];
  let sameCamAccum = 0;
  let lastCam = null;

  for (const seg of camSliced) {
    let curStart = seg.start;
    let curCam = seg.cam;

    while (seg.end - curStart > 0.1) {
      const rem = seg.end - curStart;
      if (curCam !== lastCam) sameCamAccum = 0;
      const budget = Math.max(4, maxStaticShotSec - sameCamAccum);

      if (rem > budget + 3.0) {
        const targetSplit = curStart + budget;
        const splitPt = nearestPause(targetSplit, curStart + 4.0, Math.min(seg.end - 3.0, targetSplit + 3.5));
        finalSegs.push({
          start: Number(curStart.toFixed(3)),
          end: splitPt,
          cam: curCam,
        });
        lastCam = curCam;
        sameCamAccum = 0;
        curCam = alternateMap[curCam] || (curCam === "wide" ? "wide_med" : "wide");
        curStart = splitPt;
      } else {
        finalSegs.push({
          start: Number(curStart.toFixed(3)),
          end: Number(seg.end.toFixed(3)),
          cam: curCam,
        });
        sameCamAccum = curCam === lastCam ? sameCamAccum + rem : rem;
        lastCam = curCam;
        break;
      }
    }
  }

  return finalSegs.filter((s) => s.end - s.start >= 0.25);
}

// CLI test helper
if (process.argv[1] && process.argv[1].endsWith("build-segments.mjs") && process.argv[2]) {
  const cfg = JSON.parse(fs.readFileSync(path.resolve(process.argv[2]), "utf8"));
  const segs = buildMainSegments(cfg);
  console.log(`Generated ${segs.length} segments, total=${segs.reduce((a, s) => a + (s.end - s.start), 0).toFixed(1)}s`);
}
