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

## Installing

A one-click **Setup.exe** is on the way. Until then, you can install it by
hand:

1. Install [Zebar 3.3.1](https://github.com/glzr-io/zebar/releases).
2. Download this repository (**Code › Download ZIP**). Extract it, then put
   the folder at `%USERPROFILE%\.glzr\zebar\MyRetroStyle`. That folder should
   contain `zpack.json`.
3. Close Zebar. Open `%USERPROFILE%\.glzr\zebar\settings.json` and set its
   `startupConfigs` to start Pane Killer's widgets:

   ```json
   "startupConfigs": [
     { "pack": "MyRetroStyle", "widget": "widget", "preset": "default" },
     { "pack": "MyRetroStyle", "widget": "dock", "preset": "default" },
     { "pack": "MyRetroStyle", "widget": "notify", "preset": "default" },
     { "pack": "MyRetroStyle", "widget": "search", "preset": "default" },
     { "pack": "MyRetroStyle", "widget": "confetti", "preset": "default" }
   ]
   ```

4. Start Zebar. The first time, Pane Killer takes a few seconds to set
   itself up, then the welcome tour opens.

To quit, use the power menu on the top bar. Pane Killer gives the Windows
taskbar back when it closes.

## Privacy

Everything Pane Killer keeps (logs, dock pins, clipboard history, the search
index) stays on your PC in `%LOCALAPPDATA%\RetroBar`. Clipboard history is
encrypted with your Windows account. Pane Killer doesn't collect anything
about you. A few parts go online only to get what they show: the weather
(Open-Meteo), currency rates in the calculator and the Downloader's
searches. Feedback sends only what you write and choose to attach.

## For developers

See [docs/ENGINEERING.md](docs/ENGINEERING.md) for how each part works, the
build steps and the change log. The widgets are React (`*/src/*.jsx`), bundled
with esbuild into each widget's `app.js`. The system side is
`widget/helper.ps1` plus `widget/RetroBar.cs`, which is compiled on your PC
the first time Pane Killer runs.

## License

Pane Killer is free software under the [GNU GPL v3.0](LICENSE). The fonts
are IBM Plex Mono and Silkscreen, both under the SIL Open Font License (see
`shared/fonts`).
