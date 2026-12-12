#!/usr/bin/env node
/**
 * package-short-folder.mjs
 * Genere le dossier autonome d'un Short pret pour un agent IA de publication :
 *  - <Titre-propre-du-short>/
 *      - <video>.mp4 (copie ou deplace)
 *      - metadata.json (structure JSON complete par plateforme : YouTube Shorts, Instagram Reels, TikTok)
 *      - publication.txt (version lisible copier-coller)
 */

import fs from "node:fs";
import path from "node:path";

export function sanitizeFolderName(title) {
  return String(title || "short")
    .replace(/[<>:"/\\|?*]+/g, " - ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
}

export function buildShortPackageFiles(item, outDir) {
  fs.mkdirSync(outDir, { recursive: true });

  const meta = {
    schema_version: "1.0",
    brand: "Laviedhom",
    handle_youtube: "@Laviedhom",
    handle_instagram: "@dany_laviedhom",
    handle_tiktok: "@dany_laviedhom",
    clip_id: item.clip_id,
    project_id: item.project_id,
    source_episode: item.source_episode,
    speaker: item.speaker,
    style: item.style || "V2_dynamique",
    duree_s: item.duree_s,
    score: item.score,
    statut: item.statut || "a_valider",
    video_filename: item.video_filename,
    drive_file_id: item.drive_file_id || "",
    drive_url: item.drive_url || "",
    drive_folder_id: item.drive_folder_id || "",
    drive_folder_url: item.drive_folder_url || "",
    hook: item.hook,
    platforms: {
      youtube_shorts: {
        title: item.youtube_shorts.title,
        description: item.youtube_shorts.description,
        hashtags: item.youtube_shorts.hashtags,
      },
      instagram_reels: {
        caption: item.instagram_reels.caption,
        hashtags: item.instagram_reels.hashtags,
      },
      tiktok: {
        caption: item.tiktok.caption,
        hashtags: item.tiktok.hashtags,
      },
    },
    created_at: new Date().toISOString(),
  };

  const jsonPath = path.join(outDir, "metadata.json");
  fs.writeFileSync(jsonPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

  const txt = [
    `SHORT : ${item.youtube_shorts.title}`,
    `Clip ID : ${item.clip_id} | Intervenant : ${item.speaker} | Durée : ${item.duree_s} s | Score : ${item.score}/100`,
    `Fichier vidéo : ${item.video_filename}`,
    item.drive_url ? `Lien Drive vidéo : ${item.drive_url}` : "",
    "",
    "=== YOUTUBE SHORTS ===",
    `Titre : ${item.youtube_shorts.title}`,
    "",
    item.youtube_shorts.description,
    "",
    item.youtube_shorts.hashtags.join(" "),
    "",
    "=== INSTAGRAM REELS ===",
    item.instagram_reels.caption,
    "",
    item.instagram_reels.hashtags.join(" "),
    "",
    "=== TIKTOK ===",
    item.tiktok.caption,
    "",
    item.tiktok.hashtags.join(" "),
    "",
  ]
    .filter((l) => l !== null && l !== undefined)
    .join("\n");

  const txtPath = path.join(outDir, "publication.txt");
  fs.writeFileSync(txtPath, txt, "utf8");

  return { jsonPath, txtPath };
}
