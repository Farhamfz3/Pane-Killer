// Pane Killer's settings window. Built into ../app.js (see build.sh).
//
// It's its own small window (not a menu on the bar), opened by the bar's
// gear, by "Pane Killer settings" in the search, or by the "Open settings"
// buttons on problem notifications. Settings are shared browser storage,
// so every change reaches the bar, dock, notifications and search at once.
// It has no helper of its own: the few Windows things it needs (folder
// picker, "Run as administrator"…) are run by the main top bar for it.
import React, { useState, useEffect, useRef, useCallback, createContext, useContext } from 'react';
import { createRoot } from 'react-dom/client';
import * as zebar from 'https://esm.sh/zebar@3.0';
import { lockDownPage, reportProblem } from '../../shared/life.js';
import { makeGlass, useGlassPiece } from '../../shared/glass.js';
import { getSettings, setSettings, onSettings, resetSettings, ACCENTS, BAR_ITEMS, BAR_SIDES, barLayout, ENGINES, num, FEATURES } from '../../shared/settings.js';
import { VERSION } from '../../shared/version.js';
import { readUpdate, checkForUpdate, newer, startUpdate } from '../../shared/updates.js';
import { openTour } from '../../shared/open-tour.js';
import { openFeedback } from '../../shared/open-feedback.js';
lockDownPage();

/* ───────────────────────── the window ───────────────────────── */
const widget = (() => {
  try {
    return zebar.currentWidget();
  } catch {
    return null;
  }
})();
const win = widget?.tauriWindow || widget?.window?.tauri || null;
const quiet = p => Promise.resolve(p).catch(() => {});
try {
  quiet(win?.setTitle('Pane Killer settings'));
} catch {}
try {
  localStorage.removeItem('pk-settings-starting');
} catch {}

// Zebar's widget windows can't show, hide or drag themselves (the window
// permissions aren't there), so the main top bar's helper does it, finding
// this window by its title (see SettingsWin in RetroBar.cs). Closing only
// hides it: opening it again is instant.
const winDo = (what, extra = {}) =>
  barHelper('settingswin', { do: what, ...extra }, 4000)
    .then(r => !!r?.ok)
    .catch(() => false);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function closeForReal() {
  try {
    if (widget?.close) return quiet(widget.close());
  } catch {}
  window.close();
}
async function hideWindow() {
  // (no top bar to do it: close it for real instead)
  if (!(await winDo('hide'))) closeForReal();
}
async function bringForward() {
  // (right after it starts, the title may not be set yet: try a few times)
  for (let i = 0; i < 8; i++) {
    if (await winDo('show')) return;
    await sleep(250);
  }
  try {
    quiet(win?.setFocus?.());
  } catch {}
}
// drag the window by its title strip
function dragWindow(e) {
  if (e.button !== 0 || e.target.closest('button, input')) return;
  const el = e.currentTarget;
  try {
    el.setPointerCapture(e.pointerId);
  } catch {}
  const dpr = window.devicePixelRatio || 1;
  const sx = e.screenX;
  const sy = e.screenY;
  let ready = false;
  let busy = false;
  let want = null;
  // one move at a time, always to where the cursor is now
  const send = () => {
    if (!ready || busy || !want) return;
    const w = want;
    want = null;
    busy = true;
    winDo('drag', w).finally(() => {
      busy = false;
      send();
    });
  };
  winDo('dragstart').then(ok => {
    ready = ok;
    send();
  });
  const move = ev => {
    want = { dx: Math.round((ev.screenX - sx) * dpr), dy: Math.round((ev.screenY - sy) * dpr) };
    send();
  };
  const up = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

const channel = (() => {
  try {
    return new BroadcastChannel('retro-bar');
  } catch {
    return null;
  }
})();

// Run one of the bar helper's commands (only the few the bar allows).
let reqN = 0;
function barHelper(cmd, args = {}, timeout = 15000) {
  return new Promise((resolve, reject) => {
    if (!channel) return reject(new Error('no channel'));
    const req = 'settings-' + Date.now().toString(36) + '-' + ++reqN;
    const on = e => {
      const m = e.data;
      if (m?.type !== 'helper-reply' || m.req !== req) return;
      clearTimeout(t);
      channel.removeEventListener('message', on);
      if (m.error) reject(new Error(m.error));
      else resolve(m.result);
    };
    const t = setTimeout(() => {
      channel.removeEventListener('message', on);
      reject(new Error('The top bar didn’t answer (is Pane Killer’s top bar running?)'));
    }, timeout);
    channel.addEventListener('message', on);
    channel.postMessage({ type: 'helper-call', req, cmd, args });
  });
}
// see-through bars: glass under this window too (the main bar's helper
// keeps it, under this window: see shared/glass.js)
const glass = makeGlass((cmd, args) => barHelper(cmd, args, 4000));

const openUri = uri => barHelper('open', { uri }).catch(err => reportProblem({ title: 'Couldn’t open that', detail: err.message, key: 'settings-open' }));

/* ───────────────────────── small parts ───────────────────────── */
const Toggle = ({ on, onChange, disabled }) => (
  <button
    className={'toggle' + (on ? ' on' : '') + (disabled ? ' disabled' : '')}
    role="switch"
    aria-checked={!!on}
    onClick={() => !disabled && onChange(!on)}
  >
    <span className="toggle-knob" />
  </button>
);

const Dots = () => (
  <span className="dots">
    <i />
    <i />
    <i />
  </span>
);

function Seg({ value, options, onPick, wrap }) {
  return (
    <span className={'seg' + (wrap ? ' wrap' : '')}>
      {options.map(([v, label]) => (
        <button key={String(v)} className={'seg-btn' + (v === value ? ' on' : '')} onClick={() => onPick(v)}>
          {label}
        </button>
      ))}
    </span>
  );
}

// A slider for a number setting. While it's dragged the new value is saved
// a few times a second (so you see the change happen), and once at the end.
// (onRelease: only send the value when the slider is let go, for settings
// that are slow to apply, like the scales that resize windows)
function Range({ value, min, max, step = 1, format = v => String(v), onChange, onRelease = false }) {
  const [local, setLocal] = useState(null);
  const [drag, setDrag] = useState(false);
  const ref = useRef(null);
  const last = useRef(0);
  const pending = useRef(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const v = local ?? num(value, min, max, min);
  const snap = x => {
    const n = Math.round((x - min) / step) * step + min;
    return Math.max(min, Math.min(max, +n.toFixed(4)));
  };
  const at = e => {
    const r = ref.current.getBoundingClientRect();
    return snap(min + ((e.clientX - r.left) / r.width) * (max - min));
  };
  const commit = x => {
    clearTimeout(timer.current);
    pending.current = null;
    last.current = Date.now();
    onChange(x);
  };
  const set = x => {
    if (x === v) return;
    setLocal(x);
    if (onRelease) {
      pending.current = x;
      return;
    }
    const wait = 120 - (Date.now() - last.current);
    if (wait <= 0) commit(x);
    else {
      pending.current = x;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => commit(pending.current), wait);
    }
  };
  const end = () => {
    if (!drag) return;
    setDrag(false);
    if (pending.current != null) commit(pending.current);
    setLocal(null);
  };
  const pct = ((v - min) / (max - min)) * 100;
  return (
    <span className={'range' + (drag ? ' dragging' : '')}>
      <span
        className="range-track"
        ref={ref}
        tabIndex={0}
        onKeyDown={e => {
          const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? step : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -step : 0;
          if (!d) return;
          e.preventDefault();
          commit(snap(v + d));
        }}
        onPointerDown={e => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag(true);
          set(at(e));
        }}
        onPointerMove={e => drag && (e.buttons === 0 ? end() : set(at(e)))}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
      >
        <span className="range-fill" style={{ width: pct + '%' }} />
        <span className="range-knob" style={{ left: pct + '%' }} />
      </span>
      <span className="range-num">{format(v)}</span>
    </span>
  );
}

const ms = v => (v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + ' s' : v + ' ms');
const secs = v => (Number.isInteger(v) ? v : v.toFixed(1)) + ' s';

/* ───────────────────────── rows + the search box ───────────────────────── */
const Query = createContext('');
const matches = (q, ...texts) => !q || texts.some(t => typeof t === 'string' && t.toLowerCase().includes(q));

// One setting: what it is on the left, its control on the right.
// `words` are extra things to find it by in the search box.
function Row({ label, sub, words, children, className = '', below }) {
  const q = useContext(Query);
  if (!matches(q, label, typeof sub === 'string' ? sub : '', words)) return null;
  return (
    <div className={'row ' + className}>
      <div className="row-line">
        <span className="row-text">
          <span className="row-label">{label}</span>
          {sub && <span className="row-sub">{sub}</span>}
        </span>
        {children}
      </div>
      {below}
    </div>
  );
}

function Group({ title, children }) {
  return (
    <div className="group">
      {title && <div className="group-title">{title}</div>}
      {children}
    </div>
  );
}

// Opens the tour; it takes a few seconds the first time, so it says so.
// Sends a test notification through Windows (the notify widget's helper
// does it), to check Windows' own pop-up stays hidden.
function BannerTestButton() {
  const [state, setState] = useState('idle'); // idle | busy | sent | failed
  useEffect(() => {
    if (!channel) return;
    let timer;
    const on = e => {
      if (e.data?.type !== 'pk-banner-test-done') return;
      setState(e.data.ok ? 'sent' : 'failed');
      clearTimeout(timer);
      timer = setTimeout(() => setState('idle'), 4000);
    };
    channel.addEventListener('message', on);
    return () => {
      clearTimeout(timer);
      channel.removeEventListener('message', on);
    };
  }, []);
  useEffect(() => {
    if (state !== 'busy') return;
    // (no answer: the notification part of Pane Killer isn't running)
    const t = setTimeout(() => setState(s => (s === 'busy' ? 'failed' : s)), 10000);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <button
      className="btn"
      disabled={state === 'busy' || !channel}
      onClick={() => {
        setState('busy');
        channel.postMessage({ type: 'pk-banner-test' });
      }}
    >
      {state === 'busy' ? (
        <>
          Sending <Dots />
        </>
      ) : state === 'sent' ? (
        'Sent'
      ) : state === 'failed' ? (
        'Couldn\u2019t send'
      ) : (
        'Send a test'
      )}
    </button>
  );
}

// "Updates": what GitHub has, a button to look now, and one to install.
// Installing is done by the main top bar (it reports progress on the
// channel), so this works the same from here, the card or the search.
const ago = t => {
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago';
};
function UpdateRow({ s, set }) {
  const [st, setSt] = useState(() => readUpdate());
  const [checking, setChecking] = useState(false);
  const [prog, setProg] = useState(null); // {stage, pct, error}
  const [, tick] = useState(0);
  // a fresh look whenever this page opens (what's stored may be hours old)
  useEffect(() => {
    if (Date.now() - (readUpdate().checkedAt || 0) < 60000) return;
    let alive = true;
    setChecking(true);
    checkForUpdate()
      .then(r => alive && setSt(r))
      .finally(() => alive && setChecking(false));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    const t = setInterval(() => tick(n => n + 1), 30000);
    if (!channel) return () => clearInterval(t);
    const on = e => {
      if (e.data?.type === 'pk-update') setSt(e.data.state || {});
      if (e.data?.type === 'pk-update-progress') setProg(e.data);
    };
    channel.addEventListener('message', on);
    return () => {
      clearInterval(t);
      channel.removeEventListener('message', on);
    };
  }, []);
  const v = newer(st);
  const busy = prog && (prog.stage === 'downloading' || prog.stage === 'restarting');
  const sub = busy
    ? prog.stage === 'restarting'
      ? 'Installing ' + (prog.version || '') + '. Pane Killer closes and opens again by itself in a few seconds.'
      : 'Downloading ' + (prog.version || 'the update') + '\u2026 ' + Math.round((prog.pct || 0) * 100) + '%'
    : v
      ? 'Pane Killer ' + v.version + ' is ready to install. It takes a few seconds: Pane Killer closes, updates and opens again by itself, then shows what\u2019s new.'
      : st.error
        ? 'Couldn\u2019t check for updates' + (st.checkedAt ? ' (' + ago(st.checkedAt) + ')' : '') + ': ' + st.error
        : st.checkedAt
          ? 'You have the newest version, ' + VERSION + ' (checked ' + ago(st.checkedAt) + (st.latest ? '; newest on GitHub: ' + st.latest.version : st.seen?.length ? '; GitHub lists ' + st.seen.join(', ') : '') + ').'
          : 'Pane Killer looks for a newer version on GitHub every 6 hours.';
  return (
    <>
      <Row label="Updates" sub={sub + (prog?.stage === 'error' ? ' The last try failed: ' + prog.error : '')} words="update upgrade new version download install check github">
        {v ? (
          <button className="btn" disabled={busy} onClick={() => startUpdate()}>
            {busy ? (
              <>
                Updating <Dots />
              </>
            ) : (
              'Update now'
            )}
          </button>
        ) : (
          <button
            className="btn"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              try {
                setSt(await checkForUpdate());
              } finally {
                setChecking(false);
              }
            }}
          >
            {checking ? (
              <>
                Checking <Dots />
              </>
            ) : (
              'Check now'
            )}
          </button>
        )}
      </Row>
      <Row label="Look for updates" sub="Checks GitHub for a newer Pane Killer every 6 hours and lets you know. Nothing is installed until you say so." words="update automatic check github">
        <Toggle on={s.checkUpdates !== false} onChange={on => set({ checkUpdates: on })} />
      </Row>
    </>
  );
}

function OpenTourButton({ mode, label }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await openTour(zebar, mode);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? (
        <>
          Opening <Dots />
        </>
      ) : (
        label
      )}
    </button>
  );
}

function OpenFeedbackButton() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await openFeedback(zebar);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? (
        <>
          Opening <Dots />
        </>
      ) : (
        'Write'
      )}
    </button>
  );
}

// A button that asks for a second click before it does anything.
function ConfirmButton({ label, confirm, busyLabel, onConfirm, danger }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const t = useRef(null);
  useEffect(() => () => clearTimeout(t.current), []);
  return (
    <button
      className={'btn' + (armed ? ' armed' : '') + (danger ? ' danger' : '')}
      disabled={busy}
      onClick={async () => {
        if (!armed) {
          setArmed(true);
          clearTimeout(t.current);
          t.current = setTimeout(() => setArmed(false), 3500);
          return;
        }
        clearTimeout(t.current);
        setArmed(false);
        setBusy(true);
        try {
          await onConfirm();
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? busyLabel || <Dots /> : armed ? confirm : label}
    </button>
  );
}

/* ───────────────────────── top bar layout ───────────────────────── */
const ITEM = Object.fromEntries(BAR_ITEMS.map(i => [i.id, i]));
const ZONES = [...BAR_SIDES, 'hidden'];
const ZONE_NAME = { left: 'Left', center: 'Middle', right: 'Right', hidden: 'Hidden' };

// Drag the pieces of the top bar between left, middle, right and hidden.
// A click on one hides it (or, if it's hidden, puts it back where it
// usually goes).
function LayoutEditor({ s }) {
  const saved = barLayout(s);
  const [draft, setDraft] = useState(null);
  const [dragId, setDragId] = useState(null);
  const ghost = useRef(null);
  const zones = useRef({});
  const layout = draft || saved;

  const save = l => setSettings({ barLayout: { left: l.left, center: l.center, right: l.right, hidden: l.hidden } });
  const moveTo = (l, id, zone, index) => {
    const out = Object.fromEntries(ZONES.map(z => [z, l[z].filter(x => x !== id)]));
    const list = out[zone];
    list.splice(Math.max(0, Math.min(index, list.length)), 0, id);
    return out;
  };
  // which zone and position the pointer is over (ignoring the piece being
  // dragged, so moving it doesn't make the answer flip back and forth)
  const target = (x, y, id) => {
    let zone = null;
    let best = Infinity;
    for (const z of ZONES) {
      const el = zones.current[z];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const d = dx * dx + dy * dy;
      if (d < best) {
        best = d;
        zone = z;
      }
    }
    if (!zone || best > 60 * 60) return null;
    const chips = [...zones.current[zone].querySelectorAll('.chip')].filter(c => c.dataset.id !== id);
    let index = chips.length;
    for (let i = 0; i < chips.length; i++) {
      const r = chips[i].getBoundingClientRect();
      if (y < r.top || (y <= r.bottom && x < r.left + r.width / 2)) {
        index = i;
        break;
      }
    }
    return [zone, index];
  };

  const down = (e, id) => {
    if (e.button !== 0) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const chip = e.currentTarget;
    let started = false;
    let cur = saved;
    const move = ev => {
      if (!started) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        started = true;
        setDragId(id);
        const r = chip.getBoundingClientRect();
        const g = chip.cloneNode(true);
        g.classList.add('ghost');
        g.style.width = r.width + 'px';
        g.dataset.dx = String(sx - r.left);
        g.dataset.dy = String(sy - r.top);
        document.body.appendChild(g);
        ghost.current = g;
      }
      const g = ghost.current;
      g.style.transform = `translate(${ev.clientX - Number(g.dataset.dx)}px, ${ev.clientY - Number(g.dataset.dy)}px)`;
      const t = target(ev.clientX, ev.clientY, id);
      if (!t) return;
      const [z, i] = t;
      const now = ZONES.find(zz => cur[zz].includes(id));
      const nowI = cur[now].indexOf(id);
      if (now === z && nowI === i) return;
      cur = moveTo(cur, id, z, i);
      setDraft(cur);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      ghost.current?.remove();
      ghost.current = null;
      setDragId(null);
      if (started) {
        save(cur);
        setDraft(null);
      } else {
        // a click: hide it, or bring it back
        const z = ZONES.find(zz => saved[zz].includes(id));
        if (z === 'hidden') save(moveTo(saved, id, ITEM[id].side, saved[ITEM[id].side].length));
        else save(moveTo(saved, id, 'hidden', saved.hidden.length));
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  useEffect(() => () => ghost.current?.remove(), []);

  const chip = id => (
    <span
      key={id}
      data-id={id}
      className={'chip' + (id === dragId ? ' placeholder' : '')}
      title={layout.hidden.includes(id) ? 'Click to put it back, or drag it into place' : 'Drag to move it, or click to hide it'}
      onPointerDown={e => down(e, id)}
    >
      {ITEM[id].label}
    </span>
  );
  const custom = !!s.barLayout;
  return (
    <div className={'layout' + (dragId ? ' dragging' : '')}>
      <div className="lay-bar">
        {BAR_SIDES.map(z => (
          <div key={z} className={'lay-zone ' + z} ref={el => (zones.current[z] = el)}>
            <span className="lay-name">{ZONE_NAME[z]}</span>
            <div className="lay-chips">{layout[z].map(chip)}</div>
          </div>
        ))}
      </div>
      <div className="lay-zone hidden" ref={el => (zones.current.hidden = el)}>
        <span className="lay-name">Hidden</span>
        <div className="lay-chips">{layout.hidden.length ? layout.hidden.map(chip) : <span className="lay-empty">Drag items here to remove them from the bar</span>}</div>
      </div>
      <div className="lay-foot">
        <span className="row-sub">
          {layout.hidden.includes('settings')
            ? 'The settings button is hidden. To open settings, type “settings” in the search.'
            : 'Drag items to rearrange them and click one to hide it. Items in the middle section stay centred on the bar.'}
        </span>
        <button className="btn" disabled={!custom} onClick={() => setSettings({ barLayout: null })}>
          Usual layout
        </button>
      </div>
    </div>
  );
}

/* ───────────────────────── Windows things (via the bar) ───────────────────────── */
// Where the Downloader saves (it offers this folder's subfolders).
function FolderRow({ s }) {
  const [busy, setBusy] = useState(false);
  const pick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      // (the picker waits for you, so give it a long time)
      const r = await barHelper('pickfolder', { start: s.mediaFolder || '' }, 10 * 60 * 1000);
      if (r?.path) setSettings({ mediaFolder: r.path });
    } catch (err) {
      reportProblem({ title: 'Couldn’t open the folder picker', detail: err.message, key: 'settings-pickfolder' });
    } finally {
      setBusy(false);
    }
  };
  const name = s.mediaFolder ? s.mediaFolder.replace(/[\\/]+$/, '') : '';
  return (
    <Row
      label="Download folder"
      sub={<span className="path" title={name}>{name || 'Not chosen yet: downloads are saved to Videos\\YouTube Downloads.'}</span>}
      words="folder downloader save youtube download folder"
    >
      <button className="btn" disabled={busy} onClick={pick}>
        {busy ? <Dots /> : 'Choose…'}
      </button>
    </Row>
  );
}

function KeyRow({ s }) {
  const [val, setVal] = useState(s.pixabayKey || '');
  useEffect(() => setVal(s.pixabayKey || ''), [s.pixabayKey]);
  const save = () => val.trim() !== (s.pixabayKey || '') && setSettings({ pixabayKey: val.trim() });
  return (
    <Row
      label="Pixabay API key"
      words="pixabay api key videos stock"
      sub={
        s.pixabayKey ? (
          'Saved. Pixabay video searches in the Downloader use your key.'
        ) : (
          <>
            Needed to search Pixabay videos in the Downloader. Keys are free.{' '}
            <a className="link" onClick={() => openUri('https://pixabay.com/api/docs/#api_search_videos')}>
              Get a key
            </a>
          </>
        )
      }
    >
      <input
        className="input"
        type="password"
        placeholder="paste key"
        spellCheck={false}
        value={val}
        onChange={e => setVal(e.target.value)}
        onBlur={save}
        onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </Row>
  );
}

// Run as administrator: see AdminSetup in helper.ps1.
function AdminRow({ onStatus }) {
  const [st, setSt] = useState(null);
  const [failed, setFailed] = useState('');
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const poll = useRef(null);
  const armTimer = useRef(null);
  const got = r => {
    if (!r || r.error) return;
    setSt(r);
    onStatus?.(r);
  };
  useEffect(() => {
    barHelper('adminstatus')
      .then(got)
      .catch(err => setFailed(err.message));
    return () => {
      clearInterval(poll.current);
      clearTimeout(armTimer.current);
    };
  }, []);
  const restart = () => {
    setNote('Restarting Pane Killer…');
    barHelper('shellquit', { restart: true }).catch(() => {
      setBusy(false);
      setNote('Couldn’t restart; use the power menu');
    });
  };
  const run = async turnOn => {
    setBusy(true);
    setNote(st?.elevated ? 'Working…' : 'Approve the Windows prompt…');
    const r = await barHelper('adminsetup', { on: turnOn }, 120000).catch(() => null);
    if (!r || !r.ok) {
      setBusy(false);
      setNote(r?.error === 'declined' ? 'Not changed (prompt declined)' : 'Couldn’t start the setup');
      return;
    }
    let tries = 0;
    clearInterval(poll.current);
    poll.current = setInterval(async () => {
      tries++;
      const s2 = await barHelper('adminstatus').catch(() => null);
      got(s2);
      const last = s2?.last || '';
      if (/^failed/.test(last)) {
        clearInterval(poll.current);
        setBusy(false);
        setNote('Setup failed: ' + last.slice(8, 90));
        reportProblem({ title: 'Couldn’t change “Run as administrator”', detail: last.slice(8, 300), key: 'admin-setup' });
      } else if ((turnOn && last === 'ok') || (!turnOn && last === 'removed')) {
        clearInterval(poll.current);
        restart();
      } else if (tries > 60) {
        clearInterval(poll.current);
        setBusy(false);
        setNote('Still waiting… try again');
      }
    }, 750);
  };
  const on = !!st?.on;
  const click = () => {
    if (busy || !st || !st.canElevate) return;
    if (!armed) {
      setArmed(true);
      clearTimeout(armTimer.current);
      armTimer.current = setTimeout(() => setArmed(false), 4000);
      return;
    }
    setArmed(false);
    run(!on);
  };
  const sub = failed
    ? failed
    : !st
      ? 'Checking…'
      : busy
        ? note
        : armed
          ? on
            ? 'Click again to turn this off. Pane Killer will restart.'
            : 'Click again to confirm. Windows asks for permission once, then Pane Killer restarts.'
          : !st.canElevate
            ? 'Requires a Windows account with administrator rights.'
            : on && st.elevated
              ? 'On. Pane Killer can control apps that run as administrator, such as Task Manager and G-Helper, and stay on top of them.'
              : on
                ? 'On, but Pane Killer is currently running without administrator rights. Restart it to apply.'
                : 'Lets Pane Killer control apps that run as administrator, such as Task Manager, and stay on top of them. Windows asks for permission once.';
  return (
    <Row
      label="Run as administrator"
      sub={sub}
      words="admin elevated task manager uac"
      className={armed ? 'armed' : ''}
      below={
        on && st && !st.elevated && !busy ? (
          <div className="row-extra">
            <button className="btn" onClick={restart}>
              Restart Pane Killer as administrator
            </button>
          </div>
        ) : null
      }
    >
      {busy ? <Dots /> : <Toggle on={on} onChange={click} disabled={!st || !st.canElevate} />}
    </Row>
  );
}

// Windows hides keys pressed in administrator apps (Task Manager…) from
// Pane Killer, so the Windows key opened Start there. A small catcher with
// administrator rights fixes that; it's set up once from here (one Windows
// permission prompt) and starts by itself at sign-in.
function WinKeyRow() {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const poll = useRef(null);
  useEffect(() => {
    barHelper('winkeystatus')
      .then(r => r && !r.error && setSt(r))
      .catch(err => setNote(err.message));
    return () => clearInterval(poll.current);
  }, []);
  const on = st && st.installed && st.current && st.running;
  const run = async remove => {
    setBusy(true);
    setNote('Approve the Windows prompt…');
    const r = await barHelper('winkeysetup', { remove }, 120000).catch(() => null);
    if (!r || !r.ok) {
      setBusy(false);
      setNote(r?.error === 'declined' ? 'Not changed (prompt declined)' : 'Couldn’t start the setup');
      return;
    }
    let tries = 0;
    clearInterval(poll.current);
    poll.current = setInterval(async () => {
      tries++;
      const s2 = await barHelper('winkeystatus').catch(() => null);
      if (s2 && !s2.error) setSt(s2);
      const done = s2 && (remove ? !s2.installed && !s2.running : s2.installed && s2.current && s2.running);
      const failed = s2 && /^failed/.test(s2.last || '');
      if (done || failed || tries > 40) {
        clearInterval(poll.current);
        setBusy(false);
        setNote(done ? (remove ? 'Removed' : 'On: works in admin apps too') : failed ? 'Setup failed: ' + s2.last.slice(8, 80) : 'Still waiting… try again');
      }
    }, 750);
  };
  const sub = busy
    ? note
    : note ||
      (!st
        ? 'Checking…'
        : on
          ? 'On. The Windows key opens the search even while an administrator app is in front.'
          : st.installed && !st.current
            ? 'Installed, but an older version. Select Fix to update it.'
            : st.installed
              ? 'Installed, but not running. Select Fix to start it.'
              : 'While an app running as administrator (such as Task Manager) is in front, Windows hides the Windows key from Pane Killer and the Start menu opens instead. This installs a small helper that fixes it. Windows asks for permission once.');
  return (
    <Row label="Windows key in administrator apps" sub={sub} words="win key windows key start search admin administrator">
      {busy ? (
        <Dots />
      ) : on ? (
        <ConfirmButton label="Turn off" confirm="Click again" onConfirm={() => run(true)} />
      ) : (
        <button className="btn" disabled={!st} onClick={() => run(false)}>
          {st?.installed ? 'Fix' : 'Set up'}
        </button>
      )}
    </Row>
  );
}

/* ───────────────────────── the pages ───────────────────────── */
function LookPage({ s, set }) {
  return (
    <>
      <Group>
        <Row
          label="Accent colour"
          sub={'The colour used for highlights, switches and selected items. Current: ' + (ACCENTS[s.accent] || ACCENTS.mono).label + '.'}
          words="accent colour color theme highlight"
        >
          <span className="swatches">
            {Object.entries(ACCENTS).map(([k, a]) => (
              <button
                key={k}
                className={'swatch' + (k === s.accent ? ' on' : '') + (k === 'mono' ? ' mono' : '')}
                title={a.label}
                style={{ '--sw': a.color }}
                onClick={() => set({ accent: k })}
              />
            ))}
          </span>
        </Row>
        <Row
          label="Glass Mode"
          sub="Replaces the solid black background of the top bar, dock, menus, notifications, search and this window with frosted glass, so your wallpaper and windows show through, blurred."
          words="glass mode transparent blur acrylic see-through see through bars"
        >
          <Toggle on={s.seeThrough} onChange={v => set({ seeThrough: v })} />
        </Row>
        <Row
          label="Start-up animation"
          sub="Plays a short animation when Pane Killer starts: the top bar switches on like an old CRT screen, then the dock icons appear one by one."
          words="boot startup start-up intro animation start crt"
        >
          <Toggle on={s.bootAnimation !== false} onChange={v => set({ bootAnimation: v })} />
        </Row>
      </Group>
    </>
  );
}

function BarPage({ s, set }) {
  const q = useContext(Query);
  return (
    <>
      <Group title="Size">
        <Row label="Scale" sub="Makes the whole top bar bigger or smaller: its icons and text, its menus, and the notification area and pop-ups that hang from it. Handy on very high-resolution screens, where everything can look tiny." words="scale size bigger smaller zoom top bar text icons high resolution 4k dpi">
          <Range value={s.barScale ?? 1} min={0.75} max={2} step={0.05} format={v => Math.round(v * 100) + '%'} onRelease onChange={v => set({ barScale: v })} />
        </Row>
      </Group>
      {matches(q, 'layout arrange order reorder move hide items top bar what’s on') && (
        <Group title="What’s on the bar">
          <LayoutEditor s={s} />
        </Group>
      )}
      <Group title="Showing and hiding">
        <Row
          label="Auto-hide the top bar"
          sub="Hides the top bar while it isn’t in use. Move the pointer to the top edge of the screen to bring it back. When off, the bar is always visible."
          words="auto hide autohide tuck"
        >
          <Toggle on={s.barAutoHide} onChange={v => set({ barAutoHide: v })} />
        </Row>
        {s.barAutoHide && (
          <>
            <Row
              label="Trigger area width"
              sub="How wide the active zone along the top edge of the screen is for bringing the top bar down. “Auto” matches the pill; higher values widen it up to the full width of the screen."
              words="trigger area width edge hover zone top bar reveal wide span"
              below={
                <div className="trigger-bar" aria-hidden="true">
                  <span
                    className={'trigger-fill' + (!(s.barTriggerWidth > 0) ? ' auto' : '')}
                    style={{ width: (s.barTriggerWidth > 0 ? s.barTriggerWidth : 18) + '%' }}
                  />
                </div>
              }
            >
              <Range
                value={s.barTriggerWidth ?? 0}
                min={0}
                max={100}
                step={5}
                format={v => (v === 0 ? 'Auto' : v + '%')}
                onChange={v => set({ barTriggerWidth: v })}
              />
            </Row>
            <Row label="Show delay" sub="How long the pointer has to rest against the top edge before the bar appears. A short delay stops it from opening by accident." words="reveal delay show comes out">
              <Range value={s.barRevealDelay} min={0} max={800} step={25} format={ms} onChange={v => set({ barRevealDelay: v })} />
            </Row>
            <Row label="Hide delay" sub="How long the bar stays visible after the pointer moves off it." words="hide delay tucks away">
              <Range value={s.barHideDelay} min={100} max={2000} step={50} format={ms} onChange={v => set({ barHideDelay: v })} />
            </Row>
          </>
        )}
      </Group>
      <Group title="Clock & weather">
        <Row label="24-hour clock" sub="Shows the time as 14:30 instead of 2:30 PM." words="time">
          <Toggle on={s.clock24} onChange={v => set({ clock24: v })} />
        </Row>
        <Row label="Show seconds" sub="Adds seconds to the clock on the top bar." words="clock time">
          <Toggle on={s.clockSeconds} onChange={v => set({ clockSeconds: v })} />
        </Row>
        <Row label="Show the date" sub="Shows the day and date next to the time. On screens too narrow to fit it, the date is left out automatically." words="clock day">
          <Toggle on={s.clockDate} onChange={v => set({ clockDate: v })} />
        </Row>
        <Row label="Temperature unit" sub="The unit used for the weather on the top bar." words="weather celsius fahrenheit units temperature">
          <Seg value={s.tempUnit} options={[['c', '°C'], ['f', '°F']]} onPick={v => set({ tempUnit: v })} />
        </Row>
      </Group>
      <Group title="Scroll controls">
        <Row label="Volume step" sub="How much the volume changes with each notch of the scroll wheel while the pointer is over the volume icon." words="volume step sound scroll notch">
          <Seg value={s.volumeStep} options={[[1, '1%'], [2, '2%'], [5, '5%'], [10, '10%']]} onPick={v => set({ volumeStep: v })} />
        </Row>
        <Row label="Brightness step" sub="How much the screen brightness changes with each notch of the scroll wheel while the pointer is over the brightness icon." words="brightness step screen scroll notch">
          <Seg value={s.brightnessStep} options={[[1, '1%'], [5, '5%'], [10, '10%']]} onPick={v => set({ brightnessStep: v })} />
        </Row>
      </Group>
    </>
  );
}

function PillPage({ s, set }) {
  return (
    <>
      <Group title="Look">
        <Row label="Scale" sub="Makes the pill at the top of the screen bigger or smaller, along with the cards it shows (songs, timers, notifications)." words="scale size bigger smaller zoom pill high resolution 4k dpi">
          <Range value={s.pillScale ?? 1} min={0.75} max={2} step={0.05} format={v => Math.round(v * 100) + '%'} onRelease onChange={v => set({ pillScale: v })} />
        </Row>
        <Row label="Background opacity" sub="How solid the pill’s black background is. At 0% only its contents are visible; at 100% it is fully black." words="pill opacity transparency background">
          <Range value={s.pillOpacity} min={0} max={100} format={v => v + '%'} onChange={v => set({ pillOpacity: v })} />
        </Row>
        <Row
          label="Cover glow"
          sub="A soft glow behind the pill in the colours of the album art. “New songs” shows it only while a new song is announced; “Always” keeps it on while music plays."
          words="pill glow gradient cover song colours"
        >
          <Seg
            value={s.pillGlow === 'always' ? 'always' : 'changes'}
            options={[['changes', 'New songs'], ['always', 'Always']]}
            onPick={v => set({ pillGlow: v })}
          />
        </Row>
      </Group>
      <Group title="On the pill">
        <Row
          label="Timers"
          sub="Shows running timers and stopwatches, and plays a chime with a card when a timer ends. Start one from the search, for example “timer 5m” or “stopwatch”."
          words="pill timer stopwatch countdown alarm"
        >
          <Toggle on={s.pillTimers !== false} onChange={v => set({ pillTimers: v })} />
        </Row>
        {FEATURES.downloads && (
          <Row
            label="Downloads"
            sub="Shows the progress of active downloads in Free Download Manager and Google Chrome, with a short animation when a download finishes, pauses, is cancelled or fails."
            words="pill download downloads fdm free download manager chrome progress"
          >
            <Toggle on={s.pillDownloads !== false} onChange={v => set({ pillDownloads: v })} />
          </Row>
        )}
        <Row label="Now playing" sub="Shows the title and cover of the song or video that’s playing." words="pill music title song now playing">
          <Toggle on={s.pillSong} onChange={v => set({ pillSong: v })} />
        </Row>
        <Row label="Battery" sub="Shows the battery charge as a percentage." words="pill charge percent">
          <Toggle on={s.pillBattery} onChange={v => set({ pillBattery: v })} />
        </Row>
        <Row label="Power draw" sub="Shows how much power the computer is using, in watts. Only shown while running on battery." words="pill watts power">
          <Toggle on={s.pillPower} onChange={v => set({ pillPower: v })} />
        </Row>
        <Row label="Battery time left" sub="Shows an estimate of how long the battery will last. Only shown while running on battery." words="pill remaining">
          <Toggle on={s.pillTimeLeft} onChange={v => set({ pillTimeLeft: v })} />
        </Row>
        <Row label="Clock" sub="Shows the current time." words="pill time">
          <Toggle on={s.pillClock} onChange={v => set({ pillClock: v })} />
        </Row>
      </Group>
      <Group title="Song cards">
        <Row label="Show song cards" sub="When a new song starts, the pill briefly expands into a card with the cover, title and artist." words="pill card now playing song cards">
          <Toggle on={s.pillSongCards} onChange={v => set({ pillSongCards: v })} />
        </Row>
        {s.pillSongCards && (
          <Row label="Card duration" sub="How long a song card stays open before the pill shrinks back." words="pill card time stay">
            <Range value={s.pillCardSeconds} min={2} max={12} step={0.5} format={secs} onChange={v => set({ pillCardSeconds: v })} />
          </Row>
        )}
      </Group>
    </>
  );
}

function DockPage({ s, set }) {
  return (
    <>
      <Group title="Size">
        <Row label="Scale" sub="Makes the whole dock bigger or smaller: its icons, names, previews and menus. To change only the icons, use Icon size." words="scale size bigger smaller zoom dock high resolution 4k dpi">
          <Range value={s.dockScale ?? 1} min={0.75} max={2} step={0.05} format={v => Math.round(v * 100) + '%'} onRelease onChange={v => set({ dockScale: v })} />
        </Row>
      </Group>
      <Group title="Showing and hiding">
        <Row
          label="Auto-hide the dock"
          sub="Hides the dock while it isn’t in use. Move the pointer to the bottom edge of the screen to bring it back. When off, the dock is always visible."
          words="auto hide autohide tuck"
        >
          <Toggle on={s.dockAutoHide} onChange={v => set({ dockAutoHide: v })} />
        </Row>
        {s.dockAutoHide && (
          <>
            <Row label="Show delay" sub="How long the pointer has to rest against the bottom edge before the dock appears." words="dock reveal delay show comes out">
              <Range value={s.dockRevealDelay} min={0} max={800} step={20} format={ms} onChange={v => set({ dockRevealDelay: v })} />
            </Row>
            <Row label="Hide delay" sub="How long the dock stays visible after the pointer moves off it." words="dock hide delay tucks away">
              <Range value={s.dockHideDelay} min={100} max={2000} step={50} format={ms} onChange={v => set({ dockHideDelay: v })} />
            </Row>
          </>
        )}
      </Group>
      <Group title="Icons">
        <Row label="Icon size" sub="The size of the dock’s icons. If they don’t fit on a screen, they’re made smaller automatically." words="dock size big small">
          <Range value={s.dockSize} min={30} max={72} step={2} format={v => v + ' px'} onChange={v => set({ dockSize: v })} />
        </Row>
        <Row label="Magnification" sub="Enlarges the icon under the pointer, and its neighbours slightly, as you move along the dock." words="dock zoom magnification magnify">
          <Toggle on={s.dockMagnify} onChange={v => set({ dockMagnify: v })} />
        </Row>
        {s.dockMagnify && (
          <Row label="Magnification amount" sub="How large the icon under the pointer grows, compared with its normal size." words="dock zoom magnification amount magnify">
            <Range value={s.dockMagnifyAmount} min={1.1} max={2} step={0.05} format={v => '×' + v.toFixed(2)} onChange={v => set({ dockMagnifyAmount: v })} />
          </Row>
        )}
        <Row label="Window preview delay" sub="How long the pointer has to rest on an open app’s icon before previews of its windows appear." words="dock preview thumbnails delay">
          <Range value={s.dockPreviewDelay} min={100} max={1500} step={20} format={ms} onChange={v => set({ dockPreviewDelay: v })} />
        </Row>
        <Row
          label="Show desktop corner"
          sub="Push the pointer into the bottom-right corner of the screen and a small bar appears. Click it to move every window out of the way and see the desktop, like the button at the end of the Windows taskbar. Click it again to bring the windows back."
          words="show desktop corner minimize all windows peek win d"
        >
          <Toggle on={s.desktopCorner !== false} onChange={v => set({ desktopCorner: v })} />
        </Row>
      </Group>
    </>
  );
}

function NotifPage({ s, set }) {
  return (
    <Group>
      <Row
        label="Notification area"
        sub="Open the notification list automatically whenever the top bar drops down, or only when you click the bell button on the right of the top bar (which lights up with a count when unread notifications are waiting)."
        words="notification area center sheet trigger click button bell bar auto open"
      >
        <Seg
          value={s.notifCenterTrigger === 'click' ? 'click' : 'auto'}
          options={[
            ['auto', 'With top bar'],
            ['click', 'On click'],
          ]}
          onPick={v => set({ notifCenterTrigger: v })}
        />
      </Row>
      <Row
        label="Show on the pill"
        sub="New notifications expand out of the pill at the top of the screen. When off, they appear as pop-ups in the top-right corner instead."
        words="notification card pill popup"
      >
        <Toggle on={s.pillNotifCards} onChange={v => set({ pillNotifCards: v })} />
      </Row>
      <Row label="Display time" sub="How long each new notification stays on screen before it’s put away in the notification centre." words="notification popup time seconds stay">
        <Range value={s.popupSeconds} min={2} max={30} step={1} format={secs} onChange={v => set({ popupSeconds: v })} />
      </Row>
      <Row label="Pop-ups at once" sub="The most notifications shown at the same time. When another arrives, the oldest one is put away to make room." words="notification popup max stack">
        <Seg value={s.maxPopups} options={[1, 2, 3, 4, 5].map(n => [n, String(n)])} onPick={v => set({ maxPopups: v })} />
      </Row>
      <Row
        label="Mute notifications"
        sub="Stops notification pop-ups and pill cards while keeping every notification in the notification centre. You can also toggle this from the bell button in the notification area."
        words="notification mute quiet do not disturb dnd silence bell"
      >
        <Toggle on={!!s.notifsMuted} onChange={v => set({ notifsMuted: v })} />
      </Row>
      <Row
        label="Mute in games"
        sub="Automatically mutes notification pop-ups and pill cards while a game is detected in front. Notifications still collect in the notification centre so you don’t miss them."
        words="notification mute game gaming auto quiet do not disturb dnd fullscreen"
      >
        <Toggle on={s.muteNotifsInGame !== false} onChange={v => set({ muteNotifsInGame: v })} />
      </Row>
      <Row
        label="Hide Windows’ own pop-ups"
        sub="Windows normally shows its own pop-up for every notification too, so you’d see each one twice. While Pane Killer is running, it switches Windows to Alarms-only Do Not Disturb so notifications still arrive here without Windows popping them up as well. Alarms still ring natively, and your previous Do Not Disturb setting is restored when Pane Killer closes or you turn this off."
        words="notification windows banner popup double twice duplicate mute toast do not disturb dnd focus assist"
      >
        <Toggle on={s.hideWindowsPopups !== false} onChange={v => set({ hideWindowsPopups: v })} />
      </Row>
      <Row label="Test notification" sub="Sends a notification through Windows. You should see Pane Killer’s version only." words="notification test windows banner popup">
        <BannerTestButton />
      </Row>
    </Group>
  );
}

function SearchPage({ s, set }) {
  return (
    <Group>
      <Row label="Search engine" sub="The site used when you search the web from the search bar." words="search engine google duckduckgo bing brave web">
        <Seg wrap value={ENGINES[s.searchEngine] ? s.searchEngine : 'google'} options={Object.entries(ENGINES).map(([k, e]) => [k, e.label])} onPick={v => set({ searchEngine: v })} />
      </Row>
      <Row label="File results" sub="The most matching files shown in the search results." words="search results files listed">
        <Seg value={s.searchFiles} options={[[3, '3'], [6, '6'], [10, '10'], [15, '15']]} onPick={v => set({ searchFiles: v })} />
      </Row>
      <Row label="Recent items" sub="How many recently opened apps, files and commands are shown when the search box is empty. Choose “None” to keep it empty." words="search recent history things">
        <Seg value={s.searchRecent} options={[[0, 'None'], [5, '5'], [8, '8'], [12, '12']]} onPick={v => set({ searchRecent: v })} />
      </Row>
      <Row
        label="Clipboard history"
        sub="Keeps the text, images and files you copy so you can paste them again later. Type “clip” in the search to open it. The history is stored only on this PC and encrypted to your Windows account, and anything copied from a password manager is never kept."
        words="clipboard history copy paste clip pin"
      >
        <Toggle on={s.clipHistory !== false} onChange={v => set({ clipHistory: v })} />
      </Row>
      {s.clipHistory !== false && (
        <>
          <Row label="History size" sub="How many items are kept. Once the limit is reached, the oldest are removed. Pinned items are always kept and don’t count toward the limit." words="clipboard history how many things kept size">
            <Seg value={s.clipMax} options={[[25, '25'], [50, '50'], [100, '100'], [200, '200']]} onPick={v => set({ clipMax: v })} />
          </Row>
          <Row label="Clear clipboard history" sub="Deletes every item in the clipboard history except pinned ones." words="clipboard history clear delete forget">
            <ConfirmButton label="Clear" confirm="Sure?" danger onConfirm={async () => channel?.postMessage({ type: 'clip-clear' })} />
          </Row>
        </>
      )}
    </Group>
  );
}

function DownloaderPage({ s }) {
  return (
    <Group>
      <FolderRow s={s} />
      <KeyRow s={s} />
    </Group>
  );
}

const DIM_STOPS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600, 900, 1200, 1800];
const fmtDimAfter = sec => (sec < 60 ? sec + ' s' : sec % 60 === 0 ? sec / 60 + ' min' : (sec / 60).toFixed(1) + ' min');
function dimStopIndex(sec) {
  let best = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < DIM_STOPS.length; i++) {
    const d = Math.abs(DIM_STOPS[i] - sec);
    if (d < bestDiff) {
      bestDiff = d;
      best = i;
    }
  }
  return best;
}

function DimmerPreviewButton({ s }) {
  const [busy, setBusy] = useState(false);
  const run = () => {
    setBusy(true);
    barHelper(
      'dimmer',
      {
        preview: true,
        amount: Math.round(num(s.dimAmount, 10, 95, 60)),
        blur: !!s.dimBlur,
        blurAmount: Math.round(num(s.dimBlurAmount, 10, 100, 70)),
      },
      4000,
    )
      .catch(err => reportProblem({ title: 'Couldn’t preview screen dimmer', detail: err.message, key: 'dimmer-preview' }))
      .finally(() => setTimeout(() => setBusy(false), 600));
  };
  return (
    <button className="btn" disabled={busy} onClick={run}>
      {busy ? 'Dimming…' : 'Preview'}
    </button>
  );
}

function DimmerPage({ s, set }) {
  const idx = dimStopIndex(num(s.dimAfter, 5, 3600, 120));
  return (
    <>
      <Group title="Auto dim">
        <Row
          label="Dim screen when idle"
          sub="Smoothly dims every monitor with a see-through dark overlay after you stop moving the mouse or typing. Moving the mouse or pressing any key smoothly brings the screen right back."
          words="screen dimmer idle dim dark overlay fade away afk sleep oled"
        >
          <Toggle on={!!s.dimEnabled} onChange={v => set({ dimEnabled: v })} />
        </Row>
        <Row
          label="Dim after"
          sub="How long without mouse or keyboard activity before the screen starts dimming."
          words="screen dimmer idle wait delay time seconds minutes"
        >
          <Range
            value={idx}
            min={0}
            max={DIM_STOPS.length - 1}
            step={1}
            format={i => fmtDimAfter(DIM_STOPS[Math.round(i)] ?? 120)}
            onChange={i => set({ dimAfter: DIM_STOPS[Math.round(i)] ?? 120 })}
          />
        </Row>
        <Row
          label="Dimming strength"
          sub="How dark the overlay gets once fully dimmed."
          words="screen dimmer darkness opacity strength amount level"
        >
          <Range value={num(s.dimAmount, 10, 95, 60)} min={10} max={95} step={5} format={v => Math.round(v) + '%'} onChange={v => set({ dimAmount: Math.round(v) })} />
        </Row>
        <Row
          label="Pause in games & full-screen"
          sub="Won’t dim while a game or full-screen video is in front."
          words="screen dimmer pause game fullscreen video watch movie"
        >
          <Toggle on={s.dimSkipFullscreen !== false} onChange={v => set({ dimSkipFullscreen: v })} />
        </Row>
      </Group>
      <Group title="Blur">
        <Row
          label="Blur screen when dimming"
          sub="Smoothly blurs the screen alongside the dimming overlay, and clears smoothly as soon as you come back."
          words="screen dimmer blur frost privacy smooth"
        >
          <Toggle on={!!s.dimBlur} onChange={v => set({ dimBlur: v })} />
        </Row>
        {!!s.dimBlur && (
          <Row
            label="Blur strength"
            sub="How soft the screen blur gets once fully applied."
            words="screen dimmer blur amount strength radius intensity"
          >
            <Range value={num(s.dimBlurAmount, 10, 100, 70)} min={10} max={100} step={5} format={v => Math.round(v) + '%'} onChange={v => set({ dimBlurAmount: Math.round(v) })} />
          </Row>
        )}
      </Group>
      <Group title="Test">
        <Row
          label="Preview"
          sub="Applies your current dimming and blur right away so you can see how it looks. Move the mouse or press any key to fade it back out."
          words="screen dimmer preview test try now"
        >
          <DimmerPreviewButton s={s} />
        </Row>
      </Group>
    </>
  );
}

function SystemPage({ s, set }) {
  const [admin, setAdmin] = useState(null);
  return (
    <>
      <Group>
        <Row label="Hide the Windows taskbar" sub="Hides the standard Windows taskbar so the dock takes its place. Turning this off brings the taskbar back." words="taskbar windows hide">
          <Toggle on={s.hideTaskbar} onChange={v => set({ hideTaskbar: v })} />
        </Row>
      </Group>
      <Group title="Administrator apps">
        <AdminRow onStatus={setAdmin} />
        {!admin?.elevated && <WinKeyRow />}
      </Group>
      <Group title="Pane Killer">
        <Row label="Version" sub={'Pane Killer ' + VERSION + '.'} words="version about update">
          <OpenTourButton mode="whatsnew" label="What’s new" />
        </Row>
        <UpdateRow s={s} set={set} />
        <Row label="Send feedback" sub="Report a problem or suggest an idea. You can add pictures and videos, and include the log files so problems are easier to find." words="feedback report bug problem idea suggestion contact developer">
          <OpenFeedbackButton />
        </Row>
        <Row label="Welcome tour" sub="Shows the tour of Pane Killer’s features again, with the setup steps at the end." words="welcome tour tutorial guide intro help">
          <OpenTourButton mode="welcome" label="Show" />
        </Row>
        <Row label="Restart Pane Killer" sub="Closes and reopens every part of Pane Killer. Useful if something stops responding." words="restart reload">
          <ConfirmButton label="Restart" confirm="Click again" busyLabel="Restarting…" onConfirm={() => barHelper('shellquit', { restart: true }).catch(err => reportProblem({ title: 'Couldn’t restart Pane Killer', detail: err.message, key: 'settings-restart' }))} />
        </Row>
        <Row label="Log files" sub="Opens the folder where Pane Killer records what it does. Helpful when troubleshooting or reporting a problem." words="logs debug problem log files">
          <button className="btn" onClick={() => openUri('logs')}>
            Open folder
          </button>
        </Row>
        <Row label="Reset settings" sub="Returns every setting on every page to its default. This can’t be undone." words="reset defaults">
          <ConfirmButton danger label="Reset" confirm="Click again to reset" onConfirm={() => resetSettings()} />
        </Row>
      </Group>
    </>
  );
}

const PAGES = [
  { id: 'look', label: 'Look', glyph: '◐', Page: LookPage },
  { id: 'bar', label: 'Top bar', glyph: '⊤', Page: BarPage },
  { id: 'pill', label: 'Pill', glyph: '⬭', Page: PillPage },
  { id: 'dock', label: 'Dock', glyph: '⊥', Page: DockPage },
  { id: 'notifications', label: 'Notifications', glyph: '◫', Page: NotifPage },
  { id: 'search', label: 'Search', glyph: '⌕', Page: SearchPage },
  { id: 'downloader', label: 'Downloader', glyph: '⇩', Page: DownloaderPage },
  { id: 'dimmer', label: 'Screen dimmer', glyph: '☾', Page: DimmerPage },
  { id: 'system', label: 'System', glyph: '⚙', Page: SystemPage },
];
const PAGE_IDS = new Set(PAGES.map(p => p.id));
function askedPage() {
  try {
    const p = localStorage.getItem('pk-settings-page') || '';
    localStorage.removeItem('pk-settings-page');
    return PAGE_IDS.has(p) ? p : '';
  } catch {
    return '';
  }
}
function lastPage() {
  try {
    const p = localStorage.getItem('pk-settings-last') || '';
    return PAGE_IDS.has(p) ? p : 'look';
  } catch {
    return 'look';
  }
}

/* ───────────────────────── the app ───────────────────────── */
function App() {
  const [s, setS] = useState(getSettings);
  const [page, setPage] = useState(() => askedPage() || lastPage());
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(false);
  const findRef = useRef(null);
  const bodyRef = useRef(null);
  const panelRef = useRef(null);
  // see-through bars: glass under the window, unrolling with it (see
  // :root[data-see-through] .panel in styles.css)
  useEffect(() => {
    if (!s.seeThrough) glass.off();
  }, [s.seeThrough]);
  useGlassPiece(glass, 'panel', panelRef, { show: shown, active: !!s.seeThrough, grow: 'down', ms: 320, hideMs: 180 });
  useEffect(() => onSettings(n => setS(n)), []);
  useEffect(() => {
    try {
      localStorage.setItem('pk-settings-last', page);
    } catch {}
    bodyRef.current?.scrollTo(0, 0);
  }, [page]);
  useEffect(() => {
    requestAnimationFrame(() => setShown(true));
    bringForward();
  }, []);
  // closing: fade out, then the window is hidden (see hideWindow)
  const closing = useRef(null);
  const close = useCallback(() => {
    if (closing.current) return;
    setShown(false);
    closing.current = setTimeout(() => {
      closing.current = null;
      setQuery('');
      hideWindow();
    }, 200);
  }, []);
  // other widgets: "are you open?" / "show this page"
  useEffect(() => {
    if (!channel) return;
    const on = e => {
      const m = e.data || {};
      if (m.type === 'settings-ping') channel.postMessage({ type: 'settings-here' });
      else if (m.type === 'settings-show') {
        const p = askedPage() || m.page;
        if (PAGE_IDS.has(p)) {
          setQuery('');
          setPage(p);
        }
        clearTimeout(closing.current);
        closing.current = null;
        setShown(true);
        bringForward();
      }
    };
    channel.addEventListener('message', on);
    channel.postMessage({ type: 'settings-here' });
    return () => channel.removeEventListener('message', on);
  }, []);
  useEffect(() => {
    const key = e => {
      if (e.key === 'Escape') {
        if (query) setQuery('');
        else close();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        findRef.current?.focus();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [query, close]);

  const set = useCallback(patch => setSettings(patch), []);
  const q = query.trim().toLowerCase();
  const current = PAGES.find(p => p.id === page) || PAGES[0];
  return (
    <div ref={panelRef} className={'panel' + (shown ? ' shown' : '')}>
      <div className="title" onPointerDown={dragWindow}>
        <span className="title-name">Pane Killer</span>
        <span className="title-sep">/</span>
        <span className="title-page">{q ? 'Find' : current.label}</span>
        <button className="close" title="Close (Esc)" onClick={close}>
          ×
        </button>
      </div>
      <div className="main">
        <nav className="nav">
          <input
            ref={findRef}
            className="input find"
            placeholder="Find a setting"
            spellCheck={false}
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          {PAGES.map(p => (
            <button
              key={p.id}
              className={'nav-item' + (!q && p.id === page ? ' on' : '')}
              onClick={() => {
                setQuery('');
                setPage(p.id);
              }}
            >
              <span className="nav-glyph">{p.glyph}&#xFE0E;</span>
              {p.label}
            </button>
          ))}
        </nav>
        <div className="body" ref={bodyRef}>
          <Query.Provider value={q}>
            {q ? (
              <div className="found">
                {PAGES.map(p => (
                  <section key={p.id} className="page found-page">
                    <div className="page-name">{p.label}</div>
                    <p.Page s={s} set={set} />
                  </section>
                ))}
                <div className="nothing">Nothing matches “{query.trim()}”</div>
              </div>
            ) : (
              <section key={current.id} className="page">
                <current.Page s={s} set={set} />
              </section>
            )}
          </Query.Provider>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
