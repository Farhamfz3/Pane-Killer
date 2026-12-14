# Installs a Pane Killer update (started by helper.ps1's `updapply`, in its
# own hidden PowerShell, after the new release was downloaded, checked and
# unpacked into -Staged). Everything here runs after Zebar has closed:
#
#   1. close Zebar; the helpers notice and tidy up (taskbar, Windows'
#      notification pop-ups); anything left after 8 s is stopped and the
#      tidying is done here instead
#   2. every file the update will touch is copied to -Backup first
#   3. the new files are copied over the pack (release-files.txt lists
#      them); files the last release had and this one doesn't are removed.
#      Nothing else in the folder is touched (your config.json, a .git
#      folder, anything you added).
#   4. if anything fails, the backup is put back
#   5. the result goes to -Result (the bar reads it on the next start), and
#      Zebar is started again (through the "Run as administrator" task if
#      that's on, else with your normal rights)
#
# A copy of this script runs from %LOCALAPPDATA%\RetroBar\update, not from
# the pack, since the pack is what gets replaced.
param(
  [string]$Pack,
  [string]$Staged,
  [string]$Backup,
  [string]$Result,
  [string]$Dll,
  [string]$ZebarExe,
  [string]$From,
  [string]$To,
  [switch]$ViaTask
)
$ErrorActionPreference = 'Stop'
$gate = New-Object System.Threading.Mutex($false, 'Local\PaneKillerRestart')
if (-not $gate.WaitOne(0)) { exit }

$log = Join-Path (Split-Path -Parent $Result) 'update.log'
function Log($m) { try { Add-Content -LiteralPath $log -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $m) } catch {} }
function WriteResult($ok, $msg) {
  $o = @{ ok = [bool]$ok; from = $From; to = $To; error = $msg; at = (Get-Date).ToString('s') }
  try { ($o | ConvertTo-Json) | Set-Content -LiteralPath $Result -Encoding UTF8 } catch {}
}
function ReadList($file) {
  if (-not (Test-Path -LiteralPath $file)) { return @() }
  @(Get-Content -LiteralPath $file | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') -and $_ -notmatch '(^|[\\/])\.\.([\\/]|$)' -and -not [IO.Path]::IsPathRooted($_) })
}

Log ('update ' + $From + ' -> ' + $To)

# ---- 1. close Zebar ----
Start-Sleep -Milliseconds 500
Get-Process -Name zebar -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$deadline = (Get-Date).AddSeconds(8)
do {
  Start-Sleep -Milliseconds 400
  $left = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*helper.ps1*-token*' })
} while ($left.Count -gt 0 -and (Get-Date) -lt $deadline)
foreach ($p in $left) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
if ($Dll -and (Test-Path -LiteralPath $Dll)) {
  try {
    Add-Type -Path $Dll
    [RetroBar.Pulse]::SetTaskbarHidden($false)
    [RetroBar.Win]::SetAutoHide($false)
    [RetroBar.Win]::ShowTaskbar()
    [RetroBar.Win]::RestoreWorkArea()
    $null = [RetroBar.Banners]::Set($false)
  } catch { Log ('tidy-up: ' + $_) }
}
# (files can stay locked for a moment after their process ends)
Start-Sleep -Milliseconds 600

# ---- 2-4. swap the files ----
$newList = @(ReadList (Join-Path $Staged 'release-files.txt'))
$oldList = @(ReadList (Join-Path $Pack 'release-files.txt'))
$ok = $false
$err = $null
$created = New-Object System.Collections.Generic.List[string]
try {
  if ($newList.Count -lt 5) { throw 'The update is missing its file list.' }
  foreach ($rel in $newList) { if (-not (Test-Path -LiteralPath (Join-Path $Staged $rel))) { throw ('The update is missing ' + $rel + '.') } }
  if (Test-Path -LiteralPath $Backup) { Remove-Item -LiteralPath $Backup -Recurse -Force }
  $null = New-Item -ItemType Directory -Force -Path $Backup
  $touched = @(@($newList) + @($oldList) + @('release-files.txt') | Sort-Object -Unique)
  foreach ($rel in $touched) {
    $src = Join-Path $Pack $rel
    if (Test-Path -LiteralPath $src -PathType Leaf) {
      $dst = Join-Path $Backup $rel
      $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst)
      Copy-Item -LiteralPath $src -Destination $dst -Force
    }
  }
  Log ('backed up ' + $touched.Count + ' paths')
  foreach ($rel in @(@($newList) + @('release-files.txt'))) {
    $dst = Join-Path $Pack $rel
    if (-not (Test-Path -LiteralPath $dst)) { $created.Add($rel) }
    $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst)
    $tries = 0
    while ($true) {
      try { Copy-Item -LiteralPath (Join-Path $Staged $rel) -Destination $dst -Force; break }
      catch { $tries++; if ($tries -ge 10) { throw }; Start-Sleep -Milliseconds 500 }
    }
  }
  $newSet = @{}
  foreach ($rel in $newList) { $newSet[$rel.ToLowerInvariant().Replace('/', '\')] = $true }
  foreach ($rel in $oldList) {
    if ($newSet.ContainsKey($rel.ToLowerInvariant().Replace('/', '\'))) { continue }
    $gone = Join-Path $Pack $rel
    if (Test-Path -LiteralPath $gone -PathType Leaf) {
      Remove-Item -LiteralPath $gone -Force
      # and its folder, if that leaves it empty
      $dir = Split-Path -Parent $gone
      while ($dir -and $dir.Length -gt $Pack.Length -and (Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force)) {
        Remove-Item -LiteralPath $dir -Force
        $dir = Split-Path -Parent $dir
      }
    }
  }
  $ok = $true
  Log 'files swapped'
} catch {
  $err = [string]$_
  Log ('failed: ' + $err + '; putting the old files back')
  try {
    foreach ($f in @(Get-ChildItem -LiteralPath $Backup -Recurse -File -ErrorAction SilentlyContinue)) {
      $rel = $f.FullName.Substring($Backup.TrimEnd('\').Length + 1)
      $dst = Join-Path $Pack $rel
      $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst)
      Copy-Item -LiteralPath $f.FullName -Destination $dst -Force
    }
    foreach ($rel in $created) { Remove-Item -LiteralPath (Join-Path $Pack $rel) -Force -ErrorAction SilentlyContinue }
    Log 'old files put back'
  } catch { Log ('putting back failed: ' + $_) }
}
WriteResult $ok $err
try { Remove-Item -LiteralPath $Staged -Recurse -Force -ErrorAction SilentlyContinue } catch {}

# ---- 5. start Zebar again ----
Start-Sleep -Milliseconds 400
$started = $false
if ($ViaTask) {
  & schtasks.exe /run /tn '\PaneKiller\Pane Killer' *> $null
  $started = ($LASTEXITCODE -eq 0)
}
if (-not $started -and $ZebarExe -and (Test-Path -LiteralPath $ZebarExe)) {
  # through Explorer, so Zebar comes back with your normal rights
  Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('"' + $ZebarExe + '"')
  $started = $true
}
Log ('zebar started: ' + $started)
