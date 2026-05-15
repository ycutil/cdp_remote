param([string]$Profile)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\lib\brave-profiles.ps1"

Load-RootEnv

function Stop-OneProfile {
  param([string]$Name)
  $profileConfig = Get-ManagedProfile $Name
  Stop-PidFileProcess -PidFile $profileConfig.BravePidFile -Label "'$($profileConfig.Name)' Brave profile"

  $processes = Get-CimInstance Win32_Process -Filter "name = 'brave.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains("--user-data-dir=$($profileConfig.UserDataDir)") }

  foreach ($process in $processes) {
    Write-Output "Stopping remaining '$($profileConfig.Name)' Brave process. PID: $($process.ProcessId)"
    Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

if (!$Profile -or $Profile -eq "--all") {
  foreach ($item in Get-ManagedProfiles) {
    Stop-OneProfile $item.Name
  }
} else {
  Stop-OneProfile $Profile
}
