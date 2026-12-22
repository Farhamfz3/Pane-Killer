/* Scale: the "Scale" sliders for the top bar, the pill and the dock.

   Each one is CSS zoom on that part of the page (the top bar: .bar, its
   menus and the whole notify page; the pill: .mini; the dock: the whole
   dock page). Zoom makes everything inside bigger, but the page's own
   numbers then come in two kinds:
     - on-screen ("visual") px: getBoundingClientRect, mouse positions,
       window.innerWidth/innerHeight, the window's size
     - layout px inside the zoomed part: offsetLeft/Top/Width/Height, and
       every CSS length set on an element in it (left, width, bottom…)
   visual = layout × zoom. Wherever the code mixes the two (placing a menu
   at the mouse, telling the helper which part of the window is
   clickable), it converts.

   The windows: Zebar sizes them from zpack.json (the bar 50 px tall, the
   dock 340 px, notify 480 px wide); fitWindow() makes a window that much
   bigger (never smaller), keeping the edge it hangs from in place. */
import { num } from './settings.js';

export const SCALE_MIN = 0.75;
export const SCALE_MAX = 2;
export const scaleOf = (st, key) => num(st?.[key], SCALE_MIN, SCALE_MAX, 1);

/* Keeps a widget's window big enough for its zoom. `edge` is the side
   that stays put ('bottom' = grows upward, 'right' = grows to the left);
   `axis` the size that grows ('h' or 'w'). The size Zebar gave the window
   is taken as 100%. Call `apply(z)` whenever the zoom changes and
   `screenChanged()` when the screen does (Zebar puts the window back to
   its own size then). */
export function windowFitter({ tauriWin, edge, axis, minCss = 0, log }) {
  let base = null; // Zebar's placement {x, y, w, h} (physical px)
  let applied = null; // what we last set
  let want = 1;
  let busy = Promise.resolve();
  const read = async () => {
    const t = tauriWin();
    if (!t) return null;
    const [p, s] = await Promise.all([t.outerPosition(), t.outerSize()]);
    return { x: p.x, y: p.y, w: s.width, h: s.height };
  };
  const run = async () => {
    const t = tauriWin();
    if (!t) return;
    const now = await read();
    if (!now) return;
    // not what we left it at: Zebar (re)placed it, so that's the new 100%
    if (!base || !applied || now.x !== applied.x || now.y !== applied.y || now.w !== applied.w || now.h !== applied.h) base = now;
    const f = Math.max(1, want);
    const minPhys = minCss > 0 ? Math.round(minCss * f * (window.devicePixelRatio || 1)) : 0;
    const b = { ...base };
    if (axis === 'h') {
      b.h = Math.max(minPhys, Math.round(base.h * f));
      if (edge === 'bottom') b.y = base.y + base.h - b.h;
    } else {
      b.w = Math.max(minPhys, Math.round(base.w * f));
      if (edge === 'right') b.x = base.x + base.w - b.w;
    }
    if (b.x === now.x && b.y === now.y && b.w === now.w && b.h === now.h) {
      applied = b;
      return;
    }
    // (growing: move first, so it never pokes past the screen's edge)
    await t.setPosition({ type: 'Physical', x: b.x, y: b.y });
    await t.setSize({ type: 'Physical', width: b.w, height: b.h });
    applied = b;
    log?.('window ' + Math.round(f * 100) + '%: ' + b.w + 'x' + b.h + ' at ' + b.x + ',' + b.y);
  };
  const queue = () => (busy = busy.then(run).catch(err => log?.('window size: ' + (err?.message || err))));
  return {
    apply(z) {
      want = z;
      return queue();
    },
    // (if Zebar put the window back to its own size, run() sees it isn't
    // what we left and takes that as the new 100%)
    screenChanged() {
      return new Promise(r => setTimeout(r, 600)).then(queue);
    },
  };
}
