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
- PowerShell commands: apps appvol appmute status notifs banners bannertest fileloc endtask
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
once everything is put back).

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
- Releases, the updater and Setup.exe: planned (batch 6), not built yet.
  Plan: public GitHub repo; releases with a zip + Setup.exe; the app checks
  the latest release, pill shows "Update available", one click to update;
  What's new opens after. `tools/make-release` should build the zip from an
  **allowlist** of files (no logs, no config.json in the repo; add config.json
  to the zip only), bump shared/version.js + zpack.json version, and write
  releases.js notes.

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
