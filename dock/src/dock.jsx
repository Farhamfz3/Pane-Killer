// Source for the retro dock. The dock runs ../app.js, which is built from
// this file (JSX compiled + React bundled).
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useId } from 'react';
import { createRoot } from 'react-dom/client';
import * as zebar from 'https://esm.sh/zebar@3.0';
import { startDragReorder, clickAllowed, moveItem } from '../../shared/drag.js';
import { openSettingsWindow } from '../../shared/open-settings.js';
import { makeGlass, useGlassPiece, EASE } from '../../shared/glass.js';
import { runHelper, lockDownPage, callHelper, makeLog, reportProblem } from '../../shared/life.js';
import { getSettings, onSettings, num, ACCENTS } from '../../shared/settings.js';
import { scaleOf, windowFitter } from '../../shared/zoom.js';

/* The dock's scale (Settings › Dock › Scale): zoom on the whole page (see
   shared/zoom.js). Z converts between on-screen px (mouse, rects, the
   window) and the dock's own layout px (offsets, CSS lengths): on-screen =
   layout × Z. */
let Z = scaleOf(getSettings(), 'dockScale');
lockDownPage();

/* ───────────────────────── settings ───────────────────────── */
const SETTINGS = {
  iconSize: 46, // px, resting size
  magnifyOn: true,
  magnify: 1.4, // how big the icon under the cursor gets
  reach: 130, // px, how far the magnification spreads

  autoHide: true, // slide away until the cursor touches the bottom edge
  revealDelay: 60, // ms the cursor must rest on the bottom edge
  previewDelay: 380, // ms hovering an open app before its preview shows
  hideDelay: 450, // ms after leaving before it slides away
  introDuration: 2200, // ms it stays up when it starts

  hideWindowsTaskbar: true, // hide the Windows taskbar while the dock runs
};
// the parts the settings panel controls
const syncSettings = st => {
  SETTINGS.iconSize = num(st.dockSize, 30, 72, 46);
  // (with magnifying off, the icon under the cursor still lifts a little)
  SETTINGS.magnifyOn = st.dockMagnify !== false;
  SETTINGS.magnify = SETTINGS.magnifyOn ? num(st.dockMagnifyAmount, 1.1, 2, 1.4) : 1.08;
  SETTINGS.autoHide = st.dockAutoHide !== false;
  SETTINGS.revealDelay = num(st.dockRevealDelay, 0, 2000, 60);
  SETTINGS.hideDelay = num(st.dockHideDelay, 100, 3000, 450);
  SETTINGS.previewDelay = num(st.dockPreviewDelay, 100, 3000, 380);
  SETTINGS.hideWindowsTaskbar = st.hideTaskbar !== false;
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
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const wait = ms => new Promise(r => setTimeout(r, ms));

const DOCK_DIR = widget?.htmlPath ? widget.htmlPath.replace(/[\\/][^\\/]*$/, '') : null;
const PACK_DIR = DOCK_DIR ? DOCK_DIR.replace(/[\\/][^\\/]*$/, '') : null;
const HELPER_PATH = PACK_DIR ? PACK_DIR + '\\widget\\helper.ps1' : null;


const log = makeLog({ zebar, mode: 'dock', tag: '[dock]' });
window.addEventListener('error', e => !/ResizeObserver loop/.test(e.message) && log('ERROR ' + e.message + ' line ' + e.lineno));
window.addEventListener('unhandledrejection', e =>
  log('ERROR (promise) ' + (e.reason?.message || e.reason)),
);

// The helper finds this window by its title, and quits when it's gone.
const WINDOW_TITLE = 'retro-dock-' + Math.random().toString(36).slice(2, 10);
const HELPER_TOKEN = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);

// The helper says "WINS" when windows open, close or change.
const helperEvents = new EventTarget();
let helperPort = null;
async function helper(cmd, args = {}) {
  return callHelper(helperPort, HELPER_TOKEN, cmd, args);
}
// see-through bars: glass under the dock, its previews and its menu
const glass = makeGlass(helper);
let glassReady = false; // (the helper is there; set by App)
const quiet = p => Promise.resolve(p).catch(() => {});
// talks to the other widgets (the search opens from the dock's button)
const channel = (() => {
  try {
    return new BroadcastChannel('retro-bar');
  } catch {
    return null;
  }
})();

/* Confetti lives in its own see-through widget over the whole screen. It's
   started the first time it's wanted and then just waits for messages. */
let confettiSeen = 0; // when it last said it's there
let confettiStarting = 0;
channel?.addEventListener('message', e => {
  if (e.data?.type === 'confetti-here') confettiSeen = Date.now();
  // (it closes itself when it's been quiet for a while)
  else if (e.data?.type === 'confetti-gone') confettiSeen = 0;
});
function throwConfetti() {
  if (!channel) return helper('confetti').catch(() => {});
  channel.postMessage({ type: 'confetti' });
  if (confettiSeen) return;
  // not heard from it yet: ask, and start it if nobody answers
  channel.postMessage({ type: 'confetti-ping' });
  setTimeout(async () => {
    if (confettiSeen || Date.now() - confettiStarting < 6000) return;
    confettiStarting = Date.now();
    try {
      localStorage.setItem('pk-confetti-asked', String(Date.now()));
    } catch {}
    try {
      await zebar.startWidgetPreset('confetti', 'default');
      // keep its window out of Alt+Tab straight away (the dock's helper also
      // checks every couple of seconds)
      for (const ms of [400, 1200, 2500]) setTimeout(() => helper('toolwin', { title: 'Pane Killer confetti' }).catch(() => {}), ms);
    } catch (err) {
      // (Zebar hasn't loaded the confetti widget yet, e.g. before a restart)
      try {
        localStorage.removeItem('pk-confetti-asked');
      } catch {}
      helper('confetti').catch(() => {});
    }
  }, 250);
}

function useHelper() {
  const [ready, setReady] = useState(false);
  const [zone, setZone] = useState('out');
  const [game, setGame] = useState(false); // a game is in front
  useEffect(() => {
    if (!HELPER_PATH) {
      log('no widget path; helper not started');
      return;
    }
    return runHelper({
      zebar,
      mode: 'dock',
      path: HELPER_PATH,
      title: WINDOW_TITLE,
      token: HELPER_TOKEN,
      log,
      tauriWin,
      onPort: port => {
        helperPort = port;
        setReady(true);
      },
      onExit: () => {
        helperPort = null;
        setReady(false);
      },
      onLine: line => {
        if (line.startsWith('ZONE:')) setZone(line.slice(5));
        else if (line.startsWith('GAME:')) setGame(line.slice(5) === '1');
        else if (line === 'WINS') helperEvents.dispatchEvent(new Event('wins'));
        else if (line.startsWith('MONITOR:')) helperEvents.dispatchEvent(new Event('monitor'));
      },
    });
  }, []);
  return { ready, zone, game };
}

/* ───────────────────────── pixel icons ───────────────────────── */
const Pixels = ({ px, size = 16, className = '' }) => (
  <svg className={'pix ' + className} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges">
    {px.map(([x, y, w = 1, h = 1], i) => (
      <rect key={i} x={x} y={y} width={w} height={h} />
    ))}
  </svg>
);

// 9×9 sparkle (same as the top bar's logo), scaled into a 16 grid.
const SPARKLE = [
  [7, 1, 2, 2], [7, 3, 2, 1], [6, 4, 4, 1], [5, 5, 6, 1],
  [1, 7, 2, 2], [3, 6, 10, 1], [3, 7, 11, 2], [13, 7, 2, 2], [3, 9, 10, 1],
  [5, 10, 6, 1], [6, 11, 4, 1], [7, 12, 2, 1], [7, 13, 2, 2],
];
// 16×16 pixel gear (opens Windows Settings)
const GEAR = [
  [6, 1, 4, 2], [2, 3, 3, 2], [11, 3, 3, 2], [4, 4, 8, 1], [3, 5, 10, 1],
  [1, 6, 4, 4], [11, 6, 4, 4], [3, 10, 10, 1], [4, 11, 8, 1],
  [2, 11, 3, 2], [11, 11, 3, 2], [6, 13, 4, 2], [5, 6, 1, 4], [10, 6, 1, 4],
];
// 16×16 pixel magnifying glass (opens the search)
const LENS = [
  [4, 0, 4, 1], [2, 1, 8, 1], [1, 2, 3, 1], [8, 2, 3, 1], [1, 3, 2, 1], [9, 3, 2, 1],
  [0, 4, 2, 4], [10, 4, 2, 4], [1, 8, 2, 1], [9, 8, 2, 1], [1, 9, 3, 1], [8, 9, 3, 1],
  [2, 10, 8, 1], [4, 11, 4, 1],
  [3, 4, 1, 2], [4, 3, 2, 1], // glint
  [10, 10, 2, 1], [10, 11, 3, 1], [11, 12, 3, 1], [12, 13, 3, 1], [13, 14, 3, 1], [14, 15, 2, 1],
];
const FOLDER = [
  [1, 3, 5, 1], [1, 4, 1, 9], [6, 4, 1, 1], [7, 5, 8, 1], [14, 6, 1, 7], [1, 13, 14, 1],
  [2, 7, 12, 1], [7, 9, 2, 1], [6, 10, 4, 1], [7, 8, 2, 1],
];
const BIN = [
  [6, 1, 4, 1], [2, 3, 12, 1], [3, 4, 1, 10], [12, 4, 1, 10], [3, 14, 10, 1],
  [6, 6, 1, 6], [9, 6, 1, 6],
];
const BIN_FULL = [
  [4, 0, 3, 1], [7, 1, 3, 1], [5, 2, 6, 1], [3, 1, 1, 1], [11, 0, 1, 2],
];

/* The see-through versions of the search, downloads and bin buttons: smooth
   white line icons with a frosted fill, on a glass tile (the black pixel
   boxes stand out too hard against the blur). Both versions are always
   there; the page's see-through flag picks which one shows, so switching
   it in settings changes them straight away. */
const GLASS_LINE = { fill: 'none', stroke: '#fff', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' };
const FROST = 'rgb(255 255 255 / 16%)';
function GlassIcon({ kind, full }) {
  const maskId = 'bin-ribs-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  return (
    <svg className={'pix pix-glass glass-' + kind + (full ? ' full' : '')} viewBox="0 0 24 24" aria-hidden="true">
      {kind === 'search' && (
        <>
          <circle cx="10.25" cy="10.25" r="6.25" fill={FROST} {...GLASS_LINE} />
          <path d="M7.4 9.1a3.3 3.3 0 0 1 2.2-2.15" {...GLASS_LINE} strokeWidth="1.3" opacity="0.75" />
          <path d="M15 15l5 5" {...GLASS_LINE} strokeWidth="2.6" />
        </>
      )}
      {kind === 'downloads' && (
        <>
          <path d="M4 13.5h3.6l1.6 2.25h5.6l1.6-2.25H20v4.25A2.25 2.25 0 0 1 17.75 20H6.25A2.25 2.25 0 0 1 4 17.75z" fill={FROST} stroke="none" />
          <path d="M4 13.5v4.25A2.25 2.25 0 0 0 6.25 20h11.5A2.25 2.25 0 0 0 20 17.75V13.5" {...GLASS_LINE} />
          <path className="glass-arrow" d="M12 3.75v9.5M7.75 9.25L12 13.5l4.25-4.25" {...GLASS_LINE} />
        </>
      )}
      {kind === 'bin' &&
        (full ? (
          // full: the bin turns solid (the two ribs cut out of it), the same
          // way icons say "filled": readable at dock size, unlike paper bits
          <>
            <defs>
              <mask id={maskId}>
                <rect width="24" height="24" fill="#fff" />
                <path d="M10.1 11v5.75M13.9 11v5.75" stroke="#000" strokeWidth="1.5" strokeLinecap="round" />
              </mask>
            </defs>
            <path
              className="glass-bin-full"
              mask={'url(#' + maskId + ')'}
              d="M6.2 8l.85 10.45A1.9 1.9 0 0 0 8.95 20.25h6.1a1.9 1.9 0 0 0 1.9-1.8L17.8 8z"
              fill="#fff"
              stroke="#fff"
              strokeWidth="1.9"
              strokeLinejoin="round"
            />
          </>
        ) : (
          <>
            <path d="M6.2 8l.85 10.45A1.9 1.9 0 0 0 8.95 20.25h6.1a1.9 1.9 0 0 0 1.9-1.8L17.8 8" fill={FROST} {...GLASS_LINE} />
            <path d="M10.1 11v5.75M13.9 11v5.75" {...GLASS_LINE} strokeWidth="1.5" />
          </>
        ))}
      {kind === 'bin' && (
        <g className="glass-lid">
          <path d="M4.5 8h15" {...GLASS_LINE} />
          <path d="M9.75 8V6.1c0-.6.45-1.05 1.05-1.05h2.4c.6 0 1.05.45 1.05 1.05V8" {...GLASS_LINE} strokeWidth="1.6" />
        </g>
      )}
    </svg>
  );
}

function SystemTile({ kind, full }) {
  const glassy = kind === 'search' || kind === 'downloads' || kind === 'bin';
  return (
    <span className={'tile tile-' + kind + (glassy ? ' tile-glassy' : '')}>
      {kind === 'start' && <Pixels px={SPARKLE} />}
      {kind === 'settings' && <Pixels px={GEAR} />}
      {kind === 'search' && <Pixels px={LENS} className="pix-solid" />}
      {kind === 'downloads' && <Pixels px={FOLDER} className="pix-solid" />}
      {kind === 'bin' && <Pixels px={full ? [...BIN, ...BIN_FULL] : BIN} className="pix-solid" />}
      {glassy && <GlassIcon kind={kind} full={full} />}
    </span>
  );
}

/* ───────────────────────── dock item ───────────────────────── */
function DockItem({ item, icon, active, bouncing, label, onClick, onContext, onMiddle, onPointerDown }) {
  const running = item.windows?.length > 0;
  return (
    <div
      onPointerDown={onPointerDown}
      className={
        'dock-item ' +
        (item.system ? '' : 'app ') +
        (running ? 'running ' : '') +
        (active ? 'active ' : '') +
        (bouncing ? 'bouncing ' : '')
      }
      data-id={item.id}
      onClick={onClick}
      onContextMenu={e => {
        e.preventDefault();
        onContext?.(e);
      }}
      onMouseDown={e => {
        if (e.button === 1) {
          e.preventDefault();
          onMiddle?.();
        }
      }}
    >
      <span className="dock-label">{label}</span>
      <span className="dock-icon">
        {item.system ? (
          <SystemTile kind={item.system} full={item.full} />
        ) : icon ? (
          <img src={icon} draggable="false" />
        ) : (
          <span className="tile tile-letter">{(item.name || '?').slice(0, 1)}</span>
        )}
      </span>
      <span className="dock-dot" />
    </div>
  );
}

/* ───────────────────────── media under the previews ─────────────────────────
   An app that's playing something (Spotify, a browser with a video…) gets
   play/pause, previous and next under its window previews, for that app's
   own player (Windows' media sessions, through Zebar). */
const media = (() => {
  try {
    return zebar.createProvider({ type: 'media' });
  } catch {
    return null;
  }
})();
function useMedia() {
  const [out, setOut] = useState(() => media?.output || null);
  useEffect(() => {
    if (!media) return;
    setOut(media.output || null);
    return media.onOutput(o => setOut(o));
  }, []);
  return out;
}
// the media session that belongs to a dock item: sessions are named after
// the program ("Spotify.exe", "chrome") or, for Store apps, their app id
// ("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify")
function sessionFor(item, out) {
  const path = String(item?.appPath || item?.launchPath || '').toLowerCase();
  const exe = path.split(/[\\/]/).pop().replace(/\.(exe|lnk)$/, '');
  if (!exe) return null;
  for (const s of out?.allSessions || []) {
    const bare = String(s.sessionId || '').toLowerCase().replace(/\.exe$/, '');
    if (!bare) continue;
    if (bare === exe || (exe.length > 2 && bare.includes(exe))) return s;
    if (bare.includes('!') && path.includes(bare.split('_')[0])) return s;
  }
  return null;
}
// the same buttons as the top bar's song (see Media in the bar's app.jsx)
const MEDIA_PATH = {
  prev: 'M3 3h2v10H3zM14 3v10L6 8z',
  next: 'M11 3h2v10h-2zM2 3v10l8-5z',
  play: 'M4 2.5v11L13 8z',
  pause: 'M4 3h3v10H4zM9 3h3v10H9z',
};
const MediaIcon = ({ name }) => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d={MEDIA_PATH[name]} />
  </svg>
);
function MediaRow({ session }) {
  if (!session) return null;
  // (for that app's own player; older Zebar versions control whatever plays)
  const run = fn => e => {
    e.stopPropagation();
    try {
      Promise.resolve(media?.output?.[fn]?.({ sessionId: session.sessionId })).catch(err => log('media ' + fn + ' failed: ' + (err?.message || err)));
    } catch (err) {
      log('media ' + fn + ' failed: ' + (err?.message || err));
    }
  };
  const label = [session.title, session.artist].filter(Boolean).join(' — ');
  return (
    <div className="pmedia" title={label} onClick={e => e.stopPropagation()}>
      <button className="pmedia-btn" title="Previous" onClick={run('previous')}>
        <MediaIcon name="prev" />
      </button>
      <button className="pmedia-btn main" title={session.isPlaying ? 'Pause' : 'Play'} onClick={run('togglePlayPause')}>
        <MediaIcon name={session.isPlaying ? 'pause' : 'play'} />
      </button>
      <button className="pmedia-btn" title="Next" onClick={run('next')}>
        <MediaIcon name="next" />
      </button>
    </div>
  );
}

/* ───────────────────────── window previews ───────────────────────── */
// last picture of each window (by window handle), kept between hovers
const snapCache = {};
const CARD_W = 210;
const THUMB_H = 120;

function Preview({ preview, item, icon, onPick, onCloseWin, onEnter, onLeave }) {
  const [open, setOpen] = useState(false);
  const session = sessionFor(item, useMedia());
  const boxRef = useRef(null);
  // see-through bars: glass under it, rising from its bottom edge
  useGlassPiece(glass, 'preview', boxRef, { show: open, active: !!getSettings().seeThrough && glassReady, grow: 'up', ms: 280 });
  const wins = (item?.windows || []).slice(0, 4);
  useEffect(() => {
    const id = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(id);
  }, []);
  // Still pictures of the windows, like Windows' own previews: how each one
  // looks now, or for a minimized one, how it looked when you last saw it.
  const key = wins.map(w => w.hwnd + (w.min ? 'm' : '')).join(',');
  const [snaps, setSnaps] = useState(() => snapCache);
  useEffect(() => {
    let alive = true;
    helper('snaps', { hwnds: wins.map(w => w.hwnd) })
      .then(m => {
        if (!alive || !m || m.error) return;
        for (const [h, url] of Object.entries(m)) if (url) snapCache[h] = url;
        setSnaps({ ...snapCache });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [key]);

  if (!item || !wins.length) return null;
  const total = wins.length * CARD_W + (wins.length - 1) * 8 + 16;
  // (preview.x and .bottom are on-screen px; this box is in layout px)
  const left = clamp(preview.x / Z - total / 2, 8, window.innerWidth / Z - total - 8);
  return (
    <div
      ref={boxRef}
      className={'preview ' + (open ? 'open' : '')}
      style={{ left, bottom: preview.bottom / Z, '--origin': preview.x / Z - left + 'px' }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="pcards">
      {wins.map((w, n) => (
        <div
          key={w.hwnd}
          className="pcard"
          style={{ width: CARD_W, '--n': n }}
          onClick={() => onPick(w)}
        >
          <div className="pcard-head">
            {icon && <img src={icon} draggable="false" />}
            <span className="pcard-title">{w.title}</span>
            <button
              className="pcard-x"
              title="Close window"
              onClick={e => {
                e.stopPropagation();
                onCloseWin(w);
              }}
            >
              ×
            </button>
          </div>
          <div className={'pcard-thumb' + (snaps[w.hwnd] ? ' has-shot' : '')} style={snaps[w.hwnd] ? undefined : { height: THUMB_H }}>
            {snaps[w.hwnd] ? (
              <img className={'pcard-shot' + (w.min ? ' min' : '')} src={snaps[w.hwnd]} draggable="false" />
            ) : (
              <span className="pcard-min">
                {icon && <img src={icon} draggable="false" />}
                <span>{w.admin ? 'admin app · no picture' : w.min ? 'minimized' : ''}</span>
              </span>
            )}
          </div>
        </div>
      ))}
      </div>
      <MediaRow session={session} />
    </div>
  );
}

/* ───────────────────────── context menu ───────────────────────── */
function ContextMenu({ menu, close, actions }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  // see-through bars: glass under it, rising from its bottom edge
  useGlassPiece(glass, 'ctx', boxRef, { show: open, active: !!getSettings().seeThrough && glassReady, grow: 'up', ms: 320 });
  useEffect(() => {
    const id = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const { item } = menu;
  const rows = [];
  if (item.system === 'bin') {
    rows.push({ label: 'Open', run: () => actions.shell('bin') });
    rows.push({ label: 'Empty Bin…', run: () => actions.emptyBin(), disabled: !item.full });
  } else if (item.system === 'downloads') {
    rows.push({ label: 'Open Downloads', run: () => actions.shell('downloads') });
  } else {
    (item.windows || []).forEach(w =>
      rows.push({ label: w.title, run: () => actions.activate(w), win: true, min: w.min }),
    );
    if (item.windows?.length) rows.push({ sep: true });
    rows.push({ label: item.windows?.length ? 'New window' : 'Open', run: () => actions.launch(item) });
    rows.push(
      item.pinned
        ? { label: 'Remove from Dock', run: () => actions.unpin(item) }
        : { label: 'Keep in Dock', run: () => actions.pin(item) },
    );
    rows.push({ label: 'Open file location', run: () => actions.fileloc(item) });
    if (item.windows?.length) {
      rows.push({ sep: true });
      rows.push({ label: item.windows.length > 1 ? 'Quit all windows' : 'Quit', run: () => actions.quit(item) });
      rows.push({ label: 'End task', run: () => actions.endtask(item), danger: true });
    }
  }
  const w = 240;
  const left = clamp(menu.x / Z - w / 2, 8, window.innerWidth / Z - w - 8);
  return (
    <div
      ref={boxRef}
      className={'ctx ' + (open ? 'open' : '')}
      style={{ left, width: w, bottom: menu.bottom / Z, '--origin': menu.x / Z - left + 'px' }}
      onMouseDown={e => e.stopPropagation()}
    >
      <div className="ctx-title">{item.name}</div>
      {rows.map((r, n) =>
        r.sep ? (
          <div key={'s' + n} className="ctx-sep" />
        ) : (
          <button
            key={n}
            className={'ctx-row ' + (r.win ? 'win ' : '') + (r.danger ? 'danger ' : '') + (r.disabled ? 'disabled' : '')}
            style={{ '--n': n }}
            onClick={() => {
              if (r.disabled) return;
              r.run();
              close();
            }}
          >
            {r.win && <span className={'ctx-win-dot ' + (r.min ? 'min' : '')} />}
            <span className="ctx-label">{r.label}</span>
          </button>
        ),
      )}
    </div>
  );
}

/* Instant startup cache: keeps the last known pins and their icons in
   localStorage so the dock renders its full pinned bar on frame 1 while
   the helper starts up and refreshes live data in the background. */
const PINS_CACHE_KEY = 'pk-dock-pins';
const ICONS_CACHE_KEY = 'pk-dock-icons';
const iconFetchSize = () => Math.round(SETTINGS.iconSize * SETTINGS.magnify * (window.devicePixelRatio || 1) * Z);
function readCachedPins() {
  try {
    const v = JSON.parse(localStorage.getItem(PINS_CACHE_KEY) || 'null');
    return Array.isArray(v) ? v.filter(p => p && typeof p.path === 'string') : [];
  } catch {
    return [];
  }
}
function saveCachedPins(list) {
  try {
    localStorage.setItem(PINS_CACHE_KEY, JSON.stringify(list));
  } catch {}
}
function readCachedIcons() {
  try {
    const v = JSON.parse(localStorage.getItem(ICONS_CACHE_KEY) || 'null');
    if (v && v.map && typeof v.map === 'object') return { size: Number(v.size) || 0, map: v.map };
  } catch {}
  return { size: 0, map: {} };
}
function saveCachedIcons(size, pinPaths, iconsMap) {
  try {
    const map = {};
    let count = 0;
    for (const p of pinPaths) {
      const url = iconsMap[p];
      if (typeof url === 'string' && url.length < 65536 && count < 40) {
        map[p] = url;
        count++;
      }
    }
    localStorage.setItem(ICONS_CACHE_KEY, JSON.stringify({ size, map }));
  } catch {}
}

/* ───────────────────────── app ───────────────────────── */
function App() {
  const { ready, zone, game } = useHelper();
  // the "show desktop" corner (bottom right; drawn by the helper itself, see
  // DesktopCorner in RetroBar.cs): on or off, in the accent colour
  useEffect(() => {
    if (!ready) return;
    let last = '';
    const send = st => {
      const args = { on: st.desktopCorner !== false, color: (ACCENTS[st.accent] || ACCENTS.mono).color };
      const k = JSON.stringify(args);
      if (k === last) return;
      last = k;
      quiet(helper('corner', args));
    };
    send(getSettings());
    return onSettings(send);
  }, [ready]);
  // Pane Killer starting: the icons pop in one by one after the top bar's
  // boot animation (see .shell.booting in styles.css)
  const [booting, setBooting] = useState(() => getSettings().bootAnimation !== false);
  useEffect(() => {
    if (!booting) return;
    const t = setTimeout(() => setBooting(false), 2600);
    return () => clearTimeout(t);
  }, []);
  // (each icon's place in the line, also for apps that arrive a moment later)
  useLayoutEffect(() => {
    if (booting) document.querySelectorAll('.dock-item').forEach((el, k) => el.style.setProperty('--k', k));
  });
  const gameRef = useRef(game);
  gameRef.current = game;
  const initCache = useMemo(() => readCachedIcons(), []);
  const [pins, setPinsState] = useState(readCachedPins);
  const setPins = useCallback(list => {
    setPinsState(list);
    saveCachedPins(list);
  }, []);
  const [wins, setWins] = useState({ active: null, apps: [] });
  const [binCount, setBinCount] = useState(0);
  const [icons, setIcons] = useState(() => initCache.map);
  const requested = useRef(
    new Set(initCache.size === iconFetchSize() ? Object.keys(initCache.map) : []),
  );
  const [shown, setShown] = useState(true);
  const shownRef = useRef(true);
  const [menu, setMenu] = useState(null);
  const menuRef = useRef(null);
  menuRef.current = menu;
  const [hoverId, setHoverId] = useState(null);
  const [overDock, setOverDock] = useState(false);
  const overDockRef = useRef(false);
  overDockRef.current = overDock;
  const [launching, setLaunching] = useState({});
  const launchingRef = useRef({});
  launchingRef.current = launching;
  const isLaunching = () => Object.keys(launchingRef.current).length > 0;
  const [preview, setPreview] = useState(null); // { id, x, bottom }
  const previewRef = useRef(null);
  previewRef.current = preview;
  const overPreview = useRef(false);
  const previewTimer = useRef(null);
  const revealing = useRef(false);
  const hovering = useRef(false);
  const searchOpen = useRef(false); // the search panel holds the dock up
  const mouseX = useRef(null);
  const kickMagnify = useRef(() => {});
  // opening a menu flattens the icons; closing it lets them grow again
  useEffect(() => kickMagnify.current(), [menu]);
  const dockRef = useRef(null);
  // Resting icon size. Shrinks (like the macOS dock) when there are more
  // apps than fit across the screen, so nothing ends up off the edge.
  const [base, setBase] = useState(SETTINGS.iconSize);
  const baseRef = useRef(base);
  baseRef.current = base;
  const zoneRef = useRef(null);
  const hideTimer = useRef(null);
  const showTimer = useRef(null);
  const introEnds = useRef(Date.now() + SETTINGS.introDuration);

  useEffect(() => {
    document.getElementById('boot')?.remove();
    log('started');
    Promise.resolve(
      typeof widget?.setZOrder === 'function'
        ? widget.setZOrder('top_most')
        : widget?.window?.setZOrder?.('top_most') ?? tauriWin()?.setAlwaysOnTop(true),
    ).catch(() => {});
  }, []);


  /* ---- data ---- */
  const refreshWins = useCallback(
    () =>
      quiet(
        helper('wins').then(d => {
          if (d && Array.isArray(d.apps)) setWins(d);
        }),
      ),
    [],
  );
  useEffect(() => {
    if (!ready) return;
    // Fetch pins right away; taskbar auto-hide runs off-thread in C#.
    quiet(helper('pins').then(p => Array.isArray(p) && setPins(p)));
    quiet(helper('taskbar', { hide: SETTINGS.hideWindowsTaskbar }));
  }, [ready]);
  // Windows tells the helper when windows change, so we only ask then (plus
  // a slow backup check in case something slipped past).
  useEffect(() => {
    if (!ready) return;
    refreshWins();
    let pending = null;
    const on = () => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        refreshWins();
      }, 60);
    };
    helperEvents.addEventListener('wins', on);
    // (Windows tells us about every change; this is only a safety net)
    const t = setInterval(refreshWins, shown ? 4000 : 60000);
    return () => {
      helperEvents.removeEventListener('wins', on);
      clearInterval(t);
      clearTimeout(pending);
    };
  }, [ready, shown]);
  // Recycle Bin count: slightly deferred at startup so it never competes
  // with pins/wins, then every 30s while the dock is up.
  useEffect(() => {
    if (!ready) return;
    const get = () => quiet(helper('bin').then(b => b && setBinCount(b.items)));
    const first = setTimeout(get, 600);
    if (!shown) return () => clearTimeout(first);
    const t = setInterval(get, 30000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [ready, shown]);

  const items = useMemo(() => {
    // Which open app belongs to which pin. Like the Windows taskbar, by app
    // ID first (File Explorer, Discord, Store apps…), then the exe, then the
    // app's own folder (apps whose shortcut starts an updater, e.g.
    // Discord's Update.exe), then the name.
    const apps = wins.apps;
    const used = new Set();
    const lower = x => (x || '').toLowerCase();
    const dirOf = x => lower(x).replace(/[\\/][^\\/]*$/, '');
    const generic = d =>
      !d || /^[a-z]:$/.test(d) || /\\windows(\\system32|\\syswow64)?$/.test(d) || /\\program files( \(x86\))?$/.test(d) || /\\(programdata|appdata\\local|appdata\\roaming)$/.test(d);
    // the program a pin starts (a Start-menu shortcut's real target)
    const exeOf = p => p.exe || p.target || p.path;
    // web apps' shortcuts all start the browser's launcher: only their app
    // ID tells them apart, never the program or its folder
    const webApp = p => /--app-id=|--app=/i.test(p.args || '');
    const base = x => lower(x).replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
    // Subfolders under a launcher where installed games or other separate
    // apps live (e.g. Steam\steamapps\common\..., GOG Galaxy\Games\...).
    // Those must never be grouped onto the launcher's pin.
    const librarySub = /(^|\\)(steamapps|games|common|apps|library|installed|instances|modpacks|roms|downloads)(\\|$)/i;
    // Subfolders that genuinely belong to the pinned app itself (Squirrel's
    // app-1.x, runtime/bin folders like Steam's bin\cef\...\steamwebhelper.exe,
    // or a versioned folder). Arbitrary game folders inside a launcher fail this.
    const appSub = /^(app-[^\\]+|v?\d+(?:\.\d+)+|bin|bin64|bin32|win64|win32|x64|x86|amd64|current|latest|application|client|portal|launcher|runtime|resources|cef|binaries|system|program)(\\|$)/i;
    const inOwnAppDir = (p, a) => {
      if (webApp(p)) return false;
      const t = exeOf(p);
      const d = dirOf(t);
      if (!/\.exe$/i.test(t || '') || generic(d) || !a.key.startsWith(d + '\\')) return false;
      const rel = a.key.slice(d.length + 1);
      if (librarySub.test(rel)) return false;
      return !rel.includes('\\') || appSub.test(rel);
    };
    const nameRelated = (p, a) => {
      const ab = base(a.path);
      const pb = base(exeOf(p));
      const pn = lower(p.name).replace(/[^a-z0-9]+/g, '');
      const an = lower(a.name).replace(/[^a-z0-9]+/g, '');
      const abc = ab.replace(/[^a-z0-9]+/g, '');
      const pbc = pb.replace(/[^a-z0-9]+/g, '');
      if (pbc.length >= 3 && pbc !== 'update' && pbc !== 'launcher' && (abc.includes(pbc) || pbc.includes(abc))) return true;
      if (pn.length >= 3 && (abc.includes(pn) || (an && (an.includes(pn) || pn.includes(an))))) return true;
      return false;
    };
    const tests = [
      (p, a) => p.aumid && (a.ids || []).some(id => lower(id) === lower(p.aumid)),
      (p, a) => !webApp(p) && exeOf(p) && a.key === lower(exeOf(p)),
      (p, a) => inOwnAppDir(p, a) && nameRelated(p, a),
      (p, a) => inOwnAppDir(p, a),
      (p, a) => lower(p.name) && (lower(p.name) === lower(a.name) || lower(p.name) === base(a.path)),
    ];
    const match = new Map(); // pin path -> app
    for (const t of tests)
      for (const p of pins) {
        if (match.has(p.path)) continue;
        const app = apps.find(a => !used.has(a.key) && t(p, a));
        if (app) {
          match.set(p.path, app);
          used.add(app.key);
        }
      }
    const pinned = pins.map(p => {
      const app = match.get(p.path) || null;
      const key = (p.target || p.path || '').toLowerCase();
      return {
        id: 'pin:' + p.path,
        pin: p,
        pinned: true,
        name: p.name,
        launchPath: p.path,
        iconPath: p.path,
        key,
        appPath: app?.path || exeOf(p),
        windows: app?.windows || [],
      };
    });
    // Store apps' own programs often carry no proper icon (Media Player
    // shows a blank window): ask Windows for the app's icon instead
    const iconFor = a => {
      const pkg = (a.ids || []).find(id => id.includes('!'));
      return pkg ? 'shell:AppsFolder\\' + pkg : a.path;
    };
    const running = apps
      .filter(a => !used.has(a.key))
      .map(a => ({
        id: 'app:' + a.key,
        pinned: false,
        name: a.name,
        launchPath: a.path,
        iconPath: iconFor(a),
        key: a.key,
        appPath: a.path,
        windows: a.windows,
      }));
    return { pinned, running };
  }, [pins, wins]);

  // Fetch icons we don't have yet (cached pinned icons are already shown on
  // frame 1, so startup only fetches newly running or uncached apps).
  useEffect(() => {
    if (!ready) return;
    const size = iconFetchSize();
    for (const it of [...items.pinned, ...items.running]) {
      const p = it.iconPath;
      if (!p || requested.current.has(p)) continue;
      requested.current.add(p);
      quiet(helper('icon', { path: p, size }).then(r => setIcons(m => ({ ...m, [p]: r?.icon || null }))));
    }
  }, [ready, items]);
  // Persist pinned app icons so the next startup paints them immediately.
  useEffect(() => {
    if (!items.pinned.length) return;
    const t = setTimeout(() => {
      saveCachedIcons(iconFetchSize(), items.pinned.map(it => it.iconPath), icons);
    }, 500);
    return () => clearTimeout(t);
  }, [icons, items.pinned]);
  // Silently refresh cached pinned icons a few seconds after startup so an
  // updated app icon never stays stale.
  useEffect(() => {
    if (!ready || !Object.keys(initCache.map).length) return;
    const t = setTimeout(() => {
      const size = iconFetchSize();
      for (const p of Object.keys(initCache.map)) {
        quiet(helper('icon', { path: p, size }).then(r => r?.icon && setIcons(m => (m[p] === r.icon ? m : { ...m, [p]: r.icon }))));
      }
    }, 4500);
    return () => clearTimeout(t);
  }, [ready]);

  // Stop the launch bounce once a window shows up (or after a while).
  useEffect(() => {
    const ids = Object.keys(launching);
    if (!ids.length) return;
    const all = [...items.pinned, ...items.running];
    const done = ids.filter(id => {
      const it = all.find(x => x.id === id);
      return !it || it.windows.length > 0 || Date.now() - launching[id] > 6000;
    });
    if (done.length)
      setLaunching(l => {
        const n = { ...l };
        done.forEach(id => delete n[id]);
        return n;
      });
    const t = setTimeout(() => setLaunching(l => ({ ...l })), 1000);
    return () => clearTimeout(t);
  }, [launching, items]);
  useEffect(() => {
    if (!Object.keys(launching).length && shownRef.current && !hovering.current)
      scheduleHide(SETTINGS.hideDelay);
  }, [launching]);

  /* ---- actions ---- */
  // something the dock tried didn't work: say so on a card
  const noHelper = what =>
    reportProblem({ title: 'Couldn’t ' + what, detail: 'The dock’s background helper isn’t answering. Restarting Pane Killer (power menu) usually fixes it.', key: 'dock-helper' });
  const gonePin = (it, why) => {
    const target = String(why || '').startsWith('target:') ? why.slice(7) : '';
    reportProblem(
      {
        title: it.name + ' can’t be found',
        detail: target
          ? 'Its shortcut points to ' + target + ', which isn’t there any more. It may have been uninstalled or moved.'
          : (it.pinned ? 'The pinned shortcut ' : '') + (it.launchPath || '') + ' isn’t there any more.',
        key: 'gone:' + it.id,
        actions: it.pinned ? [{ id: 'unpin', label: 'Remove from Dock' }] : [],
      },
      a => a === 'unpin' && actions.unpin(it),
    );
  };
  const actions = {
    activate: w => {
      helper('activate', { hwnd: w.hwnd })
        .then(r => {
          if (r?.admin)
            reportProblem({
              title: 'Windows won’t let the dock bring that window forward',
              detail: (w.title || 'It') + ' runs as administrator. Turn on “Run as administrator” in Pane Killer’s settings and the dock can control it.',
              key: 'admin-win',
              actions: [{ id: 'settings', label: 'Open settings' }],
            }, () => openSettingsWindow(zebar, 'system', log));
        })
        .catch(() => noHelper('switch to that window'));
      setTimeout(refreshWins, 150);
    },
    launch: it => {
      if (it.pin?.missing) return gonePin(it);
      setLaunching(l => ({ ...l, [it.id]: Date.now() }));
      helper('launch', { path: it.launchPath })
        .then(r => {
          if (r && !r.error) return;
          setLaunching(l => {
            const n = { ...l };
            delete n[it.id];
            return n;
          });
          if (r?.error === 'missing' || String(r?.error || '').startsWith('target:')) gonePin(it, r.error);
          else reportProblem({ title: 'Couldn’t open ' + it.name, detail: r?.error || 'Windows didn’t say why.', key: 'launch:' + it.id });
        })
        .catch(() => noHelper('open ' + it.name));
    },
    pin: it => quiet(helper('pin', { path: it.appPath, name: it.name }).then(p => Array.isArray(p) && setPins(p))),
    unpin: it => quiet(helper('unpin', { path: it.launchPath }).then(p => Array.isArray(p) && setPins(p))),
    quit: it => {
      it.windows.forEach(w => quiet(helper('closewin', { hwnd: w.hwnd })));
      setTimeout(refreshWins, 600);
      scheduleHide(SETTINGS.hideDelay);
    },
    shell: which => helper('shell', { which }).catch(() => noHelper('open ' + (which === 'bin' ? 'the Recycle Bin' : 'Downloads'))),
    fileloc: it => {
      const path = it.windows?.length ? it.appPath : it.launchPath;
      helper('fileloc', { path })
        .then(r => {
          if (r && r.ok === false)
            reportProblem({
              title: 'Couldn’t open the file location',
              detail: path + ' isn’t there any more' + (it.pinned ? ' (the pin may be out of date).' : '.'),
              key: 'fileloc:' + it.id,
              actions: it.pinned ? [{ id: 'unpin', label: 'Remove from Dock' }] : [],
            }, a => a === 'unpin' && actions.unpin(it));
        })
        .catch(() => noHelper('open the file location'));
    },
    endtask: it => {
      scheduleHide(SETTINGS.hideDelay);
      helper('endtask', { path: it.appPath })
        .then(r => {
          if (r && r.killed === 0)
            reportProblem({
              title: 'Couldn’t end ' + it.name,
              detail: (it.windows || []).some(w => w.admin)
                ? 'It runs as administrator, so Windows won’t let the dock close it. Turn on “Run as administrator” in Pane Killer’s settings, or use Task Manager.'
                : 'Windows refused to close it (it may already be closing).',
              key: 'endtask:' + it.id,
            });
        })
        .catch(() => noHelper('end ' + it.name));
      setTimeout(refreshWins, 700);
    },
    emptyBin: () => {
      quiet(helper('emptybin'));
      setTimeout(() => quiet(helper('bin').then(b => b && setBinCount(b.items))), 1500);
    },
  };

  // Drag apps to reorder; dropping a running app among the pinned ones
  // pins it there. Saved to pins.json.
  const dragging = useRef(false);
  const reorderDock = (from, to) => {
    const all = [...items.pinned, ...items.running];
    const moving = all[from];
    const arr = moveItem(all, from, to);
    const pinnedCount = items.pinned.length;
    const pinNow = moving.pinned || to < pinnedCount + 1;
    if (!moving.pinned && !pinNow) return; // running apps keep window order
    const pinsList = arr
      .filter(it => it.pinned || (it === moving && pinNow))
      .map(it => (it.pin ? it.pin : { name: it.name, path: it.appPath, target: it.appPath }));
    setPins(pinsList);
    quiet(helper('setpins', { pins: pinsList }).then(p => Array.isArray(p) && setPins(p)));
  };
  const dragProps = n => ({
    onPointerDown: e =>
      startDragReorder(e, {
        container: dockRef.current,
        selector: '.dock-item.app',
        index: n,
        onReorder: reorderDock,
        onStart: () => {
          dragging.current = true;
          setPreview(null);
          setHoverId(null);
        },
        onEnd: () => {
          dragging.current = false;
        },
      }),
  });

  const clickApp = it => {
    if (!clickAllowed()) return;
    const ws = it.windows || [];
    if (!ws.length) return actions.launch(it);
    // Like the taskbar: clicking the app you're in minimizes it.
    if (wins.active === it.key && !ws[0].min) {
      quiet(helper('minimize', { hwnd: ws[0].hwnd }));
      setTimeout(refreshWins, 150);
    } else actions.activate(ws[0]);
  };

  // The search button: opens the search (it rises out of the dock, which
  // stays up meanwhile). Right-click: confetti.
  const searchAskedAt = useRef(0);
  const openSearch = () => {
    if (!clickAllowed()) return;
    // hold the dock up until the search says it's open (clicking here takes
    // the keyboard away from the dock, which would otherwise tuck it away)
    searchAskedAt.current = Date.now();
    searchOpen.current = true;
    setTimeout(() => {
      if (searchAskedAt.current && Date.now() - searchAskedAt.current >= 1400) {
        searchAskedAt.current = 0;
        searchOpen.current = false;
        scheduleHide(SETTINGS.hideDelay);
      }
    }, 1500);
    if (!channel) return reportProblem({ title: 'Couldn’t open the search', detail: 'The widgets can’t talk to each other here.', key: 'dock-search' });
    channel.postMessage({ type: 'search-toggle' });
  };
  const confetti = e => {
    const tile = e.currentTarget.querySelector('.tile');
    if (tile) {
      tile.classList.remove('pop');
      void tile.offsetWidth;
      tile.classList.add('pop');
    }
    throwConfetti();
  };

  const openMenu = (item, e) => {
    setPreview(null);
    const el = e.currentTarget.closest('.dock-item');
    const r = el.getBoundingClientRect();
    const dock = dockRef.current.getBoundingClientRect();
    setMenu(m =>
      m?.item.id === item.id ? null : { item, x: r.left + r.width / 2, bottom: window.innerHeight - dock.top + 10 * Z },
    );
  };
  const closeMenu = () => {
    setMenu(null);
    // (the menu's clicks swallow the dock's "cursor left" events: let the
    // usual check put the dock away once the cursor isn't on it)
    scheduleHide(SETTINGS.hideDelay);
  };

  /* ---- hover zoom ----
     Only the icon under the cursor grows and lifts over its neighbours
     (pure CSS, see .dock-item:hover); nothing runs frame by frame. */
  useEffect(() => {
    kickMagnify.current = () => {};
  }, []);

  /* ---- show / hide ---- */
  const setShownBoth = v => {
    shownRef.current = v;
    setShown(v);
  };
  // is the cursor on the dock right now? (asks Windows, not the page)
  const overDockNow = async () => {
    try {
      const el = document.querySelector('.dock');
      const t = tauriWin();
      if (!el || !t || !helperPort) return false;
      const [c, pos] = await Promise.all([helper('cursor'), t.outerPosition()]);
      if (!c || !Number.isFinite(c.x)) return false;
      const dpr = window.devicePixelRatio || 1;
      const x = (c.x - pos.x) / dpr;
      const y = (c.y - pos.y) / dpr;
      const r = el.getBoundingClientRect();
      return x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6;
    } catch {
      return false;
    }
  };
  // is the cursor really on the dock (with room for the magnified icons
  // above it) or on an open preview? (asks Windows, not the page)
  const cursorOnUs = async () => {
    try {
      const t = tauriWin();
      if (!t || !helperPort) return null;
      const [c, pos] = await Promise.all([helper('cursor'), t.outerPosition()]);
      if (!c || !Number.isFinite(c.x)) return null;
      const dpr = window.devicePixelRatio || 1;
      const x = (c.x - pos.x) / dpr;
      const y = (c.y - pos.y) / dpr;
      const inside = (el, m, up = 0) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return x >= r.left - m && x <= r.right + m && y >= r.top - m - up && y <= r.bottom + m;
      };
      const grow = (baseRef.current * (SETTINGS.magnify - 1) + 6) * Z;
      return inside(document.querySelector('.dock'), 8 * Z, grow) || inside(document.querySelector('.preview'), 10 * Z);
    } catch {
      return null;
    }
  };
  const scheduleHide = delay => {
    if (!SETTINGS.autoHide) return;
    clearTimeout(hideTimer.current);
    delay = Math.max(delay, introEnds.current - Date.now());
    hideTimer.current = setTimeout(async () => {
      if (menuRef.current || isLaunching() || searchOpen.current) return scheduleHide(delay);
      // Stay up while you're on it or on a preview. Those are known from
      // the page's own "entered"/"left" events, which go missing when what
      // was under the cursor vanishes (you closed a window from its
      // preview, ended a task): so check where the cursor really is.
      const on = await cursorOnUs();
      if (menuRef.current) return scheduleHide(delay);
      if (hovering.current || overPreview.current) {
        if (on !== false) return scheduleHide(Math.min(delay, 700));
        hovering.current = false;
        overPreview.current = false;
        mouseX.current = null;
        kickMagnify.current();
      } else if (on === true) {
        // still on it, it just didn't hear (a menu or overlay was in the way)
        hovering.current = true;
        return scheduleHide(Math.min(delay, 700));
      }
      hideNow();
    }, delay);
  };
  const hideNow = () => {
    clearTimeout(hideTimer.current);
    setPreview(null);
    setMenu(null);
    setHoverId(null);
    setOverDock(false);
    setShownBoth(false);
  };
  // Un-clip the window first, then slide up, so the whole animation shows.
  const reveal = async () => {
    clearTimeout(hideTimer.current);
    if (shownRef.current || revealing.current) return;
    revealing.current = true;
    shownRef.current = true;
    await applyRegion();
    setShown(true);
    revealing.current = false;
  };

  useEffect(() => {
    if (ready) scheduleHide(SETTINGS.introDuration);
  }, [ready]);

  // a game came to the front while the dock was out: put it away (unless
  // you're on it, or it's set to stay up)
  useEffect(() => {
    log('game in front: ' + game);
    if (game) {
      clearTimeout(showTimer.current);
      if (shownRef.current) scheduleHide(SETTINGS.hideDelay);
    }
  }, [game]);

  // the dock's scale: zoom on the page, the window taller to match (see
  // shared/zoom.js)
  const fitter = useMemo(() => windowFitter({ tauriWin, edge: 'bottom', axis: 'h', log }), []);
  const applyZoom = st => {
    const z = scaleOf(st, 'dockScale');
    const changed = z !== Z;
    Z = z;
    document.documentElement.style.setProperty('--dock-zoom', String(z));
    fitter.apply(z).then(() => {
      winPos.current = null;
      lastSpan.current = '';
      setVw(window.innerWidth / Z);
      applyRegion();
    });
    if (changed) requested.current.clear(); // sharper icons for the new size
  };
  useEffect(() => {
    applyZoom(getSettings());
    const again = () => fitter.screenChanged().then(() => applyZoom(getSettings()));
    helperEvents.addEventListener('monitor', again);
    return () => helperEvents.removeEventListener('monitor', again);
  }, []);

  // settings changed (in the settings window): redraw and follow them
  const [settingsVer, setSettingsVer] = useState(0);
  useEffect(
    () =>
      onSettings((n, b) => {
        setSettingsVer(v => v + 1);
        if (n.hideTaskbar !== b.hideTaskbar && helperPort) quiet(helper('taskbar', { hide: n.hideTaskbar !== false }));
        if (n.dockAutoHide !== b.dockAutoHide) {
          if (n.dockAutoHide === false) reveal();
          else if (!hovering.current) scheduleHide(SETTINGS.hideDelay);
        }
        if (n.dockScale !== b.dockScale) applyZoom(n);
        if (n.dockSize !== b.dockSize || n.dockMagnify !== b.dockMagnify || n.dockMagnifyAmount !== b.dockMagnifyAmount) {
          requested.current.clear(); // sharper icons for the new size
          setTimeout(() => applyRegion(), 60);
        }
      }),
    [],
  );

  useEffect(() => {
    clearTimeout(showTimer.current);
    // (in a game the bottom edge brings nothing out: the helper doesn't
    // even report it then, this is just to be sure)
    if (zone === 'bottom' && !shownRef.current && !gameRef.current) {
      showTimer.current = setTimeout(() => {
        if (!gameRef.current) reveal();
      }, SETTINGS.revealDelay);
    } else if (zone === 'out' && shownRef.current) {
      hovering.current = false;
      mouseX.current = null;
      // a missed "left the preview" must not keep the dock up forever
      if (overPreview.current && !document.querySelector('.preview:hover')) overPreview.current = false;
      kickMagnify.current();
      scheduleHide(SETTINGS.hideDelay);
    }
  }, [zone]);

  // The search panel rises out of the dock, so keep the dock up while it's
  // open; the search can also pin apps, so reload pins when told.
  useEffect(() => {
    let ch;
    try {
      ch = new BroadcastChannel('retro-bar');
    } catch {
      return;
    }
    ch.onmessage = e => {
      const m = e.data || {};
      if (m.type === 'search') {
        searchAskedAt.current = 0;
        searchOpen.current = !!m.open;
        if (m.open) reveal();
        else {
          // The search just closed: go right away unless the cursor is
          // really on the dock (where it last was over the search panel,
          // the dock can still think it's being hovered).
          clearTimeout(hideTimer.current);
          overDockNow().then(over => {
            if (searchOpen.current) return;
            if (!over) {
              hovering.current = false;
              if (!document.querySelector('.preview:hover')) overPreview.current = false;
              setOverDock(false);
              scheduleHide(120);
            } else {
              hovering.current = true; // stays up until the cursor leaves it
              scheduleHide(SETTINGS.hideDelay);
            }
          });
        }
      } else if (m.type === 'pins-changed' && helperPort) {
        quiet(helper('pins').then(p => Array.isArray(p) && setPins(p)));
      }
    };
    return () => ch.close();
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    // Only the dock itself (with its magnified icons), a preview or a menu
    // keep it up. The empty space above the dock that's kept clickable for
    // the icon names doesn't: moving there counts as having left.
    const move = e => {
      const on = e.target.closest?.('.dock, .preview, .ctx');
      if (!on) {
        if (hovering.current) leave();
        return;
      }
      hovering.current = true;
      mouseX.current = e.target.closest?.('.dock') ? e.clientX : null;
      clearTimeout(hideTimer.current);
    };
    const leave = () => {
      hovering.current = false;
      mouseX.current = null;
      kickMagnify.current();
      setHoverId(null);
      scheduleHide(SETTINGS.hideDelay);
    };
    root.addEventListener('mousemove', move);
    root.addEventListener('mouseleave', leave);
    const key = e => e.key === 'Escape' && closeMenu();
    // Clicking into another window: tuck the dock away (unless an app is
    // still opening).
    const blur = () => {
      closeMenu();
      if (isLaunching() || searchOpen.current) return;
      hovering.current = false;
      mouseX.current = null;
      kickMagnify.current();
      overPreview.current = false;
      hideNow();
    };
    window.addEventListener('keydown', key);
    window.addEventListener('blur', blur);
    return () => {
      root.removeEventListener('mousemove', move);
      root.removeEventListener('mouseleave', leave);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', blur);
    };
  }, []);

  /* ---- window clipping: only the dock area catches clicks ---- */
  const winPos = useRef(null);
  const lastSpan = useRef('');
  // Tell the helper where the dock is on screen, so only the bottom edge
  // right under it brings it up, and moving away from it (not just far up
  // the screen) puts it away. Works out the resting spot even while hidden.
  const sendSpan = () => {
    const z = zoneRef.current;
    const el = dockRef.current;
    const t = tauriWin();
    if (!z || !el || !t || !helperPort) return;
    if (!winPos.current) {
      t.outerPosition().then(pos => {
        winPos.current = pos;
        sendSpan();
      }).catch(() => {});
      return;
    }
    // (layout px × Z × the screen's scaling = physical px)
    const dpr = (window.devicePixelRatio || 1) * Z;
    const dl = z.offsetLeft + el.offsetLeft;
    const dt = z.offsetTop + el.offsetTop;
    const wx = winPos.current.x, wy = winPos.current.y;
    const b = baseRef.current;
    const grow = b * (SETTINGS.magnify - 1);
    const span = {
      bl: Math.round(wx + dl * dpr),
      br: Math.round(wx + (dl + el.offsetWidth) * dpr),
      nl: Math.round(wx + (dl - b * 0.6) * dpr),
      nr: Math.round(wx + (dl + el.offsetWidth + b * 0.6) * dpr),
      nt: Math.round(wy + (dt - grow - 6) * dpr),
    };
    const key = JSON.stringify(span);
    if (key === lastSpan.current) return;
    lastSpan.current = key;
    quiet(helper('dockspan', span));
  };
  const applyRegion = useCallback(() => {
    if (!helperPort) return Promise.resolve();
    sendSpan();
    if (!shownRef.current) return quiet(helper('region', { x: 0, y: 0, w: 0, h: 0, r: 0 }));
    if (menuRef.current || previewRef.current)
      return quiet(helper('region', { x: 0, y: 0, w: -1, h: -1, r: 0 }));
    const z = zoneRef.current;
    const el = dockRef.current;
    if (!z || !el) return Promise.resolve();
    // (layout px × Z × the screen's scaling = physical px)
    const dpr = (window.devicePixelRatio || 1) * Z;
    // Where the dock sits when it's up (offsets ignore the slide animation).
    const dl = z.offsetLeft + el.offsetLeft;
    const dt = z.offsetTop + el.offsetTop;
    let left = dl - 2;
    let right = dl + el.offsetWidth + 2;
    let top = dt - 2;
    if (overDockRef.current || isLaunching()) {
      // Room for the magnified icons and the name label (and a bouncing
      // icon), only while the cursor is on the dock or an app is opening.
      const b = baseRef.current;
      const grow = b * (SETTINGS.magnify - 1);
      left -= b * 1.2;
      right += b * 1.2;
      top -= grow + 40;
    }
    left = Math.max(0, left);
    right = Math.min(window.innerWidth / Z, right);
    top = Math.max(0, top);
    const x = Math.floor(left * dpr);
    const y = Math.floor(top * dpr);
    return quiet(
      helper('region', {
        x,
        y,
        w: Math.ceil((right - left) * dpr),
        h: Math.ceil((window.innerHeight / Z) * dpr) - y,
        r: Math.round((overDockRef.current ? 10 : 16) * dpr),
      }),
    );
  }, []);
  // the screen changed (resolution, scaling, plugged in or out) or Zebar
  // resized the window: measure again
  useEffect(() => {
    let t = null;
    const again = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        winPos.current = null;
        lastSpan.current = '';
        applyRegion();
      }, 200);
    };
    helperEvents.addEventListener('monitor', again);
    window.addEventListener('resize', again);
    return () => {
      clearTimeout(t);
      helperEvents.removeEventListener('monitor', again);
      window.removeEventListener('resize', again);
    };
  }, []);
  /* ---- see-through bars: glass under the dock ----
     (a blurred window the helper keeps under this one, shaped like the
     dock's background and sliding with it; see shared/glass.js) */
  const seeThrough = !!getSettings().seeThrough;
  const glassOn = seeThrough && ready && !!helperPort;
  const lastBody = useRef(null);
  const bodyShown = useRef(false);
  glassReady = !!ready && !!helperPort;
  useEffect(() => {
    glass.reset(); // a (re)started helper knows nothing yet
    lastBody.current = null;
    bodyShown.current = false;
  }, [ready]);
  useEffect(() => {
    if (!ready || !helperPort) return;
    if (!seeThrough) {
      lastBody.current = null;
      bodyShown.current = false;
      return glass.off();
    }
    const z = zoneRef.current;
    const el = dockRef.current;
    if (!z || !el) return;
    // where the dock's background ends up (its height animates when the
    // cursor comes onto it, from the bottom edge, which stays put)
    const hgt = base + (overDock ? 24 : 16);
    const bottom = z.offsetTop + el.offsetTop + el.offsetHeight;
    // (glass is placed in on-screen px)
    const at = { x: (z.offsetLeft + el.offsetLeft) * Z, y: (bottom - hgt) * Z, w: el.offsetWidth * Z, h: hgt * Z };
    const away = { ...at, y: at.y + (z.offsetHeight + 20) * Z }; // see .shell.hidden .dock-zone
    const prev = lastBody.current;
    const coming = shown && !bodyShown.current;
    bodyShown.current = shown;
    lastBody.current = at;
    if (!shown) return glass.set('dock', false, away, { r: 8, ms: 260, ease: EASE.in });
    // coming in: up from below (see .shell .dock-zone); only taller/shorter
    // (the cursor came or went): the same springy step; anything else (apps
    // opened or closed) moves at once
    if (coming) return glass.set('dock', true, at, { r: 8, from: away, ms: 520, ease: [0.2, 1.25, 0.4, 1] });
    if (prev && prev.x === at.x && prev.y === at.y && prev.w === at.w && prev.h === at.h) return; // (nothing changed)
    const heightOnly = !!prev && prev.x === at.x && prev.w === at.w;
    glass.set('dock', true, at, { r: 8, from: away, ms: heightOnly ? 320 : 0, ease: EASE.spring });
  });

  const count = items.pinned.length + items.running.length;
  // Fit the dock across the screen: measure what isn't icons (padding,
  // gaps, separators) and give the icons what's left, never more than the
  // chosen size and never below 24px. Leaves room at both ends for the
  // magnified icons.
  const [vw, setVw] = useState(window.innerWidth / Z); // (layout px)
  useEffect(() => {
    const on = () => setVw(window.innerWidth / Z);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const n = el.querySelectorAll('.dock-item').length;
    if (!n) return;
    // the gap between items is 13% of the icon size (see .dock)
    const gaps = (el.children.length - 1) * 0.13;
    const want = SETTINGS.iconSize;
    const rest = el.offsetWidth - (n + gaps) * base;
    const room = vw - 2 * (want * (SETTINGS.magnify - 1) + 16);
    const fit = Math.max(18, Math.min(want, Math.floor((room - rest) / (n + gaps))));
    if (fit !== base) setBase(fit);
  }, [count, vw, base, settingsVer]);
  useEffect(() => {
    if (!ready) return;
    if (shown) {
      applyRegion();
      const t = setTimeout(applyRegion, 400); // after the dock settles
      return () => clearTimeout(t);
    }
    const t = setTimeout(applyRegion, 380); // after it has slid away
    return () => clearTimeout(t);
  }, [ready, shown, menu, count, overDock, !!preview, Object.keys(launching).length > 0, settingsVer]);

  /* ---- previews ---- */
  const allItems = [...items.pinned, ...items.running];
  useEffect(() => {
    clearTimeout(previewTimer.current);
    const it = allItems.find(x => x.id === hoverId);
    if (it && it.windows?.length && !menu && !dragging.current) {
      const el = dockRef.current?.querySelector(`[data-id="${CSS.escape(it.id)}"]`);
      const show = () => {
        if (!el) return;
        const r = el.getBoundingClientRect();
        const z = zoneRef.current;
        const d = dockRef.current;
        const dockTop = z.offsetTop + d.offsetTop;
        setPreview({ id: it.id, x: r.left + r.width / 2, bottom: window.innerHeight - (dockTop - 18) * Z });
      };
      // Already showing one: switch right away; otherwise wait a moment.
      previewTimer.current = setTimeout(show, previewRef.current ? 60 : SETTINGS.previewDelay);
    } else if (previewRef.current) {
      previewTimer.current = setTimeout(() => {
        if (!overPreview.current) setPreview(null);
      }, 280);
    }
    return () => clearTimeout(previewTimer.current);
  }, [hoverId, menu]);
  useEffect(() => {
    if (!preview && ready) quiet(helper('thumbs', { items: [] })); // (clears live previews from older versions)
  }, [!!preview]);
  const previewItem = preview ? allItems.find(x => x.id === preview.id) : null;

  /* ---- render ---- */
  const bounce = id => !!launching[id];
  const label = it => (hoverId === it.id && !menu && preview?.id !== it.id ? it.name : null);
  const itemProps = it => ({
    item: it,
    icon: icons[it.iconPath],
    active: wins.active && it.key === wins.active,
    bouncing: bounce(it.id),
    label: label(it),
    onClick: () => clickApp(it),
    onContext: e => openMenu(it, e),
    onMiddle: () => actions.launch(it),
  });
  const startItem = { id: 'sys:search', system: 'search', name: 'Search', windows: [] };
  const dlItem = { id: 'sys:downloads', system: 'downloads', name: 'Downloads', windows: [] };
  const binItem = { id: 'sys:bin', system: 'bin', name: 'Recycle Bin', windows: [], full: binCount > 0 };

  return (
    <div className={'shell ' + (shown ? 'shown' : 'hidden') + (booting ? ' booting' : '')}>
      <div className="dock-zone" ref={zoneRef}>
        <div
          className={'dock ' + (overDock ? 'hovering' : '') + (menu ? ' menu-open' : '') + (SETTINGS.magnifyOn ? '' : ' no-magnify')}
          ref={dockRef}
          style={{ '--base': base + 'px', '--mag': SETTINGS.magnify }}
          onMouseEnter={() => setOverDock(true)}
          // (a closed menu or a changed window shape can swallow the
          // "entered" event, which left the magnified icons without room)
          onMouseMove={() => !overDockRef.current && setOverDock(true)}
          onMouseLeave={() => {
            setOverDock(false);
            setHoverId(null);
            hovering.current = false;
            mouseX.current = null;
      kickMagnify.current();
            scheduleHide(SETTINGS.hideDelay);
          }}
          onMouseOver={e => {
            const el = e.target.closest('.dock-item');
            setHoverId(el ? el.dataset.id : null);
          }}
        >
          <DockItem
            item={startItem}
            label={label(startItem)}
            onClick={openSearch}
            onContext={e => confetti(e)}
          />
          <span className="dock-sep" />
          {items.pinned.map((it, n) => (
            <DockItem key={it.id} {...itemProps(it)} {...dragProps(n)} />
          ))}
          {items.running.length > 0 && <span className="dock-sep" />}
          {items.running.map((it, n) => (
            <DockItem key={it.id} {...itemProps(it)} {...dragProps(items.pinned.length + n)} />
          ))}
          <span className="dock-sep" />
          <DockItem
            item={dlItem}
            label={label(dlItem)}
            onClick={() => actions.shell('downloads')}
            onContext={e => openMenu(dlItem, e)}
          />
          <DockItem
            item={binItem}
            label={label(binItem)}
            onClick={() => actions.shell('bin')}
            onContext={e => openMenu(binItem, e)}
          />
          {/* invisible strip down to the screen edge: the dock keeps its
              hover while the cursor sits at the very bottom */}
          <span className="dock-hit" />
        </div>
      </div>
      {preview && previewItem && !menu && (
        <Preview
          key={preview.id}
          preview={preview}
          item={previewItem}
          icon={icons[previewItem.iconPath]}
          onPick={w => {
            setPreview(null);
            actions.activate(w);
          }}
          onCloseWin={w => {
            quiet(helper('closewin', { hwnd: w.hwnd }));
            setTimeout(refreshWins, 400);
            // (the preview may vanish from under the cursor: start the
            // check that puts the dock away once you're not on it)
            scheduleHide(SETTINGS.hideDelay);
          }}
          onEnter={() => {
            overPreview.current = true;
            hovering.current = true;
            clearTimeout(previewTimer.current);
            clearTimeout(hideTimer.current);
          }}
          onLeave={() => {
            overPreview.current = false;
            previewTimer.current = setTimeout(() => {
              if (!overPreview.current && !overDockRef.current) {
                setPreview(null);
                hovering.current = false;
                scheduleHide(SETTINGS.hideDelay);
              }
            }, 250);
          }}
        />
      )}
      {menu && <ContextMenu key={menu.item.id} menu={menu} close={closeMenu} actions={actions} />}
      {menu && <div className="ctx-catcher" onMouseDown={closeMenu} />}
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
    if (this.state.err) return <div className="crash">dock crashed: {String(this.state.err.message)}</div>;
    return this.props.children;
  }
}

log('script loaded');
createRoot(document.getElementById('root')).render(
  <Boundary>
    <App />
  </Boundary>,
);
