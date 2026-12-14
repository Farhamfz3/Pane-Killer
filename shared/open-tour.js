/* Opens the tour window: the welcome tour ('welcome', for a new install,
   or from the search / settings) or what's new after an update
   ('whatsnew', with `since`: the version seen before). `page`: where to
   start (when it carries on after Pane Killer restarted). Never throws. */
import { windowOpener } from './open-window.js';

export const TOUR_ASK = 'pk-tour-ask';

/* What's been seen, in pk-tour: { welcomed, seen (the last version whose
   notes were shown), resume: {mode, page, since, at} while Pane Killer
   restarts in the middle of the tour } */
export const TOUR_KEY = 'pk-tour';
export function readTour() {
  try {
    return JSON.parse(localStorage.getItem(TOUR_KEY) || '{}') || {};
  } catch {
    return {};
  }
}
export function writeTour(patch) {
  try {
    localStorage.setItem(TOUR_KEY, JSON.stringify({ ...readTour(), ...patch }));
  } catch {}
}

const open = windowOpener({
  name: 'tour',
  label: 'the Pane Killer tour',
  prefix: 'tour',
  // (same as its preset in zpack.json)
  placement: {
    anchor: 'center',
    offsetX: '0px',
    offsetY: '0px',
    width: '940px',
    height: '600px',
    monitorSelection: { type: 'primary' },
    dockToEdge: { enabled: false, edge: null, windowMargin: '0px' },
  },
  stash: ask => localStorage.setItem(TOUR_ASK, JSON.stringify({ ...ask, at: Date.now() })),
  describe: ask => (ask.mode === 'whatsnew' ? 'What’s new' : 'the welcome tour'),
});

export function openTour(zebar, mode = 'welcome', { since = '', page = 0 } = {}, log = () => {}) {
  return open(zebar, { mode, since, page }, log);
}
