param(
  [double]$Start = 0,
  [double]$Dur = 0,
  [string]$Out = "output\short-v2-fullscreen.mp4",
  [string]$Preset = "medium",
  [string]$Music = "",
  [double]$MusicVolDb = -19
)
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force output | Out-Null
$sv = Get-Content work\select_v.txt -Raw
$sa = Get-Content work\select_a.txt -Raw
$z  = Get-Content work\zoom_expr.txt -Raw

$probeJson = ffprobe -v error -select_streams v:0 -show_entries stream=color_transfer,color_primaries -of json "work\proxy.mov" | ConvertFrom-Json
$tr = ("" + $probeJson.streams[0].color_transfer).ToLower()
$pr = ("" + $probeJson.streams[0].color_primaries).ToLower()
$isHDR = ($tr -eq "arib-std-b67") -or ($tr -eq "smpte2084") -or ($pr -eq "bt2020")
$ovFmt = if ($isHDR) { "yuv420p10" } else { "auto" }
$pixFmt = if ($isHDR) { "yuv420p10le" } else { "yuv420p" }
$prof = if ($isHDR) { "high10" } else { "high" }
$cspace = if ($isHDR) { "bt2020nc" } else { "bt709" }
$cprim = if ($isHDR) { "bt2020" } else { "bt709" }
$ctrc = if ($isHDR) { $(if ($tr -eq "smpte2084") { "smpte2084" } else { "arib-std-b67" }) } else { "bt709" }

if ($Music -and (Test-Path $Music)) {
  $fc = @"
[0:v]$sv,split=2[c1][c2];
[c1]crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=1080:1920:flags=lanczos[fg];
[c2]crop=ih*9/16/1.12:ih/1.12:(iw-ih*9/16/1.12)/2:(ih-ih/1.12)*0.35,scale=1080:1920:flags=lanczos[fgz];
[fg][fgz]overlay=0:0:enable='$z':format=${ovFmt},ass=work/subs.ass:fontsdir=fonts,format=${pixFmt}[v];
[0:a]$sa,highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=10:release=200,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo,asplit=2[v_main][v_sc];
[1:a]aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,equalizer=f=1200:t=q:w=1.2:g=-5,equalizer=f=2800:t=q:w=1.5:g=-4,volume=${MusicVolDb}dB,afade=t=in:st=0:d=0.8[bg_raw];
[bg_raw][v_sc]sidechaincompress=threshold=0.04:ratio=4:attack=30:release=350[bg_ducked];
[v_main][bg_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[a]
"@
} else {
  $fc = @"
[0:v]$sv,split=2[c1][c2];
[c1]crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=1080:1920:flags=lanczos[fg];
[c2]crop=ih*9/16/1.12:ih/1.12:(iw-ih*9/16/1.12)/2:(ih-ih/1.12)*0.35,scale=1080:1920:flags=lanczos[fgz];
[fg][fgz]overlay=0:0:enable='$z':format=${ovFmt},ass=work/subs.ass:fontsdir=fonts,format=${pixFmt}[v];
[0:a]$sa,highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=10:release=200,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[a]
"@
}

Set-Content work\filter.txt $fc -Encoding ascii
$trim = @()
if ($Dur -gt 0) { $trim = @("-ss", "$Start", "-t", "$Dur") }
$inputs = @("-i", "work\proxy.mov")
if ($Music -and (Test-Path $Music)) { $inputs += @("-stream_loop", "-1", "-i", $Music) }

ffmpeg -hide_banner -v error -stats -y @inputs -/filter_complex work\filter.txt -map "[v]" -map "[a]" @trim `
  -c:v libx264 -preset $Preset -crf 18 -profile:v $prof -pix_fmt $pixFmt -r 30 `
  -colorspace $cspace -color_primaries $cprim -color_trc $ctrc `
  -c:a aac -b:a 192k -movflags +faststart $Out
