$ErrorActionPreference = "Stop"
. "$PSScriptRoot\lib\brave-profiles.ps1"

Load-RootEnv
$rootDir = Get-RootDir
$port = if ($env:BRAVE_REMOTE_PORT) { [int]$env:BRAVE_REMOTE_PORT } else { 9222 }
$hostName = if ($env:BRAVE_REMOTE_HOST) { $env:BRAVE_REMOTE_HOST } else { "127.0.0.1" }
$remoteHome = Get-RemoteHome
$profileDir = Resolve-ProjectPath $(if ($env:BRAVE_REMOTE_PROFILE) { $env:BRAVE_REMOTE_PROFILE } else { Join-Path $remoteHome "profile" })
$pidFile = Join-Path $remoteHome "brave.pid"
$braveExe = Get-BraveExe

New-Item -ItemType Directory -Force -Path $remoteHome, $profileDir | Out-Null

if (Test-Path $pidFile) {
  $pidValue = (Get-Content $pidFile | Select-Object -First 1).Trim()
  if ($pidValue -and (Get-Process -Id ([int]$pidValue) -ErrorAction SilentlyContinue)) {
    Write-Output "Brave CDP is already running. PID: $pidValue"
    Write-Output "CDP: http://${hostName}:$port"
    exit 0
  }
}

if (Test-TcpListening $hostName $port) {
  throw "$port port is already listening."
}

$arguments = @(
  "--user-data-dir=$profileDir",
  "--remote-debugging-address=$hostName",
  "--remote-debugging-port=$port",
  "--proxy-bypass-list=127.0.0.1;localhost;*.local;100.64.0.0/10",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-features=CalculateNativeWinOcclusion",
  "--no-first-run",
  "--no-default-browser-check"
)

Write-Output "Starting Brave CDP: http://${hostName}:$port"
Write-Output "Profile: $profileDir"
$process = Start-Process -FilePath $braveExe -ArgumentList $arguments -PassThru
Set-Content -Path $pidFile -Value $process.Id

for ($i = 0; $i -lt 30; $i++) {
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "http://${hostName}:$port/json/version" -TimeoutSec 1 | Out-Null
    Write-Output "Ready: http://${hostName}:$port/json/version"
    exit 0
  } catch {
    Start-Sleep -Seconds 1
  }
}

throw "Brave started, but CDP did not respond within 30 seconds."
