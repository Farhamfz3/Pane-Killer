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
