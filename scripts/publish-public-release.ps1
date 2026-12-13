<#
.SYNOPSIS
  Script de publication MANUELLE controlee vers le depot GitHub public.
  - Verifie qu'aucun fichier prive (.env, brands/private/, cles API) n'est inclus.
  - Ne pousse JAMAIS sans confirmation explicite de l'utilisateur.
#>
param(
  [string]$PublicRemote = "public",
  [string]$Branch = "main",
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

Write-Host "=== Audit securite avant publication publique ==="
$trackedPrivate = git ls-files "brands/private/*" ".env" ".env.*" 2>$null | Where-Object { $_ -ne ".env.example" }
if ($trackedPrivate) {
  Write-Error "BLOCAGE SECURITE : des fichiers prives sont suivis par Git : $($trackedPrivate -join ', ')"
  exit 1
}

$leakHits = git grep -n -i -E "AIza[0-9A-Za-z_-]{35}|DanielTshefu|N8N_PUBLISH_WEBHOOK_URL" -- . ":!scripts/publish-public-release.ps1" 2>$null
if ($leakHits) {
  Write-Host "ATTENTION : occurrences sensibles detectees :" -ForegroundColor Yellow
  $leakHits | ForEach-Object { Write-Host "  $_" }
  exit 1
}

Write-Host "Audit securite OK : zero secret, zero fichier prive." -ForegroundColor Green

if ($DryRun) {
  Write-Host "[DryRun] Aucun push effectue."
  exit 0
}

$confirm = Read-Host "Confirmer le push manuel vers '$PublicRemote/$Branch' (sans .github/workflows/cloud-render.yml) ? (oui/non)"
if ($confirm -ne "oui") {
  Write-Host "Publication annulee."
  exit 0
}

# Publier une branche epuree sans le workflow prive .github/workflows/cloud-render.yml
$curBranch = (git rev-parse --abbrev-ref HEAD).Trim()
$tmpBranch = "public-release-tmp"
$ErrorActionPreference = "Continue"
$exists = git branch --list $tmpBranch
if ($exists) { git branch -D $tmpBranch | Out-Null }
git checkout -b $tmpBranch
if (Test-Path ".github/workflows/cloud-render.yml") {
  git rm -f ".github/workflows/cloud-render.yml" | Out-Null
  git commit -m "chore(public): strip private cloud-render workflow before public release" | Out-Null
}
try {
  git push $PublicRemote "$tmpBranch`:$Branch" --force-with-lease
  if ($LASTEXITCODE -eq 0) {
    Write-Host "Publication publique terminee (zero workflow prive)." -ForegroundColor Green
  } else {
    Write-Host "Echec du push public (code $LASTEXITCODE)." -ForegroundColor Red
  }
} finally {
  git checkout $curBranch | Out-Null
  git branch -D $tmpBranch | Out-Null
}
