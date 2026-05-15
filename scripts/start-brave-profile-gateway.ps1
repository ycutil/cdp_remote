param([string]$Profile)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\lib\brave-profiles.ps1"

if (!$Profile) { throw "Usage: start-brave-profile-gateway.ps1 <profile>" }

Load-RootEnv
$profileConfig = Get-ManagedProfile $Profile

$env:BRAVE_REMOTE_HOME = $profileConfig.ProfileHome
$env:BRAVE_PROFILE_NAME = $profileConfig.Name
$env:BRAVE_CDP_ORIGIN = $profileConfig.CdpOrigin
$env:BRAVE_GATEWAY_PORT = [string]$profileConfig.GatewayPort
$env:BRAVE_GATEWAY_LOG = $profileConfig.GatewayLogFile

& "$PSScriptRoot\start-brave-tab-control.ps1"
