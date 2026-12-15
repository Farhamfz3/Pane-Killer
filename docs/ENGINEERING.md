# Pane Killer: engineering notes

How Pane Killer is built, how each system works, the rules for working on it,
and a log of every change. Written for whoever works on it next (Claude
included). **Read this before changing anything, and add to the log at the
bottom after every change.**

- Project folder (pack): `C:\Users\<you>\.glzr\zebar\MyRetroStyle` (Zebar's
  pack id is `MyRetroStyle`; the product is called Pane Killer).
- Per-user data: `%LOCALAPPDATA%\RetroBar` (logs, compiled helper DLL, dock
  pins, clipboard history, file index, feedback uploads, hidden download ids).
- Settings and other UI state: `localStorage` of Zebar's WebView2 (shared by
  every widget, since they all have the same origin).

---

## 1. The big picture

Pane Killer is a **Zebar 3.3.1** widget pack (Tauri 2 + WebView2). Each part of
the UI is a Zebar *widget*: a web page in its own transparent, always-on-top
window. Web pages can't do most of what a taskbar needs (window lists,
hotkeys, audio, Bluetooth…), so every widget starts a **helper**: a hidden
PowerShell process running `widget/helper.ps1`, which loads
`widget/RetroBar.cs` (C#) compiled to a DLL. The page talks to its helper over
`http://127.0.0.1:<port>/<token>` (JSON POSTs), and the helper talks back by
printing lines on stdout (`ZONE:top`, `APP:…`) that Zebar's `shellSpawn`
delivers to the page.

```
 Zebar (zebar.exe, one process, one UI thread for every window)
 ├─ widget   (top bar + mini "pill", one per monitor)  ─┐
 ├─ dock     (main monitor)                              │ each starts
 ├─ notify   (notifications, top-right)                  │ powershell helper.ps1
 ├─ search   (full-screen, shown on Win key)            ─┘ (mode bar/dock/notify/search)
 ├─ confetti (full-screen, click-through)
 ├─ settings ─┐
 ├─ tour      ├ no helper of their own: the MAIN top bar runs a whitelisted
 └─ feedback ─┘ set of helper commands for them ("helper-call" relay)
```

Widgets talk to each other on one `BroadcastChannel('retro-bar')` (section 5).

### Widgets (zpack.json)

| widget | page | placement | helper mode | notes |
|---|---|---|---|---|
| widget | widget/index.html | top, 100% x 50px, **all** monitors | bar | the top bar, the pill, menus, power, tray, timers, glass relay |
| dock | dock/index.html | bottom, 100% x 340px, primary | dock | pins, running apps, previews, bin |
| notify | notify/index.html | top-right 480px | notify | toasts, notification centre, problem cards |
| search | search/index.html | full screen, primary | search | search, calculator, clipboard history, Downloader, emoji, spell |
| confetti | confetti/index.html | full screen | none | celebration effect |
| settings | settings/index.html | 780x560 centre | none (relay) | hidden, not closed, when closed |
| tour | tour/index.html | 940x600 centre | none (relay) | welcome tour / what's new |
| feedback | feedback/index.html | 720x640 centre | none (relay) | feedback to Discord |

`privileges.shellCommands` allows `powershell` with any args for the widgets
that start helpers. **Never edit through Zebar's settings UI: it rewrites
zpack.json.** Zebar only reads zpack.json when it starts, so a new widget
needs a full quit and restart.

---

## 2. Rules (from the user; follow them)

- No "half-ass" fixes. Find the real cause, fix it properly, test it.
- Flexible between computers: **nothing hard-coded to one PC** (paths, user
  names, drives, hardware). Detect things; keep per-user data out of the pack
  folder (use `%LOCALAPPDATA%\RetroBar`).
- Anything that opens an app or a window **brings it to the front**.
- Power actions (shut down, restart…) need a confirmation.
- Never force-kill helpers without restoring the Windows taskbar.
- No Cloudflare / bot-detection bypassing. Pixabay only through its API key.
- Don't read the user's browsing history (Chrome's History DB is only ever
  touched for its downloads table, read-only, and that's now switched off).
- Don't use Zebar's settings UI (overwrites zpack.json).
- Commit/push to git only when asked.
- Talk to the user informally; be specific, not vague.
- Document every change in this file (section 10).

---

## 3. Building, testing, delivering

### Build (esbuild, in the sandbox)
```
B="env NODE_PATH=/opt/npm-tools/node_modules /opt/npm-tools/node_modules/.bin/esbuild --bundle --format=esm --jsx=automatic --external:https://* --define:process.env.NODE_ENV=\"production\" --target=chrome110 --minify --log-level=warning"
$B widget/src/app.jsx --outfile=widget/app.js
$B dock/src/dock.jsx --outfile=dock/app.js
$B notify/src/notify.jsx --outfile=notify/app.js
$B search/src/search.jsx --outfile=search/app.js
$B settings/src/settings.jsx --outfile=settings/app.js
$B tour/src/tour.jsx --outfile=tour/app.js
$B feedback/src/feedback.jsx --outfile=feedback/app.js
```
Every bundle includes `shared/*.js`, so **rebuild all of them when anything in
shared/ changes**. Zebar is imported from `https://esm.sh/zebar@3.0` (kept
external). `shared/window-kit.js` takes Zebar as a parameter instead of
importing it, so the test harness can swap in a mock.

### Checks
- Undefined names: `tsc --noEmit --allowJs --checkJs --jsx preserve --target es2022 --module esnext --moduleResolution bundler --skipLibCheck --lib es2022,dom <file> | grep -E "TS2304|TS2552|TS2448|TS2305|TS2724"` → must print nothing.
- C#: **there is no C# compiler in the sandbox.** It is compiled on the
  user's PC by `Add-Type` (C# 5 / .NET Framework 4 `csc`). So:
  - brace balance: `python3 /tmp/bal.py widget/RetroBar.cs` must print `0 0`
    (script: counts `{}` outside strings/comments; recreate if missing);
  - name-clash scan (`/tmp/scopes.py`): C# 5 refuses a local in a nested block
    with the same name as one in an enclosing block (CS0136). This broke the
    build once (`path`). Sibling blocks are fine; the scanner over-reports.
  - **C# 5 only**: no `$"…"`, no `?.`, no `=>` members, no `out var`, no
    `nameof`, no tuples, no `catch … when`. Lambdas and LINQ are fine.
  - **Non-ASCII characters only in comments.** In string literals use `\uXXXX`
    escapes (emoji as surrogate pairs, e.g. `\uD83D\uDC1E`); the compiler may
    read the file as the ANSI code page.
  - Check that every class/method you call exists, with that signature.
  - A failed build leaves `%LOCALAPPDATA%\RetroBar\build-errors.txt` (full
    compiler output) and Pane Killer keeps running the **previous** DLL
    (cached as `RetroBar-<hash>.dll`), with a "couldn't finish updating
    itself" problem card. After any C# change, ask the user to restart and,
    if that card shows, read build-errors.txt.
- `helper.ps1` must have **no BOM**, and PowerShell scripts should stay ASCII
  (Windows PowerShell 5 reads BOM-less files as ANSI).

### Test harness (`/home/claude/test`)
- `cp ../MyRetroStyle/shared/*.js shared/ && ./build.sh` builds test copies of
  every widget with Zebar mocked (`bar2/`, `dock/`, `search/`, `settings/`,
  `tour/`, `feedback/`).
- Serve: `(setsid nohup python3 -m http.server 8765 --directory /home/claude/test >/dev/null 2>&1 &)`
  (it dies between sessions: restart it if a test says ERR_CONNECTION_REFUSED).
- Run: `env NODE_PATH=/opt/node22/lib/node_modules node <script>` (Playwright,
  Chrome at /usr/bin/google-chrome).
- Bar mock: `window.__fakeHelper.<cmd> = reply-or-fn`, `window.__cmds`
  (commands called), `window.__emit('LINE\r\n')` (feed a helper line),
  `window.__setOut(provider, value)` (Zebar providers: media, battery…).
  A fresh context opens the welcome tour on its own: set
  `localStorage['pk-tour'] = {"welcomed":true,"seen":"1.0.0"}` first.
- Window pages (settings/tour/feedback) have a pretend bar in their
  index.html that answers `helper-call`s and records them in `window.__calls`.
- Useful scripts: `combo/{timers,tray,icons,tourauto,opening,mediapick,coverbatt,desktop,relay}.js`,
  `settings/t1.js` (every page), `settings/t4.js` (glass), `search/clip.js`,
  `tour/{shots,sheet,reuse,whatsnew}.js` (`sheet.js out "page:ms,ms" …` then
  `python3 /tmp/grid.py out.png <cols>` for a contact sheet of scene frames),
  `feedback/t1.js`. `combo/dl.js` tests downloads (feature switched off).

### Delivering to the user's PC (no shell there; file bridge only)
1. Copy each changed file to `/mnt/user-data/outputs/MyRetroStyle/<path>`, `sleep 2`.
2. `device_stage_files` the PC copies → note each `mtimeMs`; `cmp` the staged
   copy against the last delivered copy in outputs (it must be identical:
   otherwise the user changed it; look before overwriting).
3. `device_commit_files` with `expectedMtimeMs` (new files: none).
4. Stage again and `cmp` against the local file: every file must match.
5. Tell the user to restart Pane Killer (fully quit + start if zpack.json
   changed).

---

## 4. The helper (`widget/helper.ps1` + `widget/RetroBar.cs`)

- Started by each widget through `runHelper` (`shared/life.js`):
  `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File <pack>\widget\helper.ps1 -title <window title> -token <random> -mode <bar|dock|notify|search>`.
  The path comes from where the widget page lives, so the pack can be
  anywhere.
- It compiles RetroBar.cs once per content hash into
  `%LOCALAPPDATA%\RetroBar\RetroBar-<sha256[:16]>.dll` (one build at a time:
  mutex `Local\RetroBarBuild`, built in a separate process, errors to
  build-errors.txt).
- It prints `PORT:<n>`, then serves JSON commands. Some commands are answered
  directly by the C# server (`Server.Handle`, "fast paths": `region`,
  `backdrop`, `settingswin`, `below`, `clip`, `chime`, `fdm`, `focusself`,
  `restorefocus`, plus raw `POST /<token>/upload?name=` for feedback files and
  `GET /<token>/media/…` for the Downloader's video previews); everything else
  goes through PowerShell's `switch` (one at a time).
- PowerShell commands: apps appvol appmute status notifs banners bannertest updinstall updstatus updapply fileloc endtask
  focusapp fginfo image notificon notifopen trayowners setpins applist files
  indexstatus reindex run copy pickfile power shellquit winkeystatus
  adminstatus adminsetup pickfolder winkeysetup wifi wifiradio wificonnect
  wifidisconnect bt btradio btconnect btremove btscan btpair btpairstatus
  wififorget airplane stats setoutput toolwin cursor jobpoll jobkill ytcheck
  ytinstall fbinfo feedback fbstatus ytfolders ytsearch ytinfo ytplaylist
  ytstream ytpreview ytfile ytproxy ytproxystatus ytsuggest webget webpoll
  ytdownload ytconvert ytmove ytimport ytreveal ytclean mediaart brightness
  setbrightness blackout layouts setlayout wins icon activate minimize
  closewin startmenu launch pins confetti snaps pin unpin bin emptybin
  mediakey shell thumbs alive barspan dockspan tray traypics trayact log
  region taskbar reserve open.
- Lines it prints to the page: `PORT:` `ZONE:` (top/bottom/out/near: where the
  cursor is) `APP:` (app in front) `LANG:` `MONITOR:` `GAME:` (a game is in
  front) `BRIGHT:` `BLACKOUT:` `FROZE:` (restarted by the watchdog) `LOG:`.
- Main loop (every ~2 s): stops when Zebar's process is gone (`Zebar is gone;
  stopping`), restores things, and in **bar** mode runs the **watchdog**: if
  the bar's own window is "Not responding" (`Native.IsHung`) for 20 s, it
  writes `RetroBar\froze.txt` and calls `QuitShell $true` (taskbar back,
  Zebar restarted). On the next start the bar shows "Pane Killer was
  restarted" (from `FROZE:`).
- Logs: `%LOCALAPPDATA%\RetroBar\logs\{bar,dock,notify,search}.log` (helper
  lines and page lines via the `log` command; `makeLog` in life.js dedupes the
  same line within 10 s).
- C# classes (RetroBar namespace): Server Req Audio Json Win Thumbs Notifs
  UiThread Unelevated Shortcuts Backdrop BlurForm Confetti Tray AppIds
  SettingsWin Front Snaps KeyHook SearchFocus FileIndex ShellOps Pulse
  Brightness Blackout BtAudio Airplane Fdm ChromeDls Feedback Chime
  ClipHistory Game Stats AudioOut WebPages Jobs Native MediaProxy Footprint.

---

## 5. Messages between widgets (`BroadcastChannel('retro-bar')`)

| type | from → to | meaning |
|---|---|---|
| `helper-call` {req, cmd, args, from} / `helper-reply` {req, result/error} | settings/tour/feedback → main bar | run a whitelisted helper command (`SETTINGS_HELPER_CMDS` in widget/src/app.jsx). `from` picks the window: `PK_WINDOWS = {settings, tour, feedback}` → its title for `backdrop` (owner) and `settingswin` (`win`). `fbupload` carries a Blob: the bar POSTs it to the helper's `/upload`. |
| `<w>-ping` / `<w>-here` / `<w>-show` (w = settings, tour, feedback) | anyone ↔ window | is the window open? / yes / show this (page, mode…) |
| `pk-opening` {name, on, what} | open-window.js → main bar | a window is starting: "Opening …" card on the pill until `on:false` |
| `pk-problem` {id,title,detail,key,actions,kind} / `pk-problem-action` | any → notify / notify → reporter | problem cards (`reportProblem` in life.js); notify adds "Report it" (opens feedback) to non-info cards |
| `pk-update` {state} | shared/updates.js → all | what the last GitHub check found (also in localStorage `pk-update`) |
| `pk-update-go` / `pk-update-progress` {stage, pct, version, error} | settings/card/search → main bar / bar → all | install the newer release / how it's going (`downloading`, `restarting`, `error`) |
| `pk-banner-test` / `pk-banner-test-done` {ok, error} | settings → notify / notify → settings | send a test notification through Windows |
| `pill-notif`, `pill-notif-ack`, `pill-notif-open` | notify ↔ bar | notifications shown on the pill |
| `bar-mode?` / `bar-mode` | any ↔ bar | is the bar mini/full, intro running, main? |
| `media-cmd` / `media-cmd-ack` | search → bar | next / previous / play-pause |
| `search-toggle`, `center`, `center-hover`, `bar-menu`, `pins-changed`, `tray-*`, `timers`, `confetti-*`, `clip-clear`, `copied` | various | see the code where they're posted |

---

## 6. Storage

`localStorage` (shared by all widgets):
- `pk-settings`: every setting (`shared/settings.js` DEFAULTS: accent,
  seeThrough (Glass Mode), bootAnimation, barLayout, barAutoHide,
  bar/dock reveal & hide delays, clock24, clockSeconds, clockDate, tempUnit,
  volumeStep, brightnessStep, pill* (opacity, glow, song, battery, power,
  time left, clock, song cards, notif cards, card seconds, timers,
  downloads), dock* (autohide, size, magnify, amount, preview delay),
  hideTaskbar, popupSeconds, maxPopups, searchEngine, searchFiles,
  searchRecent, clipHistory, clipMax, mediaFolder, pixabayKey).
  `onSettings` fires in every widget when it changes.
- `pk-tour` {welcomed, seen, resume}: tour state (shared/open-tour.js).
- `pk-update` {checkedAt, latest:{version,name,url,size,digest,page,date}|null, error}: the last
  look at GitHub's latest release. `pk-update-later` {version, until}: "Later" on the card (a day).
- `pk-<window>-ask`, `pk-<window>-starting`, `pk-settings-page`: what a window
  should show when it starts / a start is under way.
- `pk-timers`: running timers (shared/timers.js). `pk-feedback-name`: the
  name in the feedback form. `pk-wh-per-pct`: battery learning.
  `retro-*`: older keys (bar/dock/notify/search state, tray order/pins).

`%LOCALAPPDATA%\RetroBar\`: `logs\*.log`, `RetroBar-*.dll`,
`build-errors.txt`, `pins.json` (dock pins; was `dock\pins.json` in the pack
until 1.0.0, moved over automatically), `clipboard\` (DPAPI-encrypted
history + images), `files.idx` (search index), `feedback\` (uploads, deleted
after sending or after a day), `fdm-hidden.txt`, `chrome-hidden.txt`,
`admin-mode.json`, `froze.txt` (watchdog marker), `banners-backup.txt`
(each app's Windows pop-up setting from before Pane Killer hid it; deleted
once everything is put back). `update\`: `PaneKiller-<v>.zip` (the download),
`staged\` (unpacked, deleted after), `apply.ps1` (copy of widget/update.ps1),
`backup-<old version>\` (the files the last update replaced), `result.json`
(→ `.seen` once the bar has read it), `update.log`.

Setup.exe adds: `%LOCALAPPDATA%\Programs\Pane Killer\Setup.exe` (the
uninstaller), HKCU `...\Uninstall\PaneKiller` (Windows' apps list, plus what
to undo: `InstalledZebar`, `AddedRun`, `RemovedStartup`), maybe HKCU Run
`Pane Killer`, the Start menu shortcut `Pane Killer.lnk`, and its log
`%TEMP%\PaneKiller-setup.log` (copied to `logs\setup.log`).

Pack folder: only code, plus `config.json` (the Discord feedback webhook,
scrambled: `"feedback": "pk1:" + base64(utf8(url) XOR "PaneKiller-feedback")`;
written by `tools/set-feedback-link.cmd`; **in .gitignore, never commit it**).

---

## 7. Systems

### Top bar and pill (widget/src/app.jsx, widget/styles.css)
- One bar per monitor; `isMainRef.current()` is true for the main monitor's
  bar, which does the once-only jobs (relay, tour auto-open, pill cards).
- Modes: **mini** (the pill, a small window region) and **full** (the bar
  slides out when the cursor reaches the top edge, `ZONE:top` from the
  helper). The window's click region is set with the `region` fast path.
- Pill parts: song (cover turns while playing; held still on battery since
  1.0.0 except in the song card), timers, downloads (off), battery, power
  draw, time left, clock. Pill "cards" (`offerStage` / `stageQueue` /
  `endStage`): media (new song), timer done, notification, download done,
  `opening` (a window starting). The bar grows the window tall for a card.
- Media: `pickMedia` chooses the session itself (the one that started playing
  most recently, else Windows' current, else the last one played) because
  Windows' `currentSession` sticks to the previous app (Media Player bug).
- Bar items are laid out from `barLayout()` (settings → Top bar editor).
  `BAR_ITEMS` in shared/settings.js; `FEATURES.downloads` filters the
  downloads item.
- Tray: icons ranked by saved order (`trayRank`), keys from C# `Tray.KeyOf`
  (GUID or exe:uid, stable across restarts), pinned icons right of the
  chevron (drag past the arrow).
- Glass Mode: `shared/glass.js` (`makeGlass`, `useGlassPiece`) asks the C#
  `Backdrop` for acrylic-blur windows ("slots") under each piece, owned by a
  window title; it eases them (Glide, DwmFlush pacing) on its own thread.
  Owner titles allowed: the widget's own, `Pane Killer settings`,
  `Pane Killer tour`, `Pane Killer feedback` (anything else falls back to the
  bar's own title: that bug once put the tour's blur at the top-left).
  `Backdrop.Replay(title)` re-shows a window's remembered glass instantly
  when SettingsWin shows it (no blur delay).
- Boot animation, timers (`shared/timers.js`, pill + "Time's up" card +
  `Chime`), weather, clock, power menu (confirmations), stats card (watts,
  RAM, CPU/GPU; temps from the ASUS ATKACPI driver if present, else Windows'
  thermal zone, else none).

### Dock (dock/src/dock.jsx)
- Pins from the helper (`pins`, `setpins`, `pin`, `unpin`); first run imports
  the Windows taskbar's pinned shortcuts. Stored in
  `%LOCALAPPDATA%\RetroBar\pins.json`.
- Running windows matched to pins by AppUserModelID / exe (C# AppIds,
  Shortcuts). Magnification, previews (Thumbs: DWM thumbnails), right-click
  menu, drag to reorder, bin (full/empty glyphs), downloads folder, search.
- Hides in games (`GAME:`), auto-hide, boot stagger.

### Notifications (notify/src/notify.jsx)
- Windows notifications are read by the C# `Notifs` from Windows' own
  notification database (`%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db`,
  through winsqlite3, watched with a FileSystemWatcher).
  Shown on the pill (`pill-notif`) or as pop-ups; the notification centre
  under the clock while the full bar is out (grouped by app, swipe to
  dismiss there only).
- Problem cards (`pk-problem`) from every widget, with "Report it".
- **Windows' own pop-ups hidden while Pane Killer runs** (setting
  `hideWindowsPopups`, default on; Settings › Notifications). C# `Banners`,
  run by the **notify helper** (one notify widget, primary screen, so one
  owner):
  - Per app: `HKCU\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\<app id>`,
    DWORD `ShowBanner` = 0 (what Settings › Notifications › app › "Show
    notification banners" writes; no value = on). Banners off still sends
    notifications to the notification centre, i.e. into wpndatabase.db, which
    is what Pane Killer reads. **Never** use the global switches
    (`PushNotifications\ToastEnabled`, `NOC_GLOBAL_SETTING_TOASTS_ENABLED`):
    those stop notifications altogether, and Pane Killer would see nothing.
    Do Not Disturb was rejected too: undocumented state (CloudStore/WNF), and
    priority apps/alarms break through it.
  - Before changing an app, its old state (`none` = no value, or the number)
    is written to `%LOCALAPPDATA%\RetroBar\banners-backup.txt` (app id, tab,
    value). Apps already at 0 (muted by the person) are not touched or
    recorded, so they stay muted after Pane Killer.
  - Every 4 s it re-checks, so apps that appear later get muted too. If an
    app Pane Killer muted is found at 1 again, the person turned it back on
    in Windows: it's dropped from the backup and left alone for the session.
  - Skipped: app ids matching `calling|alarm|incomingcall|voip` (their
    banners have buttons that matter: snooze, answer).
  - Put back (`Set(false)` → `RestoreAll`): when the setting is turned off;
    in the notify helper's `finally` (Zebar closed or crashed: helpers notice
    the parent is gone); and in QuitShell's restart/quit script (covers a
    helper that was force-stopped). Only values still at 0 are put back (if
    the person changed one meanwhile, theirs wins). The backup file survives
    a crash/power cut; the next start keeps its entries, and the next clean
    stop restores them.
  - Commands: `banners {on}` (notify helper), `bannertest {title,text}`:
    registers Pane Killer's own app id (`HKCU\Software\Classes\AppUserModelId\PaneKiller`,
    DisplayName "Pane Killer", IconUri `resources\icon.png`), mutes its
    banner (`Banners.Prepare`), and shows a real toast through
    `Windows.UI.Notifications` (PowerShell WinRT). Settings' "Send a test"
    asks the notify widget over the channel (`pk-banner-test` →
    `pk-banner-test-done {ok,error}`), because only the notify helper's
    process knows whether hiding is on.

### Search (search/src/search.jsx + calc.js, spell.js, tools.jsx, clipboard.jsx, youtube.jsx)
- Win key (C# KeyHook) toggles it. Apps, files (C# FileIndex, `files.idx`),
  web, calculator and conversions, timers (`timer 5m`), Pane Killer commands
  (`pk:` entries: settings, tour/welcome, what's new, feedback), emoji, spell
  check, clipboard history (`clip`, C# ClipHistory: DPAPI-encrypted, skips
  password managers' private formats, pastes with Ctrl+V after focus
  returns), the Downloader (`downloader`: yt-dlp + ffmpeg + Deno, YouTube +
  Pixabay (API key) + MyInstants, trims/converts, saves to the media folder,
  imports into the open DaVinci Resolve project with Python).

### Settings window (settings/src/settings.jsx)
- Pages: Look, Top bar, Pill, Dock, Notifications, Search, Downloader,
  System. Rows: `Row label sub words`. Closing hides it (SettingsWin).
  System: hide taskbar, run as administrator (Task Scheduler), Windows key
  helper (winkey.ps1 installed to `%ProgramFiles%\PaneKiller`), restart, logs,
  version + what's new, welcome tour, send feedback, reset.

### Pane Killer's own windows (settings, tour, feedback)
- Opened with `windowOpener` (shared/open-window.js): ping → show if it's
  there; else `startWidgetPreset(name)` (then `startWidget` as a fallback),
  posting `pk-opening` so the pill says "Opening …". Wrappers:
  open-settings.js, open-tour.js (`openTour(zebar, mode, {since, page})`),
  open-feedback.js (`openFeedback(zebar, {kind, text})`).
- Inside: `makeWindowKit({zebar, title, from})` (shared/window-kit.js):
  `barHelper` (relay), `winDo` (SettingsWin show/hide/drag), glass, drag,
  bringForward. **Closing hides the window** (`winDo('hide')`); closing a
  Zebar window from its own page leaves an empty zombie window (and probably
  froze Zebar once). While hidden they draw nothing (`live` state).
- C# `SettingsWin`: only the three titles; `Fit()` shrinks a window to the
  screen's work area (small laptops) and keeps it on screen when shown.

### Welcome tour / What's new (tour/src/tour.jsx, stage.jsx, scenes.jsx)
- Pages (`WELCOME`): chapters Tour (hello, topbar, songcard, dock, search,
  timers, clipboard, notifications, downloader, tray, yours), Set up (look,
  taskbar, admin, winkey), **Feedback** (spotlight page: glowing frame,
  "Important" dot, "Send feedback now" button, Next held 4 s the first time:
  `hold`), Done.
- What's new: `whatsNewPages(since)` from `shared/releases.js` (features with
  a `scene`, then the patch notes page). `shared/version.js` has VERSION and
  `compareVersions`.
- Auto-open (main bar, after the intro): resume after a restart (`pk-tour.resume`,
  10 min) → welcome if not `welcomed` → what's new if `seen` < VERSION and
  there are releases in between → else mark seen.
- Scenes: a 400x250 pretend desktop scaled 1.3x; each scene is a pure
  function of `t` (ms into its loop) built from minis in stage.jsx (Pill, Bar
  with `barRight()` positions, Dock with `dockSlots()`, AppWindow, Search,
  Menu, Cursor, Keys…) and helpers `kf` (keyframes), `seg`, `typed`, `blink`.
  `SCENES` = {name: {loop, Scene}}. To aim the cursor, measure the target in
  the harness (see the measure script pattern) instead of guessing.

### Feedback (feedback/src/feedback.jsx, C# `Feedback`)
- Form: kind (bug/idea/other), name (remembered), message, up to 10
  pictures/videos (drop, paste Ctrl+V, choose), include logs, include
  details. Files upload as they're added (`fbupload` → C# `Feedback.Receive`
  streams to `RetroBar\feedback\`). Send → `feedback` → C# thread: videos over
  9.5 MB shrunk with ffmpeg (bitrate from duration, 854/1280/1920 wide,
  `-fpsmax 30`, a second try at 72%; refuses if the video bitrate would be
  under 90 kbps: "too long"), big pictures re-saved as JPEG, logs tailed to
  400 KB each, details.txt (Windows version, screens + the page's info:
  version, settings with keys blanked); batched into Discord webhook messages
  of ≤ 10 files and ≤ 9.5 MB; 429 retries; 30 s between sends. Status by
  `fbstatus` (state, step, pct, code).
- ffmpeg is found like the Downloader finds it (`YtTools`/`FindExe`:
  PATH, WinGet links/packages, C:\ffmpeg…); "Install ffmpeg" uses `ytinstall`.
- Webhook: config.json (see section 6). `tools/set-feedback-link.cmd` tests
  and saves it.

### Downloads from FDM and Chrome (switched off: `FEATURES.downloads = false`)
- FDM: follows FDM's live log (`%LOCALAPPDATA%\Softdeluxe\Free Download Manager\logs`)
  and disk writes; C# `Fdm`. Chrome: watches `*.crdownload` files in Chrome's
  download folders (from each profile's Preferences + Windows' Downloads);
  Chrome 114+ locks its databases, so no totals/percent. C# `ChromeDls`.
  UI: pill part, `DownloadsItem`/`DownloadsMenu`, done card, tour scene
  `downloads`. To bring back: set the flag to true, re-add the tour page.

### Updates (shared/updates.js, widget/src/app.jsx, C# `Updater`, widget/update.ps1)
- **Finding one:** `checkForUpdate()` fetches
  `https://api.github.com/repos/<REPO>/releases/latest` from the page itself
  (GitHub's API allows it from a browser; no sign-in, 60/hour per address).
  A release counts if its tag is `v<version>` and it has an asset
  `PaneKiller-<version>.zip`; GitHub's `digest` (`sha256:…`) for that asset
  is kept to check the download. 404 = no releases yet (not an error).
  `REPO` is in shared/version.js.
- **The main bar** looks 90 s after starting and every 6 h (setting
  `checkUpdates`), and if there's a newer version that wasn't put off
  ("Later" = a day), posts a card: `reportProblem` kind `'update'` (notify
  draws it with an up arrow in the accent colour, 45 s, no "Report it"),
  buttons Update now / Release page / Later.
- **Installing** (only the main bar does it; everyone else sends
  `pk-update-go`): helper `updinstall {url, version, size, digest}` →
  C# `Updater.Start` downloads on its own thread to
  `RetroBar\update\PaneKiller-<v>.zip` (github.com addresses only), checks
  the size and SHA-256; the bar polls `updstatus` every 500 ms, shows a pill
  card (kind `updating`: "Update to x / Downloading… 42% done", then
  "Installing… / Restarts by itself") and posts `pk-update-progress`. Then
  `updapply` (helper.ps1 `ApplyUpdate`): Expand-Archive to `update\staged`,
  checks zpack.json `name` = MyRetroStyle and `version` = the one asked for,
  and that release-files.txt is there; copies widget\update.ps1 to
  `update\apply.ps1` and starts it hidden (-EncodedCommand with every path
  quoted), with `$script:restarting` set so the watchdog stays quiet.
- **update.ps1** (runs on after Zebar is gone): mutex `PaneKillerRestart`;
  kills Zebar, waits ≤ 8 s for the helpers (they give back the taskbar and
  pop-ups), stops leftovers and tidies with the old DLL (as QuitShell);
  backs up every file in new ∪ old release-files.txt to
  `update\backup-<from>\`; copies the new files (10 tries each, files can stay
  locked a moment); removes files the old list had and the new one doesn't
  (and their emptied folders). **Nothing outside those lists is touched**
  (the dev PC's src/, docs/, .git stay). Any failure → copies the backup back
  and deletes files it had newly created. Writes `result.json`
  {ok, from, to, error, at}, starts Zebar (the admin task if "Run as
  administrator" is on, else via explorer.exe so it has normal rights).
- **After the restart:** the bar's helper reads `result.json` (< 30 min old),
  says `UPDATED:{json}` and renames it `.seen`. A failed update → problem card
  ("didn't finish, the old files were put back"). A good one needs nothing:
  the tour sees `VERSION` > `seen` and opens What's new.
- Settings › System: "Updates" (status line + Check now / Update now, shows
  progress) and "Look for updates" (toggle). Search: "Update Pane Killer"
  opens Settings at System.

### Releases (tools/make_release.py)
- Run in the sandbox clone (`/home/claude/pane-killer`, remote
  https://github.com/Farhamfz3/Pane-Killer.git) after committing + pushing:
  `python3 tools/make_release.py X.Y.Z --config <config.json> [--setup Setup.exe] --publish`.
- Checks the version matches in shared/version.js, zpack.json and has an
  entry in shared/releases.js (read with node; becomes the GitHub notes,
  plus a footer: new users → Setup.exe, others → it updates itself).
- Zip = files from `git ls-files` matching the **allowlist** `FILES`
  (zpack.json, LICENSE, README.md, resources/*, shared/fonts*, each widget's
  index.html/app.js/styles.css, widget/helper.ps1, RetroBar.cs, winkey.ps1,
  update.ps1) + config.json (from --config; the repo never has it) +
  release-files.txt (the list; the updater and the uninstaller use it). Fails
  if a required file is missing or a listed file has uncommitted changes.
- --publish: refuses unless HEAD = origin/main, then `gh release create
  vX.Y.Z <zip> [Setup.exe] --target <HEAD> --latest`. **Doesn't work from the
  sandbox**: creating releases is refused there (HTTP 403, "not permitted for
  this session type"; the Actions API is blocked too). So: build the zip
  without --publish, deliver the zip + Setup.exe + release-notes.md to the PC
  (`dist\vX.Y.Z\`, gitignored), and the user makes the release on GitHub
  (Releases › Draft a new release › tag vX.Y.Z on main, title, paste notes,
  attach both files, "Set as the latest release"). Reading releases (GET)
  works from the sandbox, so check it afterwards with
  `gh api repos/Farhamfz3/Pane-Killer/releases/latest`.
- config.json for releases: staged from the PC
  (`C:\Users\fishx\.glzr\zebar\MyRetroStyle\config.json`), kept at
  `/home/claude/secrets/config.json`.
- **To release a new version:** bump `VERSION` (shared/version.js) and
  `version` (zpack.json), add a RELEASES entry (features → What's new pages),
  rebuild all bundles, commit, push, run make_release with --publish. Setup.exe
  only needs rebuilding when installer/Setup.cs changes (it always downloads
  the latest release), but attach it to every release so "latest" has it.

### Setup.exe (installer/Setup.cs, build.cmd, setup.manifest, icon.ico)
- WinForms, C# 5, compiled **on Windows** by `installer\build.cmd` with
  `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe` (no compiler in the
  sandbox). Output `installer\out\Setup.exe`; errors in `out\build.txt`
  ("ok" when it worked). References: System.Management (helper processes),
  System.Web.Extensions (JavaScriptSerializer), System.IO.Compression(.FileSystem).
  asInvoker (per-user install); Windows prompts only for the Zebar .msi, for
  closing an elevated Zebar (taskkill), and for removing the admin parts.
  Same rules as RetroBar.cs: ASCII only outside comments (`\uXXXX`).
- Install: finds Zebar (HKLM/HKCU Uninstall "Zebar" → ProductCode,
  DisplayVersion, InstallLocation; else Program Files\glzr.io\Zebar; else the
  running process); needs ≥ 3.3.1 or installs 3.3.1 from
  `api.github.com/repos/glzr-io/zebar/releases/tags/v3.3.1` (the .msi for
  x64/arm64, `msiexec /i … /passive`; per-machine). The Zebar installer
  doesn't start Zebar, and doesn't add it to sign-in.
  Pane Killer: newest release (or a `PaneKiller-*.zip` next to Setup.exe),
  SHA-256 checked, extracted, files from release-files.txt copied into
  `%USERPROFILE%\.glzr\zebar\MyRetroStyle` (pack id = zpack `name`, the
  folder name doesn't matter to Zebar). settings.json `startupConfigs`:
  MyRetroStyle widget/dock/notify/search, preset default (confetti, settings,
  tour, feedback are started on demand); `glzr-io.starter` entries removed and
  remembered (RemovedStartup). Writing settings.json before Zebar's first run
  also stops Zebar installing its starter pack (it only does that when it
  creates settings.json itself). Sign-in: adds HKCU Run "Pane Killer" only if
  nothing starts Zebar yet (Run entries, Startup folder, the admin task, the
  old fast-start task). Copies itself to Programs\Pane Killer, registers in
  the apps list, Start menu shortcut (WScript.Shell by reflection), starts
  Zebar (admin task, else explorer.exe).
- Uninstall (`Setup.exe /uninstall`, from Settings › Apps): closes Zebar
  (Tidy: newest RetroBar-*.dll by reflection → taskbar back, Banners.Set(false);
  then banners-backup.txt itself), removes the admin parts in one elevated
  PowerShell (Win key + Pane Killer tasks, the \PaneKiller task folder,
  %ProgramFiles%\PaneKiller, and re-enables the Zebar start-up entries "Run as
  administrator" had switched off, unless Zebar is being removed too),
  settings.json (ours out, RemovedStartup back), Run value, shortcut, the
  files in release-files.txt (then the folder if it's empty), the PaneKiller
  app id + its notification setting; optionally %LOCALAPPDATA%\RetroBar and
  Zebar (`msiexec /x {ProductCode}`, ticked by default only if Setup installed
  it); then the apps-list entry, and deletes its own folder after closing
  (`cmd /c ping … & rmdir`).

### Game detection (C# `Game`)
- Foreground app is a game if Windows' GameConfigStore lists it, it's in a
  known library folder (steamapps, Epic, GOG, …, plus a few names), or it's a
  bare full-screen window using Direct3D. `GAME:` → bar/dock stay out of the
  way.

---

## 8. Known limitations / ideas

- **Wi-Fi menu parses `netsh` output in English** ("State", "Signal",
  "connected"). On Windows in another display language the Wi-Fi list will be
  empty. Fix: use the Native Wifi API (wlanapi.dll) in C#.
- Chrome/FDM downloads: switched off until they're polished (no percent for
  Chrome; FDM is log-based).
- The Discord webhook can be extracted from a copy of Pane Killer; if it gets
  abused, delete it in Discord, make a new one, run set-feedback-link.cmd,
  ship an update.
- Hidden Windows pop-ups: if Pane Killer is uninstalled while banners are
  hidden (or it never gets a clean stop again), apps stay muted. **The
  uninstaller must restore them** (`[RetroBar.Banners]::Set($false)` with
  the DLL, or read banners-backup.txt itself). Also unconfirmed when
  written: whether Windows applies a `ShowBanner` change to an app that's
  already showing notifications without a sign-out (the Settings app
  applies it at once; a direct registry write might be cached). Check with
  "Send a test" in Settings; if Windows still shows its pop-up, the fallback
  is restarting the per-user `WpnUserService_*` or Do Not Disturb.
- Setup.exe isn't code-signed: SmartScreen says "Windows protected your PC"
  (More info › Run anyway). A certificate would fix it (costs money).
- Updates can't roll back by themselves after a *successful* swap that then
  misbehaves; the previous files are in `RetroBar\update\backup-<v>\`.
- The updater can't update Zebar itself; Setup only installs 3.3.1 when
  Zebar is missing or older.
- Settings live in Zebar's WebView2 storage, so uninstalling (even with
  "delete my data") doesn't reset them; reinstalling brings them back.

---

## 9. Lessons learned (things that bit us)

- C# CS0136 name clash failed the build silently for hours (Pane Killer kept
  running an old DLL). Always scan names; ask for build-errors.txt.
- Generated sound: an envelope that starts at 0 plus "stop when quiet" made
  every note silent. Render audio in Python and listen/measure first.
- Glass owner titles must be whitelisted in C# too, not just relayed by JS.
- Tests that start "fresh" now trigger the welcome tour (and its pill card).
- Chrome locks History (exclusive) since v114: don't try to read it.
- FDM writes to its DB only when downloads finish; follow its log instead.
- Zebar windows closed from their own page leave empty windows: hide instead.
- `button { all: unset }` resets `box-sizing`: add `box-sizing: border-box`
  to buttons with width:100%.

---

## 10. Change log

Newest last. Each entry: date, what changed, files, how it was tested.

### Before 2026-12-13 (summary)
Batches 1–5 built: the top bar and pill, dock, notifications, search (apps,
files, calculator, emoji, spell, Downloader), settings window, Glass Mode,
admin mode, Windows key helper, clipboard history, timers, boot animation,
tray pinning and order, game detection, FDM downloads, the bin icon.

### 2026-12-13
- **Fixes round**: Media Player detection (`pickMedia`), pill cover held still
  on battery (`Cover still`), "See-through" renamed "Glass Mode", every
  settings description rewritten, settings blur delay fixed
  (`Backdrop.Replay`), Chrome downloads (first via History DB, later via
  .crdownload files), ✕ button centred. Build broke on CS0136 (`path` in the
  `fdm` fast path) → renamed to `file`.
- **Tour window** (new widget `tour`): welcome tour (17 pages then) + what's
  new, scenes, auto-open, search/settings entries. Glass owner whitelist fix
  in C#.
- **Fixes round 2**: softer timer chime (C/E/G sine bell), Downloader tour
  page, notifications text, "Make it yours" accent visible, "Opening …" pill
  card + busy buttons, tour hides instead of closing (zombie windows),
  watchdog restarts Pane Killer if Zebar hangs 20 s, Chrome downloads via
  .crdownload.
- **Feedback**: new widget `feedback`, C# `Feedback` (Discord webhook,
  ffmpeg shrinking, batching), upload route, relay `from` map, "Report it" on
  problem cards, search + settings entries, `tools/set-feedback-link.*`,
  `shared/window-kit.js` (tour moved onto it). Downloads switched off
  (`FEATURES.downloads`), tour's downloads + extras pages removed.

### 2026-12-14
- **Feedback page in the tour** (`feedback` scene + spotlight page, Next held
  4 s, "Send feedback now" button). Tour: 17 pages.
- **Readiness audit** (for other people's PCs):
  - dock pins moved from `dock\pins.json` (in the pack, holding the user's own
    paths) to `%LOCALAPPDATA%\RetroBar\pins.json`, migrated automatically;
  - old `debug.log`/`helper.log` files removed from every widget folder (not
    just widget\);
  - `\spt\` removed from the game folder list; `jdownloaded` removed from the
    Downloader's skipped folders;
  - Pane Killer's windows fit small screens (`SettingsWin.Fit`);
  - `.gitignore`: config.json, *.log, dock/pins.json, dev leftovers;
  - zpack.json version 1.0.0, real description, real preview image
    (`resources/preview-image-1.png`, rendered from the tour's boot scene);
  - checked: no user name / fixed drive paths in code; helper paths come from
    where the pack is; desktop PCs (no battery/brightness/Wi-Fi) work;
    non-ASUS PCs fall back for temperatures; Resolve/ffmpeg/yt-dlp found
    anywhere. Known limitation: netsh Wi-Fi parsing is English-only.
  - this document.
  - Tested: tour pages/scenes (contact sheets), small window sizes, desktop
    PC bar, regression scripts. C#: brace balance + name scan + read-through.

### 2026-12-14 (later): Windows' own pop-ups hidden automatically
- Asked: "Currently you have to mute windows notifications manually so there
  isn't double the notifications. Can we have Pane Killer mute those
  automatically when its running?"
- C# `Banners` (RetroBar.cs, before the timer chime): per-app `ShowBanner=0`
  with a backup file, 4 s re-check for new apps, respects apps the person
  turns back on, skips alarm/calling apps, restores on stop. See
  Systems › Notifications for the full design.
- helper.ps1: `banners` and `bannertest` commands; notify helper's `finally`
  restores; QuitShell's script restores too (`Set($false)` after the
  taskbar comes back).
- notify.jsx: applies the `hideWindowsPopups` setting once its helper is
  ready and whenever it changes; answers `pk-banner-test` from settings.
- settings.jsx: Notifications page rows "Hide Windows’ own pop-ups" (toggle)
  and "Test notification" (`BannerTestButton`: Sending… / Sent / Couldn’t
  send; gives up after 10 s with no answer).
- shared/settings.js: `hideWindowsPopups: true`.
- tour.jsx: notifications page steps shortened and a 4th added (Windows'
  pop-ups stay hidden); checked that it still fits at 940x600.
- resources/icon.png (new, 128 px): Pane Killer's icon for its own
  notifications (the test one).
- Tested in the harness: settings rows render, test button round trip via
  the channel, toggle writes the setting; notify sends `banners {on:true}`
  on start with no errors; tour page fits. C#: brace balance, scope scan,
  C# 5 rules, ASCII-only literals. Not testable in the sandbox: the real
  registry effect (verify on the PC with "Send a test").

### 2026-12-14 (later): GitHub repo
- Public repo: https://github.com/Farhamfz3/Pane-Killer (GPL-3.0, the user's
  choice). `zpack.json` `repositoryUrl` set to it.
- New: `README.md` (what it is, features, requirements, manual install with
  the `settings.json` `startupConfigs` snippet until Setup.exe exists,
  privacy, license), `LICENSE` (GPL-3.0 text).
- `.gitignore` also leaves out the brightness diagnostic (`Check
  brightness.cmd`, `tools/check-brightness.ps1`); they stay on the PC.
- First commit "Pane Killer 1.0.0" (72 files, branch `main`) made in a
  sandbox clone at `/home/claude/pane-killer` (copied from the pack, scanned
  for webhooks/keys/user paths first: none; config.json not included).
  Pushing needs the Claude GitHub App to have access to the repo. The PC's
  own `.git` has no commits and no remote; it isn't used.

### 2026-12-14 (later): updates, releases, Setup.exe
- Asked: "Lets get started on getting this on github" → then the release
  tool, the in-app updater and Setup.exe.
- New: shared/updates.js, widget/update.ps1, C# `Updater`, helper commands
  `updinstall` `updstatus` `updapply` (+ `ApplyUpdate`), `UPDATED:` line,
  bar: update check/announce/install (`runUpdate`, pill card `updating`),
  notify: `update` card kind (arrow, accent), settings: Updates + Look for
  updates rows (setting `checkUpdates`), search: "Update Pane Killer".
- New: tools/make_release.py, installer/ (Setup.cs, build.cmd,
  setup.manifest, icon.ico from resources/icon.png). `.gitignore`:
  installer/out/, dist/.
- README: install with Setup.exe; hand install moved into a details block
  (fixed: Zebar starts 4 widgets, not confetti); updates; uninstalling.
- Tested in the harness: bar update flow with a fake GitHub release
  (download progress → apply → restarting card), notify update card and its
  action, settings Updates rows (check: same/newer version, Update now,
  progress). make_release dry run: 40 files, 1.4 MB. Not testable in the
  sandbox: update.ps1 and Setup.exe (no PowerShell/C# compiler here).
- Setup.exe built on the PC (`build.txt` = ok, 67 KB). v1.0.0 zip built from
  commit 104418e (40 files, SHA-256 c359d13d…). `gh release create` → 403
  from the sandbox; files delivered to `dist\v1.0.0\` for the user to
  publish by hand.

### 2026-12-15: 1.0.1 (friends' first feedback) — NOT pushed/released yet
- Feedback from two friends' installs (logs: Win 11 Home 25H2 build 26200,
  1920x1080; Win 11 Pro 26H2 build 26300, 3440x1440; both brightness -1,
  i.e. desktops). Setup worked on both (Zebar installed, 39 files).
- **Pill notifications never came:** their notify logs show no "NOTIF" being
  acted on between polls; the file watcher on wpndatabase.db* didn't fire
  (the DB is held open by Windows and its -wal is rewritten in place, so
  size/date often don't change). Fix: `Notifs.Signature()` (COUNT + MAX(Id)
  of toasts, read-only open, 200 ms busy timeout), checked every 1.5 s in
  Pulse's loop (notify mode); a change says NOTIF. The watcher stays as a
  fast path. notify.jsx now logs each new notification and whether the pill
  took it (or why it was shown as a card / not shown).
- **"Run as administrator" greyed out:** AdminStatus looked for S-1-5-32-544
  in `WindowsIdentity.Groups`, which leaves out deny-only groups, i.e. the
  Administrators group of an admin's normal (UAC-limited) token. New
  `Win.CanElevate()`: TokenElevationType (18) = 2 or 3 → yes; else
  WindowsPrincipal.IsInRole(Administrator). (Worked on the dev PC only
  because Zebar runs elevated there.)
- **Show desktop corner:** C# `DesktopCorner` (native WinForms window on
  UiThread, owned by the dock helper; no Zebar config needed). Pulse's loop
  (dock mode) calls `Track(x, y, screen, game, now)`: cursor in the last 3 px
  of the right edge, lowest 60 px → shows a 12x72 (dpi-scaled) bar flush with
  the bottom-right corner; hides 350 ms after the cursor leaves it (+10 px);
  never during a game. WS_EX_NOACTIVATE | TOOLWINDOW | TOPMOST and
  MA_NOACTIVATE. Click → `Shell.Application.ToggleDesktop` (= Win+D; again to
  bring windows back). Dock page sends `corner {on, color}` (setting
  `desktopCorner`, accent hex). Search: "Show desktop" (`showdesktop`).
  Settings › Dock: "Show desktop corner". Tour scene `showdesktop`.
- **Blackout for screens without brightness:** power menu rows Blackout /
  Blackout and stay awake (no double-click arming); search entries post
  `pk-blackout {awake}` → main bar runs it (so the pill hides).
- **Bluetooth order:** BtDevices adds `last` (ms) from
  HKLM\SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Devices\<addr>
  LastConnected (else LastSeen; FILETIME as QWORD or 8 bytes). The bar also
  remembers when it saw each device connected (localStorage `pk-bt-seen`).
  Sort: connected, then newest of the two, then name.
- **Tray left click acting like right click:** not reproduced. Changes: an
  icon's version is now only taken from NIM_SETVERSION (NIM_ADD/MODIFY carry
  the balloon timeout in that field), and every tray click is logged
  ("tray left click: app.exe (version n, message 0x…)") to diagnose.
- Version 1.0.1 (version.js, zpack.json), RELEASES entry with a Show desktop
  page and notes.
- Follow-up (same day): **turning "Hide the Windows taskbar" off (settings or
  the tour) showed a big blank white window over everything** (looked like a
  frozen settings window). `Win.TaskbarWindows()` listed every top-level
  "Shell_TrayWnd", including Pane Killer's own hidden tray reader (Tray, in
  the bar's helper), and ShowTaskbar showed it. Now only windows owned by
  explorer.exe count (`IsExplorers`), and SetAutoHide talks to Explorer's
  own taskbar (`ExplorerTaskbar`), not whatever FindWindow finds first.
  **Lesson:** anything that looks windows up by the "Shell_TrayWnd" class
  must skip the tray reader.
- Show desktop corner: no black box any more. CornerForm is now a layered
  window drawn with UpdateLayeredWindow (per-pixel alpha): only the bar
  (accent, 3 px, 4 px when pointed at, thin dark edge) shows; the rest of
  the 12x72 strip is alpha 1, which is invisible but still clickable.
- Tray left/right click: not a bug (some apps do the same on both in Windows
  too). The click logging stays.
- **Released 2026-12-15** as GitHub release "V1.0.1" (tag capital V again;
  the updater and Setup accept v or V) at commit 15df27b. Zip SHA-256
  ff4e1737…, Setup.exe unchanged from 1.0.0 (05a6460c…).
