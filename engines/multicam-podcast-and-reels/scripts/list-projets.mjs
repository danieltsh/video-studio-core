#!/usr/bin/env node
/**
 * list-projets.mjs
 * Liste tous les podcasts montes disponibles pour review dans le Studio Visuel local.
 */

import fs from "node:fs";
import path from "node:path";
import { STUDIO_URL, PROJETS_DIR } from "../../../core/studio-export.mjs";

if (!fs.existsSync(PROJETS_DIR)) {
  console.log("Aucun podcast archive dans projets/ pour le moment.");
  process.exit(0);
}

const dirs = fs
  .readdirSync(PROJETS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(PROJETS_DIR, d.name, "podcast-plan.json")))
  .map((d) => d.name)
  .sort();

if (dirs.length === 0) {
  console.log("Aucun podcast archive dans projets/ pour le moment.");
  process.exit(0);
}

console.log(`Podcasts disponibles pour le Studio Visuel (${dirs.length}) — ${STUDIO_URL} :\n`);
for (const slug of dirs) {
  const dir = path.join(PROJETS_DIR, slug);
  const planPath = path.join(dir, "podcast-plan.json");
  const plan = JSON.parse(fs.readFileSync(planPath, "utf8").replace(/^\uFEFF/, ""));
  const segCount = (plan.mainSegments || []).length;
  const durSec =
    (plan.coldOpen?.clips || []).reduce((s, c) => s + (c.end - c.start), 0) +
    (plan.introCard?.enabled === false ? 0 : plan.introCard?.durationSec || 0) +
    (plan.mainSegments || []).reduce((s, c) => s + (c.end - c.start), 0);
  const mm = Math.floor(durSec / 60);
  const ss = String(Math.round(durSec % 60)).padStart(2, "0");
  const hasExport = fs.existsSync(path.join(dir, "studio-project.json"));
  const hasSrc = Boolean(plan.source && fs.existsSync(plan.source));

  console.log(`- ${slug}`);
  console.log(`  Titre        : ${plan.introCard?.title || plan.title || slug}`);
  console.log(`  Duree        : ${mm}:${ss} (${segCount} plans) | Projet Studio: ${hasExport ? "OK" : "a generer"} | Source: ${hasSrc ? "OK" : "absente"}`);
  console.log(`  Ouvrir       : ${STUDIO_URL}`);
}
