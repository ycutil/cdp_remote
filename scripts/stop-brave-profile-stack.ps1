param([string]$Profile)
$ErrorActionPreference = "Stop"

if (!$Profile) { throw "Usage: stop-brave-profile-stack.ps1 <profile>" }

& "$PSScriptRoot\stop-brave-profile-gateway.ps1" $Profile
& "$PSScriptRoot\stop-brave-profile.ps1" $Profile
