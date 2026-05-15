$ErrorActionPreference = "Stop"
. "$PSScriptRoot\lib\brave-profiles.ps1"

Load-RootEnv
$remoteHome = Get-RemoteHome
$pidFile = Join-Path $remoteHome "gateway.pid"

Stop-PidFileProcess -PidFile $pidFile -Label "Brave tab gateway"
