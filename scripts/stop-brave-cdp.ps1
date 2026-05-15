$ErrorActionPreference = "Stop"
. "$PSScriptRoot\lib\brave-profiles.ps1"

Load-RootEnv
$remoteHome = Get-RemoteHome
$profileDir = Resolve-ProjectPath $(if ($env:BRAVE_REMOTE_PROFILE) { $env:BRAVE_REMOTE_PROFILE } else { Join-Path $remoteHome "profile" })
$pidFile = Join-Path $remoteHome "brave.pid"

Stop-PidFileProcess -PidFile $pidFile -Label "Brave CDP"

$processes = Get-CimInstance Win32_Process -Filter "name = 'brave.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains("--user-data-dir=$profileDir") }

foreach ($process in $processes) {
  Write-Output "Stopping remaining Brave profile process. PID: $($process.ProcessId)"
  Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
}

Write-Output "Done"
