# Makes Zebar start the moment you sign in, instead of waiting in the
# Windows startup-apps queue (the same trick Wallpaper Engine's
# "high priority" mode uses).
#
#   fast-start.ps1           set it up
#   fast-start.ps1 -Undo     put everything back
#
# What it does:
#   1. Adds a Task Scheduler task "\RetroStyle\Zebar fast start" that runs
#      Zebar at sign-in, with no delay, at normal priority, as you (not admin).
#   2. Switches off any other Zebar startup entry (Run key / Startup folder)
#      exactly like Task Manager's "Disable", so it doesn't start twice.
#      -Undo switches them back on.
param(
  [switch]$Undo,
  [string]$User,     # filled in automatically when the script elevates itself
  [string]$ZebarExe
)
$ErrorActionPreference = 'Stop'
$taskPath = '\RetroStyle\'
$taskName = 'Zebar fast start'

function Pause-Exit($code) {
  Write-Host ''
  Read-Host 'Press Enter to close' | Out-Null
  exit $code
}

# --- find Zebar (before elevating, while we can see your running copy) ---
if (-not $User) { $User = "$env:USERDOMAIN\$env:USERNAME" }
if (-not $Undo -and -not $ZebarExe) {
  $p = Get-Process zebar -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($p -and $p.Path) { $ZebarExe = $p.Path }
  if (-not $ZebarExe) {
    $ZebarExe = @(
      "$env:ProgramFiles\glzr.io\Zebar\zebar.exe",
      "${env:ProgramFiles(x86)}\glzr.io\Zebar\zebar.exe",
      "$env:LOCALAPPDATA\Programs\Zebar\zebar.exe",
      "$env:LOCALAPPDATA\Zebar\zebar.exe"
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
  }
  if (-not $ZebarExe) {
    Write-Host "Couldn't find zebar.exe. Start Zebar, then run this again." -ForegroundColor Yellow
    Pause-Exit 1
  }
}

# --- creating a sign-in task needs admin, so ask once (UAC prompt) ---
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-User', "`"$User`"")
  if ($Undo) { $argList += '-Undo' } else { $argList += @('-ZebarExe', "`"$ZebarExe`"") }
  try {
    Start-Process powershell.exe -Verb RunAs -ArgumentList $argList
  } catch {
    Write-Host 'Cancelled - nothing was changed.' -ForegroundColor Yellow
    Pause-Exit 1
  }
  exit 0
}

# --- other Zebar startup entries: disable/enable the way Task Manager does ---
# Task Manager keeps an on/off flag per entry under ...\Explorer\StartupApproved.
function Set-StartupEntries([bool]$enabled) {
  $sid = (New-Object Security.Principal.NTAccount($User)).Translate([Security.Principal.SecurityIdentifier]).Value
  $hkcu = "Registry::HKEY_USERS\$sid"
  $spots = @(
    @{ Run = "$hkcu\Software\Microsoft\Windows\CurrentVersion\Run"; Approved = "$hkcu\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" },
    @{ Run = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'; Approved = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' },
    @{ Run = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; Approved = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32' }
  )
  $flag = if ($enabled) { [byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) } else { [byte[]](@(3, 0, 0, 0) + [BitConverter]::GetBytes([DateTime]::Now.ToFileTime())) }
  $found = 0
  foreach ($s in $spots) {
    if (-not (Test-Path $s.Run)) { continue }
    $props = Get-ItemProperty $s.Run
    if (-not $props) { continue }
    foreach ($name in ($props.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' -and "$($_.Value)" -match 'zebar' }).Name) {
      if (-not (Test-Path $s.Approved)) { $null = New-Item -Path $s.Approved -Force }
      Set-ItemProperty -Path $s.Approved -Name $name -Value $flag -Type Binary
      Write-Host ("  {0} startup entry: {1}" -f ($(if ($enabled) { 're-enabled' } else { 'disabled' })), $name)
      $found++
    }
  }
  # Startup folder shortcuts
  $profileDir = (Get-CimInstance Win32_UserProfile | Where-Object SID -eq $sid).LocalPath
  $folders = @(
    @{ Dir = "$profileDir\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup"; Approved = "$hkcu\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder" },
    @{ Dir = "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp"; Approved = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' }
  )
  foreach ($f in $folders) {
    if (-not (Test-Path -LiteralPath $f.Dir)) { continue }
    foreach ($lnk in Get-ChildItem -LiteralPath $f.Dir -Filter '*zebar*') {
      if (-not (Test-Path $f.Approved)) { $null = New-Item -Path $f.Approved -Force }
      Set-ItemProperty -Path $f.Approved -Name $lnk.Name -Value $flag -Type Binary
      Write-Host ("  {0} startup shortcut: {1}" -f ($(if ($enabled) { 're-enabled' } else { 'disabled' })), $lnk.Name)
      $found++
    }
  }
  if (-not $found) { Write-Host '  (no other Zebar startup entries found)' }
}

try {
  if ($Undo) {
    Write-Host 'Removing Zebar fast start...'
    if (Get-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskPath $taskPath -TaskName $taskName -Confirm:$false
      Write-Host '  task removed'
    }
    Set-StartupEntries $true
    Write-Host ''
    Write-Host 'Done. Zebar is back to starting the normal way.' -ForegroundColor Green
    Pause-Exit 0
  }

  Write-Host "Setting up Zebar fast start for $User"
  Write-Host "  Zebar: $ZebarExe"
  $action = New-ScheduledTaskAction -Execute $ZebarExe -WorkingDirectory (Split-Path -Parent $ZebarExe)
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
  # Priority 4 = normal (tasks default to 7, below normal). No time limit,
  # runs on battery, and never starts a second copy.
  $settings = New-ScheduledTaskSettingsSet -Priority 4 -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable
  # Runs as you, not as admin (an elevated Zebar couldn't talk to normal apps)
  $principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskPath $taskPath -TaskName $taskName -Action $action -Trigger $trigger `
    -Settings $settings -Principal $principal -Force `
    -Description 'Starts Zebar immediately at sign-in (MyRetroStyle). Remove with fast-start.ps1 -Undo.' | Out-Null
  Write-Host '  task created: Task Scheduler > RetroStyle > Zebar fast start'
  Set-StartupEntries $false
  Write-Host ''
  Write-Host 'Done. Zebar will now start as soon as you sign in.' -ForegroundColor Green
  Write-Host 'To undo: run "Zebar fast start - undo.cmd".'
  Pause-Exit 0
} catch {
  Write-Host ''
  Write-Host ('Something went wrong: ' + $_) -ForegroundColor Red
  Pause-Exit 1
}
