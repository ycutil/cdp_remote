$ErrorActionPreference = "Stop"

function Get-RootDir {
  return (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
}

function Resolve-ProjectPath {
  param([string]$PathValue)
  if ([string]::IsNullOrWhiteSpace($PathValue)) { return $PathValue }
  if ([System.IO.Path]::IsPathRooted($PathValue)) { return $PathValue }
  return (Join-Path (Get-RootDir) $PathValue)
}

function Load-RootEnv {
  $envPath = Join-Path (Get-RootDir) ".env"
  if (!(Test-Path $envPath)) { return }

  foreach ($line in Get-Content $envPath) {
    $trimmed = $line.Trim()
    if (!$trimmed -or $trimmed.StartsWith("#")) { continue }
    if ($trimmed -notmatch "^([A-Za-z_][A-Za-z0-9_]*)=(.*)$") { continue }

    $key = $Matches[1]
    if ([Environment]::GetEnvironmentVariable($key, "Process")) { continue }

    $value = $Matches[2].Trim()
    if (
      ($value.StartsWith('"') -and $value.EndsWith('"')) -or
      ($value.StartsWith("'") -and $value.EndsWith("'"))
    ) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    [Environment]::SetEnvironmentVariable($key, $value, "Process")
  }
}

function Get-ProfilesConfigPath {
  $pathValue = if ($env:BRAVE_PROFILES_CONFIG) { $env:BRAVE_PROFILES_CONFIG } else { ".brave-profiles" }
  return (Resolve-ProjectPath $pathValue)
}

function Get-RemoteHome {
  $pathValue = if ($env:BRAVE_REMOTE_HOME) { $env:BRAVE_REMOTE_HOME } else { ".brave-remote" }
  return (Resolve-ProjectPath $pathValue)
}

function Get-ProfilesHome {
  $pathValue = if ($env:BRAVE_PROFILES_HOME) { $env:BRAVE_PROFILES_HOME } else { Join-Path (Get-RemoteHome) "profiles" }
  return (Resolve-ProjectPath $pathValue)
}

function Assert-ProfileName {
  param([string]$Name)
  if ($Name -notmatch "^[A-Za-z0-9._-]+$") {
    throw "Invalid profile name: $Name"
  }
}

function Get-ManagedProfiles {
  $configPath = Get-ProfilesConfigPath
  if (!(Test-Path $configPath)) {
    throw "Profile config not found: $configPath. Run: copy .brave-profiles.example .brave-profiles"
  }

  $profiles = @()
  foreach ($line in Get-Content $configPath) {
    if ([string]::IsNullOrWhiteSpace($line) -or $line.TrimStart().StartsWith("#")) { continue }
    $parts = $line.Split("|")
    $name = $parts[0].Trim()
    if (!$name) { continue }

    $profiles += [pscustomobject]@{
      Name = $name
      CdpPort = [int]$parts[1].Trim()
      GatewayPort = [int]$parts[2].Trim()
      Proxy = $(if ($parts.Length -gt 3 -and $parts[3].Trim()) { $parts[3].Trim() } else { "direct" })
      StartUrl = $(if ($parts.Length -gt 4) { $parts[4].Trim() } else { "" })
    }
  }
  return $profiles
}

function Get-ManagedProfile {
  param([string]$Name)
  Assert-ProfileName $Name
  $profile = Get-ManagedProfiles | Where-Object { $_.Name -eq $Name } | Select-Object -First 1
  if (!$profile) { throw "Profile not found: $Name" }

  $cdpHost = if ($env:BRAVE_PROFILES_CDP_HOST) { $env:BRAVE_PROFILES_CDP_HOST } else { "127.0.0.1" }
  $profileHome = Join-Path (Get-ProfilesHome) $profile.Name
  $userDataDir = Join-Path $profileHome "user-data"

  $profile | Add-Member -NotePropertyName CdpHost -NotePropertyValue $cdpHost -Force
  $profile | Add-Member -NotePropertyName CdpOrigin -NotePropertyValue "http://${cdpHost}:$($profile.CdpPort)" -Force
  $profile | Add-Member -NotePropertyName ProfileHome -NotePropertyValue $profileHome -Force
  $profile | Add-Member -NotePropertyName UserDataDir -NotePropertyValue $userDataDir -Force
  $profile | Add-Member -NotePropertyName BravePidFile -NotePropertyValue (Join-Path $profileHome "brave.pid") -Force
  $profile | Add-Member -NotePropertyName GatewayPidFile -NotePropertyValue (Join-Path $profileHome "gateway.pid") -Force
  $profile | Add-Member -NotePropertyName GatewayLogFile -NotePropertyValue (Join-Path $profileHome "gateway.log") -Force
  return $profile
}

function Get-BraveExe {
  if ($env:BRAVE_BIN -and (Test-Path $env:BRAVE_BIN)) { return $env:BRAVE_BIN }

  $candidates = @()
  if ($env:ProgramFiles) {
    $candidates += (Join-Path $env:ProgramFiles "BraveSoftware\Brave-Browser\Application\brave.exe")
  }
  if (${env:ProgramFiles(x86)}) {
    $candidates += (Join-Path ${env:ProgramFiles(x86)} "BraveSoftware\Brave-Browser\Application\brave.exe")
  }
  if ($env:LOCALAPPDATA) {
    $candidates += (Join-Path $env:LOCALAPPDATA "BraveSoftware\Brave-Browser\Application\brave.exe")
  }

  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }

  $command = Get-Command brave.exe -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  throw "Brave executable not found. Set BRAVE_BIN in .env."
}

function Test-TcpListening {
  param([string]$HostName, [int]$Port)
  $target = if ($HostName -eq "0.0.0.0") { "127.0.0.1" } else { $HostName }
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $result = $client.BeginConnect($target, $Port, $null, $null)
    if (!$result.AsyncWaitHandle.WaitOne(600)) { return $false }
    $client.EndConnect($result)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

function Stop-PidFileProcess {
  param([string]$PidFile, [string]$Label)
  if (!(Test-Path $PidFile)) {
    Write-Output "$Label PID file not found."
    return
  }

  $pidValue = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
  if ($pidValue) {
    $process = Get-Process -Id ([int]$pidValue) -ErrorAction SilentlyContinue
    if ($process) {
      Write-Output "Stopping $Label. PID: $pidValue"
      Stop-Process -Id ([int]$pidValue) -Force -ErrorAction SilentlyContinue
    } else {
      Write-Output "$Label PID $pidValue is not running."
    }
  }
  Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}

function New-Token {
  $bytes = [byte[]]::new(18)
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  return [Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}
