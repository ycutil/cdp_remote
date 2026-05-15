param([string]$Profile)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\lib\brave-profiles.ps1"

if (!$Profile) { throw "Usage: stop-brave-profile-gateway.ps1 <profile>" }

Load-RootEnv
$profileConfig = Get-ManagedProfile $Profile
Stop-PidFileProcess -PidFile $profileConfig.GatewayPidFile -Label "'$($profileConfig.Name)' gateway"
