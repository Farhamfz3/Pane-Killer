/* What changed in each version, newest first: the "what's new" window
   shows the releases newer than the one you last saw.

   For each release:
     version, date ('YYYY-MM-DD'), title (a short name for the update)
     features: the pages before the patch notes, one per new feature:
       { scene, kicker, title, text, steps: [...], keys: [...] }
       scene: one of the tour's scenes (tour/src/scenes.jsx: SCENES), or
       leave it out for a page without one
     notes: the written patch notes, in sections:
       { head: 'New' | 'Improved' | 'Fixed' | …, items: ['…', …] }
   A release with no features goes straight to its notes. */
export const RELEASES = [
  {
    version: '1.1.0',
    date: '2026-12-22',
    title: 'Screen dimmer, power timers, scaling & faster dock',
    features: [
      {
        scene: 'dimmer',
        kicker: 'New',
        title: 'Screen dimmer & blur',
        text: 'Step away and Pane Killer smoothly dims every monitor with a see-through overlay — with an optional smooth blur that clears the moment you move the mouse or press a key.',
        steps: [
          'Turn it on and pick your delay, darkness, and blur strength in Settings › Screen dimmer.',
          'Hit Preview to test how it looks right away.',
          'Automatically pauses while games or full-screen videos are open.',
        ],
      },
      {
        scene: 'powertimer',
        kicker: 'New',
        title: 'Scheduled power timer',
        text: 'Tell your PC to shut down, sleep, or hibernate after a set amount of time — right from the power menu on the top bar.',
        steps: [
          'Open the power menu on the left of the top bar and click Schedule power.',
          'Pick Shut down, Sleep, or Hibernate and choose how long to wait.',
          'A warning banner appears before it runs, and you can cancel any time.',
        ],
      },
      {
        scene: 'notifcontrols',
        kicker: 'New',
        title: 'Smarter notifications',
        text: 'Mute notification pop-ups with one click (or automatically while gaming), and optionally switch the notification area to open only when you click the new unread bell button on the top bar.',
        steps: [
          'Switch Settings › Notifications › Notification area to “On click” to show the top-right bell button with an unread count.',
          'Click the bell inside the notification area to mute pop-ups while still saving every notification.',
          'Auto-mute in games is on by default so pop-ups stay out of your way.',
        ],
      },
      {
        scene: 'scaling',
        kicker: 'New',
        title: 'Scale to fit your screen',
        text: 'Make the top bar, pill, and dock larger or smaller independently so everything looks sharp and comfortable on 1440p, 4K, and ultrawide displays.',
        steps: [
          'Adjust each Scale slider in Settings › Top bar, Pill, and Dock.',
          'You can also customize how wide the top-bar hover trigger area is in Settings › Top bar.',
        ],
      },
    ],
    notes: [
      {
        head: 'New',
        items: [
          'Screen dimmer (Settings › Screen dimmer): smoothly dims all monitors when idle with customizable delay, darkness, optional smooth Gaussian blur, game/full-screen pause, and a live Preview button.',
          'Scheduled power timer in the top bar’s power menu: shut down, sleep, or hibernate after X minutes or hours, with a live countdown, pre-action warning banner, and one-click cancel.',
          'Separate Scale sliders (75%–200%) for the top bar, mini pill, and dock.',
          'Click-to-open notification area option (Settings › Notifications › Notification area) with a new top-right bell button that shows your unread count before you click.',
          'Mute notifications button right inside the notification area, plus automatic notification muting while a game is detected.',
          'Custom top-bar hover trigger width setting in Settings › Top bar.',
          'Hibernate is now included in Search results alongside Shut down, Restart, and Sleep.',
        ],
      },
      {
        head: 'Improved',
        items: [
          'Much faster dock startup: cached pinned apps/icons hydrate on frame 1, icon extraction runs in parallel, and hot dock commands bypass the slow queue.',
          'Cleaner Windows banner hiding: uses Windows’ native Alarms-only Do Not Disturb profile instead of modifying per-app registry keys, automatically restores your previous setting on exit, and cleans up any old backup keys.',
          'Alt+F4 protection so Pane Killer’s widgets can’t be accidentally closed.',
        ],
      },
      {
        head: 'Fixed',
        items: [
          'Games launched through Steam or other launchers now get their own dock icon instead of being grouped under the launcher.',
          'Notifications arriving during startup now wait for the pill instead of falling back to corner banners.',
          'Banner pop-ups no longer clip on the left during their bounce-in animation.',
          'Warning banners (like the scheduled shut-down warning) are no longer pushed off-screen when pulling down the top bar with notifications open.',
          'The Downloader’s “Downloads” card no longer overflows past the right border.',
        ],
      },
    ],
  },
  {
    version: '1.0.2',
    date: '2026-12-15',
    title: 'Update fix',
    notes: [
      {
        head: 'Fixed',
        items: [
          'Pane Killer didn’t always see that a new version was out. It now reads GitHub’s whole list of releases, every check gets a fresh answer, and Settings › System › Updates checks again whenever you open it.',
          'Settings › System › Updates now says which version you have and the newest one on GitHub.',
        ],
      },
    ],
  },
  {
    version: '1.0.1',
    date: '2026-12-15',
    title: 'First fixes',
    features: [
      {
        scene: 'showdesktop',
        kicker: 'New',
        title: 'Show desktop',
        text: 'Push the pointer into the bottom-right corner of the screen and a small bar comes out. Click it to move every window out of the way, and again to bring them back, like the end of the Windows taskbar.',
        steps: ['You can turn it off in Settings › Dock.', 'Or type “show desktop” in the search.'],
      },
    ],
    notes: [
      {
        head: 'New',
        items: [
          'Show desktop: a small bar in the bottom-right corner of the screen.',
          'Blackout is now in the power menu and the search too, so screens without brightness control can use it.',
          'Bluetooth devices are listed by when they were last connected.',
        ],
      },
      {
        head: 'Fixed',
        items: [
          'New notifications sometimes didn’t come up on the pill (they only showed in the notification area).',
          '“Run as administrator” was greyed out on administrator accounts.',
          'Turning off “Hide the Windows taskbar” put a big blank white window over everything.',
        ],
      },
    ],
  },
  {
    version: '1.0.0',
    date: '2026-12-13',
    title: 'The first release',
    features: [],
    notes: [
      {
        head: 'New',
        items: [
          'Pane Killer replaces the Windows taskbar with a top bar, a dock, a search and its own notifications.',
          'A welcome tour that shows the main features and helps you set up Pane Killer.',
          'Updates: Pane Killer checks for new versions and installs them with one click.',
        ],
      },
    ],
  },
];

// the releases after `seen` up to and including `now`, newest first
export function releasesBetween(seen, now, compare) {
  return RELEASES.filter(r => compare(r.version, seen) > 0 && compare(r.version, now) <= 0);
}
