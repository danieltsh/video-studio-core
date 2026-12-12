/**
 * core/studio-export.mjs
 * Archivage et export natif des projets vers le Studio Visuel local (remplace AI Producer Opus).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_CORE_ROOT = path.resolve(__dirname, "..");
export const PROJETS_DIR = path.join(STUDIO_CORE_ROOT, "projets");
export const STUDIO_URL = "http://localhost:3456";

function slugify(str = "projet") {
  return String(str)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "projet";
}

/**
 * Archive un plan de podcast ou de Short pour ouverture directe dans le Studio Visuel.
 */
export function archiveProjectForStudio(plan, planPath) {
  const slug = slugify(plan.slug || plan.introCard?.title || plan.title || path.basename(planPath || "projet", ".json"));
  const projectDir = path.join(PROJETS_DIR, slug);
  fs.mkdirSync(projectDir, { recursive: true });

  const savedPlanPath = path.join(projectDir, "podcast-plan.json");
  fs.writeFileSync(savedPlanPath, JSON.stringify(plan, null, 2), "utf8");

  const studioManifest = {
    version: 2,
    slug,
    title: plan.introCard?.title || plan.title || slug,
    source: plan.source || null,
    aspectRatio: plan.aspectRatio || "16:9",
    createdAt: new Date().toISOString(),
    planPath: savedPlanPath
  };
  const manifestPath = path.join(projectDir, "studio-project.json");
  fs.writeFileSync(manifestPath, JSON.stringify(studioManifest, null, 2), "utf8");

  return { slug, projectDir, manifestPath, studioUrl: STUDIO_URL };
}

export function exportShortForStudio(meta) {
  const slug = slugify(meta.id || meta.title || "short");
  const projectDir = path.join(PROJETS_DIR, slug);
  fs.mkdirSync(projectDir, { recursive: true });
  const outPath = path.join(projectDir, "studio-short.json");
  fs.writeFileSync(outPath, JSON.stringify({ ...meta, exportedAt: new Date().toISOString() }, null, 2), "utf8");
  return outPath;
}
