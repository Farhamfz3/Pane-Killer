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
