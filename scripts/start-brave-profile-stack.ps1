param([string]$Profile)
$ErrorActionPreference = "Stop"

if (!$Profile) { throw "Usage: start-brave-profile-stack.ps1 <profile>" }

& "$PSScriptRoot\start-brave-profile.ps1" $Profile
& "$PSScriptRoot\start-brave-profile-gateway.ps1" $Profile
