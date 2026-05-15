$ErrorActionPreference = "Stop"
. "$PSScriptRoot\lib\brave-profiles.ps1"

$overrideRemoteHome = $env:BRAVE_REMOTE_HOME
$overrideCdpOrigin = $env:BRAVE_CDP_ORIGIN
$overrideGatewayHost = $env:BRAVE_GATEWAY_HOST
$overrideGatewayPort = $env:BRAVE_GATEWAY_PORT
$overrideGatewayLog = $env:BRAVE_GATEWAY_LOG
$overrideGatewayToken = $env:BRAVE_GATEWAY_TOKEN
$overrideCanvasWebRtc = $env:BRAVE_CANVAS_WEBRTC
$overrideCanvasFps = $env:BRAVE_CANVAS_STREAM_FPS
$overrideCanvasBitrate = $env:BRAVE_CANVAS_MAX_BITRATE

Load-RootEnv

if ($overrideRemoteHome) { $env:BRAVE_REMOTE_HOME = $overrideRemoteHome }
if ($overrideCdpOrigin) { $env:BRAVE_CDP_ORIGIN = $overrideCdpOrigin }
if ($overrideGatewayHost) { $env:BRAVE_GATEWAY_HOST = $overrideGatewayHost }
if ($overrideGatewayPort) { $env:BRAVE_GATEWAY_PORT = $overrideGatewayPort }
if ($overrideGatewayLog) { $env:BRAVE_GATEWAY_LOG = $overrideGatewayLog }
if ($overrideGatewayToken) { $env:BRAVE_GATEWAY_TOKEN = $overrideGatewayToken }
if ($overrideCanvasWebRtc) { $env:BRAVE_CANVAS_WEBRTC = $overrideCanvasWebRtc }
if ($overrideCanvasFps) { $env:BRAVE_CANVAS_STREAM_FPS = $overrideCanvasFps }
if ($overrideCanvasBitrate) { $env:BRAVE_CANVAS_MAX_BITRATE = $overrideCanvasBitrate }

$rootDir = Get-RootDir
$remoteHome = Get-RemoteHome
$hostName = if ($env:BRAVE_GATEWAY_HOST) { $env:BRAVE_GATEWAY_HOST } else { "127.0.0.1" }
$port = if ($env:BRAVE_GATEWAY_PORT) { [int]$env:BRAVE_GATEWAY_PORT } else { 8787 }
$remoteHost = if ($env:BRAVE_REMOTE_HOST) { $env:BRAVE_REMOTE_HOST } else { "127.0.0.1" }
$remotePort = if ($env:BRAVE_REMOTE_PORT) { $env:BRAVE_REMOTE_PORT } else { "9222" }
$cdpOrigin = if ($env:BRAVE_CDP_ORIGIN) { $env:BRAVE_CDP_ORIGIN } else { "http://${remoteHost}:$remotePort" }
$pidFile = Join-Path $remoteHome "gateway.pid"
$tokenFile = Join-Path $remoteHome "gateway-token"
$logFile = Resolve-ProjectPath $(if ($env:BRAVE_GATEWAY_LOG) { $env:BRAVE_GATEWAY_LOG } else { Join-Path $remoteHome "gateway.log" })
$errLogFile = "$logFile.err"

New-Item -ItemType Directory -Force -Path $remoteHome, (Split-Path $logFile -Parent) | Out-Null

$displayHost = if ($hostName -eq "0.0.0.0") { "127.0.0.1" } else { $hostName }

if (Test-Path $pidFile) {
  $pidValue = (Get-Content $pidFile | Select-Object -First 1).Trim()
  if ($pidValue -and (Get-Process -Id ([int]$pidValue) -ErrorAction SilentlyContinue)) {
    $existingToken = if (Test-Path $tokenFile) { (Get-Content $tokenFile | Select-Object -First 1).Trim() } else { "" }
    Write-Output "Brave tab gateway is already running. PID: $pidValue"
    Write-Output "URL: http://${displayHost}:$port/?token=$existingToken&stream=canvas&quality=66&fps=12&dpr=1"
    exit 0
  }
}

if (Test-TcpListening $hostName $port) {
  throw "$port port is already listening."
}

$token = if ($env:BRAVE_GATEWAY_TOKEN) {
  $env:BRAVE_GATEWAY_TOKEN
} elseif (Test-Path $tokenFile) {
  (Get-Content $tokenFile | Select-Object -First 1).Trim()
} else {
  New-Token
}
Set-Content -Path $tokenFile -Value $token

$env:BRAVE_GATEWAY_TOKEN = $token
$env:BRAVE_PROFILE_NAME = if ($env:BRAVE_PROFILE_NAME) { $env:BRAVE_PROFILE_NAME } else { "default" }
$env:BRAVE_GATEWAY_HOST = $hostName
$env:BRAVE_GATEWAY_PORT = [string]$port
$env:BRAVE_CDP_ORIGIN = $cdpOrigin
$env:BRAVE_VIEW_WIDTH = if ($env:BRAVE_VIEW_WIDTH) { $env:BRAVE_VIEW_WIDTH } else { "1280" }
$env:BRAVE_VIEW_HEIGHT = if ($env:BRAVE_VIEW_HEIGHT) { $env:BRAVE_VIEW_HEIGHT } else { "720" }
$env:BRAVE_FRAME_QUALITY = if ($env:BRAVE_FRAME_QUALITY) { $env:BRAVE_FRAME_QUALITY } else { "66" }
$env:BRAVE_MAX_STREAM_WIDTH = if ($env:BRAVE_MAX_STREAM_WIDTH) { $env:BRAVE_MAX_STREAM_WIDTH } else { "960" }
$env:BRAVE_MAX_STREAM_HEIGHT = if ($env:BRAVE_MAX_STREAM_HEIGHT) { $env:BRAVE_MAX_STREAM_HEIGHT } else { "540" }
$env:BRAVE_MAX_DEVICE_PIXEL_RATIO = if ($env:BRAVE_MAX_DEVICE_PIXEL_RATIO) { $env:BRAVE_MAX_DEVICE_PIXEL_RATIO } else { "1" }
$env:BRAVE_EVERY_NTH_FRAME = if ($env:BRAVE_EVERY_NTH_FRAME) { $env:BRAVE_EVERY_NTH_FRAME } else { "4" }
$env:BRAVE_MIN_FRAME_INTERVAL_MS = if ($env:BRAVE_MIN_FRAME_INTERVAL_MS) { $env:BRAVE_MIN_FRAME_INTERVAL_MS } else { "83" }
$env:BRAVE_SYNC_VIEWPORT_TO_CLIENT = if ($env:BRAVE_SYNC_VIEWPORT_TO_CLIENT) { $env:BRAVE_SYNC_VIEWPORT_TO_CLIENT } else { "0" }
$env:BRAVE_FORCE_PAGE_FIT = if ($env:BRAVE_FORCE_PAGE_FIT) { $env:BRAVE_FORCE_PAGE_FIT } else { "0" }
$env:BRAVE_CANVAS_WEBRTC = if ($env:BRAVE_CANVAS_WEBRTC) { $env:BRAVE_CANVAS_WEBRTC } else { "1" }
$env:BRAVE_CANVAS_STREAM_FPS = if ($env:BRAVE_CANVAS_STREAM_FPS) { $env:BRAVE_CANVAS_STREAM_FPS } else { "30" }
$env:BRAVE_CANVAS_MAX_BITRATE = if ($env:BRAVE_CANVAS_MAX_BITRATE) { $env:BRAVE_CANVAS_MAX_BITRATE } else { "4000000" }

Write-Output "Starting Brave tab gateway: http://${hostName}:$port"
Write-Output "Log: $logFile"
$process = Start-Process -FilePath "node" -ArgumentList @("server/brave-only-gateway.mjs") -WorkingDirectory $rootDir -RedirectStandardOutput $logFile -RedirectStandardError $errLogFile -PassThru -WindowStyle Hidden
Set-Content -Path $pidFile -Value $process.Id
Start-Sleep -Milliseconds 700

if (!(Get-Process -Id $process.Id -ErrorAction SilentlyContinue)) {
  if (Test-Path $errLogFile) { Get-Content $errLogFile | Select-Object -Last 40 }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  throw "Failed to start Brave tab gateway."
}

Write-Output ""
Write-Output "Remote URL:"
Write-Output "http://${displayHost}:$port/?token=$token&stream=canvas&quality=66&fps=12&dpr=1"
Write-Output ""
Write-Output "Management dashboard is separate. Start it with: node server/dashboard-server.mjs"
