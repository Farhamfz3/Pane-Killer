/* Opens Pane Killer's settings window at one of its pages, or brings it
   forward if it's already open (closing it only hides it, so after the
   first time this just shows it again). Used by the bar's gear, the
   search, the tour and the "Open settings" buttons on problem cards.
   Never throws. `log` (optional) writes to the caller's log file. */
import { windowOpener } from './open-window.js';

const open = windowOpener({
  name: 'settings',
  label: 'Pane Killer’s settings',
  prefix: 'settings',
  // (same as its preset in zpack.json)
  placement: {
    anchor: 'center',
    offsetX: '0px',
    offsetY: '0px',
    width: '780px',
    height: '560px',
    monitorSelection: { type: 'primary' },
    dockToEdge: { enabled: false, edge: null, windowMargin: '0px' },
  },
  stash: ({ page }) => page && localStorage.setItem('pk-settings-page', page),
  describe: () => 'the settings',
});

export function openSettingsWindow(zebar, page = '', log = () => {}) {
  return open(zebar, { page }, log);
}
