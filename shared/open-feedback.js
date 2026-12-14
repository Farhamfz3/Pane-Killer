/* Opens the feedback window (or brings it forward). `kind`: 'bug', 'idea'
   or 'other'; `text`: something to start the message with (a problem
   card's title and details, say). Never throws. */
import { windowOpener } from './open-window.js';

export const FEEDBACK_ASK = 'pk-feedback-ask';

const open = windowOpener({
  name: 'feedback',
  label: 'the feedback window',
  prefix: 'feedback',
  // (same as its preset in zpack.json)
  placement: {
    anchor: 'center',
    offsetX: '0px',
    offsetY: '0px',
    width: '720px',
    height: '640px',
    monitorSelection: { type: 'primary' },
    dockToEdge: { enabled: false, edge: null, windowMargin: '0px' },
  },
  stash: ask => localStorage.setItem(FEEDBACK_ASK, JSON.stringify({ ...ask, at: Date.now() })),
  describe: () => 'the feedback window',
});

export function openFeedback(zebar, { kind = '', text = '' } = {}, log = () => {}) {
  return open(zebar, { kind, text }, log);
}
