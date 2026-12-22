/* See-through bars: glass (a blur of what's behind) under pieces of a
   widget: the top bar's band, a menu, the dock, a notification…

   A web page can't blur what's behind its window, and Windows only blurs
   whole windows, so each widget's helper keeps one blurred window right
   under each piece (see Backdrop in RetroBar.cs). This tells it where each
   piece is and how it moves. The piece's own CSS must only move in ways a
   rectangle can follow (sliding, growing, a clip-path reveal), not fade or
   scale, or the glass would show without it.

   Rectangles are {x, y, w, h} in CSS pixels of this window. */
import { useEffect, useRef, useState } from 'react';

// the CSS curves the pieces move with, as cubic-bezier numbers
export const EASE = {
  out: [0.22, 1, 0.36, 1], // var(--ease)
  in: [0.5, 0, 0.75, 0],
  spring: [0.34, 1.56, 0.64, 1], // var(--spring)
  bar: [0.2, 0.9, 0.25, 1], // the top bar sliding down
};

// where an element is laid out in the window, ignoring any transform on it
// or around it (a piece sliding in with a transform is measured where it
// ends up)
// (in on-screen px: offsets are in the element's own px, which CSS zoom
// scales, so they're multiplied by the zoom it's under; see shared/zoom.js)
export function rectOf(el) {
  if (!el || !el.isConnected) return null;
  let x = 0;
  let y = 0;
  for (let e = el; e; e = e.offsetParent) {
    x += e.offsetLeft - (e !== el ? e.scrollLeft : 0);
    y += e.offsetTop - (e !== el ? e.scrollTop : 0);
  }
  const z = zoomUnder(el);
  return { x: x * z, y: y * z, w: el.offsetWidth * z, h: el.offsetHeight * z };
}
export function zoomUnder(el) {
  let z = 1;
  for (let e = el; e && e.nodeType === 1; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1;
  return z;
}

export function makeGlass(helper) {
  const last = new Map(); // id -> what was last sent for it
  let queue = [];
  let flushing = false;
  let wasOn = false;
  let seq = Date.now(); // (orders can arrive out of order: the newest wins)
  const px = v => Math.round(v * (window.devicePixelRatio || 1));
  const n = v => String(Math.round(v));
  // id|show|x|y|w|h|r|from|fx|fy|fw|fh|ms|e1|e2|e3|e4|seq|clip|cx|cy|cw|ch
  // (see Backdrop.FromWire in RetroBar.cs)
  const wire = s =>
    [
      encodeURIComponent(s.id),
      s.show ? 1 : 0,
      n(s.x), n(s.y), n(s.w), n(s.h), n(s.r),
      s.from ? 1 : 0,
      n(s.from?.x || 0), n(s.from?.y || 0), n(s.from?.w || 0), n(s.from?.h || 0),
      n(s.ms),
      ...s.ease.map(v => String(+v)),
      String(s.seq),
      s.clip ? 1 : 0,
      n(s.clip?.x || 0), n(s.clip?.y || 0), n(s.clip?.w || 0), n(s.clip?.h || 0),
    ].join('|');
  const flush = () => {
    flushing = false;
    const shapes = queue;
    queue = [];
    if (!shapes.length) return;
    Promise.resolve(helper('backdrop', { g: shapes.map(wire).join(';') })).catch(() => {
      // (the helper isn't there: send everything again next time)
      for (const s of shapes) last.delete(s.id);
    });
  };
  return {
    /* show (true/false) the piece `id` at `rect`. opts:
         r: corner radius (any radius is rounded the way Windows can: 8px)
         from: where it starts when it wasn't showing
         clip: only the part inside this rectangle shows (sliding out from
           behind something)
         ms, ease: how it gets there (hiding: then it's gone) */
    set(id, show, rect, opts = {}) {
      if (!rect) return;
      wasOn = true;
      const box = r => r && { x: px(r.x), y: px(r.y), w: px(r.w), h: px(r.h) };
      const s = {
        id,
        show: !!show,
        ...box(rect),
        r: px(opts.r || 0),
        ms: Math.round(opts.ms || 0),
        ease: opts.ease || EASE.out,
        from: box(opts.from),
        clip: box(opts.clip),
      };
      // nothing new: don't send it again (a hidden piece stays hidden)
      const key = JSON.stringify({ ...s, from: undefined });
      const prev = last.get(id);
      if (prev === key || (!show && (!prev || prev === 'gone'))) return;
      last.set(id, show ? key : 'gone');
      s.seq = ++seq;
      queue = queue.filter(q => q.id !== id);
      queue.push(s);
      if (!flushing) {
        flushing = true;
        queueMicrotask(flush);
      }
    },
    // the helper (re)started: it knows nothing yet
    reset() {
      last.clear();
    },
    // see-through bars turned off: all of this widget's glass goes
    off() {
      if (!wasOn) return;
      wasOn = false;
      last.clear();
      queue = [];
      Promise.resolve(helper('backdrop', { off: true })).catch(() => {});
    },
  };
}

/* Glass under one element that opens and closes with a clip-path reveal
   ("unrolls"): grow 'down' (from its top edge), 'up' (from its bottom
   edge) or 'none' (just there). Keeps following it while it's shown (its
   size and place are checked on every render and when it resizes).
     glass   from makeGlass
     id      a name for this piece
     ref     the element
     show    open or not (closing: it rolls back up, then the glass goes)
     active  see-through bars on and the helper ready
   The element's CSS must do the same reveal in the same time. */
export function useGlassPiece(glass, id, ref, { show, active, r = 8, grow = 'down', ms = 320, ease = EASE.out, hideMs = 180, hideEase = EASE.in }) {
  const [, setTick] = useState(0);
  const shownAt = useRef(0);
  const wasShown = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !active || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setTick(t => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, [active, ref.current]);
  useEffect(() => {
    if (!active) {
      wasShown.current = false;
      return;
    }
    const rect = rectOf(ref.current);
    if (!rect || !rect.w || !rect.h) {
      if (wasShown.current) glass.set(id, false, { x: 0, y: 0, w: 0, h: 0 }, { ms: 0 });
      wasShown.current = false;
      return;
    }
    const folded = grow === 'down' ? { ...rect, h: 0 } : grow === 'up' ? { ...rect, y: rect.y + rect.h, h: 0 } : rect;
    if (show) {
      if (!wasShown.current) shownAt.current = Date.now();
      wasShown.current = true;
      // (it moved or resized while unrolling: finish in the time left)
      const left = Math.max(0, ms - (Date.now() - shownAt.current));
      glass.set(id, true, rect, { r, from: folded, ms: left, ease });
    } else if (wasShown.current) {
      wasShown.current = false;
      glass.set(id, false, folded, { r, ms: hideMs, ease: hideEase });
    }
  });
  // gone with the element
  useEffect(
    () => () => {
      if (wasShown.current) glass.set(id, false, { x: 0, y: 0, w: 0, h: 0 }, { ms: 0 });
      wasShown.current = false;
    },
    [],
  );
}
