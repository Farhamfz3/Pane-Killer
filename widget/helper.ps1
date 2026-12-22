# Background helper for the retro bar (started by index.html).
#  - reports where the cursor is (ZONE:top|near|out) and the app you're
#    using (APP:<name>) on stdout
#  - runs a small local server for app volumes, Wi-Fi and Bluetooth and
#    prints PORT:<n> once it's up
#  - exits on its own when the bar's window closes or Zebar quits
param([string]$title, [string]$token, [string]$mode = 'bar')
$ProgressPreference = 'SilentlyContinue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
# A small log file per widget (%LOCALAPPDATA%\RetroBar\logs\<mode>.log), so
# problems that happen while nobody is watching can be looked at later.
$logFile = $null
try {
  $logDir = Join-Path $env:LOCALAPPDATA 'RetroBar\logs'
  $null = New-Item -ItemType Directory -Force -Path $logDir
  $logFile = Join-Path $logDir ($mode + '.log')
} catch {}
function FileLog($s) {
  if (-not $logFile) { return }
  # one writer for the whole helper once the compiled part is loaded (its
  # background threads log too), so lines never get mixed or lost
  if ($script:logViaPulse) { try { [RetroBar.Pulse]::Say('LOG:' + $s); return } catch {} }
  try {
    $fi = [IO.FileInfo]$logFile
    if ($fi.Exists -and $fi.Length -gt 524288) { Move-Item -LiteralPath $logFile -Destination ($logFile + '.old') -Force }
    [IO.File]::AppendAllText($logFile, (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' [' + $PID + '] ' + $s + "`r`n")
  } catch {}
}
# Problem cards (shown by the notifications widget). Held back for the
# first few seconds after starting, until the widgets are listening.
$script:cards = New-Object System.Collections.ArrayList
$script:helperStart = Get-Date
function Card($title, $detail, $key) {
  $line = 'CARD:' + (@{ title = [string]$title; detail = [string]$detail; key = [string]$key } | ConvertTo-Json -Compress)
  if (((Get-Date) - $script:helperStart).TotalSeconds -lt 8) { [void]$script:cards.Add($line) } else { Say $line }
}
function Say($s) {
  $t = [string]$s; if ($t.StartsWith('LOG:')) { FileLog $t.Substring(4) }
  try { [Console]::Out.WriteLine($s); [Console]::Out.Flush() } catch { FileLog 'stdout closed (Zebar went away); stopping'; exit }
}
FileLog ('helper starting (' + $mode + ')')
# old files from earlier versions of Pane Killer (logs now live in
# %LOCALAPPDATA%\RetroBar\logs)
if ($mode -eq 'bar') {
  $packDir = Split-Path -Parent $here
  foreach ($old in @('widget\debug.log', 'widget\helper.log', 'widget\README.md', 'dock\debug.log', 'dock\helper.log', 'notify\debug.log', 'notify\helper.log', 'search\debug.log', 'search\helper.log')) {
    $f = Join-Path $packDir $old
    if (Test-Path -LiteralPath $f) {
      try { Remove-Item -LiteralPath $f -Force -ErrorAction Stop; FileLog ('removed old file ' + $old) } catch { FileLog ('couldn''t remove old file ' + $old + ': ' + $_) }
    }
  }
}
Add-Type -AssemblyName System.Windows.Forms
$N = $null      # small Win32 calls (from the compiled DLL below)
$parentId = 0

# ---------- extras: local server + app volumes ----------
$extras = $false
try {
  # Compiling RetroBar.cs takes a few seconds and all four widgets do it at
  # sign-in, so keep a compiled copy (rebuilt only when the .cs changes).
  $cs = Join-Path $here 'RetroBar.cs'
  $refs = 'System.Drawing', 'System.Windows.Forms', 'System.Xml', 'System.Management', 'System.Security'
  $loaded = $false
  try {
    $cacheDir = Join-Path $env:LOCALAPPDATA 'RetroBar'
    $hash = (Get-FileHash -LiteralPath $cs -Algorithm SHA256).Hash.Substring(0, 16)
    $dll = Join-Path $cacheDir ("RetroBar-" + $hash + ".dll")
    # only one widget builds at a time; the others wait and reuse its result
    $buildLock = New-Object System.Threading.Mutex($false, 'Local\RetroBarBuild')
    $haveLock = $false
    if (-not (Test-Path -LiteralPath $dll)) {
      try { $haveLock = $buildLock.WaitOne(60000) } catch [System.Threading.AbandonedMutexException] { $haveLock = $true }
    }
    if (-not (Test-Path -LiteralPath $dll)) {
      $null = New-Item -ItemType Directory -Force -Path $cacheDir
      $tmp = Join-Path $cacheDir ("build-" + [guid]::NewGuid().ToString('N') + ".dll")
      # build in a separate process so this one only ever loads the finished file
      $q = { param($v) "'" + $v.Replace("'", "''") + "'" }
      $build = "Add-Type -Path " + (& $q $cs) + " -ReferencedAssemblies " + ($refs -join ', ') + " -OutputAssembly " + (& $q $tmp) + " -OutputType Library -ErrorAction Stop"
      $buildLog = Join-Path $cacheDir 'build-errors.txt'
      & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command $build *> $buildLog
      if (Test-Path -LiteralPath $tmp) {
        # several helpers may race here; whoever renames first wins
        try { Move-Item -LiteralPath $tmp -Destination $dll -ErrorAction Stop } catch { Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue }
        # tidy up builds of older versions (ones still in use just stay)
        Get-ChildItem -LiteralPath $cacheDir -Filter 'RetroBar-*.dll' -ErrorAction SilentlyContinue |
          Where-Object { $_.FullName -ne $dll } | Remove-Item -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $buildLog -ErrorAction SilentlyContinue
      }
    }
    if ($haveLock) { $buildLock.ReleaseMutex(); $haveLock = $false }
    if (Test-Path -LiteralPath $dll) {
      Add-Type -Path $dll -ErrorAction Stop
      $loaded = $true
    } else {
      # The new version didn't build. Keep running on the last version that
      # did (some newer features won't work), and say why it failed.
      $why = ''
      try { $why = ((Get-Content -LiteralPath (Join-Path $cacheDir 'build-errors.txt') -ErrorAction Stop) | Where-Object { $_ -match 'error|\(\d+\)' } | Select-Object -First 3) -join ' | ' } catch {}
      FileLog ('new helper code did not build: ' + $why)
      $old = Get-ChildItem -LiteralPath $cacheDir -Filter 'RetroBar-*.dll' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($old) {
        Add-Type -Path $old.FullName -ErrorAction Stop
        $loaded = $true
        $script:buildFailed = $why
        FileLog ('running on the previous build instead: ' + $old.Name)
      }
    }
  } catch {
    if ($haveLock) { try { $buildLock.ReleaseMutex() } catch {} }
    Say ("LOG:cached build unavailable, compiling instead: " + $_)
  }
  if (-not $loaded) { Add-Type -Path $cs -ReferencedAssemblies $refs -ErrorAction Stop }
  $N = [RetroBar.Native]
  # (one line each: a previous build may not have these yet)
  try { if ($logFile) { [RetroBar.Pulse]::LogFile = $logFile; $script:logViaPulse = $true } } catch {}
  # Work in real screen pixels (needed for the dock's window clipping and
  # the reserved screen area).
  $null = $N::SetProcessDPIAware()
  $port = [RetroBar.Server]::Start($token, $title)
  $extras = $true
  Say ("PORT:" + $port)
  if ($script:buildFailed -and $mode -eq 'bar') {
    Card 'Pane Killer couldn''t finish updating itself' ('It''s running on its previous version, so some new features won''t work yet. Details: ' + $script:buildFailed) 'build-failed'
  }
} catch {
  $msg = ($Error | Select-Object -First 6 | ForEach-Object { $_.ToString() }) -join ' | '
  Say ("LOG:extras failed: " + $msg)
}

# Without the DLL, compile just the few calls the loops below need.
if (-not $N) {
  try {
    $sig = '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);'
    Add-Type -MemberDefinition $sig -Name W -Namespace Z
    $N = [Z.W]
    $null = $N::SetProcessDPIAware()
  } catch {}
}
# who started us (to quit when Zebar goes away)
if ($extras) { $parentId = [RetroBar.Native]::ParentId() }
if (-not $parentId) { try { $parentId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId } catch {} }

# ---------- search: file index + Windows key ----------
$lastPresses = 0
if ($extras -and $mode -eq 'search') {
  try { [RetroBar.FileIndex]::Start() } catch { Say ("LOG:file index failed: " + $_.Exception.Message) }
  try {
    if ($parentId) { [RetroBar.KeyHook]::ZebarPid = [uint32]$parentId }
    if ([RetroBar.KeyHook]::Install()) { Say 'LOG:windows key hooked' } else { Say 'LOG:windows key hook failed' }
  } catch { Say ("LOG:windows key hook failed: " + $_.Exception.Message) }
}

# ---------- Wi-Fi / Bluetooth radios (Windows Runtime) ----------
$winrt = $false
$radios = @()
# only the menu bar has Wi-Fi / Bluetooth menus
if ($mode -eq 'bar') { try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]
  function StartTask($op, $type) { $asTask.MakeGenericMethod($type).Invoke($null, @($op)) }
  function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $t.Wait(8000); $t.Result }
  $null = [Windows.Devices.Radios.Radio, Windows.System.Devices, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Radios.RadioAccessStatus, Windows.System.Devices, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Radios.RadioState, Windows.System.Devices, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Bluetooth.BluetoothDevice, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Bluetooth.BluetoothLEDevice, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DeviceInformationCollection, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DevicePairingResult, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DeviceUnpairingResult, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
  $null = Await ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus])
  $radios = @(Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]))
  $winrt = $true
} catch {
  Say ("LOG:radios unavailable: " + $_.Exception.Message)
} }

function Radio($kind) {
  if (-not $winrt) { return $null }
  $radios | Where-Object { "$($_.Kind)" -eq $kind } | Select-Object -First 1
}
function RadioState($kind) {
  $r = Radio $kind
  if (-not $r) { return 'none' }
  if ("$($r.State)" -eq 'On') { 'on' } else { 'off' }
}
function SetRadio($kind, $on) {
  $r = Radio $kind
  if (-not $r) { return $false }
  $st = if ($on) { [Windows.Devices.Radios.RadioState]::On } else { [Windows.Devices.Radios.RadioState]::Off }
  $res = Await ($r.SetStateAsync($st)) ([Windows.Devices.Radios.RadioAccessStatus])
  "$res" -eq 'Allowed'
}

# When Windows last connected to a paired device (ms since 1970, 0 if it
# doesn't say): its Bluetooth service keeps "LastConnected" (or at least
# "LastSeen") per device address, as a FILETIME. The menu lists the most
# recently connected first (and remembers what it saw itself, too).
function BtLastConnected($address) {
  if (-not $address) { return 0 }
  $key = 'HKLM:\SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Devices\' + $address
  foreach ($name in @('LastConnected', 'LastSeen')) {
    try {
      $v = (Get-ItemProperty -LiteralPath $key -Name $name -ErrorAction Stop).$name
      $ft = $null
      if ($v -is [byte[]] -and $v.Length -ge 8) { $ft = [BitConverter]::ToInt64($v, 0) }
      elseif ($null -ne $v) { $ft = [int64]$v }
      if ($ft -gt 0) { return [int64](([DateTime]::FromFileTimeUtc($ft) - [DateTime]'1970-01-01').TotalMilliseconds) }
    } catch {}
  }
  0
}

$pairedObjs = @{}
function BtDevices {
  $out = @(); $seen = @{}
  $script:pairedObjs = @{}
  $kinds = @(
    @([Windows.Devices.Bluetooth.BluetoothDevice], 'classic'),
    @([Windows.Devices.Bluetooth.BluetoothLEDevice], 'le')
  )
  foreach ($k in $kinds) {
    try {
      $type = $k[0]
      $sel = $type::GetDeviceSelectorFromPairingState($true)
      $list = Await ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($sel)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
      foreach ($d in $list) {
        if (-not $d.Name -or $seen[$d.Name]) { continue }
        $connected = $false; $address = ''; $isAudio = $false; $major = ''
        try {
          $dev = Await ($type::FromIdAsync($d.Id)) ($type)
          $connected = ("$($dev.ConnectionStatus)" -eq 'Connected')
          try { $address = '{0:x12}' -f [uint64]$dev.BluetoothAddress } catch {}
          if ($k[1] -eq 'classic') {
            try { $major = "$($dev.ClassOfDevice.MajorClass)" } catch {}
            $isAudio = ($major -eq 'AudioVideo')
          } else {
            try { $major = "$($dev.Appearance.Category)" } catch {}
          }
          $dev.Dispose()
        } catch {}
        $seen[$d.Name] = $true
        $script:pairedObjs[$d.Id] = $d
        $out += [pscustomobject]@{ id = $d.Id; name = $d.Name; connected = $connected; kind = $k[1]; address = $address; audio = $isAudio; type = $major; last = (BtLastConnected $address) }
      }
    } catch {}
  }
  $out
}

# Looking for new devices runs in the background; the menu asks every
# second or so and gets whatever has turned up.
$scanTasks = $null; $scanFound = @{}; $scanObjs = @{}; $scanAsked = [DateTime]::MinValue
function BtScan($restart) {
  $script:scanAsked = Get-Date
  if ($restart) { $script:scanFound = @{}; $script:scanObjs = @{} }
  if ($script:scanTasks) {
    $done = $true
    foreach ($t in $script:scanTasks) { if (-not $t.IsCompleted) { $done = $false } }
    if ($done) {
      foreach ($t in $script:scanTasks) {
        if ("$($t.Status)" -ne 'RanToCompletion') { continue }
        foreach ($d in $t.Result) {
          if (-not $d.Name -or $d.Pairing.IsPaired) { continue }
          $dup = $false
          foreach ($v in $script:scanFound.Values) { if ($v.name -eq $d.Name) { $dup = $true } }
          if ($dup -and -not $script:scanFound.ContainsKey($d.Id)) { continue }
          $script:scanObjs[$d.Id] = $d
          $script:scanFound[$d.Id] = [pscustomobject]@{ id = $d.Id; name = $d.Name; canPair = [bool]$d.Pairing.CanPair }
        }
      }
      $script:scanTasks = $null
    }
  }
  if (-not $script:scanTasks) {
    $tasks = @()
    foreach ($type in @([Windows.Devices.Bluetooth.BluetoothDevice], [Windows.Devices.Bluetooth.BluetoothLEDevice])) {
      try {
        $sel = $type::GetDeviceSelectorFromPairingState($false)
        $tasks += StartTask ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($sel)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
      } catch {}
    }
    $script:scanTasks = $tasks
  }
  [pscustomobject]@{ devices = @($script:scanFound.Values | Sort-Object name) }
}
$pairTask = $null
function BtPair($id) {
  $d = $script:scanObjs[$id]
  if (-not $d) { return [pscustomobject]@{ ok = $false; error = 'gone' } }
  try {
    $script:pairTask = StartTask ($d.Pairing.PairAsync()) ([Windows.Devices.Enumeration.DevicePairingResult])
    return [pscustomobject]@{ ok = $true; pending = $true }
  } catch { return [pscustomobject]@{ ok = $false; error = 'failed' } }
}
function BtPairStatus {
  $t = $script:pairTask
  if (-not $t) { return [pscustomobject]@{ pending = $false; ok = $false; status = 'none' } }
  if (-not $t.IsCompleted) { return [pscustomobject]@{ pending = $true } }
  $script:pairTask = $null
  $st = 'Failed'
  if ("$($t.Status)" -eq 'RanToCompletion') { $st = "$($t.Result.Status)" }
  [pscustomobject]@{ pending = $false; ok = ($st -eq 'Paired' -or $st -eq 'AlreadyPaired'); status = $st }
}
function BtRemove($id) {
  $d = $script:pairedObjs[$id]
  if (-not $d) { $null = BtDevices; $d = $script:pairedObjs[$id] }
  if (-not $d) { return [pscustomobject]@{ ok = $false } }
  try {
    $r = Await ($d.Pairing.UnpairAsync()) ([Windows.Devices.Enumeration.DeviceUnpairingResult])
    $st = "$($r.Status)"
    return [pscustomobject]@{ ok = ($st -eq 'Unpaired' -or $st -eq 'AlreadyUnpaired'); status = $st }
  } catch { return [pscustomobject]@{ ok = $false } }
}

# ---------- the playing song's cover ----------
# Windows' media sessions (the same ones its volume pop-up shows) carry the
# cover art; Zebar's media provider doesn't pass it on, so it's read here.
$mediaMgr = $null
$artLast = @{ key = ''; url = $null }
function MediaArt($id, $key, $size) {
  if ($key -and $key -eq $script:artLast.key) { return $script:artLast.url }
  if (-not (Get-Command Await -ErrorAction SilentlyContinue)) {
    if (-not $script:artWhyFor) { $script:artWhyFor = '-'; Say 'LOG:cover art: Windows Runtime isn''t available in this helper' }
    return $null
  }
  $url = $null
  $why = ''
  try {
    if (-not $script:mediaMgr) {
      $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
      $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
      $null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
      $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
      $script:mediaMgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    }
    $sess = $null
    foreach ($x in @($script:mediaMgr.GetSessions())) { if ($x.SourceAppUserModelId -eq $id) { $sess = $x; break } }
    if (-not $sess) { $sess = $script:mediaMgr.GetCurrentSession() }
    if ($sess) {
      $props = Await ($sess.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      $thumb = $props.Thumbnail
      if (-not $thumb) { $why = 'the app gave no cover' }
      else {
        $stream = Await ($thumb.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
        $bytes = $null
        # Windows PowerShell can't read a WinRT stream itself (its reader hands
        # back an empty array), so the helper's C# side reads it
        try {
          $bytes = [RetroBar.Notifs]::WinRtStreamBytes($stream)
          if (-not $bytes) { $why = 'reading the cover: ' + [RetroBar.Notifs]::LastStreamError }
        } catch { $why = 'reading the cover: ' + $_.Exception.Message }
        if (-not $bytes -or $bytes.Length -eq 0) {
          # the other way: Windows' own reader
          try {
            $n = [uint32]$stream.Size
            if ($n -gt 0 -and $n -lt 20000000) {
              $reader = [Windows.Storage.Streams.DataReader]::new($stream.GetInputStreamAt(0))
              $null = Await ($reader.LoadAsync($n)) ([uint32])
              $buf = New-Object byte[] $n
              $reader.ReadBytes($buf)
              try { $null = $reader.DetachStream() } catch {}
              # (an array that came back all zeros wasn't filled in)
              if (@($buf[0..15] | Where-Object { $_ -ne 0 }).Count) { $bytes = $buf }
              else { $why = $why + ' / the reader gave back nothing' }
            }
          } catch { $why = $why + ' / reader: ' + $_.Exception.Message }
        }
        try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($stream) } catch {}
        if ($bytes -and $bytes.Length -gt 0) {
          $url = [RetroBar.Notifs]::ImageBytes($bytes, [int]$size)
          if (-not $url) { $why = 'couldn''t open the picture (' + $bytes.Length + ' bytes, starts ' + (($bytes[0..3] | ForEach-Object { $_.ToString('X2') }) -join ' ') + ')' }
        } elseif (-not $why) { $why = 'the cover was empty' }
      }
    } else { $why = 'no media session' }
  } catch {
    Say ("LOG:cover art: " + $_.Exception.Message)
  }
  # say why there's no cover (once per song)
  if (-not $url -and $why) {
    $song = ([string]$key) -replace '#\d+$', ''
    if ($song -ne $script:artWhyFor) { $script:artWhyFor = $song; Say ('LOG:cover art: none for ' + $id + ': ' + $why) }
  }
  $script:artLast = @{ key = $key; url = $url }
  $url
}

# ---------- airplane mode ----------
$airplaneSaved = $null
function AirplaneState {
  $a = -1
  try { $a = [RetroBar.Airplane]::Get() } catch {}
  if ($a -ge 0) { return ($a -eq 1) }
  [bool]$script:airplaneSaved
}
function SetAirplane($on) {
  $ok = $false
  try { $ok = [RetroBar.Airplane]::Set([bool]$on) } catch {}
  if ($ok) { return $true }
  # fallback: switch the radios ourselves, remembering which were on
  if (-not $winrt) { return $false }
  if ($on) {
    $script:airplaneSaved = @($radios | Where-Object { "$($_.State)" -eq 'On' } | ForEach-Object { "$($_.Kind)" })
    foreach ($r in $radios) { $null = SetRadio "$($r.Kind)" $false }
  } else {
    $back = $script:airplaneSaved
    if (-not $back) { $back = @('WiFi', 'Bluetooth') }
    foreach ($k in $back) { $null = SetRadio $k $true }
    $script:airplaneSaved = $null
  }
  $true
}

# ---------- Wi-Fi via netsh ----------
function Netsh($argsText) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo 'netsh.exe', $argsText
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $o = $p.StandardOutput.ReadToEnd()
  $p.WaitForExit()
  $o
}
function KnownProfiles {
  $h = @{}
  foreach ($l in ((Netsh 'wlan show profiles') -split "\r?\n")) {
    if ($l -match 'All User Profile\s*:\s(.*)$') { $h[$Matches[1].Trim()] = $true }
  }
  $h
}
function WifiInfo {
  $state = ''; $cur = $null; $sig = $null
  foreach ($l in ((Netsh 'wlan show interfaces') -split "\r?\n")) {
    if ($l -match '^\s*SSID\s*:\s(.*)$') { $cur = $Matches[1].Trim() }
    elseif ($l -match '^\s*Signal\s*:\s*(\d+)%') { $sig = [int]$Matches[1] }
    elseif ($l -match '^\s*State\s*:\s*(.*)$') { $state = $Matches[1].Trim() }
  }
  if ($state -ne 'connected') { $cur = $null }
  $known = KnownProfiles
  $nets = @{}; $ssid = $null
  foreach ($l in ((Netsh 'wlan show networks mode=bssid') -split "\r?\n")) {
    if ($l -match '^SSID \d+\s*:\s?(.*)$') {
      $ssid = $Matches[1].Trim()
      if (-not $ssid) { $ssid = $null; continue }
      if (-not $nets.ContainsKey($ssid)) { $nets[$ssid] = @{ ssid = $ssid; signal = 0; auth = ''; known = [bool]$known[$ssid] } }
    }
    elseif ($ssid -and $l -match '^\s*Authentication\s*:\s(.*)$') { $nets[$ssid].auth = $Matches[1].Trim() }
    elseif ($ssid -and $l -match '^\s*Signal\s*:\s*(\d+)%') {
      $s = [int]$Matches[1]
      if ($s -gt $nets[$ssid].signal) { $nets[$ssid].signal = $s }
    }
  }
  $list = @($nets.Values | Sort-Object { - $_.signal } | ForEach-Object { [pscustomobject]$_ })
  [pscustomobject]@{ radio = (RadioState 'WiFi'); state = $state; current = $cur; signal = $sig; networks = $list }
}
function WifiConnect($ssid, $password, $auth) {
  $clean = ([string]$ssid) -replace '"', ''
  $known = KnownProfiles
  $created = $false
  if (-not $known[$ssid]) {
    $map = @{ 'WPA2-Personal' = @('WPA2PSK', 'AES'); 'WPA3-Personal' = @('WPA3SAE', 'AES'); 'WPA-Personal' = @('WPAPSK', 'AES'); 'Open' = @('open', 'none') }
    $m = $map[[string]$auth]
    if (-not $m) { return [pscustomobject]@{ ok = $false; error = 'unsupported' } }
    if ($m[0] -ne 'open' -and -not $password) { return [pscustomobject]@{ ok = $false; error = 'password' } }
    $x = [System.Security.SecurityElement]::Escape([string]$ssid)
    $key = ''
    if ($m[0] -ne 'open') { $key = '<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>' + [System.Security.SecurityElement]::Escape([string]$password) + '</keyMaterial></sharedKey>' }
    $xml = '<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1"><name>' + $x + '</name><SSIDConfig><SSID><name>' + $x + '</name></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>auto</connectionMode><MSM><security><authEncryption><authentication>' + $m[0] + '</authentication><encryption>' + $m[1] + '</encryption><useOneX>false</useOneX></authEncryption>' + $key + '</security></MSM></WLANProfile>'
    $f = Join-Path $env:TEMP ('retrobar-' + [guid]::NewGuid().ToString() + '.xml')
    [System.IO.File]::WriteAllText($f, $xml)
    $null = Netsh ('wlan add profile filename="' + $f + '" user=current')
    Remove-Item -LiteralPath $f -ErrorAction SilentlyContinue
    $created = $true
  }
  $o = Netsh ('wlan connect name="' + $clean + '" ssid="' + $clean + '"')
  $ok = ($o -match 'successfully')
  if (-not $ok -and $created) { WifiForget $ssid }
  [pscustomobject]@{ ok = $ok; created = $created; message = $o.Trim() }
}
function WifiForget($ssid) {
  $clean = ([string]$ssid) -replace '"', ''
  $o = Netsh ('wlan delete profile name="' + $clean + '"')
  [pscustomobject]@{ ok = ($o -match 'deleted') }
}

function J($o) { $o | ConvertTo-Json -Compress -Depth 6 }

# ---------- dock pins (%LOCALAPPDATA%\RetroBar\pins.json) ----------
# Each person's own, so outside Pane Killer's folder (which an update
# replaces). Earlier versions kept them in dock\pins.json: moved over once.
$pinsFile = Join-Path $env:LOCALAPPDATA 'RetroBar\pins.json'
$oldPinsFile = Join-Path (Split-Path -Parent $here) 'dock\pins.json'
if (-not (Test-Path -LiteralPath $pinsFile) -and (Test-Path -LiteralPath $oldPinsFile)) {
  try {
    $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $pinsFile)
    Copy-Item -LiteralPath $oldPinsFile -Destination $pinsFile -ErrorAction Stop
    if ($mode -eq 'bar' -or $mode -eq 'dock') { FileLog 'dock pins moved to %LOCALAPPDATA%\RetroBar\pins.json' }
  } catch { FileLog ('couldn''t move the dock pins: ' + $_) }
}
function LoadPins {
  if (Test-Path -LiteralPath $pinsFile) {
    try { $parsed = (Get-Content -LiteralPath $pinsFile -Raw | ConvertFrom-Json); return @($parsed) } catch {}
  }
  # First run: start with the apps pinned to the Windows taskbar.
  $list = @()
  $dir = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
  if (Test-Path -LiteralPath $dir) {
    $sh = New-Object -ComObject WScript.Shell
    foreach ($f in (Get-ChildItem -LiteralPath $dir -Filter *.lnk | Sort-Object LastWriteTime)) {
      $target = ''
      try { $target = $sh.CreateShortcut($f.FullName).TargetPath } catch {}
      $list += [pscustomobject]@{ name = $f.BaseName; path = $f.FullName; target = $target }
    }
  }
  SavePins $list
  $list
}
# pins as the dock gets them: each with the app ID of its shortcut, so the
# dock can tell which open windows belong to it (like the Windows taskbar)
function PinsOut($list) {
  $out = @(@($list) | Where-Object { $_ } | ForEach-Object {
    $aid = $null; $exe = ''; $lnkArgs = ''
    $pth = [string]$_.path
    if ($pth -match '^shell:AppsFolder\\(.+)$') { $aid = $Matches[1] }
    else { try { $aid = [RetroBar.AppIds]::ForShortcut($pth) } catch {} }
    # a shortcut: the program it really starts (and with what)
    if ($pth -like '*.lnk') {
      try { $exe = [RetroBar.Shortcuts]::Target($pth); $lnkArgs = [RetroBar.Shortcuts]::Args($pth) } catch {}
    }
    [pscustomobject]@{ name = [string]$_.name; path = $pth; target = [string]$_.target; aumid = $aid; exe = $exe; args = $lnkArgs; missing = (-not (PinExists $pth $exe)) }
  })
  return (ConvertTo-Json -InputObject @($out) -Compress -Depth 4)
}
# does a pinned thing still exist? (Store apps and shell: places always "exist")
function PinExists($p, $exe) {
  if (-not $p) { return $false }
  if ($p -match '^(shell:|[a-z][a-z0-9+.-]*://)') { return $true }
  try {
    if (-not (Test-Path -LiteralPath $p)) { return $false }
    if ($p -like '*.lnk') {
      $t = if ($exe) { $exe } else { [RetroBar.Shortcuts]::Target($p) }
      # shortcuts to Store apps / special places have no file path
      if ($t -and -not (Test-Path -LiteralPath $t)) { return $false }
    }
  } catch {}
  return $true
}
function SavePins($list) {
  $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $pinsFile)
  $json = ConvertTo-Json -InputObject @($list) -Depth 4
  [System.IO.File]::WriteAllText($pinsFile, $json)
}

$statusCalls = 0
$btConnected = 0

# ---------- search: installed apps (Start menu + Store apps) ----------
$appsCache = $null
$appsTime = [DateTime]::MinValue
function AppsList {
  # rebuilt when a Start Menu shortcut changed, or every few minutes (Store
  # apps don't always add a shortcut)
  $changed = $false
  try { $changed = [RetroBar.FileIndex]::TakeAppsChanged() } catch {}
  if ($script:appsCache -and -not $changed -and ((Get-Date) - $script:appsTime).TotalMinutes -lt 3) { return $script:appsCache }
  $lnks = @{}
  foreach ($root in @((Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'))) {
    if (Test-Path -LiteralPath $root) {
      Get-ChildItem -LiteralPath $root -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {
        if (-not $lnks.ContainsKey($_.BaseName)) { $lnks[$_.BaseName] = $_.FullName }
      }
    }
  }
  $out = @()
  try {
    $shell = New-Object -ComObject Shell.Application
    foreach ($it in $shell.NameSpace('shell:AppsFolder').Items()) {
      $name = [string]$it.Name
      if (-not $name -or $name -match '(?i)uninstall|^readme|release notes') { continue }
      $out += [pscustomobject]@{ name = $name; id = [string]$it.Path; lnk = $lnks[$name] }
    }
  } catch {}
  $script:appsCache = $out
  $script:appsTime = Get-Date
  $out
}

# dock state kept by the main loop
$hideTaskbar = $false
$reservePx = -1  # -1 = leave the screen area alone

# ---------- Downloader (search panel) ----------
# where downloads go: the folder chosen in Pane Killer's settings (the page
# passes it with each request); its subfolders are what you pick from
$ytMediaRoot = ''
function SetMediaRoot($c) { if ($c -and $c.root) { $script:ytMediaRoot = [string]$c.root } }
$ytSkipFolders = @('photo', 'photos')
$ytTemp = Join-Path $env:TEMP 'RetroYT'
$ytTools = $null
$ytNvenc = $null

function FindExe($name, $extraDirs) {
  $c = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue |
    Where-Object { $_.Source -notmatch '\\WindowsApps\\' } | Select-Object -First 1
  if ($c) { return $c.Source }
  $dirs = @((Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'))
  # PATH as it is now (Zebar may have started before an install changed it)
  foreach ($scope in 'User', 'Machine') {
    $p = [Environment]::GetEnvironmentVariable('Path', $scope)
    if ($p) { $dirs += $p.Split(';') }
  }
  $dirs += $extraDirs
  foreach ($d in $dirs) {
    if (-not $d) { continue }
    try {
      $f = Join-Path ([Environment]::ExpandEnvironmentVariables($d.Trim())) ($name + '.exe')
      if (Test-Path -LiteralPath $f) { return $f }
    } catch {}
  }
  $pk = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
  if (Test-Path -LiteralPath $pk) {
    $hit = Get-ChildItem -LiteralPath $pk -Recurse -Depth 4 -Filter ($name + '.exe') -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { return $hit.FullName }
  }
  $null
}

function YtTools($force) {
  if ($script:ytTools -and -not $force) { return $script:ytTools }
  $script:ytTools = [pscustomobject]@{
    ytdlp  = FindExe 'yt-dlp' @('C:\yt-dlp', (Join-Path $env:USERPROFILE 'yt-dlp'))
    ffmpeg = FindExe 'ffmpeg' @('C:\ffmpeg\bin', 'C:\Program Files\ffmpeg\bin', (Join-Path $env:USERPROFILE 'ffmpeg\bin'))
    deno   = FindExe 'deno' @((Join-Path $env:USERPROFILE '.deno\bin'))
    python = $(if (FindExe 'py' @()) { FindExe 'py' @() } else { FindExe 'python' @() })
  }
  $script:ytTools
}

# yt-dlp finds Deno (for YouTube's player code) and ffmpeg on PATH; the
# PATH Zebar started with may predate installing them
function YtPathEnv($t) {
  $dirs = @()
  foreach ($x in @($t.deno, $t.ffmpeg)) { if ($x) { $dirs += (Split-Path -Parent $x) } }
  if (-not $dirs) { return '' }
  'PATH=' + (($dirs + @($env:PATH)) -join ';')
}

function YtFolders {
  if (-not $ytMediaRoot) { return [pscustomobject]@{ root = ''; folders = @(); error = 'unset' } }
  if (-not (Test-Path -LiteralPath $ytMediaRoot)) { return [pscustomobject]@{ root = $ytMediaRoot; folders = @(); error = 'missing' } }
  $list = @(Get-ChildItem -LiteralPath $ytMediaRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $ytSkipFolders -notcontains $_.Name.ToLowerInvariant() } |
    Sort-Object Name | ForEach-Object { $_.Name })
  [pscustomobject]@{ root = $ytMediaRoot; folders = $list }
}

function SafeName($n) {
  $n = ([string]$n) -replace '[<>:"/\\|?*\x00-\x1f]', '' -replace '\s+', ' '
  $n = $n.Trim().TrimEnd('.').Trim()
  if ($n.Length -gt 150) { $n = $n.Substring(0, 150).Trim() }
  if (-not $n) { $n = 'video' }
  $n
}

function YtStart($exeArgs, $warnings) {
  $t = YtTools $false
  if (-not $t.ytdlp) { return [pscustomobject]@{ error = 'no-ytdlp' } }
  $base = @('--encoding', 'utf-8', '--no-playlist')
  if (-not $warnings) { $base = @('--no-warnings') + $base }
  if ($t.ffmpeg) { $base += @('--ffmpeg-location', (Split-Path -Parent $t.ffmpeg)) }
  $null = New-Item -ItemType Directory -Force -Path $ytTemp
  [pscustomobject]@{ job = [RetroBar.Jobs]::Start($t.ytdlp, [string[]]($base + $exeArgs), (YtPathEnv $t), $ytTemp) }
}

function YtDownload($c) {
  $t = YtTools $false
  if (-not $t.ytdlp) { return [pscustomobject]@{ error = 'no-ytdlp' } }
  $dir = Join-Path $ytTemp ([guid]::NewGuid().ToString('N').Substring(0, 10))
  $null = New-Item -ItemType Directory -Force -Path $dir
  $name = SafeName $c.name
  $a = @('--newline', '--progress', '--no-mtime', '--windows-filenames', '--concurrent-fragments', '4',
    '-P', $dir, '-o', ($name + '.%(ext)s'),
    '--print', "after_move:DONE`t%(filepath)s`t%(vcodec)s`t%(acodec)s`t%(duration)s",
    '--progress-template', "download:PROG`t%(progress._percent_str)s`t%(progress._speed_str)s`t%(progress._eta_str)s`t%(info.format_id)s",
    '--progress-template', "postprocess:PP`t%(progress.postprocessor)s`t%(progress.status)s")
  if ($null -ne $c.start -and $null -ne $c.end -and [double]$c.end -gt [double]$c.start) {
    $s = ([double]$c.start).ToString('0.###', [Globalization.CultureInfo]::InvariantCulture)
    $e = ([double]$c.end).ToString('0.###', [Globalization.CultureInfo]::InvariantCulture)
    $a += @('--download-sections', ('*' + $s + '-' + $e), '--force-keyframes-at-cuts')
  }
  if ($c.audio) {
    $fmt = if ($c.afmt -eq 'wav') { 'wav' } else { 'mp3' }
    $a += @('-f', 'ba/b', '-x', '--audio-format', $fmt, '--audio-quality', '0')
  } else {
    $h = [int]$c.height
    if ($h -le 0) { $h = 1080 }
    # the chosen size first, then H.264 + AAC wherever YouTube has them
    $a += @('-f', 'bv*+ba/b', '-S', ('res:' + $h + ',+codec:avc:m4a'), '--merge-output-format', 'mp4')
  }
  $a += @([string]$c.url)
  $r = YtStart $a
  if ($r.job) { $r | Add-Member -NotePropertyName dir -NotePropertyValue $dir }
  $r
}

function YtConvert($c) {
  $t = YtTools $false
  if (-not $t.ffmpeg) { return [pscustomobject]@{ error = 'no-ffmpeg' } }
  if ($null -eq $script:ytNvenc) {
    try { $script:ytNvenc = [bool]((& $t.ffmpeg -hide_banner -encoders 2>$null) -match 'h264_nvenc') } catch { $script:ytNvenc = $false }
  }
  $in = [string]$c.path
  $out = [IO.Path]::Combine([IO.Path]::GetDirectoryName($in), [IO.Path]::GetFileNameWithoutExtension($in) + '.h264.mp4')
  $v = if ($script:ytNvenc -and -not $c.cpu) { @('-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0') } else { @('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18') }
  $a = @('-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', '-i', $in) + $v +
    @('-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', $out)
  [pscustomobject]@{ job = [RetroBar.Jobs]::Start($t.ffmpeg, [string[]]$a, '', $ytTemp); out = $out; gpu = ($v[1] -eq 'h264_nvenc') }
}

function YtMove($c) {
  $src = [string]$c.path
  if (-not (Test-Path -LiteralPath $src)) { return [pscustomobject]@{ error = 'missing' } }
  $folder = [string]$c.folder
  # no media folder picked (or it isn't there right now, like a cloud drive
  # that isn't mounted): Videos\YouTube Downloads
  $fallback = Join-Path ([Environment]::GetFolderPath('MyVideos')) 'YouTube Downloads'
  $destDir = if ($ytMediaRoot -and (Test-Path -LiteralPath $ytMediaRoot)) { $(if ($folder) { Join-Path $ytMediaRoot $folder } else { $ytMediaRoot }) } else { $fallback }
  $null = New-Item -ItemType Directory -Force -Path $destDir
  $ext = [IO.Path]::GetExtension($src)
  $name = SafeName $c.name
  $dest = Join-Path $destDir ($name + $ext)
  $k = 2
  while (Test-Path -LiteralPath $dest) { $dest = Join-Path $destDir ($name + ' (' + $k + ')' + $ext); $k++ }
  # a job, since copying onto Google Drive can take a while; the paths go
  # in as quoted literals so no character in a title can be misread
  $lit = { param($v) "'" + $v.Replace("'", "''") + "'" }
  $script = 'try { Move-Item -LiteralPath ' + (& $lit $src) + ' -Destination ' + (& $lit $dest) + ' -Force -ErrorAction Stop } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }'
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
  [pscustomobject]@{ job = [RetroBar.Jobs]::Start('powershell.exe', [string[]]@('-NoProfile', '-NonInteractive', '-EncodedCommand', $enc), '', $null); dest = $dest }
}

$resolveImportPy = @'
import os, sys
sys.path.append(os.path.join(os.environ.get("RESOLVE_SCRIPT_API", ""), "Modules"))
try:
    import DaVinciResolveScript as dvr
except Exception as e:
    print("ERR module " + str(e)); sys.exit(0)
r = dvr.scriptapp("Resolve")
if not r:
    print("ERR not-running"); sys.exit(0)
proj = r.GetProjectManager().GetCurrentProject()
if not proj:
    print("ERR no-project"); sys.exit(0)
mp = proj.GetMediaPool()
prev = mp.GetCurrentFolder()
mp.SetCurrentFolder(mp.GetRootFolder())
items = mp.ImportMedia([sys.argv[1]])
if prev:
    mp.SetCurrentFolder(prev)
print(("OK " + proj.GetName()) if items else "ERR import-failed")
'@

function ResolveImport($path) {
  $rp = Get-Process -Name 'Resolve' -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $rp) { return [pscustomobject]@{ error = 'not-running' } }
  # Resolve's scripting library sits next to Resolve.exe, wherever it was installed
  $resolveDir = $null
  try { if ($rp.Path) { $resolveDir = Split-Path -Parent $rp.Path } } catch { }
  if (-not $resolveDir) { $resolveDir = Join-Path $env:ProgramFiles 'Blackmagic Design\DaVinci Resolve' }
  $t = YtTools $false
  if (-not $t.python) { return [pscustomobject]@{ error = 'no-python' } }
  $null = New-Item -ItemType Directory -Force -Path $ytTemp
  $py = Join-Path $ytTemp 'resolve_import.py'
  Set-Content -LiteralPath $py -Value $resolveImportPy -Encoding UTF8
  $envText = "RESOLVE_SCRIPT_API=" + [Environment]::ExpandEnvironmentVariables('%PROGRAMDATA%\Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting') + "`n" +
    "RESOLVE_SCRIPT_LIB=" + (Join-Path $resolveDir 'fusionscript.dll')
  $a = @()
  if ((Split-Path -Leaf $t.python) -ieq 'py.exe') { $a += '-3' }
  $a += @($py, [string]$path)
  [pscustomobject]@{ job = [RetroBar.Jobs]::Start($t.python, [string[]]$a, $envText, $ytTemp) }
}

function YtInstall($what) {
  $ids = @{ 'yt-dlp' = 'yt-dlp.yt-dlp'; 'ffmpeg' = 'Gyan.FFmpeg'; 'deno' = 'DenoLand.Deno' }
  $parts = @()
  foreach ($w in @($what)) {
    $id = $ids[[string]$w]
    if ($id) { $parts += ('winget install -e --id ' + $id + ' --accept-source-agreements --accept-package-agreements --disable-interactivity') }
  }
  if (-not $parts) { return [pscustomobject]@{ error = 'nothing' } }
  $script:ytTools = $null
  [pscustomobject]@{ job = [RetroBar.Jobs]::Start('cmd.exe', [string[]]@('/c', ($parts -join ' & ')), '', $null) }
}

# ---------- quit / restart Pane Killer (all of Zebar) ----------
# A separate, hidden PowerShell does it, since everything here (this
# helper included) goes away with Zebar. It closes Zebar, waits for the
# helpers to give Windows its taskbar back, makes sure the taskbar really is
# back, and for a restart opens Zebar again.
function QuitShell($restart) {
  $viaTask = $false
  try { $viaTask = [bool](AdminMarker).on } catch {}
  $zebarExe = $null
  try { $zebarExe = (Get-Process -Id $parentId -ErrorAction Stop).Path } catch {}
  if (-not $zebarExe) { try { $zebarExe = (Get-Process -Name zebar -ErrorAction Stop | Select-Object -First 1).Path } catch {} }
  $lit = { param($v) if ($v) { "'" + ([string]$v).Replace("'", "''") + "'" } else { "''" } }
  $dllPath = if ($dll -and (Test-Path -LiteralPath $dll)) { $dll } else { '' }
  $script = @'
$ErrorActionPreference = 'SilentlyContinue'
# only one restart at a time
$gate = New-Object System.Threading.Mutex($false, 'Local\PaneKillerRestart')
if (-not $gate.WaitOne(0)) { exit }
Start-Sleep -Milliseconds 500
Get-Process -Name zebar | Stop-Process -Force
# the helpers notice Zebar is gone within a couple of seconds and tidy up
$deadline = (Get-Date).AddSeconds(8)
do {
  Start-Sleep -Milliseconds 400
  $left = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*helper.ps1*-token*' })
} while ($left.Count -gt 0 -and (Get-Date) -lt $deadline)
foreach ($p in $left) { Stop-Process -Id $p.ProcessId -Force }
if (__DLL__) {
  try {
    Add-Type -Path __DLL__
    [RetroBar.Pulse]::SetTaskbarHidden($false)
    [RetroBar.Win]::SetAutoHide($false)
    [RetroBar.Win]::ShowTaskbar()
    [RetroBar.Win]::RestoreWorkArea()
    # Windows' own notification pop-ups back (in case a helper was stopped
    # before it could do it; for a restart they're turned off again)
    $null = [RetroBar.Banners]::Set($false)
  } catch {}
}
if (__RESTART__ -and __EXE__) {
  Start-Sleep -Milliseconds 600
  $started = $false
  if (__VIATASK__) {
    # "Run as administrator" is on: its sign-in task starts Zebar with
    # administrator rights (no prompt)
    & schtasks.exe /run /tn '\PaneKiller\Pane Killer' *> $null
    $started = ($LASTEXITCODE -eq 0)
  }
  if (-not $started) {
    # through Explorer, so Zebar comes back with your normal rights
    Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('"' + __EXE__ + '"')
  }
}
'@
  $script = $script.Replace('__DLL__', (& $lit $dllPath)).Replace('__EXE__', (& $lit $zebarExe)).Replace('__RESTART__', $(if ($restart) { '$true' } else { '$false' })).Replace('__VIATASK__', $(if ($viaTask) { '$true' } else { '$false' }))
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
  Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc)
  [pscustomobject]@{ ok = $true; restart = [bool]$restart; exe = $zebarExe }
}

# ---------- installing an update ----------
# The release was downloaded and checked by [RetroBar.Updater]. Here it's
# unpacked and checked again (a Pane Killer release, the right version,
# its file list there), then widget\update.ps1 (a copy, in
# %LOCALAPPDATA%\RetroBar\update) is started on its own: it closes Zebar,
# swaps the files (with a backup it puts back if anything fails) and starts
# Zebar again. See update.ps1.
function ApplyUpdate($zip, $ver) {
  $upd = [RetroBar.Updater]::Dir()
  $staged = Join-Path $upd 'staged'
  $pack = Split-Path -Parent $here
  try {
    if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Recurse -Force }
    Expand-Archive -LiteralPath $zip -DestinationPath $staged -Force
    $zp = Join-Path $staged 'zpack.json'
    if (-not (Test-Path -LiteralPath $zp)) { throw 'The download isn''t a Pane Killer release (it has no zpack.json).' }
    $z = Get-Content -LiteralPath $zp -Raw | ConvertFrom-Json
    if ([string]$z.name -ne 'MyRetroStyle') { throw 'The download is a different widget pack.' }
    if ([string]$z.version -ne [string]$ver) { throw ('The download says it''s version ' + $z.version + ', not ' + $ver + '.') }
    if (-not (Test-Path -LiteralPath (Join-Path $staged 'release-files.txt'))) { throw 'The download is missing its file list (release-files.txt).' }
    $from = '?'
    try { $from = [string](Get-Content -LiteralPath (Join-Path $pack 'zpack.json') -Raw | ConvertFrom-Json).version } catch {}
    $apply = Join-Path $upd 'apply.ps1'
    Copy-Item -LiteralPath (Join-Path $here 'update.ps1') -Destination $apply -Force
  } catch {
    FileLog ('update: ' + $_)
    return [pscustomobject]@{ ok = $false; error = [string]$_ }
  }
  $viaTask = $false
  try { $viaTask = [bool](AdminMarker).on } catch {}
  $zebarExe = $null
  try { $zebarExe = (Get-Process -Id $parentId -ErrorAction Stop).Path } catch {}
  if (-not $zebarExe) { try { $zebarExe = (Get-Process -Name zebar -ErrorAction Stop | Select-Object -First 1).Path } catch {} }
  $dllPath = if ($dll -and (Test-Path -LiteralPath $dll)) { $dll } else { '' }
  $lit = { param($v) "'" + ([string]$v).Replace("'", "''") + "'" }
  $call = '& ' + (& $lit $apply) +
    ' -Pack ' + (& $lit $pack) + ' -Staged ' + (& $lit $staged) +
    ' -Backup ' + (& $lit (Join-Path $upd ('backup-' + $from))) +
    ' -Result ' + (& $lit (Join-Path $upd 'result.json')) +
    ' -Dll ' + (& $lit $dllPath) + ' -ZebarExe ' + (& $lit $zebarExe) +
    ' -From ' + (& $lit $from) + ' -To ' + (& $lit $ver) + $(if ($viaTask) { ' -ViaTask' } else { '' })
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($call))
  FileLog ('update: installing ' + $from + ' -> ' + $ver)
  $script:restarting = $true
  Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc)
  [pscustomobject]@{ ok = $true; from = $from; to = $ver }
}

# ---------- Windows key in administrator apps ----------
# Installs / removes the small administrator-rights catcher (winkey.ps1) and
# the sign-in task that starts it. Needs one Windows permission prompt.
$winkeyDir = Join-Path $env:ProgramFiles 'PaneKiller'
$winkeyResult = Join-Path $env:TEMP 'PaneKiller-winkey-setup.txt'
function WinKeyStatus {
  $installed = Join-Path $winkeyDir 'winkey.ps1'
  $packCopy = Join-Path $here 'winkey.ps1'
  $isIn = Test-Path -LiteralPath $installed
  $current = $false
  if ($isIn -and (Test-Path -LiteralPath $packCopy)) {
    try { $current = ([IO.File]::ReadAllText($installed)) -eq ([IO.File]::ReadAllText($packCopy)) } catch {}
  }
  $running = $false
  try { $running = [RetroBar.KeyHook]::ElevatedRunning() } catch {}
  $last = ''
  try { if (Test-Path -LiteralPath $winkeyResult) { $last = ([IO.File]::ReadAllText($winkeyResult)).Trim() } } catch {}
  [pscustomobject]@{ installed = $isIn; current = $current; running = $running; last = $last }
}
function WinKeyElevated($remove) {
  $lit = { param($v) "'" + ([string]$v).Replace("'", "''") + "'" }
  if ($remove) {
    $script = @'
$ErrorActionPreference = 'Stop'
try {
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*PaneKiller\winkey.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Unregister-ScheduledTask -TaskPath '\PaneKiller\' -TaskName 'Win key' -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath __DIR__ -Recurse -Force -ErrorAction SilentlyContinue
  Set-Content -LiteralPath __RESULT__ -Value 'removed'
} catch { Set-Content -LiteralPath __RESULT__ -Value ('failed: ' + $_) }
'@
  } else {
    $script = @'
$ErrorActionPreference = 'Stop'
try {
  $dir = __DIR__
  $null = New-Item -ItemType Directory -Force -Path $dir
  Copy-Item -LiteralPath __SRC__ -Destination (Join-Path $dir 'winkey.ps1') -Force
  $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
  $arg = '--headless "' + $ps + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $dir 'winkey.ps1') + '"'
  $action = New-ScheduledTaskAction -Execute $conhost -Argument $arg
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
  $null = Register-ScheduledTask -TaskPath '\PaneKiller\' -TaskName 'Win key' -Description 'Lets Pane Killer open its search with the Windows key in administrator apps too.' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force
  # replace a copy that is already running (e.g. after an update)
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*PaneKiller\winkey.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-Sleep -Milliseconds 300
  Start-ScheduledTask -TaskPath '\PaneKiller\' -TaskName 'Win key'
  Set-Content -LiteralPath __RESULT__ -Value 'ok'
} catch { Set-Content -LiteralPath __RESULT__ -Value ('failed: ' + $_) }
'@
  }
  $script = $script.Replace('__DIR__', (& $lit $winkeyDir)).Replace('__SRC__', (& $lit (Join-Path $here 'winkey.ps1'))).Replace('__RESULT__', (& $lit $winkeyResult))
  try { Remove-Item -LiteralPath $winkeyResult -Force -ErrorAction SilentlyContinue } catch {}
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
  try {
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', $enc)
    FileLog ('Windows key catcher: ' + $(if ($remove) { 'removing' } else { 'setting up' }))
    [pscustomobject]@{ ok = $true }
  } catch {
    FileLog 'Windows key catcher: permission prompt declined'
    [pscustomobject]@{ ok = $false; error = 'declined' }
  }
}

# ---------- running as administrator ----------
# Windows keeps programs with normal rights from controlling administrator
# apps (Task Manager, G-Helper…): bringing them forward, photographing them
# for the dock's previews, seeing keys pressed in them, staying on top of
# them. With "Run as administrator" on, a sign-in task starts Zebar with
# administrator rights, without a prompt each time. What Pane Killer opens
# still starts with your normal rights (see Unelevated in RetroBar.cs), and
# the tray reader lets normal apps' icons in. Turning it off puts back how
# Zebar started before.
$adminMarkerFile = Join-Path $env:LOCALAPPDATA 'RetroBar\admin-mode.json'
$adminResult = Join-Path $env:LOCALAPPDATA 'RetroBar\admin-setup.txt'
function AdminMarker {
  if (-not (Test-Path -LiteralPath $adminMarkerFile)) { return [pscustomobject]@{ on = $false } }
  try { return (Get-Content -LiteralPath $adminMarkerFile -Raw | ConvertFrom-Json) } catch { return [pscustomobject]@{ on = $false } }
}
function AdminStatus {
  $elev = $false
  try { $elev = [RetroBar.Win]::SelfElevated() } catch {}
  # an administrator account, even with its rights not switched on yet
  # (see Win.CanElevate: the group check used before missed exactly that)
  $can = $elev
  try { $can = [RetroBar.Win]::CanElevate() } catch {}
  $last = ''
  try { if (Test-Path -LiteralPath $adminResult) { $last = ([IO.File]::ReadAllText($adminResult)).Trim() } } catch {}
  [pscustomobject]@{ elevated = $elev; on = [bool](AdminMarker).on; canElevate = $can; last = $last }
}
function AdminSetup($turnOn) {
  $zebarExe = $null
  try { $zebarExe = (Get-Process -Id $parentId -ErrorAction Stop).Path } catch {}
  if (-not $zebarExe) { try { $zebarExe = (Get-Process -Name zebar -ErrorAction Stop | Select-Object -First 1).Path } catch {} }
  if ($turnOn -and -not $zebarExe) { return [pscustomobject]@{ ok = $false; error = 'no-zebar' } }
  $lit = { param($v) "'" + ([string]$v).Replace("'", "''") + "'" }
  $common = @'
$ErrorActionPreference = 'Stop'
$marker = __MARKER__
$result = __RESULT__
# Zebar's other ways of starting at sign-in (registry Run entries, Startup
# folder shortcuts): switched off and on the way Task Manager does it
function SetEntry($approvedKey, $name, $enabled) {
  if (-not (Test-Path $approvedKey)) { $null = New-Item -Path $approvedKey -Force }
  $flag = if ($enabled) { [byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) } else { [byte[]](@(3, 0, 0, 0) + [BitConverter]::GetBytes([DateTime]::Now.ToFileTime())) }
  Set-ItemProperty -Path $approvedKey -Name $name -Value $flag -Type Binary
}
function ZebarEntries {
  $list = @()
  $spots = @(
    @{ Run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'; Approved = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' },
    @{ Run = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'; Approved = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' },
    @{ Run = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; Approved = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32' }
  )
  foreach ($sp in $spots) {
    if (-not (Test-Path $sp.Run)) { continue }
    $props = Get-ItemProperty $sp.Run
    foreach ($p in @($props.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' -and "$($_.Value)" -match 'zebar' })) {
      $list += [pscustomobject]@{ approved = $sp.Approved; name = $p.Name }
    }
  }
  $folders = @(
    @{ Dir = [Environment]::GetFolderPath('Startup'); Approved = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' },
    @{ Dir = [Environment]::GetFolderPath('CommonStartup'); Approved = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' }
  )
  foreach ($f in $folders) {
    if (-not $f.Dir -or -not (Test-Path -LiteralPath $f.Dir)) { continue }
    foreach ($l in @(Get-ChildItem -LiteralPath $f.Dir -Filter '*zebar*' -ErrorAction SilentlyContinue)) {
      $list += [pscustomobject]@{ approved = $f.Approved; name = $l.Name }
    }
  }
  $list
}
'@
  if ($turnOn) {
    $body = @'
try {
  $exe = __EXE__
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $action = New-ScheduledTaskAction -Execute $exe -WorkingDirectory (Split-Path -Parent $exe)
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
  # normal priority (tasks default to below normal), no time limit, runs on battery
  $settings = New-ScheduledTaskSettingsSet -Priority 4 -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable
  $null = Register-ScheduledTask -TaskPath '\PaneKiller\' -TaskName 'Pane Killer' -Description 'Starts Zebar (Pane Killer) with administrator rights at sign-in. Turn off in Pane Killer settings > Run as administrator.' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force
  # you may start it yourself (that's how Pane Killer restarts, with no prompt)
  try {
    $svc = New-Object -ComObject Schedule.Service
    $svc.Connect()
    $svc.GetFolder('\PaneKiller').GetTask('Pane Killer').SetSecurityDescriptor('D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;GRGX;;;' + $sid + ')', 0)
  } catch {}
  # the other ways Zebar starts at sign-in, so it doesn't start twice
  $off = @()
  foreach ($e in @(ZebarEntries)) { SetEntry $e.approved $e.name $false; $off += $e }
  $fast = $false
  $t = Get-ScheduledTask -TaskPath '\RetroStyle\' -TaskName 'Zebar fast start' -ErrorAction SilentlyContinue
  if ($t -and "$($t.State)" -ne 'Disabled') { $null = Disable-ScheduledTask -InputObject $t; $fast = $true }
  $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $marker)
  (@{ on = $true; zebar = $exe; entries = @($off); fastStart = $fast; since = (Get-Date).ToString('s') } | ConvertTo-Json -Depth 4) | Set-Content -LiteralPath $marker -Encoding UTF8
  Set-Content -LiteralPath $result -Value 'ok'
} catch { Set-Content -LiteralPath $result -Value ('failed: ' + $_) }
'@
  } else {
    $body = @'
try {
  Unregister-ScheduledTask -TaskPath '\PaneKiller\' -TaskName 'Pane Killer' -Confirm:$false -ErrorAction SilentlyContinue
  $m = $null
  if (Test-Path -LiteralPath $marker) { try { $m = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json } catch {} }
  if ($m) {
    foreach ($e in @($m.entries)) { if ($e -and $e.name) { SetEntry $e.approved $e.name $true } }
    if ($m.fastStart) {
      $t = Get-ScheduledTask -TaskPath '\RetroStyle\' -TaskName 'Zebar fast start' -ErrorAction SilentlyContinue
      if ($t) { $null = Enable-ScheduledTask -InputObject $t }
    }
  }
  Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
  Set-Content -LiteralPath $result -Value 'removed'
} catch { Set-Content -LiteralPath $result -Value ('failed: ' + $_) }
'@
  }
  $script = ($common + "`n" + $body).Replace('__MARKER__', (& $lit $adminMarkerFile)).Replace('__RESULT__', (& $lit $adminResult)).Replace('__EXE__', (& $lit $zebarExe))
  try { Remove-Item -LiteralPath $adminResult -Force -ErrorAction SilentlyContinue } catch {}
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
  $psArgs = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', $enc)
  $elev = $false
  try { $elev = [RetroBar.Win]::SelfElevated() } catch {}
  try {
    # already administrator: no prompt needed
    if ($elev) { Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList $psArgs }
    else { Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList $psArgs }
    FileLog ('run as administrator: ' + $(if ($turnOn) { 'turning on' } else { 'turning off' }))
    [pscustomobject]@{ ok = $true }
  } catch {
    FileLog 'run as administrator: permission prompt declined'
    [pscustomobject]@{ ok = $false; error = 'declined' }
  }
}

function HandleCmd($body) {
  try {
    $c = $body | ConvertFrom-Json
    switch ([string]$c.cmd) {
      'apps' { return [RetroBar.Audio]::ListJson() }
      'appvol' { $n = [RetroBar.Audio]::SetVolume([string]$c.name, [float]([double]$c.v / 100)); return (J @{ ok = $true; count = $n }) }
      'appmute' { $n = [RetroBar.Audio]::SetMute([string]$c.name, [bool]$c.m); return (J @{ ok = $true; count = $n }) }
      'status' {
        $bt = RadioState 'Bluetooth'
        # Counting connected devices is slow, so only refresh it now and then.
        $script:statusCalls++
        if ($bt -ne 'on') { $script:btConnected = 0 }
        elseif ($script:statusCalls % 5 -eq 1) { $script:btConnected = @(BtDevices | Where-Object { $_.connected }).Count }
        return (J @{ wifi = (RadioState 'WiFi'); bt = $bt; btConnected = $script:btConnected; airplane = (AirplaneState) })
      }
      'notifs' {
        $list = [RetroBar.Notifs]::List(60)
        $err = ([RetroBar.Notifs]::LastError -replace '["\\]', '')
        return ('{"items":' + $list + ',"error":"' + $err + '"}')
      }
      # updates (the main bar runs these; see shared/updates.js)
      'updinstall' { return [RetroBar.Updater]::Start([string]$c.url, [string]$c.version, [long]$c.size, [string]$c.digest) }
      'updstatus' { return [RetroBar.Updater]::Status() }
      'updapply' {
        $st = [RetroBar.Updater]::Status() | ConvertFrom-Json
        if ($st.state -ne 'ready' -or -not $st.file -or -not (Test-Path -LiteralPath $st.file)) { return (J @{ ok = $false; error = 'The update hasn''t finished downloading.' }) }
        return (J (ApplyUpdate $st.file $st.version))
      }
      # Windows' own notification pop-ups off while Pane Killer runs (see
      # Banners in RetroBar.cs); put back when it stops or this is turned off
      'banners' { return [RetroBar.Banners]::Set([bool]$c.on) }
      # a test notification from Pane Killer, through Windows like any app's
      'bannertest' {
        [RetroBar.Banners]::RegisterSelf((Join-Path (Split-Path -Parent $here) 'resources\icon.png'))
        try {
          $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
          $null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
          $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
          $esc = { param($v) [System.Security.SecurityElement]::Escape([string]$v) }
          $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>' + (& $esc $c.title) + '</text><text>' + (& $esc $c.text) + '</text></binding></visual></toast>')
          [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier([RetroBar.Banners]::AppId).Show((New-Object Windows.UI.Notifications.ToastNotification $xml))
          return (J @{ ok = $true })
        } catch {
          Say ('LOG:test notification failed: ' + $_)
          return (J @{ ok = $false; error = [string]$_ })
        }
      }
      'fileloc' {
        $ok = [RetroBar.Win]::OpenFileLocation([string]$c.path)
        return (J @{ ok = $ok; error = $(if ($ok) { $null } else { 'missing' }) })
      }
      'endtask' { return (J @{ killed = [RetroBar.Win]::EndTask([string]$c.path) }) }
      'focusapp' { return (J @{ ok = [RetroBar.Win]::FocusApp([string]$c.id) }) }
      'fginfo' { return [RetroBar.Win]::ForegroundJson() }
      'image' { return (J @{ image = [RetroBar.Notifs]::ImageData([string]$c.path, [int]$c.max) }) }
      'notificon' { return (J @{ icon = [RetroBar.Notifs]::AppIcon([string]$c.aumid, [int]$c.size) }) }
      'notifopen' { return (J @{ result = [RetroBar.Notifs]::Activate([string]$c.aumid, [string]$c.launch, [bool]$c.protocol) }) }
      'trayowners' {
        $map = @{}
        foreach ($h in @($c.handles)) { if ($h) { $map[[string]$h] = [RetroBar.Win]::OwnerExe([long]$h) } }
        return (J $map)
      }
      'setpins' {
        $list = @(@($c.pins) | Where-Object { $_ } | ForEach-Object { [pscustomobject]@{ name = [string]$_.name; path = [string]$_.path; target = [string]$_.target } })
        SavePins $list
        return (PinsOut $list)
      }
      'applist' { return (ConvertTo-Json -InputObject @(AppsList) -Compress -Depth 3) }
      'files' { return [RetroBar.FileIndex]::Search([string]$c.q, [int]$c.max) }
      'indexstatus' { return (J @{ status = [RetroBar.FileIndex]::Status; count = [RetroBar.FileIndex]::Count }) }
      'reindex' { [RetroBar.FileIndex]::Rebuild(); return (J @{ ok = $true }) }
      'run' { return (J @{ ok = [RetroBar.ShellOps]::Run([string]$c.path, [string]$c.verb) }) }
      'copy' { [RetroBar.ShellOps]::Copy([string]$c.text); return (J @{ ok = $true }) }
      'pickfile' { return (J @{ path = [RetroBar.ShellOps]::PickFile([string]$c.filter) }) }
      'power' { [RetroBar.ShellOps]::Power([string]$c.action); return (J @{ ok = $true }) }
      'shellquit' { return (J (QuitShell ([bool]$c.restart))) }
      'winkeystatus' { return (J (WinKeyStatus)) }
      'adminstatus' { return (J (AdminStatus)) }
      'adminsetup' { return (J (AdminSetup ([bool]$c.on))) }
      'pickfolder' { return (J @{ path = [RetroBar.ShellOps]::PickFolder([string]$c.start) }) }
      'winkeysetup' { return (J (WinKeyElevated ([bool]$c.remove))) }
      # (focusself / restorefocus are answered by the C# server itself)
      'wifi' { return (J (WifiInfo)) }
      'wifiradio' { return (J @{ ok = (SetRadio 'WiFi' ([bool]$c.on)) }) }
      'wificonnect' { return (J (WifiConnect $c.ssid $c.password $c.auth)) }
      'wifidisconnect' { $null = Netsh 'wlan disconnect'; return (J @{ ok = $true }) }
      'bt' {
        $st = RadioState 'Bluetooth'
        $devs = @()
        if ($st -eq 'on') { $devs = @(BtDevices) }
        return (J ([pscustomobject]@{ state = $st; devices = $devs }))
      }
      'btradio' { return (J @{ ok = (SetRadio 'Bluetooth' ([bool]$c.on)) }) }
      'btconnect' {
        $n = 0
        try { $n = [RetroBar.BtAudio]::Send([string]$c.name, [string]$c.address, [bool]$c.connect) } catch { Say ("LOG:bt connect error: " + $_.Exception.Message) }
        try { Say ("LOG:bt " + [RetroBar.BtAudio]::LastLog) } catch {}
        return (J @{ ok = ($n -gt 0); count = $n })
      }
      'btremove' { return (J (BtRemove $c.id)) }
      'btscan' { return (J (BtScan ([bool]$c.restart))) }
      'btpair' { return (J (BtPair $c.id)) }
      'btpairstatus' { return (J (BtPairStatus)) }
      'wififorget' { return (J (WifiForget $c.ssid)) }
      'airplane' {
        $ok = $true
        if ($null -ne $c.on) { $ok = SetAirplane ([bool]$c.on); Start-Sleep -Milliseconds 300 }
        return (J @{ ok = $ok; on = (AirplaneState); wifi = (RadioState 'WiFi'); bt = (RadioState 'Bluetooth') })
      }
      'stats' { return ([RetroBar.Stats]::Read()) }
      'setoutput' { return (J @{ ok = [RetroBar.AudioOut]::SetDefault([string]$c.id) }) }
      'toolwin' {
        # keep one of our widget windows (by its name) out of Alt+Tab
        $t = [string]$c.title
        if ($t -ne 'Pane Killer confetti') { return (J @{ ok = $false }) }
        $w = $N::FindWindow([NullString]::Value, $t)
        if ($w -eq [IntPtr]::Zero) { return (J @{ ok = $false }) }
        return (J @{ ok = $true; changed = [RetroBar.Native]::MakeToolWindow($w) })
      }
      'cursor' {
        $p = [System.Windows.Forms.Cursor]::Position
        return (J @{ x = $p.X; y = $p.Y })
      }
      'jobpoll' { return ([RetroBar.Jobs]::Poll([int]$c.id, [int]$c.from)) }
      'jobkill' { [RetroBar.Jobs]::Kill([int]$c.id); return (J @{ ok = $true }) }
      'ytcheck' {
        $t = YtTools ([bool]$c.force)
        SetMediaRoot $c
        return (J @{ ytdlp = $t.ytdlp; ffmpeg = $t.ffmpeg; deno = $t.deno; python = $t.python; media = [bool]($ytMediaRoot -and (Test-Path -LiteralPath $ytMediaRoot)) })
      }
      'ytinstall' { return (J (YtInstall $c.what)) }
      # feedback (the feedback window, through the main bar): see Feedback
      'fbinfo' { return [RetroBar.Feedback]::Info((Split-Path -Parent $here), (YtTools $true).ffmpeg) }
      'feedback' {
        $files = @(); foreach ($f in @($c.files)) { if ($f) { $files += [string]$f } }
        return [RetroBar.Feedback]::Start([string]$c.kind, [string]$c.name, [string]$c.message, [string[]]$files, [bool]$c.logs, [string]$c.info, (Split-Path -Parent $here), (YtTools $true).ffmpeg)
      }
      'fbstatus' { return [RetroBar.Feedback]::Status() }
      'ytfolders' { SetMediaRoot $c; return (J (YtFolders)) }
      'ytsearch' {
        $q = [string]$c.q
        $n = [Math]::Max(1, [int]$c.n)
        if ($q -match '^\s*https?://') {
          # a pasted link: a video, or the first page of a playlist
          return (J (YtStart @('--flat-playlist', '-J', '--playlist-end', '25', $q.Trim())))
        }
        # YouTube's own results page: videos and playlists, like its search box
        $url = 'https://www.youtube.com/results?search_query=' + [uri]::EscapeDataString($q)
        return (J (YtStart @('--flat-playlist', '-J', '--playlist-end', [string]$n, $url)))
      }
      'ytinfo' {
        $a = @('--skip-download', '-i',
          '-O', "%(id)s`tI`t%(.{height,width,fps,vcodec,license,description,tags,upload_date,like_count,view_count,categories,dynamic_range,channel_follower_count})j",
          '-O', "%(id)s`tF`t%(formats.:.height)j")
        foreach ($id in @($c.ids)) { $a += ('https://www.youtube.com/watch?v=' + [string]$id) }
        return (J (YtStart $a))
      }
      'ytplaylist' {
        $from = [Math]::Max(1, [int]$c.from)
        $to = [Math]::Max($from, [int]$c.to)
        $url = 'https://www.youtube.com/playlist?list=' + [uri]::EscapeDataString([string]$c.id)
        return (J (YtStart @('--flat-playlist', '-J', '--playlist-items', ([string]$from + ':' + [string]$to), $url)))
      }
      'ytstream' {
        # Something the panel's player can play directly (plain https, never
        # HLS playlists): one file with sound if YouTube has it, else a small
        # video stream + an audio stream played together, else just audio.
        $f = '18/b[protocol^=http][ext=mp4][height<=720]/b[protocol^=http][height<=720]' +
          '/bv*[protocol^=http][vcodec^=avc1][height<=480]+ba[protocol^=http][ext=m4a]' +
          '/bv*[protocol^=http][height<=480]+ba[protocol^=http]' +
          '/ba[protocol^=http][ext=m4a]/ba[protocol^=http]'
        return (J (YtStart @('-f', $f, '-O', '%(.{url,vcodec,acodec,protocol,http_headers,requested_formats})j', ('https://www.youtube.com/watch?v=' + [string]$c.id)) $true))
      }
      'ytpreview' {
        # when YouTube won't let the player stream a video: yt-dlp fetches a
        # small copy (the same way a real download works) and that plays
        $id = ([string]$c.id) -replace '[^\w-]', ''
        $dir = Join-Path $ytTemp 'previews'
        $null = New-Item -ItemType Directory -Force -Path $dir
        $have = Get-ChildItem -LiteralPath $dir -Filter ($id + '.*') -ErrorAction SilentlyContinue |
          Where-Object { $_.BaseName -eq $id -and $_.Extension -match '^\.(mp4|webm|mkv|m4a)$' -and $_.Length -gt 0 } | Select-Object -First 1
        if ($have) { return (J @{ file = $have.FullName }) }
        # keep the folder small: previews older than a day go
        Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue |
          Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-1) } | Remove-Item -Force -ErrorAction SilentlyContinue
        $a = @('-f', 'bv*[height<=360][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=360]+ba/b[height<=480]/bv*+ba/b',
          '-S', 'res:360,+codec:avc:m4a', '--merge-output-format', 'mp4', '--concurrent-fragments', '4',
          '--newline', '--progress', '--progress-template', "download:PROG`t%(progress._percent_str)s",
          '--print', "after_move:FILE`t%(filepath)s", '-P', $dir, '-o', ($id + '.%(ext)s'),
          ('https://www.youtube.com/watch?v=' + $id))
        return (J (YtStart $a $true))
      }
      'ytfile' { return (J @{ key = [RetroBar.MediaProxy]::RegisterFile([string]$c.path) }) }
      'ytproxy' { return (J @{ key = [RetroBar.MediaProxy]::Register([string]$c.url, [string]$c.headers) }) }
      'ytproxystatus' { return (J @{ status = [RetroBar.MediaProxy]::LastStatus })
      }
      'ytsuggest' {
        try {
          $u = 'https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&oe=utf-8&q=' + [uri]::EscapeDataString([string]$c.q)
          $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri $u
          return [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
        } catch { return '["",[]]' }
      }
      'webget' {
        # the Downloader's other sources (nothing else is fetched this way)
        $u = [string]$c.url
        if ($u -notmatch '^https://(www\.)?(pixabay\.com|myinstants\.com|api\.openverse\.org)/') { return (J @{ error = 'not allowed' }) }
        $m = [string]$c.mode
        if ($m -notin @('json', 'ldjson', 'myinstants')) { $m = 'ldjson' }
        return (J @{ job = [RetroBar.WebPages]::Start($u, $m) })
      }
      'webpoll' { return [RetroBar.WebPages]::Poll([int]$c.id) }
      'ytdownload' { return (J (YtDownload $c)) }
      'ytconvert' { return (J (YtConvert $c)) }
      'ytmove' { SetMediaRoot $c; return (J (YtMove $c)) }
      'ytimport' { return (J (ResolveImport ([string]$c.path))) }
      'ytreveal' {
        $pth = [string]$c.path
        if (-not (Test-Path -LiteralPath $pth)) { return (J @{ ok = $false; error = 'missing' }) }
        [void][RetroBar.Win]::OpenFileLocation($pth)
        return (J @{ ok = $true })
      }
      'ytclean' {
        $d = [string]$c.dir
        if ($d -and $d.StartsWith($ytTemp) -and (Test-Path -LiteralPath $d)) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
        return (J @{ ok = $true })
      }
      'mediaart' {
        $size = [Math]::Max(32, [Math]::Min(256, [int]$c.size))
        $art = MediaArt ([string]$c.id) ([string]$c.key) $size
        $icon = $null
        if (-not $art) { try { $icon = [RetroBar.Win]::AppIconFor([string]$c.id, 64) } catch {} }
        return (J @{ art = $art; icon = $icon })
      }
      'brightness' { return (J @{ level = [RetroBar.Brightness]::Get() }) }
      'setbrightness' { return (J @{ ok = [RetroBar.Brightness]::Set([int]$c.level) }) }
      'blackout' {
        if ($c.off) { [RetroBar.Blackout]::Stop() } else { [RetroBar.Blackout]::Start([bool]$c.awake) }
        return (J @{ ok = $true })
      }
      'layouts' { return [RetroBar.Win]::LayoutsJson() }
      'setlayout' { [RetroBar.Win]::SetLayout([long]$c.hkl); return (J @{ ok = $true }) }
      'wins' { return [RetroBar.Win]::WindowsJson() }
      'icon' { return (J @{ icon = [RetroBar.Win]::Icon([string]$c.path, [int]$c.size) }) }
      'activate' { return [RetroBar.Win]::ActivateJson([long]$c.hwnd) }
      'minimize' { [RetroBar.Win]::Minimize([long]$c.hwnd); return (J @{ ok = $true }) }
      'closewin' { [RetroBar.Win]::Close([long]$c.hwnd); return (J @{ ok = $true }) }
      'startmenu' { [RetroBar.Win]::StartMenu(); return (J @{ ok = $true }) }
      'launch' {
        $err = [RetroBar.Win]::Launch([string]$c.path)
        return (J @{ ok = (-not $err); error = $err })
      }
      'pins' { return (PinsOut (LoadPins)) }
      'confetti' { [RetroBar.Confetti]::Burst(); return (J @{ ok = $true }) }
      'snaps' { return [RetroBar.Snaps]::ForCards([long[]]@(@($c.hwnds) | ForEach-Object { [long]$_ })) }
      'pin' {
        $list = @(LoadPins | Where-Object { $_.path -ne [string]$c.path })
        $list += [pscustomobject]@{ name = [string]$c.name; path = [string]$c.path; target = [string]$c.path }
        SavePins $list
        return (PinsOut $list)
      }
      'unpin' {
        $list = @(LoadPins | Where-Object { $_.path -ne [string]$c.path })
        SavePins $list
        return (PinsOut $list)
      }
      'bin' { return (J @{ items = [RetroBar.Win]::BinCount() }) }
      'emptybin' { [RetroBar.Win]::EmptyBin(); return (J @{ ok = $true }) }
      'mediakey' { return (J @{ ok = [RetroBar.Win]::MediaKey([string]$c.key) }) }
      'shell' {
        $w = [string]$c.which
        if ($w -eq 'downloads') { [RetroBar.Win]::OpenShell('shell:Downloads') }
        elseif ($w -eq 'bin') { [RetroBar.Win]::OpenShell('shell:RecycleBinFolder') }
        return (J @{ ok = $true })
      }
      'thumbs' {
        $spec = (@($c.items) | Where-Object { $_ } | ForEach-Object { '{0},{1},{2},{3},{4}' -f [long]$_.hwnd, [int]$_.x, [int]$_.y, [int]$_.w, [int]$_.h }) -join ';'
        return (J @{ shown = [RetroBar.Thumbs]::Set($title, $spec) })
      }
      'alive' { $script:lastAlive = Get-Date; return (J @{ ok = $true }) }
      'barspan' {
        [RetroBar.Pulse]::SetTop([int]$c.l, [int]$c.r)
        if ($c.near) { [RetroBar.Pulse]::SetBarNear([int]$c.near) }
        return (J @{ ok = $true })
      }
      # the "show desktop" corner (dock helper; see DesktopCorner)
      'corner' { [RetroBar.DesktopCorner]::Set([bool]$c.on, [string]$c.color); return (J @{ ok = $true }) }
      'showdesktop' { [RetroBar.DesktopCorner]::Toggle(); return (J @{ ok = $true }) }
      'dockspan' { [RetroBar.Pulse]::SetDock([int]$c.bl, [int]$c.br, [int]$c.nl, [int]$c.nr, [int]$c.nt); return (J @{ ok = $true }) }
      'tray' {
        if (-not [RetroBar.Tray]::Running) {
          # not decided yet (the window's screen isn't known for a moment)
          if ($script:trayRole -eq 'pending') { return (J @{ ok = $true; same = $true; pending = $true }) }
          # a bar on another screen: the main screen's bar reads the tray
          if ($script:trayRole -eq 'guest') { return (J @{ error = 'elsewhere' }) }
          return (J @{ error = 'unavailable'; status = [RetroBar.Tray]::Status })
        }
        return [RetroBar.Tray]::StateJson([int]$c.since)
      }
      'traypics' { return [RetroBar.Tray]::PicturesJson([string[]]@(@($c.keys) | ForEach-Object { [string]$_ })) }
      'trayact' { return (J @{ ok = [RetroBar.Tray]::Act([string]$c.id, [string]$c.action) }) }
      'log' { FileLog ('page: ' + ([string]$c.text)); return (J @{ ok = $true }) }
      'region' {
        # (normally answered by the C# server itself: see Server.Handle)
        $ok = [RetroBar.Win]::SetRegion($title, [int]$c.x, [int]$c.y, [int]$c.w, [int]$c.h, [int]$c.r, [int]$c.cx, [int]$c.cy, [int]$c.cw, [int]$c.ch)
        return (J @{ ok = $ok })
      }
      'taskbar' {
        $script:hideTaskbar = [bool]$c.hide
        try { [RetroBar.Pulse]::SetTaskbarHidden($script:hideTaskbar) } catch { Say ("LOG:taskbar keeper failed: " + $_) }
        if ($script:hideTaskbar) {
          # Hide immediately and apply Explorer auto-hide off-thread so
          # SHAppBarMessage never stalls startup commands (pins, wins, etc.).
          [void][RetroBar.Win]::HideTaskbar()
          try { [RetroBar.Win]::SetAutoHideAsync($true) } catch { [RetroBar.Win]::SetAutoHide($true) }
        } else {
          [RetroBar.Win]::SetAutoHide($false)
          [RetroBar.Win]::ShowTaskbar()
        }
        return (J @{ ok = $true })
      }
      'reserve' {
        $script:reservePx = [int]$c.px
        if ($script:reservePx -ge 0) { [RetroBar.Win]::EnsureWorkArea($script:reservePx) } else { [RetroBar.Win]::RestoreWorkArea() }
        return (J @{ ok = $true })
      }
      'open' {
        $u = [string]$c.uri
        # (whatever opens is brought to the front: see Front in RetroBar.cs)
        if ($u -match '^(ms-settings:|ms-availablenetworks:|msnweather:|https://)') { [RetroBar.Front]::Open($u) }
        elseif ($u -eq 'taskmgr') { [RetroBar.Front]::Open('taskmgr.exe') }
        elseif ($u -eq 'logs') {
          # Pane Killer's log files (for when something's wrong)
          $d = Join-Path $env:LOCALAPPDATA 'RetroBar\logs'
          if (-not (Test-Path -LiteralPath $d)) { return (J @{ ok = $false; error = 'missing' }) }
          [RetroBar.Front]::OpenFolder($d, $null)
        }
        return (J @{ ok = $true })
      }
    }
    return (J @{ error = 'unknown command' })
  } catch {
    return (J @{ error = $_.Exception.Message })
  }
}

# ---------- main loop ----------
$lastApp = ''; $lastZone = ''; $lastLang = ''; $lastGame = -1; $i = 0; $seen = $false; $started = Get-Date; $lastCheck = [datetime]::MinValue
$script:lastAlive = $null; $loopPrev = Get-Date
$tick = if ($mode -eq 'dock' -or $mode -eq 'search') { 20 } else { 40 }
try {
  if ($extras) {
    # The C# heartbeat watches the cursor, windows and keys; this loop just
    # sleeps until a widget asks for something (or a second passes).
    [RetroBar.Pulse]::Start($mode)
    # the dock keeps still pictures of windows for its previews
    if ($mode -eq 'dock') { try { [RetroBar.Snaps]::Start() } catch { Say ("LOG:previews unavailable: " + $_) } }
    # the menu bar hears about brightness changes (keys, Action Center)
    if ($mode -eq 'bar') { try { [RetroBar.Brightness]::Watch() } catch { Say ("LOG:brightness unavailable: " + $_) } }
    # Pane Killer was restarted by the watchdog (it froze): the bar says so
    if ($mode -eq 'bar') {
      $frozeFile = Join-Path $env:LOCALAPPDATA 'RetroBar\froze.txt'
      if (Test-Path -LiteralPath $frozeFile) {
        try {
          if (((Get-Date) - (Get-Item -LiteralPath $frozeFile).LastWriteTime).TotalMinutes -lt 5) { Say 'FROZE:1' }
          Remove-Item -LiteralPath $frozeFile -Force
        } catch {}
      }
    }
    # Pane Killer was just updated (widget\update.ps1 left its result): the
    # bar says how it went (a failed one gets a card; a good one shows
    # What's new by itself)
    if ($mode -eq 'bar') {
      $updResult = Join-Path $env:LOCALAPPDATA 'RetroBar\update\result.json'
      if (Test-Path -LiteralPath $updResult) {
        try {
          if (((Get-Date) - (Get-Item -LiteralPath $updResult).LastWriteTime).TotalMinutes -lt 30) {
            $r = Get-Content -LiteralPath $updResult -Raw | ConvertFrom-Json
            Say ('UPDATED:' + ($r | ConvertTo-Json -Compress))
          }
          Move-Item -LiteralPath $updResult -Destination ($updResult + '.seen') -Force
        } catch {}
      }
    }
    # the menu bar's tray icons (read by us instead of Zebar's tray watcher):
    # started below by the bar on the main screen (with more than one
    # screen there's a bar on each, and only one can read the tray; the
    # others show what it reads)
    $monSig = ''
    $script:trayRole = 'pending'
    $script:nextFoot = (Get-Date).AddMinutes(1)
    while ($true) {
      # Serve queued commands first so startup requests (pins, etc.) never
      # wait behind the 2-second window-maintenance pass.
      $req = $null
      while ([RetroBar.Server]::Queue.TryDequeue([ref]$req)) {
        [RetroBar.Server]::Respond($req, [string](HandleCmd $req.Body))
      }
      if (((Get-Date) - $lastCheck).TotalSeconds -ge 2) {
        $lastCheck = Get-Date
        if ($parentId -and -not (Get-Process -Id $parentId -ErrorAction SilentlyContinue)) { FileLog 'Zebar is gone; stopping'; exit }
        $win = $N::FindWindow([NullString]::Value, $title)
        # Watchdog (top bar): Zebar's windows all run on one thread, so if it
        # stops responding the whole of Pane Killer freezes ("Not responding").
        # After 20 s of that, Pane Killer is restarted (the taskbar comes back
        # first, see QuitShell), rather than left frozen.
        if ($mode -eq 'bar' -and $win -ne [IntPtr]::Zero -and -not $script:restarting) {
          $hung = $false
          try { $hung = [RetroBar.Native]::IsHung($win) } catch {}
          if ($hung) {
            if (-not $script:hungSince) { $script:hungSince = Get-Date; FileLog 'Zebar stopped responding; watching' }
            elseif (((Get-Date) - $script:hungSince).TotalSeconds -ge 20) {
              FileLog 'Zebar has not responded for 20 s; restarting Pane Killer'
              $script:restarting = $true
              try { Set-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'RetroBar\froze.txt') -Value (Get-Date -Format o) -Encoding ASCII } catch {}
              try { $null = QuitShell $true } catch { FileLog ('watchdog: restart failed: ' + $_) }
            }
          } elseif ($script:hungSince) {
            FileLog ('Zebar is responding again (after ' + [int]((Get-Date) - $script:hungSince).TotalSeconds + ' s)')
            $script:hungSince = $null
          }
        }
        if ($win -ne [IntPtr]::Zero) {
          $seen = $true
          # which screen the widget is on, and how big and how scaled it is:
          # told to the page whenever that changes (screens plugged in or
          # out, resolution or scaling changed, the widget moved)
          try { [RetroBar.Pulse]::Widget = $win } catch {}
          $mj = $null
          try { $mj = [RetroBar.Native]::MonitorJson($win) } catch {}
          # (an older helper build can't tell screens apart: then this bar
          # reads the tray itself, as before)
          if (-not $mj -and $mode -eq 'bar' -and $script:trayRole -eq 'pending') {
            $script:trayRole = 'host'
            if (-not [RetroBar.Tray]::Running) {
              try { [RetroBar.Tray]::Start() } catch { Say ("LOG:tray failed: " + $_) }
            }
          }
          if ($mj -and $mj -ne $monSig) {
            $monSig = $mj
            Say ('MONITOR:' + $mj)
            if ($mode -eq 'bar') {
              if ($mj -match '"primary":true') {
                $script:trayRole = 'host'
                if (-not [RetroBar.Tray]::Running) {
                  try { [RetroBar.Tray]::Start() } catch { Say ("LOG:tray failed: " + $_) }
                  Say ("LOG:tray: " + [RetroBar.Tray]::Status)
                }
              } elseif (-not [RetroBar.Tray]::Running) { $script:trayRole = 'guest' }
            }
          }
          # keep the widget out of Alt+Tab and protect it from Alt+F4
          try { [void][RetroBar.Native]::MakeToolWindow($win) } catch {}
          try { [RetroBar.Native]::DisableClose($win) } catch {}
          # the dock also looks after the confetti window (it has no helper)
          if ($mode -eq 'dock') {
            $cw = $N::FindWindow([NullString]::Value, 'Pane Killer confetti')
            if ($cw -ne [IntPtr]::Zero) {
              try { [void][RetroBar.Native]::MakeToolWindow($cw) } catch {}
              try { [RetroBar.Native]::DisableClose($cw) } catch {}
            }
          }
          # still "always on top"? (something can switch that off, which
          # leaves the widget behind ordinary windows)
          try { if ([RetroBar.Native]::EnsureTopmost($win)) { FileLog ('was no longer always-on-top; put back (in front: ' + [RetroBar.Native]::ForegroundInfo() + ')') } } catch {}
          # and above other always-on-top windows
          if ($mode -ne 'search') {
            try { if ([RetroBar.Native]::KeepOnTop($win)) { FileLog ('put back on top (was under ' + [RetroBar.Native]::LastRaise + ')') } } catch {}
            # an ordinary window drawn over us anyway: note what it is, fix it
            try { $cov = [RetroBar.Native]::FixCovered($win); if ($cov) { FileLog ('an ordinary window was over the widget: ' + $cov) } } catch {}
          }
        }
        elseif ($seen) { FileLog 'widget window closed; stopping'; exit }
        elseif (((Get-Date) - $started).TotalSeconds -gt 60) { FileLog 'widget window never appeared; stopping'; exit }
        # Watchdog: the menu bar's page says "alive" every 10 s. If it goes
        # quiet for 2.5 minutes (the web view crashed or froze, which takes
        # every widget with it), restart Pane Killer. Time asleep and time
        # with a fullscreen app in front don't count.
        $now = Get-Date
        if ($script:lastAlive) {
          if (($now - $loopPrev).TotalSeconds -gt 10) { $script:lastAlive = $now }
          elseif ($mode -eq 'bar') {
            $fs = $false
            try { $fs = [RetroBar.Native]::FullscreenInFront() } catch {}
            if ($fs) { $script:lastAlive = $now }
            elseif (($now - $script:lastAlive).TotalSeconds -gt 150) {
              FileLog 'the menu bar page stopped answering for 2.5 minutes; restarting Pane Killer'
              $script:lastAlive = $null
              try { [void](QuitShell $true) } catch { FileLog ('restart failed: ' + $_) }
            }
          }
        }
        $loopPrev = $now
        # how much memory and CPU all of Pane Killer uses (one bar logs it)
        if ($mode -eq 'bar' -and $script:trayRole -eq 'host' -and $now -ge $script:nextFoot) {
          $script:nextFoot = $now.AddMinutes(10)
          try { FileLog ([RetroBar.Footprint]::Report([int]$parentId)) } catch {}
        }
        if ($script:cards.Count -and ($now - $script:helperStart).TotalSeconds -ge 8) {
          foreach ($l in @($script:cards)) { Say $l }
          $script:cards.Clear()
        }
      }
      $req = $null
      while ([RetroBar.Server]::Queue.TryDequeue([ref]$req)) {
        [RetroBar.Server]::Respond($req, [string](HandleCmd $req.Body))
      }
      $null = [RetroBar.Server]::Wake.WaitOne(1000)
    }
  }
  # Fallback if the C# part couldn't load: the old polling loop.
  while ($true) {
    if ($i % 50 -eq 0) {
      if ($parentId -and -not (Get-Process -Id $parentId -ErrorAction SilentlyContinue)) { exit }
      $win = $N::FindWindow([NullString]::Value, $title)
      if ($win -ne [IntPtr]::Zero) { $seen = $true }
      elseif ($seen) { exit }
      elseif (((Get-Date) - $started).TotalSeconds -gt 60) { exit }
    }
    if ($extras) {
      if ($i % 4 -eq 0) { [RetroBar.Win]::TrackForeground() }
      # dock: keep the Windows taskbar out of sight
      if ($script:hideTaskbar -and $i % 5 -eq 0) { [void][RetroBar.Win]::HideTaskbar() }
      $req = $null
      while ([RetroBar.Server]::Queue.TryDequeue([ref]$req)) {
        [RetroBar.Server]::Respond($req, [string](HandleCmd $req.Body))
      }
    }
    if ($mode -eq 'search' -and $extras) {
      $pr = [RetroBar.KeyHook]::Presses
      if ($pr -ne $lastPresses) { $lastPresses = $pr; Say 'WINKEY' }
    }
    # a game in front? (then the screen's edges don't bring anything out)
    if ($extras -and ($mode -eq 'dock' -or $mode -eq 'bar') -and $i % 8 -eq 0) {
      $g = 0; try { if ([RetroBar.Game]::Check()) { $g = 1 } } catch {}
      if ($g -ne $lastGame) { $lastGame = $g; Say ("GAME:" + $g) }
    }
    if ($mode -eq 'dock') {
      # dock: is the cursor resting on the bottom edge of the main screen?
      $p = [System.Windows.Forms.Cursor]::Position
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $zone = 'out'
      if ($p.X -ge $b.Left -and $p.X -lt $b.Right -and $p.Y -lt $b.Bottom) {
        if ($p.Y -ge $b.Bottom - 2) { $zone = 'bottom' } elseif ($p.Y -ge $b.Bottom - 320) { $zone = 'near' }
      }
      if ($lastGame -eq 1 -and $zone -eq 'bottom') { $zone = 'near' }
      if ($zone -ne $lastZone) { $lastZone = $zone; Say ("ZONE:" + $zone) }
    }
    if ($mode -eq 'bar') {
      $p = [System.Windows.Forms.Cursor]::Position
      # this bar's own screen (each screen has its own bar)
      $b = $(if ($win -and $win -ne [IntPtr]::Zero) { [System.Windows.Forms.Screen]::FromHandle($win).Bounds } else { [System.Windows.Forms.Screen]::PrimaryScreen.Bounds })
      $zone = 'out'
      if ($p.X -ge $b.Left -and $p.X -lt $b.Right -and $p.Y -ge $b.Top) {
        if ($p.Y -le $b.Top + 1) { $zone = 'top' } elseif ($p.Y -lt $b.Top + 90) { $zone = 'near' }
      }
      if ($lastGame -eq 1 -and $zone -eq 'top') { $zone = 'near' }
      if ($zone -ne $lastZone) { $lastZone = $zone; Say ("ZONE:" + $zone) }
      if ($i % 8 -eq 0) {
        $h = $N::GetForegroundWindow(); $id = 0
        [void]$N::GetWindowThreadProcessId($h, [ref]$id)
        $n = ''
        try {
          $proc = Get-Process -Id $id -ErrorAction Stop; $n = $proc.ProcessName
          try { $d = $proc.MainModule.FileVersionInfo.FileDescription; if ($d) { $n = $d } } catch {}
        } catch {}
        if ($n -and $n -ne $lastApp) { $lastApp = $n; Say ("APP:" + $n) }
        if ($extras) {
          $hkl = [RetroBar.Win]::CurrentLayout()
          $lang = [RetroBar.Win]::LayoutCode($hkl) + '|' + $hkl
          if ($lang -ne $lastLang) { $lastLang = $lang; Say ("LANG:" + $lang) }
        }
      }
    }
    $i++
    Start-Sleep -Milliseconds $tick
  }
} finally {
  FileLog 'helper stopped'
  # Leaving: give Windows its taskbar and screen space back.
  if ($extras -and $mode -eq 'search') {
    try { [RetroBar.KeyHook]::Uninstall() } catch {}
  }
  if ($mode -eq 'bar') {
    try { [RetroBar.Dimmer]::Stop() } catch {}
  }
  if ($mode -eq 'notify') {
    # Windows' own notification pop-ups back the way they were
    try { $null = [RetroBar.Banners]::Set($false) } catch {}
  }
  if ($extras -and $mode -eq 'dock') {
    try { $null = [RetroBar.Thumbs]::Set($title, '') } catch {}
    try { [RetroBar.Win]::SetAutoHide($false) } catch {}
    try { [RetroBar.Win]::ShowTaskbar() } catch {}
    try { [RetroBar.Win]::RestoreWorkArea() } catch {}
  }
}
