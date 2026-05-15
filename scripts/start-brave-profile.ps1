param([string]$Profile)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\lib\brave-profiles.ps1"

if (!$Profile) { throw "Usage: start-brave-profile.ps1 <profile>" }

Load-RootEnv
$profileConfig = Get-ManagedProfile $Profile
$braveExe = Get-BraveExe

New-Item -ItemType Directory -Force -Path $profileConfig.ProfileHome, $profileConfig.UserDataDir | Out-Null

if (Test-Path $profileConfig.BravePidFile) {
  $pidValue = (Get-Content $profileConfig.BravePidFile | Select-Object -First 1).Trim()
  if ($pidValue -and (Get-Process -Id ([int]$pidValue) -ErrorAction SilentlyContinue)) {
    Write-Output "'$($profileConfig.Name)' profile is already running. PID: $pidValue"
    Write-Output "CDP: $($profileConfig.CdpOrigin)"
    exit 0
  }
}

if (Test-TcpListening $profileConfig.CdpHost $profileConfig.CdpPort) {
  throw "$($profileConfig.CdpPort) port is already listening."
}

$arguments = @(
  "--user-data-dir=$($profileConfig.UserDataDir)",
  "--remote-debugging-address=$($profileConfig.CdpHost)",
  "--remote-debugging-port=$($profileConfig.CdpPort)",
  "--proxy-bypass-list=127.0.0.1;localhost;*.local;100.64.0.0/10",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-features=CalculateNativeWinOcclusion",
  "--no-first-run",
  "--no-default-browser-check"
)

if ($profileConfig.Proxy -and $profileConfig.Proxy -notin @("direct", "none")) {
  $arguments += "--proxy-server=$($profileConfig.Proxy)"
} else {
  $arguments += "--no-proxy-server"
}

if ($profileConfig.StartUrl) {
  $arguments += $profileConfig.StartUrl
}

Write-Output "Starting Brave profile: $($profileConfig.Name)"
Write-Output "Profile path: $($profileConfig.UserDataDir)"
Write-Output "CDP: $($profileConfig.CdpOrigin)"
Write-Output "Proxy: $($profileConfig.Proxy)"

$process = Start-Process -FilePath $braveExe -ArgumentList $arguments -PassThru
Set-Content -Path $profileConfig.BravePidFile -Value $process.Id

for ($i = 0; $i -lt 30; $i++) {
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "$($profileConfig.CdpOrigin)/json/version" -TimeoutSec 1 | Out-Null
    Write-Output "Ready: $($profileConfig.CdpOrigin)/json/version"
    exit 0
  } catch {
    Start-Sleep -Seconds 1
  }
}

throw "Brave started, but CDP did not respond within 30 seconds."
