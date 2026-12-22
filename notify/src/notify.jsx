// Source for the retro notifications (pop-ups + panel). Built into ../app.js.
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import * as zebar from 'https://esm.sh/zebar@3.0';
import { runHelper, lockDownPage, callHelper, makeLog } from '../../shared/life.js';
import { getSettings, setSettings, onSettings, num } from '../../shared/settings.js';
import { scaleOf, windowFitter } from '../../shared/zoom.js';
import { useImageColors } from '../../shared/colors.js';
import { makeGlass, rectOf, EASE } from '../../shared/glass.js';
import { openFeedback } from '../../shared/open-feedback.js';
lockDownPage();

/* ───────────────────────── settings ───────────────────────── */
const SETTINGS = {
  popupSeconds: 6, // how long a pop-up stays (hovering pauses it)
  maxPopups: 3,
  pollMs: 120000, // backup check only: new and cleared notifications are noticed as Windows saves them
};
const syncSettings = st => {
  SETTINGS.popupSeconds = num(st.popupSeconds, 2, 30, 6);
  SETTINGS.maxPopups = Math.round(num(st.maxPopups, 1, 5, 3));
};
syncSettings(getSettings());
onSettings(syncSettings);

/* ───────────────────────── plumbing ───────────────────────── */
const widget = (() => {
  try {
    return zebar.currentWidget();
  } catch {
    return null;
  }
})();
const tauriWin = () => widget?.tauriWindow || widget?.window?.tauri || null;

const DIR = widget?.htmlPath ? widget.htmlPath.replace(/[\\/][^\\/]*$/, '') : null;
const PACK_DIR = DIR ? DIR.replace(/[\\/][^\\/]*$/, '') : null;
const HELPER_PATH = PACK_DIR ? PACK_DIR + '\\widget\\helper.ps1' : null;

const log = makeLog({ zebar, mode: 'notify', tag: '[notify]' });

/* The notification area and pop-ups go with the top bar's scale
   (Settings › Top bar › Scale): zoom on the whole page, and the window
   wider to match (it hangs from the screen's right edge). minCss=780 gives
   room for both the 360px sheet and a 340px warning/popup card side by
   side without cutting off the left edge. See shared/zoom.js. */
let NZ = scaleOf(getSettings(), 'barScale');
const fitter = windowFitter({ tauriWin, edge: 'right', axis: 'w', minCss: 780, log });
const applyZoom = st => {
  NZ = scaleOf(st, 'barScale');
  document.documentElement.style.setProperty('--bar-zoom', String(NZ));
  return fitter.apply(NZ);
};
applyZoom(getSettings());
onSettings((n, b) => n.barScale !== b.barScale && applyZoom(n));
{
  // (Zebar puts the window back to its own size when the screen changes)
  let t = null;
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = setTimeout(() => fitter.screenChanged(), 300);
  });
}
window.addEventListener('error', e => !/ResizeObserver loop/.test(e.message) && log('ERROR ' + e.message + ' line ' + e.lineno));
window.addEventListener('unhandledrejection', e => log('ERROR (promise) ' + (e.reason?.message || e.reason)));

const WINDOW_TITLE = 'retro-notify-' + Math.random().toString(36).slice(2, 10);
const HELPER_TOKEN = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
// The helper says "NOTIF" when Windows writes a new notification.
const helperEvents = new EventTarget();
let helperPort = null;
async function helper(cmd, args = {}) {
  return callHelper(helperPort, HELPER_TOKEN, cmd, args);
}
// see-through bars: glass under the notification area and the pop-ups
const glass = makeGlass(helper);
let glassReady = false; // (the helper is there; set by App)
const glassActive = () => glassReady && !!getSettings().seeThrough;
const NONE = { x: 0, y: 0, w: 0, h: 0 };

/* Glass under a pop-up: it slides in from the right edge of the screen,
   follows a swipe, and slides out again (see :root[data-see-through]
   .popup in styles.css). */
function usePopGlass(ref, id, state, gone) {
  const active = glassActive();
  const shown = useRef(false);
  const shownAt = useRef(0);
  const lastRect = useRef(null);
  const place = () => rectOf(ref.current);
  useEffect(() => {
    if (!active) return;
    const r = place();
    if (!r) return;
    const away = { ...r, x: window.innerWidth + 4 }; // just off the screen's right edge
    if (gone) {
      shown.current = false;
      return glass.set(id, false, { ...r, x: r.x + gone * 440 * NZ }, { r: 8, ms: 280, ease: EASE.out });
    }
    if (state === 'shown') {
      const last = lastRect.current;
      if (shown.current && last && last.x === r.x && last.y === r.y && last.w === r.w && last.h === r.h) return; // (nothing moved)
      lastRect.current = r;
      // sliding in; once in, it moves at once (the cards above it went)
      const ms = shown.current ? Math.max(0, 600 - (Date.now() - shownAt.current)) : 600;
      if (!shown.current) shownAt.current = Date.now();
      shown.current = true;
      glass.set(id, true, r, { r: 8, from: away, ms, ease: EASE.spring });
    } else if (state === 'out' && shown.current) {
      shown.current = false;
      glass.set(id, false, away, { r: 8, ms: 300, ease: EASE.in });
    }
  });
  useEffect(
    () => () => {
      if (shown.current) glass.set(id, false, NONE, { ms: 0 });
    },
    [],
  );
  return {
    // following a swipe (dx: how far it's been dragged)
    drag(dx) {
      const r = active && shown.current && place();
      if (r) glass.set(id, true, { ...r, x: r.x + dx }, { r: 8, ms: 0 });
    },
    // let go without swiping it away: back into place
    back() {
      const r = active && shown.current && place();
      if (r) glass.set(id, true, r, { r: 8, ms: 260, ease: EASE.out });
      lastRect.current = r || null;
    },
  };
}
const quiet = p => Promise.resolve(p).catch(() => {});

function useHelper() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!HELPER_PATH) return log('no widget path; helper not started');
    return runHelper({
      zebar,
      mode: 'notify',
      path: HELPER_PATH,
      title: WINDOW_TITLE,
      token: HELPER_TOKEN,
      log,
      tauriWin,
      shrinkWhenParked: true,
      onPort: port => {
        helperPort = port;
        setReady(true);
      },
      onExit: () => {
        helperPort = null;
        setReady(false);
      },
      onLine: line => {
        if (line === 'NOTIF') helperEvents.dispatchEvent(new Event('notif'));
      },
    });
  }, []);
  return ready;
}

const channel = (() => {
  try {
    return new BroadcastChannel('retro-bar');
  } catch {
    return null;
  }
})();

// Dismissed notifications are remembered in this widget's storage.
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key, v) {
    try {
      localStorage.setItem(key, JSON.stringify(v));
    } catch {}
  },
};

/* ───────────────────────── helpers ───────────────────────── */
function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 45) return 'now';
  if (s < 3600) return Math.round(s / 60) + 'm';
  if (s < 86400) return Math.round(s / 3600) + 'h';
  return Math.round(s / 86400) + 'd';
}

function useTick(ms) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!ms) return;
    const t = setInterval(() => set(x => x + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

function AppIcon({ icon, app }) {
  return icon ? (
    <img className="app-ico" src={icon} draggable="false" />
  ) : (
    <span className="app-ico app-ico-letter">{(app || '?').slice(0, 1)}</span>
  );
}

/* ───────────────────────── pop-ups ───────────────────────── */
function Popup({ n, icon, image, onOpen, onDismiss, onSwipe, index }) {
  const [state, setState] = useState('in'); // in → shown → out
  const glow = useImageColors(icon || image || null);
  const timer = useRef(null);
  const leaving = useRef(false);
  const start = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(close, SETTINGS.popupSeconds * 1000);
  };
  const close = () => {
    if (leaving.current) return;
    leaving.current = true;
    setState('out');
    setTimeout(() => onDismiss(n.id), 320);
  };
  useEffect(() => {
    const id = requestAnimationFrame(() => setState('shown'));
    start();
    return () => {
      cancelAnimationFrame(id);
      clearTimeout(timer.current);
    };
  }, []);
  // swipe sideways to dismiss, like the cards in the notification center
  const ref = useRef(null);
  const drag = useRef(null);
  const [gone, setGone] = useState(0);
  const pane = usePopGlass(ref, 'pop:' + n.id, state, gone);
  const reset = el => {
    el.classList.remove('dragging');
    el.style.translate = '';
    el.style.opacity = '';
  };
  return (
    <div
      ref={ref}
      className={'popup ' + state + (gone ? ' gone' : '')}
      style={{ '--k': index, '--gone': gone }}
      onMouseEnter={() => clearTimeout(timer.current)}
      onMouseLeave={() => !drag.current && !leaving.current && start()}
      onPointerDown={e => {
        if (e.button !== 0 || e.target.closest('button') || leaving.current) return;
        drag.current = { x: e.clientX, dx: 0, moved: false, id: e.pointerId };
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d) return;
        d.dx = e.clientX - d.x;
        if (!d.moved && Math.abs(d.dx) > 6) {
          d.moved = true;
          clearTimeout(timer.current);
          ref.current.setPointerCapture(d.id);
          ref.current.classList.add('dragging');
        }
        if (d.moved) {
          ref.current.style.translate = d.dx / NZ + 'px 0';
          // (glass can't fade: see-through, it only slides)
          if (!glassActive()) ref.current.style.opacity = String(Math.max(0.2, 1 - Math.abs(d.dx) / 260));
          pane.drag(d.dx);
        }
      }}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        const el = ref.current;
        reset(el);
        if (!(d.moved && Math.abs(d.dx) > 80)) pane.back();
        if (d.moved && Math.abs(d.dx) > 80) {
          leaving.current = true;
          clearTimeout(timer.current);
          setGone(d.dx > 0 ? 1 : -1);
          setTimeout(() => (onSwipe || onDismiss)(n.id), 280);
        } else if (!d.moved) {
          onOpen(n);
          close();
        }
      }}
      onPointerCancel={() => {
        drag.current = null;
        if (ref.current) reset(ref.current);
        pane.back();
      }}
    >
      {/* a glow in the app icon's colours (the same as the top pill's) */}
      <span className={'popup-glow' + (glow ? ' on' : '')} style={glow ? { '--g1': glow[0], '--g2': glow[1] } : undefined} aria-hidden="true" />
      <AppIcon icon={icon} app={n.app} />
      <div className="popup-main">
        <div className="popup-top">
          <span className="popup-app">{n.app}</span>
          <span className="popup-time">{ago(n.time)}</span>
        </div>
        <div className="popup-title">{n.title}</div>
        {n.body && <div className="popup-body">{n.body}</div>}
        {image && <img className="popup-img" src={image} draggable="false" />}
      </div>
      <button
        className="x"
        onClick={e => {
          e.stopPropagation();
          close();
        }}
      >
        ×
      </button>
      <span className="popup-timer" style={{ animationDuration: SETTINGS.popupSeconds + 's' }} />
    </div>
  );
}

/* ───────────────────────── problem cards ─────────────────────────
   Something in Pane Killer didn't work (a pinned app that's gone, a folder
   that can't be opened…): a card like a notification, with a red mark,
   what went wrong, and sometimes a button to fix it. */
const WARN = [
  [7, 1, 2, 1], [6, 2, 4, 2], [5, 4, 6, 2], [4, 6, 8, 2], [3, 8, 10, 2], [2, 10, 12, 2], [1, 12, 14, 2],
];
const WARN_MARK = [[7, 5, 2, 5], [7, 11, 2, 2]];
// an update: an arrow pointing up
const UP = [[7, 2, 2, 2], [6, 3, 4, 1], [5, 4, 6, 1], [4, 5, 8, 1], [3, 6, 10, 1], [6, 7, 4, 7]];
function Problem({ p, index, onDone, onAction }) {
  const [state, setState] = useState('in');
  const ref = useRef(null);
  usePopGlass(ref, 'problem:' + p.key, state, 0);
  const timer = useRef(null);
  const leaving = useRef(false);
  const update = p.kind === 'update';
  const secs = update ? 45 : p.actions?.length ? 14 : 9;
  const close = () => {
    if (leaving.current) return;
    leaving.current = true;
    setState('out');
    setTimeout(() => onDone(p.key), 320);
  };
  const start = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(close, secs * 1000);
  };
  useEffect(() => {
    const id = requestAnimationFrame(() => setState('shown'));
    return () => {
      cancelAnimationFrame(id);
      clearTimeout(timer.current);
    };
  }, []);
  // the same problem again: stay longer, and nudge
  const [bump, setBump] = useState(0);
  useEffect(() => {
    start();
    if (p.count > 1) setBump(b => b + 1);
  }, [p.count]);
  return (
    <div
      ref={ref}
      className={'popup problem ' + state + ' ' + (p.kind || 'error') + (bump ? ' bump' + (bump % 2) : '')}
      style={{ '--k': index }}
      onMouseEnter={() => clearTimeout(timer.current)}
      onMouseLeave={() => !leaving.current && start()}
    >
      <span className="pb-mark">
        <svg viewBox="0 0 16 16" shapeRendering="crispEdges">
          {update ? (
            UP.map(([x, y, w, h], i) => <rect key={i} x={x} y={y} width={w} height={h} className="pb-up" />)
          ) : (
            <>
              {WARN.map(([x, y, w, h], i) => <rect key={i} x={x} y={y} width={w} height={h} className="pb-tri" />)}
              {WARN_MARK.map(([x, y, w, h], i) => <rect key={'m' + i} x={x} y={y} width={w} height={h} className="pb-bang" />)}
            </>
          )}
        </svg>
      </span>
      <div className="popup-main">
        <div className="popup-top">
          <span className="popup-app">{update ? 'Pane Killer · update' : p.kind === 'info' ? 'Pane Killer' : 'Pane Killer · problem'}</span>
          {p.count > 1 && <span className="pb-count">×{p.count}</span>}
        </div>
        <div className="popup-title">{p.title}</div>
        {p.detail && <div className="popup-body pb-detail">{p.detail}</div>}
        {(p.actions?.length > 0 || (p.kind !== 'info' && !update)) && (
          <div className="pb-actions">
            {(p.actions || []).map(a => (
              <button
                key={a.id}
                className="pb-btn"
                onClick={e => {
                  e.stopPropagation();
                  onAction(p, a.id);
                  close();
                }}
              >
                {a.label}
              </button>
            ))}
            {p.kind !== 'info' && !update && (
              <button
                className="pb-btn"
                onClick={e => {
                  e.stopPropagation();
                  openFeedback(zebar, { kind: 'bug', text: 'This came up: ' + p.title + (p.detail ? '\n' + p.detail : '') });
                  close();
                }}
              >
                Report it
              </button>
            )}
          </div>
        )}
      </div>
      <button
        className="x"
        title="Dismiss"
        onClick={e => {
          e.stopPropagation();
          close();
        }}
      >
        ×
      </button>
      <span key={p.count} className="popup-timer" style={{ animationDuration: secs + 's' }} />
    </div>
  );
}

/* ───────────────────────── notification center ─────────────────────────
   Floats under the clock while the full top bar is out, like an iPhone's
   notification center: no panel, just translucent cards. Each app's
   notifications form a stack (newest on top, the rest peeking out below);
   click a stack to fan it out, swipe a card sideways to dismiss it. */
function SwipeCard({ children, onSwipe, onClick, className, style }) {
  const ref = useRef(null);
  const st = useRef(null);
  const [gone, setGone] = useState(0); // -1 / 1 = flying out that way
  return (
    <div
      ref={ref}
      className={className + (gone ? ' gone' : '')}
      style={{ ...style, '--gone': gone }}
      onPointerDown={e => {
        if (e.button !== 0 || e.target.closest('button')) return;
        st.current = { x: e.clientX, dx: 0, moved: false, id: e.pointerId };
      }}
      onPointerMove={e => {
        const s = st.current;
        if (!s) return;
        s.dx = e.clientX - s.x;
        if (!s.moved && Math.abs(s.dx) > 6) {
          s.moved = true;
          ref.current.setPointerCapture(s.id);
          ref.current.classList.add('dragging');
        }
        if (s.moved) {
          ref.current.style.translate = s.dx / NZ + 'px 0';
          ref.current.style.opacity = String(Math.max(0.2, 1 - Math.abs(s.dx) / 260));
        }
      }}
      onPointerUp={e => {
        const s = st.current;
        st.current = null;
        if (!s) return;
        const el = ref.current;
        el.classList.remove('dragging');
        if (s.moved && Math.abs(s.dx) > 90) {
          setGone(s.dx > 0 ? 1 : -1);
          el.style.translate = '';
          el.style.opacity = '';
          setTimeout(onSwipe, 260);
        } else {
          el.style.translate = '';
          el.style.opacity = '';
          if (!s.moved) onClick?.(e);
        }
      }}
      onPointerCancel={() => {
        st.current = null;
        if (ref.current) {
          ref.current.classList.remove('dragging');
          ref.current.style.translate = '';
          ref.current.style.opacity = '';
        }
      }}
    >
      {children}
    </div>
  );
}

function NoteBody({ n, icon, image, onDismiss }) {
  return (
    <>
      <AppIcon icon={icon} app={n.app} />
      <div className="nc-main">
        <div className="nc-top">
          <span className="nc-app">{n.app}</span>
          <span className="nc-time">{ago(n.time)}</span>
        </div>
        <div className="nc-title">{n.title}</div>
        {n.body && <div className="nc-text">{n.body}</div>}
        {image && <img className="nc-img" src={image} draggable="false" />}
      </div>
      <button
        className="x nc-x"
        title="Dismiss"
        onClick={e => {
          e.stopPropagation();
          onDismiss();
        }}
      >
        ×
      </button>
    </>
  );
}

function Stack({ g, icon, images, onOpen, onDismiss, index }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef(null);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  // fold the cards back in before showing the stack again
  const showLess = () => {
    if (closing) return;
    setClosing(true);
    const n = Math.min(12, g.items.length);
    closeTimer.current = setTimeout(() => {
      setOpen(false);
      setClosing(false);
    }, 200 + n * 25);
  };
  const top = g.items[0];
  const many = g.items.length > 1;
  if (open && many)
    return (
      <div className={'nc-group open' + (closing ? ' closing' : '')} style={{ '--n': index, '--cnt': Math.min(12, g.items.length) }}>
        <div className="nc-group-head">
          <span className="nc-group-app">{g.app}</span>
          <button className="nc-btn" onClick={showLess}>
            Show less
          </button>
          <button className="nc-btn" onClick={() => g.items.forEach(n => onDismiss(n.id))}>
            Clear
          </button>
        </div>
        {g.items.slice(0, 12).map((n, i) => (
          <SwipeCard key={n.id} className="nc-card fan" style={{ '--k': i }} onClick={() => onOpen(n)} onSwipe={() => onDismiss(n.id)}>
            <NoteBody n={n} icon={images[n.logo] || icon} image={images[n.image]} onDismiss={() => onDismiss(n.id)} />
          </SwipeCard>
        ))}
      </div>
    );
  return (
    <div className={'nc-group' + (many ? ' stacked' : '')} style={{ '--n': index, '--peek': Math.min(2, g.items.length - 1) }}>
      <SwipeCard
        className="nc-card"
        onClick={() => (many ? setOpen(true) : onOpen(top))}
        onSwipe={() => g.items.forEach(n => onDismiss(n.id))}
      >
        <NoteBody n={top} icon={images[top.logo] || icon} image={images[top.image]} onDismiss={() => (many ? g.items.forEach(n => onDismiss(n.id)) : onDismiss(top.id))} />
        {many && <span className="nc-count">{g.items.length}</span>}
      </SwipeCard>
      {many && <span className="nc-peek p1" />}
      {g.items.length > 2 && <span className="nc-peek p2" />}
    </div>
  );
}

function BellIcon({ muted }) {
  return (
    <svg className="nc-bell" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.2 10.6c.7-.8 1.1-1.9 1.1-3.3a2.7 2.7 0 0 1 5.4 0c0 1.4.4 2.5 1.1 3.3H4.2z" />
      <path d="M6.6 12.6a1.6 1.6 0 0 0 2.8 0" />
      {muted && <path className="nc-bell-slash" d="M2.6 2.6l10.8 10.8" />}
    </svg>
  );
}

function Center({ shown, list, icons, images, onOpen, onDismiss, onClearAll, error, innerRef, onHover, muted, autoMuted, onToggleMute }) {
  // (the "5m" ages only need updating while it's showing)
  useTick(shown ? 30000 : 0);
  const groups = useMemo(() => {
    const map = new Map();
    for (const n of list) {
      const k = n.aumid || n.app;
      if (!map.has(k)) map.set(k, { key: k, app: n.app, aumid: n.aumid, items: [] });
      map.get(k).items.push(n);
    }
    return [...map.values()];
  }, [list]);

  /* see-through bars: glass under the sheet. It unrolls down out of the top
     bar and rolls back up into it (see .center in styles.css), and follows
     the sheet's height frame by frame while cards come, go and fan out. */
  const active = glassActive();
  const shownAt = useRef(0);
  const wasShown = useRef(false);
  const OPEN_MS = 480;
  const place = useCallback(() => {
    const r = rectOf(innerRef.current);
    if (!r) return;
    // it comes down from above the screen with the bar, behind it, and
    // goes back up with it (the same timing as .bar: see .center)
    const away = { ...r, y: -r.h - 24 - 4 };
    if (!wasShown.current) return glass.set('sheet', false, away, { ms: 320, ease: EASE.out });
    const left = Math.max(0, OPEN_MS - (Date.now() - shownAt.current));
    glass.set('sheet', true, r, { from: away, ms: left, ease: EASE.bar });
  }, []);
  useEffect(() => {
    if (!active) return void (wasShown.current = false);
    if (shown && !wasShown.current) shownAt.current = Date.now();
    wasShown.current = shown;
    place();
  }, [shown, active]);
  useEffect(() => {
    const el = innerRef.current;
    if (!active || !el || typeof ResizeObserver === 'undefined') return;
    let until = 0;
    let raf = 0;
    const tick = () => {
      raf = 0;
      if (!wasShown.current) return;
      place();
      if (Date.now() < until) raf = requestAnimationFrame(tick);
    };
    const ro = new ResizeObserver(() => {
      until = Date.now() + 120; // (keeps going while it keeps changing)
      if (!raf) raf = requestAnimationFrame(tick);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [active]);

  return (
    <div className="center-clip">
    <div
      ref={innerRef}
      className={'center' + (shown ? ' shown' : '') + (list.length ? '' : ' empty')}
      style={{ '--total': groups.length }}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      <div className="nc-head" style={{ '--n': 0 }}>
        <span className="nc-label">{list.length ? 'Notifications' : error ? "Couldn't read notifications" : 'No notifications'}</span>
        {list.length > 0 && <span className="nc-num">{list.length}</span>}
        {(muted || autoMuted) && <span className="nc-muted-tag">{muted ? 'Muted' : 'Game'}</span>}
        <span className="nc-tools">
          {list.length > 0 && (
            <button className="nc-btn" onClick={onClearAll}>
              Clear all
            </button>
          )}
          <button
            className={'nc-btn icon' + (muted ? ' active' : autoMuted ? ' auto-muted' : '')}
            title={muted ? 'Notifications muted — click to unmute' : autoMuted ? 'Muted while gaming — click to mute manually' : 'Mute notifications'}
            onClick={onToggleMute}
          >
            <BellIcon muted={muted || autoMuted} />
          </button>
          <button className="nc-btn icon" title="Notification settings" onClick={() => quiet(helper('open', { uri: 'ms-settings:notifications' }))}>
            ⚙&#xFE0E;
          </button>
        </span>
      </div>
      {groups.length > 0 && (
        <div className="nc-list">
          {groups.map((g, gi) => (
            <Stack key={g.key} g={g} index={gi + 1} icon={icons[g.aumid]} images={images} onOpen={onOpen} onDismiss={onDismiss} />
          ))}
        </div>
      )}
    </div>
    </div>
  );
}

/* ───────────────────────── app ───────────────────────── */
function App() {
  const ready = useHelper();
  const [all, setAll] = useState([]);
  const [error, setError] = useState(null);
  const [dismissed, setDismissed] = useState(() => new Set(store.get('dismissed', [])));
  const [popups, setPopups] = useState([]);
  // "open" = the center is showing (it follows the top bar)
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  openRef.current = open;
  const hoverRef = useRef(false);
  const [icons, setIcons] = useState({});
  const [images, setImages] = useState({});
  const [muted, setMuted] = useState(() => !!getSettings().notifsMuted);
  const [muteInGame, setMuteInGame] = useState(() => getSettings().muteNotifsInGame !== false);
  const [inGame, setInGame] = useState(false);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const muteInGameRef = useRef(muteInGame);
  muteInGameRef.current = muteInGame;
  const inGameRef = useRef(inGame);
  inGameRef.current = inGame;
  const autoMuted = !muted && inGame && muteInGame;
  const effectiveMuted = muted || autoMuted;
  useEffect(() => {
    if (effectiveMuted) setPopups([]);
  }, [effectiveMuted]);
  const toggleMute = () => setSettings({ notifsMuted: !mutedRef.current });
  const seen = useRef(null); // ids we already know about
  const popRef = useRef(null);
  // Windows' own notification pop-ups: off while Pane Killer shows them
  // (setting "Hide Windows' pop-ups"), so each notification isn't shown
  // twice. The helper puts them back the way they were when Pane Killer
  // stops or this is turned off.
  useEffect(() => {
    if (!ready) return;
    let last = null;
    const apply = st => {
      const want = st.hideWindowsPopups !== false;
      if (want === last) return;
      last = want;
      helper('banners', { on: want })
        .then(r => log('Windows pop-ups ' + (want ? 'hidden' : 'shown') + ': ' + JSON.stringify(r)))
        .catch(e => log('Windows pop-ups: ' + e));
    };
    apply(getSettings());
    const off = onSettings(apply);
    // (from settings) a test notification, through Windows like any app's
    const onMsg = async e => {
      if (e.data?.type !== 'pk-banner-test') return;
      let r;
      try {
        r = await helper('bannertest', { title: 'Test from Pane Killer', text: 'If this is the only one you see, it\u2019s working: Windows\u2019 own pop-up stayed hidden.' });
      } catch (err) {
        r = { ok: false, error: String(err) };
      }
      channel?.postMessage({ type: 'pk-banner-test-done', ok: !!r?.ok, error: r?.error || null });
    };
    channel?.addEventListener('message', onMsg);
    return () => {
      off();
      channel?.removeEventListener('message', onMsg);
    };
  }, [ready]);
  // problem cards from any widget (the same problem again only counts up)
  const [problems, setProblems] = useState([]);
  useEffect(() => {
    if (!channel) return;
    const on = e => {
      const m = e.data || {};
      if (m.type !== 'pk-problem' || !m.title) return;
      setProblems(list => {
        const k = m.key || m.title;
        const old = list.find(x => x.key === k);
        if (old) return list.map(x => (x.key === k ? { ...x, ...m, key: k, count: x.count + 1 } : x));
        return [{ ...m, key: k, count: 1 }, ...list].slice(0, 4);
      });
      log('problem: ' + m.title + (m.detail ? ' — ' + m.detail : ''));
    };
    channel.addEventListener('message', on);
    return () => channel.removeEventListener('message', on);
  }, []);
  const problemAction = (p, action) => channel?.postMessage({ type: 'pk-problem-action', id: p.id, action });

  useEffect(() => {
    document.getElementById('boot')?.remove();
    log('started');
    Promise.resolve(
      typeof widget?.setZOrder === 'function'
        ? widget.setZOrder('top_most')
        : widget?.window?.setZOrder?.('top_most') ?? tauriWin()?.setAlwaysOnTop(true),
    ).catch(() => {});
  }, []);


  // Poll for notifications; anything new pops up.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const poll = () =>
      quiet(
        helper('notifs').then(r => {
          if (!alive || !r) return;
          const items = Array.isArray(r.items) ? r.items : [];
          if (r.error && !items.length) {
            setError(r.error);
            log('notifications: ' + r.error);
          } else setError(null);
          if (seen.current === null) {
            seen.current = new Set(items.map(n => n.id));
          } else {
            const fresh = items.filter(n => !seen.current.has(n.id)).reverse();
            fresh.forEach(n => seen.current.add(n.id));
            if (fresh.length) {
              const where = openRef.current
                ? 'the panel is open'
                : hoverRef.current
                  ? 'the cursor is on it'
                  : mutedRef.current
                    ? 'notifications are muted'
                    : inGameRef.current && muteInGameRef.current
                      ? 'a game is in front'
                      : null;
              log('new notification' + (fresh.length > 1 ? 's: ' + fresh.length : '') + ' (' + fresh.map(n => n.app || '?').join(', ') + ')' + (where ? ': not shown, ' + where : ''));
              if (!where) offerToPill(fresh);
            }
          }
          setAll(items);
          dropGoneImages(items);
        }),
      );
    poll();
    const t = setInterval(poll, SETTINGS.pollMs);
    helperEvents.addEventListener('notif', poll);
    return () => {
      alive = false;
      clearInterval(t);
      helperEvents.removeEventListener('notif', poll);
    };
  }, [ready]);
  /* New notifications go to the top bar's pill first: while it's showing,
     it grows into a card for each one (click it to open). If the pill isn't
     there (the bar is hidden for a game, or it doesn't answer), they pop up
     here as cards like before. */
  const live = useRef({});
  live.current = { all, icons, images, openApp: n => openApp(n) };
  const pillReq = useRef(0);
  const pillWait = useRef(new Map());
  const startedAt = useRef(Date.now());
  const offerToPill = async (fresh, retried = false) => {
    const popup = () => setPopups(p => [...fresh, ...p].slice(0, SETTINGS.maxPopups + 2));
    if (!channel) return popup();
    // its pictures first (a moment at most), so the card isn't a letter
    await Promise.race([
      Promise.all(fresh.flatMap(n => [loadIcon(n.aumid), loadImage(n.logo, 128), loadImage(n.image, 640)])),
      new Promise(r => setTimeout(r, 700)),
    ]);
    const req = ++pillReq.current;
    const t = setTimeout(() => {
      pillWait.current.delete(req);
      // Right at startup the top bar widget may still be loading its script;
      // give it one short retry before falling back to a corner banner.
      if (!retried && getSettings().pillNotifCards !== false && Date.now() - startedAt.current < 8000) {
        log('the pill didn’t answer yet (starting up): retrying shortly');
        setTimeout(() => offerToPill(fresh, true), 1200);
        return;
      }
      log('the pill didn’t answer: shown here instead');
      popup();
    }, 400);
    pillWait.current.set(req, ok => {
      clearTimeout(t);
      if (!ok) {
        log('the pill can’t show it now: shown here instead');
        popup();
      }
    });
    const ic = iconJobs.current;
    const im = imageJobs.current;
    const done = async (map, k) => (k && map.has(k) ? await Promise.race([map.get(k), Promise.resolve(null)]) : null);
    const items = [];
    for (const n of fresh)
      items.push({
        id: n.id,
        app: n.app || '',
        title: n.title || '',
        body: n.body || '',
        icon: (await done(im, n.logo)) || (await done(ic, n.aumid)) || null,
        image: (await done(im, n.image)) || null,
      });
    channel.postMessage({ type: 'pill-notif', req, items });
  };
  useEffect(() => {
    if (!channel) return;
    const on = e => {
      const m = e.data;
      if (m?.type === 'pill-notif-ack') {
        const f = pillWait.current.get(m.req);
        pillWait.current.delete(m.req);
        f?.(!!m.ok);
      } else if (m?.type === 'pill-notif-open') {
        // its card in the pill was clicked
        const n = live.current.all.find(x => x.id === m.id);
        if (n) live.current.openApp(n);
      }
    };
    channel.addEventListener('message', on);
    return () => channel.removeEventListener('message', on);
  }, []);

  // opening the panel always shows the latest
  useEffect(() => {
    if (open) helperEvents.dispatchEvent(new Event('notif'));
  }, [open]);

  const list = useMemo(() => all.filter(n => !dismissed.has(n.id)), [all, dismissed]);

  // Icons per app (the picture the app registered for notifications, its
  // Start menu entry, or its program), and pictures per notification: one
  // attached (e.g. a screenshot you just took) and the sender's (e.g. who
  // messaged you). Each is asked for once; the promise is kept so the pill
  // can wait for one that's on its way.
  const iconJobs = useRef(new Map());
  const imageJobs = useRef(new Map());
  // Pictures of notifications that are gone (cleared here or in Windows)
  // are let go, so they don't pile up over days.
  const dropGoneImages = items => {
    const keep = new Set();
    for (const n of items) {
      if (n.image) keep.add(n.image);
      if (n.logo) keep.add(n.logo);
    }
    let gone = false;
    for (const k of imageJobs.current.keys())
      if (!keep.has(k)) {
        imageJobs.current.delete(k);
        gone = true;
      }
    if (gone)
      setImages(m => {
        const out = {};
        for (const k in m) if (keep.has(k)) out[k] = m[k];
        return out;
      });
  };
  const loadIcon = id => {
    if (!id) return Promise.resolve(null);
    if (!iconJobs.current.has(id))
      iconJobs.current.set(
        id,
        helper('notificon', { aumid: id, size: 64 })
          .then(r => r?.icon || null)
          .catch(() => null)
          .then(icon => (setIcons(m => ({ ...m, [id]: icon })), icon)),
      );
    return iconJobs.current.get(id);
  };
  const loadImage = (p, max) => {
    if (!p) return Promise.resolve(null);
    if (!imageJobs.current.has(p))
      imageJobs.current.set(
        p,
        helper('image', { path: p, max })
          .then(r => r?.image || null)
          .catch(() => null)
          .then(image => (setImages(m => ({ ...m, [p]: image })), image)),
      );
    return imageJobs.current.get(p);
  };
  useEffect(() => {
    if (!ready) return;
    for (const n of all) {
      loadIcon(n.aumid);
      if (dismissed.has(n.id)) continue;
      loadImage(n.image, 640);
      loadImage(n.logo, 128);
    }
  }, [ready, all]);

  // Unread dot on the top bar's clock.
  useEffect(() => {
    channel?.postMessage({ type: 'unread', count: list.length });
  }, [list.length]);
  // A menu of the top bar opening right above the sheet: the sheet rolls
  // up out of its way, and comes back down when the menu closes.
  const [menuOver, setMenuOver] = useState(false);
  const sheetShown = open && !menuOver;
  useEffect(() => {
    if (!channel) return;
    const on = e => {
      const m = e.data || {};
      if (m.type !== 'bar-menu') return;
      const w = (centerRef.current?.offsetWidth || 360) * NZ;
      const screenW = m.winW || window.screen.width || window.innerWidth;
      setMenuOver(!!m.open && m.x1 > screenW - w - 8);
      if (m.open && clickOnlyRef.current && openRef.current) setOpen(false);
    };
    channel.addEventListener('message', on);
    return () => channel.removeEventListener('message', on);
  }, []);
  // (the top bar leaves a gap in its edge line where the sheet hangs: w)
  const sheetEmpty = list.length === 0;
  useEffect(() => {
    channel?.postMessage({ type: 'center', open: sheetShown, w: (centerRef.current?.offsetWidth || 0) * NZ });
  }, [sheetShown, sheetEmpty]);
  const lastBarTitle = useRef('');
  const clickOnlyRef = useRef(getSettings().notifCenterTrigger === 'click');
  useEffect(() => {
    if (!channel) return;
    const on = e => {
      const t = e.data?.type;
      if (t === 'bar-mode') {
        if (e.data.main === false) return; // (the sheet hangs from the main screen's bar)
        if (e.data.title) lastBarTitle.current = e.data.title;
        // It comes down with the bar, from behind it: so this window goes
        // right under the bar's (see Win.PlaceBelow), and it starts when the
        // bar starts sliding down ('full').
        if (e.data.title && helperPort && (e.data.mode === 'expanding' || e.data.mode === 'full'))
          quiet(helper('below', { title: e.data.title }));
        const show = e.data.mode === 'full' && !e.data.intro;
        barShowRef.current = show;
        if (clickOnlyRef.current) {
          // Click-only mode: never auto-open with the bar; still close when bar leaves
          if (!show && openRef.current) {
            if (!hoverRef.current) setOpen(false);
            else watchLeave();
          }
        } else {
          // keep it while the cursor is on it, then close once it leaves
          if (show || !hoverRef.current) setOpen(show);
          else watchLeave();
          if (show) setPopups([]);
        }
      }
      if (t === 'center-toggle') {
        const next = !openRef.current;
        if (next && lastBarTitle.current && helperPort) quiet(helper('below', { title: lastBarTitle.current }));
        setOpen(next);
        if (next) setPopups([]);
      }
      if (t === 'hello') {
        channel.postMessage({ type: 'unread', count: listRef.current.length });
        channel.postMessage({ type: 'center', open: sheetRef.current, w: (centerRef.current?.offsetWidth || 0) * NZ });
      }
      if (t === 'pk-game') {
        setInGame(!!e.data.on);
      }
    };
    channel.addEventListener('message', on);
    channel.postMessage({ type: 'bar-mode?' });
    channel.postMessage({ type: 'pk-game?' });
    return () => channel.removeEventListener('message', on);
  }, []);
  const listRef = useRef(list);
  listRef.current = list;

  // The bar stays out while the cursor is over the notifications. It also
  // gets where they are on screen, so it can check the real cursor
  // position if a "left" never arrives (e.g. a menu stole the mouse).
  // The bar went away while the cursor was on the notifications: they stay
  // until the cursor leaves. If "it left" never arrives (the window's
  // clickable area changed under the cursor, a menu grabbed the mouse),
  // where the cursor really is decides.
  const barShowRef = useRef(false);
  const leaveWatch = useRef(null);
  const watchLeave = () => {
    clearInterval(leaveWatch.current);
    let misses = 0;
    leaveWatch.current = setInterval(async () => {
      if (barShowRef.current || !openRef.current) return clearInterval(leaveWatch.current);
      if (!hoverRef.current) {
        clearInterval(leaveWatch.current);
        return setOpen(false);
      }
      const el = centerRef.current;
      const c = helperPort ? await helper('cursor').catch(() => null) : null;
      if (!el || !c || !Number.isFinite(c.x)) {
        misses++;
      } else {
        const r = el.getBoundingClientRect();
        const d = window.devicePixelRatio || 1;
        const m = 24 * d;
        const x = (window.screenX + r.left) * d;
        const y = (window.screenY + r.top) * d;
        const inside = c.x >= x - m && c.x <= x + r.width * d + m && c.y >= y - m && c.y <= y + r.height * d + m;
        misses = inside ? 0 : misses + 1;
      }
      if (misses >= 2 && !barShowRef.current) {
        log('notifications: the cursor left without a leave event; closing');
        hoverRef.current = false;
        clearInterval(leaveWatch.current);
        setOpen(false);
      }
    }, 600);
  };
  useEffect(() => () => clearInterval(leaveWatch.current), []);
  const onHover = on => {
    hoverRef.current = on;
    // the bar already went away: leaving the notifications closes them
    if (!on && !barShowRef.current && openRef.current) {
      clearInterval(leaveWatch.current);
      setOpen(false);
    }
    tellHover(on);
  };
  // The top bar stays out while the cursor is on the sheet, and checks the
  // real cursor against where the sheet is: so it hears again whenever the
  // sheet changes size (a stack fanned out under the cursor made it think
  // the cursor had left, and it went away while the sheet stayed).
  const tellHover = on => {
    let rect = null;
    const r = rectOf(centerRef.current);
    if (r) {
      const s = window.devicePixelRatio || 1;
      rect = { x: Math.round((window.screenX + r.x) * s), y: Math.round((window.screenY + r.y) * s), w: Math.round(r.w * s), h: Math.round(r.h * s) };
    }
    channel?.postMessage({ type: 'center-hover', on, rect });
  };
  useEffect(() => {
    const el = centerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => hoverRef.current && tellHover(true));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dismiss = id => {
    setDismissed(d => {
      const n = new Set(d);
      n.add(id);
      store.set('dismissed', [...n].slice(-500));
      return n;
    });
  };
  const clearAll = () => {
    setDismissed(d => {
      const n = new Set(d);
      list.forEach(x => n.add(x.id));
      store.set('dismissed', [...n].slice(-500));
      return n;
    });
  };
  // Do what clicking Windows' own notification would (e.g. open the
  // screenshot in Snipping Tool).
  const openApp = n => {
    dismiss(n.id);
    quiet(
      helper('notifopen', { aumid: n.aumid || '', launch: n.launch || '', protocol: !!n.protocol }).then(r =>
        log('notification click: ' + (r?.result || '?')),
      ),
    );
  };

  // (a new "pop-ups at once" / mute / glass setting shows straight away)
  const [, setSettingsVer] = useState(0);
  useEffect(
    () =>
      onSettings((n, b) => {
        if (n.notifsMuted !== b.notifsMuted) setMuted(!!n.notifsMuted);
        if (n.muteNotifsInGame !== b.muteNotifsInGame) setMuteInGame(n.muteNotifsInGame !== false);
        if (n.notifCenterTrigger !== b.notifCenterTrigger) {
          const clickOnly = n.notifCenterTrigger === 'click';
          clickOnlyRef.current = clickOnly;
          if (clickOnly) setOpen(false);
          else if (barShowRef.current) setOpen(true);
        }
        if (n.maxPopups !== b.maxPopups || n.seeThrough !== b.seeThrough) setSettingsVer(v => v + 1);
      }),
    [],
  );
  // see-through bars: the helper keeps the glass (see shared/glass.js)
  glassReady = !!ready && !!helperPort;
  const seeThrough = !!getSettings().seeThrough;
  useEffect(() => {
    glass.reset(); // a (re)started helper knows nothing yet
  }, [ready]);
  useEffect(() => {
    if (ready && helperPort && !seeThrough) glass.off();
  }, [ready, seeThrough]);

  // Window clipping: only the pop-ups / the floating cards catch clicks.
  const visiblePopups = popups.slice(0, SETTINGS.maxPopups);
  const centerRef = useRef(null);
  const sheetRef = useRef(false);
  sheetRef.current = sheetShown;
  const animUntil = useRef(0);
  const applyRegion = useCallback(() => {
    if (!helperPort) return;
    const dpr = window.devicePixelRatio || 1;
    const boxes = [];
    // the sheet, with its soft edge (see .center::before), and the cards
    if (sheetRef.current) {
      // (where it ends up: it may still be sliding down)
      const c = rectOf(centerRef.current);
      if (c && c.h > 0) boxes.push({ left: c.x - 24 * NZ, top: c.y, right: c.x + c.w, bottom: c.y + c.h + 24 * NZ });
    }
    if (visiblePopupsRef.current) {
      const pr = popRef.current?.getBoundingClientRect();
      // While a popup is springing in from the right, --spring overshoots left
      // by ~50px; keep extra left margin until the bounce settles so the card
      // isn't clipped by SetWindowRgn.
      const leftPad = Date.now() < animUntil.current ? 70 * NZ : 12 * NZ;
      if (pr && pr.height >= 30 * NZ) boxes.push({ left: pr.left - leftPad, top: pr.top - 10 * NZ, right: pr.right + 12 * NZ, bottom: pr.bottom + 12 * NZ });
    }
    if (!boxes.length) return quiet(helper('region', { x: 0, y: 0, w: 0, h: 0, r: 0 }));
    const left = Math.min(...boxes.map(b => b.left));
    const top = Math.min(...boxes.map(b => b.top));
    const right = Math.max(...boxes.map(b => b.right));
    const bottom = Math.max(...boxes.map(b => b.bottom));
    quiet(
      helper('region', {
        x: Math.max(0, Math.floor(left * dpr)),
        y: Math.max(0, Math.floor(top * dpr)),
        w: Math.ceil((right - Math.max(0, left)) * dpr) + 2,
        h: Math.ceil((bottom - Math.max(0, top)) * dpr),
        r: 0,
      }),
    );
  }, []);

  // the screen changed or Zebar resized the window: measure again
  useEffect(() => {
    let t = null;
    const again = () => {
      clearTimeout(t);
      t = setTimeout(applyRegion, 200);
    };
    window.addEventListener('resize', again);
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', again);
    };
  }, []);
  const visiblePopupsRef = useRef(0);
  visiblePopupsRef.current = visiblePopups.length + problems.length;
  const shownCards = useRef(0);
  useEffect(() => {
    if (!ready) return;
    // opening, or a new card: clip to them right away; closing, or a card
    // leaving: keep showing them until they've rolled up / slid out
    const cards = visiblePopups.length + problems.length;
    const more = cards > shownCards.current;
    shownCards.current = cards;
    if (more) animUntil.current = Date.now() + 760;
    if (sheetShown || more) applyRegion();
    const t = setTimeout(applyRegion, sheetShown ? 60 : more ? 80 : 620);
    // Re-clip once the spring entrance or .popups slide transition settles
    const t2 = more || (sheetShown && cards > 0) ? setTimeout(applyRegion, more ? 800 : 380) : null;
    return () => {
      clearTimeout(t);
      clearTimeout(t2);
    };
  }, [ready, sheetShown, sheetEmpty, visiblePopups.length, problems.length, images]);
  // the sheet changes height as cards come, go and fan out
  useEffect(() => {
    const el = centerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => sheetRef.current && applyRegion());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div className={'shell' + (sheetShown ? ' center-open' : '') + (sheetEmpty ? ' center-empty' : '')}>
      <div className="popups" ref={popRef}>
        {problems.map((p, i) => (
          <Problem key={p.key} p={p} index={i} onDone={k => setProblems(l => l.filter(x => x.key !== k))} onAction={problemAction} />
        ))}
        {visiblePopups.map((n, i) => (
          <Popup
            key={n.id}
            n={n}
            index={i}
            icon={images[n.logo] || icons[n.aumid]}
            image={images[n.image]}
            onOpen={openApp}
            onDismiss={id => setPopups(p => p.filter(x => x.id !== id))}
            onSwipe={id => {
              setPopups(p => p.filter(x => x.id !== id));
              dismiss(id);
            }}
          />
        ))}
      </div>
      <Center
        shown={sheetShown}
        innerRef={centerRef}
        list={list}
        icons={icons}
        images={images}
        error={error}
        onOpen={openApp}
        onDismiss={dismiss}
        onClearAll={clearAll}
        onHover={onHover}
        muted={muted}
        autoMuted={autoMuted}
        onToggleMute={toggleMute}
      />
    </div>
  );
}

/* ───────────────────────── start ───────────────────────── */
class Boundary extends React.Component {
  state = { err: null };
  static getDerivedStateFromError(err) {
    return { err };
  }
  componentDidCatch(err, info) {
    log('CRASH ' + err.message + ' ' + (info.componentStack || '').split('\n').slice(0, 4).join(' <'));
  }
  render() {
    if (this.state.err) return <div className="crash">notifications crashed: {String(this.state.err.message)}</div>;
    return this.props.children;
  }
}

log('script loaded');
createRoot(document.getElementById('root')).render(
  <Boundary>
    <App />
  </Boundary>,
);
