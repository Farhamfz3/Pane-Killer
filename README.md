## ⚠️⚠️⚠️ THE CODE IS WRITTEN ENTIRELY BY CLAUDE ⚠️⚠️⚠️

While heavily supervised by a human (me) every step of the way, yes, all of
the code behind this Windows modification was written by Claude. If you don't
like that, simply don't use this piece of software.

This all started when I began to feel that Windows' UI was too sluggish,
featureless and, frankly, ugly. So I thought to myself, "Why don't I just make
my own version, now that I have a Claude subscription?" And so I did.
Originally I planned to keep it to myself, but it ended up being so useful and
time-saving that it felt like a waste not to share it with people who are
interested in this kind of thing.

Even with Claude writing all of the code, believe it or not, I've spent
hundreds of hours designing and testing this software. So please think twice
before calling it a "fully AI-made product". I didn't just prompt Claude with
"Hey, make a Windows reskin that looks retro, has these features, and make no
mistakes". There are hours of testing, thinking and reviewing behind it. I'll
keep updating it as time goes on, and I hope you find it as useful and pretty
as I do!

---
Everything Below is Written By Claude And Reviewed By Me⬇️

# Pane Killer

A retro black-and-white desktop for Windows. Pane Killer takes the place of the
Windows taskbar with a top bar, a dock, a fast search and its own
notifications. Everything runs on [Zebar](https://github.com/glzr-io/zebar).

![Pane Killer](resources/preview-image-1.png)

## What you get

- **Top bar and pill.** The clock, the weather, Wi-Fi, Bluetooth, volume
  (per app too), brightness, battery and your tray icons. The pill in the
  middle shows the song that's playing, running timers and new
  notifications.
- **Dock.** Your pinned apps and open windows, with magnification, window
  previews, drag to reorder and a bin. It picks up the apps you'd pinned to
  the Windows taskbar the first time it runs, and hides while you're in a
  game.
- **Search** (Windows key). Search apps, files and the web. It also does
  maths and unit conversions, timers (`timer 5m`), emoji, spell check and
  clipboard history, and has a video Downloader.
- **Notifications.** They come out of the pill, and earlier ones wait in a
  notification centre under the clock. Windows' own pop-ups are hidden while
  Pane Killer runs, so you don't see everything twice. They come back the
  way they were when it closes.
- **Make it yours.** Pick an accent colour, turn on Glass Mode (see-through,
  blurred panels), and adjust almost everything in Settings.
- **Welcome tour, What's new and feedback.** The tour walks you through each
  part when you first start Pane Killer. You can send feedback, including
  screenshots, videos and logs, from inside the app.

## Requirements

- Windows 11 (Windows 10 may work, but isn't tested yet)
- [Zebar 3.3.1](https://github.com/glzr-io/zebar/releases)
- Windows PowerShell 5.1 and .NET Framework 4.x (both come with Windows)
- Setup installs Zebar for you

## Installing

1. Download **Setup.exe** from the [latest release](https://github.com/Farhamfz3/Pane-Killer/releases/latest)
   and run it. Windows may warn you about an unrecognised app ("Windows
   protected your PC"), because Setup isn't signed. Click **More info ›
   Run anyway**.
2. Click **Install**. Setup installs [Zebar 3.3.1](https://github.com/glzr-io/zebar)
   if you don't have it (Windows asks for permission), sets up Pane Killer
   and starts it. The welcome tour opens a few seconds later.

Pane Killer starts when you sign in. To quit it, use the power menu on the
top bar. It gives the Windows taskbar back when it closes.

**Updates:** Pane Killer checks for new versions every 6 hours. When there
is one, it asks you, then installs it and restarts by itself.

**Uninstalling:** go to Settings › Apps › Installed apps › Pane Killer. That
removes everything Setup added, and gives back the taskbar and Windows' own
notification pop-ups.

<details>
<summary>Installing by hand (without Setup)</summary>

1. Install [Zebar 3.3.1](https://github.com/glzr-io/zebar/releases).
2. Download `PaneKiller-<version>.zip` from the latest release. Unzip it
   into `%USERPROFILE%\.glzr\zebar\MyRetroStyle` (that folder should contain
   `zpack.json`).
3. Close Zebar. Open `%USERPROFILE%\.glzr\zebar\settings.json` and set
   `startupConfigs` to:

   ```json
   "startupConfigs": [
     { "pack": "MyRetroStyle", "widget": "widget", "preset": "default" },
     { "pack": "MyRetroStyle", "widget": "dock", "preset": "default" },
     { "pack": "MyRetroStyle", "widget": "notify", "preset": "default" },
     { "pack": "MyRetroStyle", "widget": "search", "preset": "default" }
   ]
   ```

4. Start Zebar.
</details>

## Privacy

Everything Pane Killer keeps (logs, dock pins, clipboard history, the search
index) stays on your PC in `%LOCALAPPDATA%\RetroBar`. Clipboard history is
encrypted with your Windows account. Pane Killer doesn't collect anything
about you. A few parts go online only to get what they show: the weather
(Open-Meteo), currency rates in the calculator and the Downloader's
searches. Feedback sends only what you write and choose to attach.

## For developers

See [docs/ENGINEERING.md](docs/ENGINEERING.md) for how each part works, the
build steps, how releases are made (`tools/make_release.py`) and the change
log. Setup.exe is `installer/Setup.cs`, built on Windows with
`installer/build.cmd`. The widgets are React (`*/src/*.jsx`), bundled
with esbuild into each widget's `app.js`. The system side is
`widget/helper.ps1` plus `widget/RetroBar.cs`, which is compiled on your PC
the first time Pane Killer runs.

## License

Pane Killer is free software under the [GNU GPL v3.0](LICENSE). The fonts
are IBM Plex Mono and Silkscreen, both under the SIL Open Font License (see
`shared/fonts`).
