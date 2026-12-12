import fs from "node:fs";
import path from "node:path";

function sanitizeName(str) {
  return String(str || "short")
    .replace(/[<>:"/\\|?*]+/g, " - ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 85);
}

function defaultDriveSyncFolder() {
  return process.env.STUDIO_DRIVE_SYNC_DIR || "";
}

export function loadSchedulerConfig(configPath) {
  if (fs.existsSync(configPath)) {
    try {
      return JSON.parse(fs.readFileSync(configPath, "utf8"));
    } catch {
      // fallback below
    }
  }
  const cfg = {
    timezone: "Europe/Brussels",
    timezoneLabel: "GMT+01",
    driveSyncFolder: defaultDriveSyncFolder(),
    googleDriveFolderId: process.env.STUDIO_DRIVE_FOLDER_ID || "",
    accounts: [
      { id: "yt-main", platform: "youtube", name: "Ma Chaîne YouTube", handle: "@MonYoutube", enabled: true },
      { id: "tt-main", platform: "tiktok", name: "Mon TikTok", handle: "@mon_tiktok", enabled: true },
      { id: "ig-main", platform: "instagram", name: "Mon Instagram", handle: "@mon_instagram", enabled: true },
      { id: "li-main", platform: "linkedin", name: "Mon LinkedIn", handle: "Profil LinkedIn", enabled: false },
    ],
  };
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return cfg;
}

export function saveSchedulerConfig(configPath, nextCfg) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(nextCfg, null, 2) + "\n", "utf8");
  return nextCfg;
}

export function loadScheduledPosts(postsPath) {
  if (!fs.existsSync(postsPath)) return [];
  try {
    return JSON.parse(fs.readFileSync(postsPath, "utf8"));
  } catch {
    return [];
  }
}

export function saveScheduledPosts(postsPath, posts) {
  fs.mkdirSync(path.dirname(postsPath), { recursive: true });
  fs.writeFileSync(postsPath, JSON.stringify(posts, null, 2) + "\n", "utf8");
  return posts;
}

/**
 * Génère automatiquement des textes de publication propres par plateforme à partir du titre/sous-titres
 */
export function generatePlatformCopy({ title = "", speaker = "", subtitles = [], brand = "Laviedhom" }) {
  const cleanTitle = title || "Nouveau Short";
  const transcriptSnippet = (subtitles || [])
    .slice(0, 12)
    .map((s) => s.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const isBea = String(brand).toLowerCase().includes("béa") || String(brand).toLowerCase().includes("bea");

  if (isBea) {
    return {
      youtube: {
        title: cleanTitle.slice(0, 95),
        description: `${cleanTitle}\n\nRetour d'expérience avec ${speaker || "l'équipe béa"} (Master Business Analysis ICHEC × ÉCAM).\n\nEt toi, quelle est ta stratégie pour trouver ton alternance ?\n\n#alternance #businessanalyst #ichec #ecam #shorts`,
        visibility: "public",
      },
      tiktok: {
        caption: `${cleanTitle}\n\n${transcriptSnippet.slice(0, 140)}...\n\nDis-moi ce que tu en penses en commentaire.\n\n#alternance #etudiant #conseils #bruxelles #pourtoi`,
        mode: "feed",
      },
      instagram: {
        caption: `${cleanTitle}\n\nEnregistre ce post pour tes prochaines candidatures.\n\n#alternance #businessanalysis #ichec #ecam #béa`,
      },
      linkedin: {
        caption: `${cleanTitle}\n\nRetour concret issu de nos échanges au sein du Master Business Analysis ICHEC × ÉCAM.\n\n#Alternance #BusinessAnalysis #ICHEC #ECAM #Bruxelles`,
      },
    };
  }

  return {
    youtube: {
      title: cleanTitle.slice(0, 95),
      description: `${cleanTitle}\n\nQuelle action concrète vas-tu appliquer dès aujourd'hui ? Enregistre ce Short pour le garder sous la main.\n\nSuis @Laviedhom pour reprendre le contrôle de ta vie.\n\n#laviedhom #mindset #discipline #shorts`,
      visibility: "public",
    },
    tiktok: {
      caption: `${cleanTitle}\n\nDis-moi ton avis honnête en commentaire et enregistre ce post.\nSuis @dany_laviedhom pour reprendre le contrôle de ta vie.\n\n#laviedhom #mindset #discipline #action`,
      mode: "feed",
    },
    instagram: {
      caption: `${cleanTitle}\n\nQuelle est ta plus grande prise de conscience sur ce sujet ? Enregistre ce Reel pour y revenir.\n\nSuis @dany_laviedhom pour reprendre le contrôle de ta vie.\n\n#laviedhom #mindset #discipline #entrepreneuriat`,
    },
    linkedin: {
      caption: `${cleanTitle}\n\nUne réflexion directe sur la discipline, l'entourage et le passage à l'action.\n\n#Leadership #Mindset #Discipline #Entrepreneuriat`,
    },
  };
}

/**
 * Empaquette le Short (MP4 + Cover + metadata.json + publication.txt) dans le dossier Drive synchronisé
 * ET déclenche le Webhook n8n (s'il est configuré) pour écriture Google Sheet N8N + publication cloud 24/7.
 */
export async function scheduleOrPublishPost({ postInput, config, postsPath, localFallbackOutDir }) {
  const posts = loadScheduledPosts(postsPath);
  const nowIso = new Date().toISOString();
  const isImmediate = !postInput.publishAt;
  const publishAtIso = postInput.publishAt ? new Date(postInput.publishAt).toISOString() : nowIso;
  const dayKey = publishAtIso.slice(0, 10);

  const postId = postInput.id || `post_${Date.now()}`;
  const folderName = `${dayKey}_${sanitizeName(postInput.title || postId)}`;

  // 1. Créer le package autonome (prêt pour Google Drive synchronisé + Agent IA / N8N)
  const baseDest = config.driveSyncFolder && fs.existsSync(config.driveSyncFolder)
    ? config.driveSyncFolder
    : localFallbackOutDir;
  const packageDir = path.join(baseDest, folderName);
  fs.mkdirSync(packageDir, { recursive: true });

  let packagedVideoPath = postInput.videoPath || "";
  if (postInput.videoPath && fs.existsSync(postInput.videoPath)) {
    const ext = path.extname(postInput.videoPath) || ".mp4";
    packagedVideoPath = path.join(packageDir, `${sanitizeName(postInput.title || postId)}${ext}`);
    if (path.resolve(postInput.videoPath) !== path.resolve(packagedVideoPath)) {
      fs.copyFileSync(postInput.videoPath, packagedVideoPath);
    }
  }

  let packagedCoverPath = postInput.coverPath || "";
  if (postInput.coverPath && fs.existsSync(postInput.coverPath)) {
    const ext = path.extname(postInput.coverPath) || ".jpg";
    packagedCoverPath = path.join(packageDir, `cover${ext}`);
    if (path.resolve(postInput.coverPath) !== path.resolve(packagedCoverPath)) {
      fs.copyFileSync(postInput.coverPath, packagedCoverPath);
    }
  }

  const metadata = {
    schema_version: "2.0",
    post_id: postId,
    clip_id: postInput.projectUid || postId,
    title: postInput.title || "Short",
    status: isImmediate ? "publishing_now" : "scheduled",
    publish_at: publishAtIso,
    jour_prevu: dayKey,
    timezone: config.timezone || "Europe/Brussels",
    google_drive_folder_id: config.googleDriveFolderId || "",
    google_sheet_id: config.googleSheetId || "",
    video_filename: packagedVideoPath ? path.basename(packagedVideoPath) : "",
    cover_filename: packagedCoverPath ? path.basename(packagedCoverPath) : "",
    package_dir: packageDir,
    selected_accounts: postInput.accountIds || [],
    platforms: postInput.platforms || {},
    created_at: nowIso,
  };

  fs.writeFileSync(path.join(packageDir, "metadata.json"), JSON.stringify(metadata, null, 2) + "\n", "utf8");

  const pubTxt = [
    `TITRE : ${metadata.title}`,
    `PROGRAMMÉ LE : ${publishAtIso} (${metadata.timezone})`,
    `COMPTES : ${(postInput.accountIds || []).join(", ")}`,
    "",
    "=== YOUTUBE ===",
    `Titre : ${postInput.platforms?.youtube?.title || metadata.title}`,
    postInput.platforms?.youtube?.description || "",
    "",
    "=== TIKTOK ===",
    postInput.platforms?.tiktok?.caption || "",
    "",
    "=== INSTAGRAM REELS ===",
    postInput.platforms?.instagram?.caption || "",
    "",
    "=== LINKEDIN ===",
    postInput.platforms?.linkedin?.caption || "",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(packageDir, "publication.txt"), pubTxt, "utf8");

  // 2. Package autonome pret (dossier local / Drive synchronise, sans n8n)
  const webhookStatus = "local_package_ready";
  const webhookError = "";

  const record = {
    id: postId,
    projectUid: postInput.projectUid || "",
    title: postInput.title || "Short",
    videoPath: packagedVideoPath || postInput.videoPath || "",
    coverPath: packagedCoverPath || postInput.coverPath || "",
    packageDir,
    accountIds: postInput.accountIds || [],
    platforms: postInput.platforms || {},
    publishAt: publishAtIso,
    dayKey,
    status: isImmediate ? "posted" : "scheduled",
    webhookStatus,
    webhookError,
    updatedAt: nowIso,
  };

  const existingIdx = posts.findIndex((p) => p.id === postId);
  if (existingIdx >= 0) posts[existingIdx] = record;
  else posts.push(record);

  saveScheduledPosts(postsPath, posts);
  return record;
}
