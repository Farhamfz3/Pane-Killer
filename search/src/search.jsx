// Source for the retro search (opens with the Windows key). Built into ../app.js.
import React, { useState, useEffect, useRef, useMemo, useCallback, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import * as zebar from 'https://esm.sh/zebar@3.0';
import { runHelper, lockDownPage, callHelper, makeLog } from '../../shared/life.js';
import { openSettingsWindow } from '../../shared/open-settings.js';
import { openTour } from '../../shared/open-tour.js';
import { openFeedback } from '../../shared/open-feedback.js';
import { makeGlass, rectOf, EASE } from '../../shared/glass.js';
import { getSettings, onSettings, num, ENGINES } from '../../shared/settings.js';
lockDownPage();
import { evaluate, convert, setRates, fmt, plain } from './calc.js';
import { EmojiPicker, SpellChecker, loadSpeller, spellerReady } from './tools.jsx';
import { ClipboardHistory } from './clipboard.jsx';
import {
  getTimers, onTimers, parseTimerQuery, addTimer, addStopwatch, toggleTimer, cancelTimer, addTime, resetStopwatch,
  elapsed, remaining, isDone, fmtClock, fmtDur, timerName,
} from '../../shared/timers.js';
import { YouTubeTool, initYouTube } from './youtube.jsx';

/* ───────────────────────── settings ───────────────────────── */
const SETTINGS = {
  filesShown: 6, // files listed under "All"
  filesShownFiltered: 30, // files listed under the "Files" tab
  appsShown: 6,
  recentCount: 8, // shown when the box is empty
  debounceMs: 110, // wait this long after typing before asking for files
  maxList: 420, // px, tallest the result list gets
  engine: ENGINES.google,
};
// the parts the settings window controls
const syncSettings = st => {
  SETTINGS.filesShown = Math.round(num(st.searchFiles, 1, 20, 6));
  SETTINGS.recentCount = Math.round(num(st.searchRecent, 0, 20, 8));
  SETTINGS.engine = ENGINES[st.searchEngine] || ENGINES.google;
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

const log = makeLog({ zebar, mode: 'search', tag: '[search]' });
window.addEventListener('error', e => !/ResizeObserver loop/.test(e.message) && log('ERROR ' + e.message + ' line ' + e.lineno));
window.addEventListener('unhandledrejection', e => log('ERROR (promise) ' + (e.reason?.message || e.reason)));

const WINDOW_TITLE = 'retro-search-' + Math.random().toString(36).slice(2, 10);
const HELPER_TOKEN = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
let helperPort = null;
async function helper(cmd, args = {}) {
  return callHelper(helperPort, HELPER_TOKEN, cmd, args);
}
// see-through bars: glass under the panel
const glass = makeGlass(helper);
const quiet = p => Promise.resolve(p).catch(() => {});
initYouTube(helper, m => log('youtube: ' + m), () => (helperPort ? `http://127.0.0.1:${helperPort}/${HELPER_TOKEN}/media/` : null));

const channel = (() => {
  try {
    return new BroadcastChannel('retro-bar');
  } catch {
    return null;
  }
})();

/* Next / Previous / Pause/Play: the top bar does it, with the same controls
   as its own media buttons (pressing the keyboard's media keys from here
   didn't reach the player: the search's own window caught them). If the bar
   doesn't answer, the media key is pressed as a fallback. */
let mediaReq = 0;
function mediaCommand(cmd) {
  const req = Date.now() + ':' + ++mediaReq;
  const fallback = () => quiet(helper('mediakey', { key: cmd }));
  if (!channel) return fallback();
  let done = false;
  const on = e => {
    if (e.data?.type !== 'media-cmd-ack' || e.data.req !== req) return;
    done = true;
    channel.removeEventListener('message', on);
    if (!e.data.ok) {
      log('media ' + cmd + ': the bar has no player to control; pressing the media key');
      fallback();
    }
  };
  channel.addEventListener('message', on);
  channel.postMessage({ type: 'media-cmd', cmd, req });
  setTimeout(() => {
    channel.removeEventListener('message', on);
    if (!done) {
      log('media ' + cmd + ': the bar didn\'t answer; pressing the media key');
      fallback();
    }
  }, 400);
}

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

/* Clipboard history: the helper keeps it (see ClipHistory in RetroBar.cs);
   it's told whether to, and says "CLIP" whenever something new is copied. */
const clipEvents = new EventTarget();
const clip = (op, args = {}) => helper('clip', { op, ...args });
function clipConfig() {
  if (!helperPort) return;
  const st = getSettings();
  clip('config', { on: st.clipHistory !== false, max: Math.round(num(st.clipMax, 5, 200, 50)) }).catch(e => log('clipboard history: ' + (e?.message || e)));
}
onSettings((n, b) => {
  if (n.clipHistory !== b.clipHistory || n.clipMax !== b.clipMax) clipConfig();
});
channel?.addEventListener('message', e => {
  if (e.data?.type !== 'clip-clear') return;
  clip('clear').then(
    () => (log('clipboard history cleared (from settings)'), clipEvents.dispatchEvent(new Event('changed'))),
    e2 => log('clipboard history: clear failed: ' + (e2?.message || e2)),
  );
});

// The helper tells us when the Windows key was tapped on its own.
function useHelper(onWinKey) {
  const [ready, setReady] = useState(false);
  const cb = useRef(onWinKey);
  cb.current = onWinKey;
  useEffect(() => {
    if (!HELPER_PATH) return log('no widget path; helper not started');
    return runHelper({
      zebar,
      mode: 'search',
      path: HELPER_PATH,
      title: WINDOW_TITLE,
      token: HELPER_TOKEN,
      log,
      tauriWin,
      shrinkWhenParked: true,
      onPort: port => {
        helperPort = port;
        setReady(true);
        clipConfig();
      },
      onExit: () => {
        helperPort = null;
        setReady(false);
      },
      onLine: line => {
        if (line === 'WINKEY') cb.current?.();
        else if (line === 'CLIP') clipEvents.dispatchEvent(new Event('changed'));
      },
    });
  }, []);
  return ready;
}

/* ───────────────────────── matching ───────────────────────── */
const splitWords = t => t.split(/[\s\-_.()[\]&+,]+/).filter(Boolean);
const acronym = t => {
  // "Visual Studio Code" -> vsc, "OneNote" -> on
  const parts = t.replace(/([a-z])([A-Z])/g, '$1 $2');
  return splitWords(parts.toLowerCase())
    .map(w => w[0])
    .join('');
};

/** 0 = no match; higher = better. Also returns where it matched. */
function match(text, query, loose = true) {
  if (!text) return 0;
  const t = text.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  if (t === q) return 100;
  if (t.startsWith(q)) return 88 - Math.min(14, (t.length - q.length) * 0.4);
  const words = splitWords(t);
  if (words.some(w => w.startsWith(q))) return 74 - Math.min(10, (t.length - q.length) * 0.25);
  const qw = q.split(/\s+/);
  if (qw.length > 1 && qw.every(x => words.some(w => w.startsWith(x)))) return 68;
  if (loose && q.length >= 2 && acronym(text).startsWith(q)) return 62;
  if (!loose) return 0; // keyword lists only match on word starts
  const i = t.indexOf(q);
  if (i >= 0) return 48 - Math.min(10, i * 0.5);
  if (qw.length > 1 && qw.every(x => t.includes(x))) return 40;
  if (q.length >= 3) {
    let j = 0;
    for (const ch of t) if (ch === q[j]) j++;
    if (j === q.length) return 16;
  }
  return 0;
}

// Bold the part of a name the query matched.
function Highlight({ text, query }) {
  const q = query.trim().toLowerCase();
  if (!q || !text) return text || null;
  const i = text.toLowerCase().indexOf(q);
  if (i < 0) {
    // highlight word starts for multi-word / acronym matches
    const qs = q.split(/\s+/);
    const parts = text.split(/(\s+)/);
    return parts.map((p, k) => {
      const hit = qs.find(x => p.toLowerCase().startsWith(x));
      return hit ? (
        <React.Fragment key={k}>
          <b>{p.slice(0, hit.length)}</b>
          {p.slice(hit.length)}
        </React.Fragment>
      ) : (
        p
      );
    });
  }
  return (
    <>
      {text.slice(0, i)}
      <b>{text.slice(i, i + q.length)}</b>
      {text.slice(i + q.length)}
    </>
  );
}

/* ───────────────────────── learning ───────────────────────── */
// Remembers what you open and what you typed to get there, so the same few
// letters bring it straight to the top next time.
const learn = {
  data: store.get('learn', { items: {} }),
  save() {
    store.set('learn', this.data);
  },
  record(item, query) {
    if (!item.learnKey) return;
    const q = (query || '').trim().toLowerCase();
    const e = this.data.items[item.learnKey] || { n: 0, t: 0, p: {}, d: null };
    e.n++;
    e.t = Date.now();
    e.d = item.learnData || e.d;
    // every prefix of what you typed now points at this item
    for (let k = 1; k <= Math.min(q.length, 16); k++) {
      const p = q.slice(0, k);
      e.p[p] = (e.p[p] || 0) + 1;
    }
    this.data.items[item.learnKey] = e;
    const keys = Object.keys(this.data.items);
    if (keys.length > 500) {
      keys
        .sort((a, b) => this.weight(this.data.items[a]) - this.weight(this.data.items[b]))
        .slice(0, keys.length - 450)
        .forEach(k => delete this.data.items[k]);
    }
    this.save();
  },
  weight(e) {
    if (!e) return 0;
    const days = (Date.now() - e.t) / 86400000;
    return Math.log2(1 + e.n) * (days < 1 ? 1 : days < 7 ? 0.8 : days < 30 ? 0.55 : 0.3);
  },
  boost(key, query) {
    const e = this.data.items[key];
    if (!e) return 0;
    const q = query.trim().toLowerCase();
    let b = Math.min(18, this.weight(e) * 6);
    const hits = q && e.p[q];
    if (hits) {
      // how often this query led here compared to everything else it led to
      let total = 0;
      for (const x of Object.values(this.data.items)) total += x.p[q] || 0;
      b += 30 + 40 * (hits / total);
    }
    return b;
  },
  forget(key) {
    delete this.data.items[key];
    this.save();
  },
  clear() {
    this.data = { items: {} };
    this.save();
  },
  recent(n) {
    return Object.entries(this.data.items)
      .sort((a, b) => this.weight(b[1]) - this.weight(a[1]) || b[1].t - a[1].t)
      .slice(0, n);
  },
};

/* ───────────────────────── icons ───────────────────────── */
const ICON_EXT_UNIQUE = /\.(exe|lnk|ico|url|appref-ms|msc|cpl|scr)$/i;
const iconKeyFor = (path, dir) => {
  if (dir) return 'dir';
  if (!path || /^shell:|^ms-|^https?:/i.test(path) || ICON_EXT_UNIQUE.test(path)) return 'p:' + (path || '').toLowerCase();
  const ext = /\.[^.\\/]+$/.exec(path);
  return ext ? 'x:' + ext[0].toLowerCase() : 'p:' + path.toLowerCase();
};
const iconCache = new Map(Object.entries(store.get('icons', {})));
const iconWaiters = new Map();
let iconSaveTimer = null;
const iconQueue = [];
let iconBusy = 0;
function pumpIcons() {
  while (iconBusy < 4 && iconQueue.length && helperPort) {
    const { key, path } = iconQueue.shift();
    iconBusy++;
    helper('icon', { path, size: 48 })
      .then(r => r?.icon || '')
      .catch(() => '')
      .then(icon => {
        iconBusy--;
        iconCache.set(key, icon);
        // (a long session of file searches shouldn't keep every icon)
        if (iconCache.size > 800) for (const k of [...iconCache.keys()].slice(0, 200)) iconCache.delete(k);
        (iconWaiters.get(key) || []).forEach(f => f(icon));
        iconWaiters.delete(key);
        clearTimeout(iconSaveTimer);
        iconSaveTimer = setTimeout(() => {
          const entries = [...iconCache.entries()].filter(([, v]) => v).slice(-300);
          store.set('icons', Object.fromEntries(entries));
        }, 1500);
        pumpIcons();
      });
  }
}
function useIcon(path, dir) {
  const key = path ? iconKeyFor(path, dir) : null;
  const [icon, setIcon] = useState(() => (key ? iconCache.get(key) : null));
  useEffect(() => {
    if (!key) return;
    if (iconCache.has(key)) return setIcon(iconCache.get(key));
    let alive = true;
    const done = v => alive && setIcon(v);
    if (!iconWaiters.has(key)) {
      iconWaiters.set(key, []);
      iconQueue.push({ key, path });
    }
    iconWaiters.get(key).push(done);
    pumpIcons();
    return () => {
      alive = false;
    };
  }, [key]);
  return icon;
}

function Icon({ item, big }) {
  const fromPath = useIcon(item.iconPath, item.kind === 'dir');
  const src = item.iconData || fromPath;
  if (src) return <img className={'ico' + (big ? ' big' : '')} src={src} draggable="false" />;
  return <span className={'ico glyph' + (big ? ' big' : '')}>{item.glyph || (item.name || '?').slice(0, 1)}</span>;
}

/* ───────────────────────── built-in commands ───────────────────────── */
const SETTINGS_PAGES = [
  ['Display', 'display', 'screen resolution brightness scale monitor'],
  ['Night light', 'nightlight', 'blue light warm'],
  ['Sound', 'sound', 'audio volume speakers microphone output input'],
  ['Bluetooth & devices', 'bluetooth', 'pair headphones mouse controller'],
  ['Wi-Fi', 'network-wifi', 'wireless internet network'],
  ['Network & internet', 'network', 'ethernet vpn proxy'],
  ['Installed apps', 'appsfeatures', 'uninstall programs remove'],
  ['Default apps', 'defaultapps', 'open with browser'],
  ['Startup apps', 'startupapps', 'boot launch on start'],
  ['Windows Update', 'windowsupdate', 'updates patch'],
  ['Personalization', 'personalization', 'theme look'],
  ['Background', 'personalization-background', 'wallpaper desktop'],
  ['Colors', 'personalization-colors', 'dark mode light mode accent'],
  ['Power & battery', 'powersleep', 'battery saver sleep power mode'],
  ['Storage', 'storagesense', 'disk space cleanup'],
  ['Mouse', 'mousetouchpad', 'pointer cursor speed scroll'],
  ['Touchpad', 'devices-touchpad', 'gestures trackpad'],
  ['Keyboard & typing', 'typing', 'keyboard autocorrect'],
  ['Language & region', 'regionlanguage', 'keyboard layout input'],
  ['Date & time', 'dateandtime', 'clock timezone'],
  ['Notifications', 'notifications', 'alerts do not disturb focus'],
  ['Privacy & security', 'privacy', 'permissions camera location'],
  ['Accounts', 'yourinfo', 'user profile sign in password'],
  ['Clipboard', 'clipboard', 'history copy paste'],
  ['Gaming', 'gaming-gamebar', 'game bar xbox capture'],
  ['Graphics', 'display-advancedgraphics', 'gpu performance'],
  ['Printers & scanners', 'printers', 'print'],
  ['About this PC', 'about', 'system info specs rename pc'],
].map(([name, page, words]) => ({
  key: 'set:' + page,
  kind: 'setting',
  name,
  sub: 'Settings',
  glyph: '⚙',
  words: 'settings ' + words,
  path: 'ms-settings:' + page,
  learnKey: 'set:' + page,
}));

// confirm: these ask "press Enter again" first
const COMMANDS = [
  ['lock', 'Lock', 'lock screen', '◰', { power: 'lock' }],
  ['sleep', 'Sleep', 'suspend standby', '☾', { power: 'sleep', confirm: true }],
  ['hibernate', 'Hibernate', 'hibernate deep sleep suspend to disk', '❄\uFE0E', { power: 'hibernate', confirm: true }],
  ['restart', 'Restart', 'reboot', '↻', { power: 'restart', confirm: true }],
  ['shutdown', 'Shut down', 'shutdown power off turn off', '⏻', { power: 'shutdown', confirm: true }],
  ['signout', 'Sign out', 'log off logout log out', '⇥', { power: 'signout', confirm: true }],
  ['emptybin', 'Empty Recycle Bin', 'trash delete clear', '⌫', { cmd: 'emptybin', confirm: true }],
  ['playpause', 'Pause/Play', 'pause play resume stop music media song track spotify playback toggle', '⏯\uFE0E', { media: 'playpause' }],
  ['next', 'Next', 'next skip forward song track music media', '⏭\uFE0E', { media: 'next' }],
  ['prev', 'Previous', 'previous back prev last rewind song track music media', '⏮\uFE0E', { media: 'prev' }],
  ['showdesktop', 'Show desktop', 'show desktop minimize all windows hide windows win d peek', '▭', { pk: 'desktop' }],
  ['blackout', 'Blackout', 'blackout black screen screen off turn off display dark oled', '■', { pk: 'blackout' }],
  ['blackoutawake', 'Blackout and stay awake', 'blackout black screen stay awake keep awake no sleep screen off display oled', '■', { pk: 'blackout-awake' }],
  ['bin', 'Recycle Bin', 'trash', '♲', { shell: 'bin' }],
  ['downloads', 'Downloads', 'downloads folder', '⇩', { shell: 'downloads' }],
  ['taskmgr', 'Task Manager', 'processes kill cpu memory', '▤', { run: 'taskmgr.exe' }],
  ['control', 'Control Panel', 'classic settings', '▦', { run: 'control.exe' }],
  ['settings', 'Settings', 'windows settings preferences', '⚙', { run: 'ms-settings:' }],
  ['pksettings', 'Pane Killer settings', 'pane killer settings preferences customize customise options top bar dock pill layout look accent', '⚙', { pk: 'settings' }],
  ['pkfeedback', 'Send feedback about Pane Killer', 'feedback report bug problem issue idea suggestion send contact developer broken', '✉', { pk: 'feedback' }],
  ['pktour', 'Pane Killer welcome tour', 'welcome tour tutorial guide help intro introduction how to use pane killer getting started setup', '★', { pk: 'tour' }],
  ['pknew', 'What’s new in Pane Killer', 'whats new what’s new patch notes changelog release version pane killer', '✦', { pk: 'whatsnew' }],
  ['pkupdate', 'Update Pane Killer', 'update updates upgrade check for updates new version download install pane killer', '⇧', { pk: 'update' }],
  ['startmenu', 'Windows Start menu', 'start menu all apps', '⊞', { cmd: 'startmenu' }],
  ['emoji', 'Emoji picker', 'emoji emojis emoticon emoticons smiley smileys face faces picker', '☺', { view: 'emoji' }],
  ['clipboard', 'Clipboard history', 'clipboard clip clips history copied copy paste pasted cb', '⧉', { view: 'clipboard' }],
  ['spell', 'Spell checker', 'spell spelling spellcheck spell checker dictionary correct word typo', '✓', { view: 'spell' }],
  ['youtube', 'Downloader', 'downloader download youtube yt pixabay myinstants instants sound sounds effects sfx meme soundboard stock footage green screen video videos mp3 mp4 music song clip ytdl yt-dlp', '⇩', { view: 'youtube' }],
  ['addcustom', 'Add custom entry…', 'new shortcut custom launcher', '+', { view: 'edit' }],
  ['customs', 'Custom entries…', 'manage shortcuts custom edit', '☰', { view: 'customs' }],
  ['reindex', 'Rebuild file index', 'refresh files rescan', '⟳', { cmd: 'reindex' }],
  ['clearhist', 'Clear search history', 'forget learning reset', '⌧', { clear: true, confirm: true }],
].map(([id, name, words, glyph, act]) => ({
  key: 'cmd:' + id,
  kind: 'cmd',
  name,
  sub: act.media ? 'Media' : 'System',
  glyph,
  words,
  act,
  learnKey: 'cmd:' + id,
}));
const BUILTINS = [...COMMANDS, ...SETTINGS_PAGES];

const looksLikeUrl = q =>
  /^https?:\/\/\S+$/i.test(q) || /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|org|net|io|dev|ca|co|uk|gg|tv|app|ai|me|edu|gov|info|xyz|de|fr|jp)(\/\S*)?$/i.test(q);

/* ───────────────────────── results ───────────────────────── */
const GROUP_LABEL = {
  answer: 'Answer',
  top: 'Top hit',
  recent: 'Recent',
  apps: 'Apps',
  custom: 'Your shortcuts',
  system: 'System',
  files: 'Files',
  folders: 'Folders',
  web: 'Web',
};

const appItem = a => ({
  key: 'app:' + a.id,
  kind: 'app',
  name: a.name,
  sub: 'App',
  id: a.id,
  lnk: a.lnk || null,
  path: 'shell:AppsFolder\\' + a.id,
  iconPath: a.lnk || 'shell:AppsFolder\\' + a.id,
  learnKey: 'app:' + a.id,
  learnData: { kind: 'app', name: a.name, id: a.id, lnk: a.lnk || null },
});
// "C:\Users\me\Documents\a\b\c" -> "~\Documents\…\b\c" so the end stays visible
function shortPath(p, max = 62) {
  let s = p.replace(/^[a-z]:\\users\\[^\\]+/i, '~');
  if (s.length <= max) return s;
  const parts = s.split('\\');
  let tail = parts.pop();
  while (parts.length > 1 && (parts[0] + '\\…\\' + parts[parts.length - 1] + '\\' + tail).length <= max) tail = parts.pop() + '\\' + tail;
  return parts[0] + '\\…\\' + tail;
}
const fileItem = f => ({
  key: 'file:' + f.path,
  kind: f.dir ? 'dir' : 'file',
  name: f.name,
  sub: shortPath(f.path.replace(/\\[^\\]*$/, '') || f.path),
  path: f.path,
  iconPath: f.path,
  learnKey: 'file:' + f.path.toLowerCase(),
  learnData: { kind: f.dir ? 'dir' : 'file', name: f.name, path: f.path },
});
const customItem = c => ({
  key: 'custom:' + c.id,
  kind: 'custom',
  name: c.name,
  sub: shortPath(c.path),
  path: c.path,
  words: c.keywords || '',
  custom: c,
  iconPath: c.iconMode === 'file' || !c.iconMode ? c.path : null,
  iconData: c.iconMode === 'image' ? c.image : null,
  glyph: c.iconMode === 'glyph' ? c.glyph : null,
  learnKey: 'custom:' + c.id,
});

function buildResults({ query, filter, apps, customs, files, rates }) {
  const raw = query.trim();
  // prefixes: "? cats" = web, "/ report" = files, "> lock" = system
  let q = raw;
  let only = filter;
  if (/^\?\s*/.test(raw)) (only = 'web'), (q = raw.replace(/^\?\s*/, ''));
  else if (/^\/\s*/.test(raw) && raw.length > 1) (only = 'files'), (q = raw.replace(/^\/\s*/, ''));
  else if (/^>\s*/.test(raw)) (only = 'system'), (q = raw.replace(/^>\s*/, ''));

  const groups = [];
  const push = (id, items) => items.length && groups.push({ id, items });

  if (!q) {
    if (only === 'system') {
      push('system', BUILTINS.slice(0, 16));
      return { groups, q };
    }
    // nothing typed: what you use most
    const items = [];
    for (const [key, e] of SETTINGS.recentCount > 0 ? learn.recent(SETTINGS.recentCount * 2) : []) {
      let it = null;
      if (key.startsWith('app:')) {
        const a = apps.find(x => 'app:' + x.id === key);
        if (a) it = appItem(a);
      } else if (key.startsWith('file:') && e.d) it = fileItem({ name: e.d.name, path: e.d.path, dir: e.d.kind === 'dir' });
      else if (key.startsWith('custom:')) {
        const c = customs.find(x => 'custom:' + x.id === key);
        if (c) it = customItem(c);
      } else it = BUILTINS.find(b => b.learnKey === key) || null;
      if (it && (only === 'all' || (only === 'apps' && it.kind !== 'file' && it.kind !== 'dir') || (only === 'files' && (it.kind === 'file' || it.kind === 'dir'))))
        items.push(it);
      if (items.length >= SETTINGS.recentCount) break;
    }
    push('recent', items);
    return { groups, q };
  }

  // answers: math / conversions
  if (only === 'all') {
    const conv = convert(q);
    if (conv) {
      groups.push({
        id: 'answer',
        items: [
          {
            key: 'conv',
            kind: 'convert',
            name: conv.pending ? 'getting exchange rates…' : fmt(conv.value) + ' ' + conv.to,
            sub: fmt(conv.input) + ' ' + conv.from + ' =',
            copy: conv.pending ? null : plain(conv.value),
            glyph: '⇄',
          },
        ],
      });
    } else {
      const calc = evaluate(q);
      if (calc)
        groups.push({
          id: 'answer',
          items: [{ key: 'calc', kind: 'calc', name: fmt(calc.value), sub: q.replace(/=\s*$/, '') + ' =', copy: plain(calc.value), glyph: '=' }],
        });
    }
  }

  // "emoji fire" / "spell recieve": straight to the tool, already searching
  if (only === 'all') {
    const em = /^(?:emoji|emojis|emoticon)\s+(.+)$/i.exec(q);
    if (em)
      groups.push({
        id: 'answer',
        items: [{ key: 'tool:emoji', kind: 'cmd', name: 'Emoji: “' + em[1] + '”', sub: 'Emoji picker', glyph: '☺', act: { view: 'emoji', seed: em[1] } }],
      });
    // "timer 5m pizza", "5 min timer", "stopwatch": start one
    const tq = parseTimerQuery(q);
    if (tq) {
      const ends = tq.kind === 'timer' ? new Date(Date.now() + tq.dur).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
      groups.push({
        id: 'answer',
        items: [
          {
            key: 'timer:new',
            kind: 'timer',
            name: tq.kind === 'timer' ? 'Start a ' + fmtDur(tq.dur) + ' timer' : 'Start a stopwatch',
            sub: (tq.label ? '“' + tq.label + '” · ' : '') + (tq.kind === 'timer' ? 'rings at ' + ends : 'shows on the pill'),
            glyph: tq.kind === 'timer' ? '⧗' : '◷',
            act: { timer: 'new', ...tq },
          },
        ],
      });
    }
    // "timer" / "timers" / "stopwatch": the ones going now
    if (/^(?:timers?|stopwatch(?:es)?|sw|alarm)$/i.test(q)) {
      const now = Date.now();
      const items = getTimers().map(t => {
        const done = isDone(t);
        const clock = done ? "time's up" : t.kind === 'timer' ? fmtClock(remaining(t, now), true) + ' left' : fmtClock(elapsed(t, now));
        return {
          key: 'timer:' + t.id,
          kind: 'timer',
          name: timerName(t) + ' · ' + clock,
          sub: done ? 'Timer · ↵ dismiss' : (t.running ? '↵ pause' : 'paused · ↵ go on') + ' · right-click more',
          glyph: t.kind === 'timer' ? '⧗' : '◷',
          act: { timer: done ? 'cancel' : 'toggle', id: t.id, kind: t.kind },
        };
      });
      if (items.length) groups.push({ id: 'answer', items });
      else if (/^timers?$/i.test(q))
        groups.push({
          id: 'answer',
          items: [{ key: 'timer:help', kind: 'timer', name: 'No timers going', sub: 'Type “timer 5m” or “timer 10 min pizza”, or “stopwatch”', glyph: '⧗', act: { timer: 'none' } }],
        });
    }
    // "clip" on its own opens the history; "clip zoom link" opens it searching
    const cbm = /^(?:clip|clips|clipboard|cb|paste)(?:\s+(.+))?$/i.exec(q);
    if (cbm)
      groups.push({
        id: 'answer',
        items: [
          {
            key: 'tool:clipboard',
            kind: 'cmd',
            name: cbm[1] ? 'Clipboard: “' + cbm[1] + '”' : 'Clipboard history',
            sub: cbm[1] ? 'Clipboard history' : 'What you copied lately',
            glyph: '⧉',
            act: { view: 'clipboard', seed: cbm[1] || '' },
          },
        ],
      });
    const ytm = /^(?:yt|youtube|dl|download|downloader|sfx|pixabay|myinstants)\s+(.+)$/i.exec(q);
    if (ytm)
      groups.push({
        id: 'answer',
        items: [{ key: 'tool:youtube', kind: 'cmd', name: 'Downloader: “' + ytm[1] + '”', sub: 'YouTube · Pixabay · MyInstants', glyph: '⇩', act: { view: 'youtube', seed: ytm[1] } }],
      });
    const spm = /^(?:spell|spelling|spellcheck|spell check)\s+(.+)$/i.exec(q);
    if (spm) {
      const items = [];
      const sp = spellerReady();
      if (sp) {
        const words = spm[1].trim().split(/\s+/);
        const best = words.length > 1 ? sp.correctPhrase(spm[1]) || spm[1] : sp.suggest(spm[1], 1)[0]?.word;
        if (best) items.push({ key: 'spell:best', kind: 'calc', name: best, sub: spm[1] + ' →', copy: best, glyph: '✓' });
      }
      items.push({ key: 'tool:spell', kind: 'cmd', name: 'Spell check “' + spm[1] + '”', sub: 'Spell checker', glyph: '✓', act: { view: 'spell', seed: spm[1] } });
      groups.push({ id: 'answer', items });
    }
  }

  const score = (it, base) => base + learn.boost(it.learnKey, raw);
  const ranked = [];
  if (only === 'all' || only === 'apps') {
    const a = [];
    for (const app of apps) {
      const m = match(app.name, q);
      if (m) a.push({ ...appItem(app), score: score(appItem(app), m) });
    }
    a.sort((x, y) => y.score - x.score);
    ranked.push(['apps', a.slice(0, only === 'apps' ? 30 : SETTINGS.appsShown)]);
    const c = [];
    for (const cu of customs) {
      const m = Math.max(match(cu.name, q), match(cu.keywords || '', q, false) * 0.9);
      if (m) c.push({ ...customItem(cu), score: score(customItem(cu), m + 6) });
    }
    c.sort((x, y) => y.score - x.score);
    ranked.push(['custom', c]);
  }
  if (only === 'all' || only === 'apps' || only === 'system') {
    const s = [];
    for (const b of BUILTINS) {
      const m = Math.max(match(b.name, q), match(b.words, q, false) * 0.7);
      if (m >= 20) s.push({ ...b, score: score(b, m - 4) });
    }
    s.sort((x, y) => y.score - x.score);
    ranked.push(['system', s.slice(0, only === 'all' ? 5 : 30)]);
  }
  if (only === 'all' || only === 'files') {
    const list = files && files.q === q ? files.list : [];
    const seen = new Set();
    const f = [];
    // files you opened before show up right away, before the index answers
    for (const [key, e] of Object.entries(learn.data.items)) {
      if (!key.startsWith('file:') || !e.d) continue;
      const m = match(e.d.name, q);
      if (m) {
        const it = fileItem({ name: e.d.name, path: e.d.path, dir: e.d.kind === 'dir' });
        seen.add(it.key.toLowerCase());
        f.push({ ...it, score: score(it, m) });
      }
    }
    list.forEach((x, i) => {
      const it = fileItem(x);
      if (seen.has(it.key.toLowerCase())) return;
      seen.add(it.key.toLowerCase());
      f.push({ ...it, score: score(it, Math.max(match(x.name, q), 20) - 6 - i * 0.3) });
    });
    f.sort((x, y) => y.score - x.score);
    const max = only === 'files' ? SETTINGS.filesShownFiltered : SETTINGS.filesShown;
    ranked.push(['folders', f.filter(x => x.kind === 'dir').slice(0, only === 'files' ? max : 3)]);
    ranked.push(['files', f.filter(x => x.kind === 'file').slice(0, max)]);
  }

  // The single best match goes on top. Apps (and your shortcuts and
  // Windows' own pages) come first: if one of them really matches (at least
  // the words contain what you typed), it's the top hit even when a file or
  // folder scores higher. Files and folders only win when no app does.
  let best = null;
  const APPISH = ['apps', 'custom', 'system'];
  for (const [id, items] of ranked) {
    if (!APPISH.includes(id)) continue;
    for (const it of items) if (it.score >= 40 && (!best || it.score > best.score)) best = it;
  }
  if (!best) for (const [, items] of ranked) for (const it of items) if (!best || it.score > best.score) best = it;
  if (best && best.score >= 30 && only === 'all') {
    groups.push({ id: 'top', items: [{ ...best, top: true }] });
    for (const r of ranked) r[1] = r[1].filter(x => x.key !== best.key);
  }
  const order = ['apps', 'custom', 'system', 'folders', 'files'];
  for (const id of order) {
    const r = ranked.find(x => x[0] === id);
    if (r) push(id, r[1]);
  }

  if (only === 'all' || only === 'web') {
    const web = [];
    if (looksLikeUrl(q))
      web.push({ key: 'url', kind: 'web', name: 'Open ' + q, sub: 'Website', glyph: '↗', path: /^https?:/i.test(q) ? q : 'https://' + q });
    web.push({ key: 'web:g', kind: 'web', name: q, sub: 'Search ' + SETTINGS.engine.label, glyph: '⌕', path: SETTINGS.engine.url + encodeURIComponent(q) });
    if (only === 'web') {
      web.push({ key: 'web:yt', kind: 'web', name: q, sub: 'Search YouTube', glyph: '▶', path: 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q) });
      web.push({ key: 'web:wiki', kind: 'web', name: q, sub: 'Search Wikipedia', glyph: 'W', path: 'https://en.wikipedia.org/w/index.php?search=' + encodeURIComponent(q) });
      web.push({ key: 'web:maps', kind: 'web', name: q, sub: 'Search Maps', glyph: '⌖', path: 'https://www.google.com/maps/search/' + encodeURIComponent(q) });
    }
    push('web', web);
  }
  return { groups, q };
}

/* ───────────────────────── context menu ───────────────────────── */
function menuFor(item) {
  const m = [];
  const path = item.kind === 'app' ? item.lnk : item.path;
  const isFsPath = p => p && /^[a-z]:\\|^\\\\/i.test(p);
  switch (item.kind) {
    case 'calc':
    case 'convert':
      if (item.copy) m.push(['copy', 'Copy result', '⧉'], ['copyfull', 'Copy as “' + item.sub + ' …”', '⧉']);
      return m;
    case 'web':
      return [
        ['open', 'Open in browser', '↗'],
        ['copylink', 'Copy link', '⧉'],
      ];
    case 'timer':
      if (!item.act.id) return m;
      if (item.act.timer === 'toggle') m.push(['open', item.sub.startsWith('↵ pause') ? 'Pause' : 'Go on', '↵']);
      if (item.act.kind === 'timer') m.push(['timerplus', 'One more minute', '+']);
      else m.push(['timerreset', 'Back to 0:00', '↺']);
      m.push(['timercancel', item.act.timer === 'cancel' ? 'Dismiss' : 'Cancel', '✕']);
      return m;
    case 'cmd':
    case 'setting':
      m.push(['open', 'Open', '↵']);
      if (learn.data.items[item.learnKey]) m.push(['forget', 'Remove from history', '⌧']);
      return m;
  }
  m.push(['open', item.kind === 'dir' ? 'Open folder' : 'Open', '↵']);
  if (item.kind !== 'dir') m.push(['admin', 'Run as administrator', '⛨']);
  if (item.kind === 'file' || item.kind === 'custom') m.push(['openas', 'Open with…', '⇢']);
  if (isFsPath(path)) m.push(['location', 'Open file location', '⌂']);
  m.push('-');
  if (path) m.push(['copypath', 'Copy path', '⧉']);
  m.push(['pin', 'Pin to dock', '⚲']);
  if (item.kind === 'custom') {
    m.push(['edit', 'Edit shortcut…', '✎'], ['remove', 'Delete shortcut', '✕']);
  } else if (item.kind !== 'dir' || isFsPath(path)) {
    m.push(['addcustom', 'Add as custom shortcut…', '+']);
  }
  if (isFsPath(path)) m.push(['props', 'Properties', 'ⓘ']);
  if (item.kind === 'app') m.push(['uninstall', 'Uninstall…', '⌫']);
  if (learn.data.items[item.learnKey]) m.push('-', ['forget', 'Remove from history', '⌧']);
  return m;
}

function ContextMenu({ menu, onPick, onClose }) {
  const [sel, setSel] = useState(-1);
  const ref = useRef(null);
  const entries = menu.entries;
  const actionable = entries.map((e, i) => (e === '-' ? -1 : i)).filter(i => i >= 0);
  useEffect(() => {
    const key = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const pos = actionable.indexOf(sel);
        const next = e.key === 'ArrowDown' ? (pos + 1) % actionable.length : (pos - 1 + actionable.length) % actionable.length;
        setSel(actionable[pos < 0 ? 0 : next]);
      } else if (e.key === 'Enter' && sel >= 0) {
        e.preventDefault();
        e.stopPropagation();
        onPick(entries[sel][0]);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [sel, entries]);
  // keep inside the panel
  const [pos, setPos] = useState({ left: menu.x, top: menu.y, ready: false });
  useLayoutEffect(() => {
    const el = ref.current;
    const host = el?.offsetParent;
    if (!el || !host) return;
    const left = Math.max(6, Math.min(menu.x, host.clientWidth - el.offsetWidth - 6));
    const top = Math.max(6, Math.min(menu.y, host.clientHeight - el.offsetHeight - 6));
    setPos({ left, top, ready: true });
  }, [menu]);
  return (
    <div
      className={'ctx' + (pos.ready ? ' in' : '')}
      ref={ref}
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={e => e.stopPropagation()}
      onContextMenu={e => e.preventDefault()}
    >
      {entries.map((e, i) =>
        e === '-' ? (
          <div key={i} className="ctx-sep" />
        ) : (
          <div
            key={e[0]}
            className={'ctx-item' + (sel === i ? ' sel' : '') + (e[0] === 'remove' || e[0] === 'uninstall' ? ' danger' : '')}
            onMouseEnter={() => setSel(i)}
            onClick={() => onPick(e[0])}
          >
            <span className="ctx-ico">{e[2]}</span>
            {e[1]}
          </div>
        ),
      )}
    </div>
  );
}

/* ───────────────────────── custom shortcut editor ───────────────────────── */
function Editor({ initial, onSave, onCancel, pick, readImage }) {
  const [name, setName] = useState(initial?.name || '');
  const [path, setPath] = useState(initial?.path || '');
  const [keywords, setKeywords] = useState(initial?.keywords || '');
  const [iconMode, setIconMode] = useState(initial?.iconMode || 'file');
  const [glyph, setGlyph] = useState(initial?.glyph || '★');
  const [image, setImage] = useState(initial?.image || null);
  const nameRef = useRef(null);
  useEffect(() => {
    setTimeout(() => nameRef.current?.focus(), 60);
  }, []);
  const preview = { kind: 'custom', name: name || '?', iconPath: iconMode === 'file' ? path : null, iconData: iconMode === 'image' ? image : null, glyph: iconMode === 'glyph' ? glyph : null };
  const browse = async () => {
    const p = await pick('All files|*.*|Programs|*.exe;*.lnk;*.bat;*.cmd;*.ps1;*.url');
    if (p) {
      setPath(p);
      if (!name) setName(p.replace(/^.*\\/, '').replace(/\.(exe|lnk|url|bat|cmd)$/i, ''));
    }
  };
  const browseImage = async () => {
    const p = await pick('Images|*.png;*.jpg;*.jpeg;*.gif;*.bmp;*.ico;*.webp');
    if (!p) return;
    const data = await readImage(p);
    if (data) {
      setImage(data);
      setIconMode('image');
    }
  };
  const ok = name.trim() && path.trim();
  const save = () =>
    ok &&
    onSave({
      id: initial?.id || Math.random().toString(36).slice(2, 10),
      name: name.trim(),
      path: path.trim().replace(/^"(.*)"$/, '$1'),
      keywords: keywords.trim(),
      iconMode,
      glyph,
      image: iconMode === 'image' ? image : null,
    });
  const onKey = e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <div className="editor" onKeyDown={onKey}>
      <div className="ed-head">
        <span className="ed-title">{initial?.id ? 'Edit shortcut' : 'New shortcut'}</span>
        <Icon item={preview} big />
      </div>
      <label className="ed-row">
        <span>Name</span>
        <input ref={nameRef} value={name} onChange={e => setName(e.target.value)} placeholder="What you'll type" spellCheck={false} />
      </label>
      <label className="ed-row">
        <span>Path</span>
        <input value={path} onChange={e => setPath(e.target.value)} placeholder="C:\path\to\file, folder, or a link" spellCheck={false} />
        <button className="btn" onClick={browse}>
          Browse…
        </button>
      </label>
      <label className="ed-row">
        <span>Also</span>
        <input value={keywords} onChange={e => setKeywords(e.target.value)} placeholder="extra words that find it (optional)" spellCheck={false} />
      </label>
      <div className="ed-row">
        <span>Icon</span>
        <div className="seg">
          <button className={iconMode === 'file' ? 'on' : ''} onClick={() => setIconMode('file')}>
            From file
          </button>
          <button className={iconMode === 'image' ? 'on' : ''} onClick={browseImage}>
            Image…
          </button>
          <button className={iconMode === 'glyph' ? 'on' : ''} onClick={() => setIconMode('glyph')}>
            Symbol
          </button>
        </div>
        {iconMode === 'glyph' && (
          <input className="glyph-in" value={glyph} maxLength={2} onChange={e => setGlyph(e.target.value)} />
        )}
      </div>
      <div className="ed-actions">
        <button className="btn ghost" onClick={onCancel}>
          Cancel <kbd>esc</kbd>
        </button>
        <button className={'btn primary' + (ok ? '' : ' off')} onClick={save}>
          Save <kbd>↵</kbd>
        </button>
      </div>
    </div>
  );
}

function CustomList({ customs, onEdit, onDelete, onAdd, onBack }) {
  useEffect(() => {
    const key = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onBack();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="editor">
      <div className="ed-head">
        <span className="ed-title">Your shortcuts</span>
        <button className="btn" onClick={onAdd}>
          + New
        </button>
      </div>
      <div className="cust-list">
        {!customs.length && <div className="empty">No shortcuts yet. Add one to launch any file, folder or link by name.</div>}
        {customs.map(c => (
          <div className="cust" key={c.id}>
            <Icon item={customItem(c)} />
            <div className="cust-main">
              <div className="cust-name">{c.name}</div>
              <div className="cust-path">{c.path}</div>
            </div>
            <button className="btn small" onClick={() => onEdit(c)}>
              Edit
            </button>
            <button className="btn small danger" onClick={() => onDelete(c)}>
              ✕
            </button>
          </div>
        ))}
      </div>
      <div className="ed-actions">
        <button className="btn ghost" onClick={onBack}>
          Back <kbd>esc</kbd>
        </button>
      </div>
    </div>
  );
}

/* ───────────────────────── rows ───────────────────────── */
const KIND_LABEL = { app: 'app', file: 'file', dir: 'folder', custom: 'shortcut', cmd: '', setting: 'settings', web: '', calc: '', convert: '', timer: '' };

function Row({ item, idx, sel, query, onHover, onOpen, onMenu, confirming, flash }) {
  const answer = item.kind === 'calc' || item.kind === 'convert';
  return (
    <div
      className={'row' + (item.top ? ' top' : '') + (answer ? ' answer' : '') + (sel ? ' sel' : '') + (confirming ? ' confirm' : '')}
      data-idx={idx}
      style={{ '--i': Math.min(idx, 12) }}
      onMouseMove={() => onHover(idx)}
      onClick={e => onOpen(idx, e)}
      onContextMenu={e => {
        e.preventDefault();
        onMenu(idx, e);
      }}
    >
      {answer ? (
        <>
          <span className="ico glyph answer-glyph">{item.glyph}</span>
          <div className="row-main">
            <div className="row-sub">{item.sub}</div>
            <div className="row-name answer-value">{flash ? 'copied ✓' : item.name}</div>
          </div>
          <span className="row-hint">{sel ? 'copy ↵' : ''}</span>
        </>
      ) : (
        <>
          <Icon item={item} big={item.top} />
          <div className="row-main">
            <div className="row-name">
              {item.kind === 'web' ? (
                <>
                  <span className="dim">{item.sub} · </span>
                  {item.name}
                </>
              ) : (
                <Highlight text={item.name} query={query} />
              )}
            </div>
            {item.kind !== 'web' && (item.top || item.kind === 'file' || item.kind === 'dir' || item.kind === 'custom') && (
              <div className="row-sub">{item.sub}</div>
            )}
          </div>
          <span className="row-hint">
            {confirming ? 'press ↵ again' : sel ? (item.top || item.kind === 'web' ? 'open ↵' : '↵') : KIND_LABEL[item.kind]}
          </span>
        </>
      )}
    </div>
  );
}

/* ───────────────────────── app ───────────────────────── */
const FILTERS = [
  ['all', 'All'],
  ['apps', 'Apps'],
  ['files', 'Files'],
  ['web', 'Web'],
];

function App() {
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const [session, setSession] = useState(0); // bumps per open so rows animate in again
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sel, setSel] = useState(0);
  const [apps, setApps] = useState(() => store.get('apps', []));
  const [customs, setCustoms] = useState(() => store.get('customs', []));
  const [files, setFiles] = useState(null); // { q, list }
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [index, setIndex] = useState({ status: '', count: 0 });
  const [menu, setMenu] = useState(null); // { x, y, idx, entries }
  const [view, setView] = useState('search'); // search | edit | customs | emoji | spell
  const [toolSeed, setToolSeed] = useState('');
  const [toolsVersion, setToolsVersion] = useState(0);
  const [editing, setEditing] = useState(null);
  const [confirm, setConfirm] = useState(null); // key awaiting a 2nd Enter
  const [flash, setFlash] = useState(null);
  const [toast, setToast] = useState(null);
  const [rates, setRatesState] = useState(() => store.get('rates', null));
  const [, setLearnVersion] = useState(0);
  const inputRef = useRef(null);
  const rowsRef = useRef(null);
  const panelRef = useRef(null);
  const [listH, setListH] = useState(0);
  const [hl, setHl] = useState(null); // highlight box
  const picking = useRef(false);

  const toggle = useCallback(() => (openRef.current ? close('key') : show()), []);
  const ready = useHelper(toggle);


  /* ---- clipping: nothing catches clicks while closed ---- */
  const viewRef = useRef('search');
  viewRef.current = view;
  const applyRegion = useCallback(() => {
    if (!helperPort) return;
    const dpr = window.devicePixelRatio || 1;
    if (!openRef.current) return quiet(helper('region', { x: 0, y: 0, w: 0, h: 0, r: 0 }));
    // the YouTube panel is big and grows: the whole window catches clicks
    if (viewRef.current === 'youtube') return quiet(helper('region', { x: 0, y: 0, w: -1, h: -1, r: 0 }));
    const p = panelRef.current;
    if (!p) return;
    // the area the panel can grow into, minus the dock below it
    const left = p.offsetLeft - 8;
    const width = p.offsetWidth + 16;
    const bottom = p.offsetTop + p.offsetHeight + 8;
    quiet(helper('region', { x: Math.floor(left * dpr), y: 0, w: Math.ceil(width * dpr), h: Math.ceil(bottom * dpr), r: Math.round(16 * dpr) }));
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
  // back from the YouTube panel: shrink the clickable area once it has
  // folded back down
  useEffect(() => {
    if (!ready || !openRef.current) return;
    if (view === 'youtube') return void applyRegion();
    const t = setTimeout(applyRegion, 480);
    return () => clearTimeout(t);
  }, [view]);
  useEffect(() => {
    if (!ready) return;
    // opening: show at once. closing: keep it visible until the fold-away
    // animation has played, then stop catching clicks.
    if (open) return void applyRegion();
    const t = setTimeout(applyRegion, 340);
    return () => clearTimeout(t);
  }, [ready, open]);

  /* ---- see-through bars: glass under the panel ----
     Opening, it grows out of a point at the bottom middle (where it meets
     the dock) and closing it shrinks back there, the same as the panel's
     clip-path (see :root[data-see-through] .panel in styles.css). While
     it changes size (results coming and going, the YouTube panel) the glass
     follows it frame by frame. */
  const seeThrough = !!getSettings().seeThrough;
  const glassOn = seeThrough && ready && !!helperPort;
  const openedAt = useRef(0);
  const OPEN_MS = 440;
  useEffect(() => {
    glass.reset(); // a (re)started helper knows nothing yet
  }, [ready]);
  const glassNow = useCallback(() => {
    const r = rectOf(panelRef.current);
    if (!r) return;
    if (!openRef.current) {
      const point = { x: r.x + r.w / 2, y: r.y + r.h, w: 0, h: 0 };
      return glass.set('panel', false, point, { r: 8, ms: 260, ease: EASE.in });
    }
    // (still growing open: get there when the opening ends)
    const left = Math.max(0, OPEN_MS - (Date.now() - openedAt.current));
    glass.set('panel', true, r, { r: 8, from: { x: r.x + r.w / 2, y: r.y + r.h, w: 0, h: 0 }, ms: left, ease: EASE.out });
  }, []);
  useEffect(() => {
    if (!ready || !helperPort) return;
    if (!seeThrough) return glass.off();
    if (open) openedAt.current = Date.now();
    glassNow();
  }, [ready, open, seeThrough]);
  // Its size changes: the glass goes straight to where the panel will end
  // up, with the panel's own timing (sending where it is frame by frame
  // always lagged a little behind).
  //  - results come and go: .list animates its height (280ms, --ease)
  //  - the YouTube panel opens: wider (480ms) and taller (ytGrow, 520ms)
  // Anything else (the emoji and spelling panels) is followed as it goes.
  const planned = useRef(0); // until when the glass already knows where it's going
  const glassTo = (r, ms) => {
    if (!openRef.current) return;
    const opening = Math.max(0, OPEN_MS - (Date.now() - openedAt.current));
    const t = Math.max(ms, opening);
    planned.current = Date.now() + t;
    glass.set('panel', true, r, { r: 8, from: { x: r.x + r.w / 2, y: r.y + r.h, w: 0, h: 0 }, ms: t, ease: EASE.out });
  };
  useEffect(() => {
    const p = panelRef.current;
    const list = p?.querySelector('.list');
    if (!glassOn || !open || !p || !list || view !== 'search') return;
    const r = rectOf(p);
    // (the list is still at its old height: the panel grows by the difference)
    const h = r.h - list.offsetHeight + listH;
    glassTo({ ...r, y: r.y + r.h - h, h }, 280);
  }, [listH, glassOn, open, view]);
  useEffect(() => {
    const p = panelRef.current;
    if (!glassOn || !open || !p || view !== 'youtube') return;
    const w = Math.min(1640, window.innerWidth - 32);
    const bottom = rectOf(p).y + p.offsetHeight;
    const h = Math.min(740, window.innerHeight - 84 - 16); // see .yt (and --dock-gap)
    glassTo({ x: (window.innerWidth - w) / 2, y: bottom - h, w, h }, 520);
  }, [view, glassOn, open]);
  useEffect(() => {
    const el = panelRef.current;
    if (!glassOn || !el || typeof ResizeObserver === 'undefined') return;
    let until = 0;
    let raf = 0;
    const tick = () => {
      raf = 0;
      if (!openRef.current) return;
      if (Date.now() >= planned.current) glassNow();
      if (Date.now() < until || Date.now() < planned.current) raf = requestAnimationFrame(tick);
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
  }, [glassOn]);

  /* ---- open / close ---- */
  const show = () => {
    if (openRef.current) return;
    openRef.current = true;
    setQuery('');
    setFilter('all');
    setSel(0);
    setMenu(null);
    setView('search');
    setConfirm(null);
    setFiles(null);
    setSession(s => s + 1);
    setOpen(true);
    applyRegion();
    channel?.postMessage({ type: 'search', open: true });
    inputRef.current?.focus();
    // note it in the log if the keyboard is slow to arrive (it should be
    // there already: the helper hands it over the moment the key is tapped)
    if (!document.hasFocus()) {
      const t0 = performance.now();
      const arrived = () => {
        const ms = Math.round(performance.now() - t0);
        if (ms > 250) quiet(helper('log', { text: 'search: the keyboard arrived ' + ms + ' ms after opening' }));
      };
      window.addEventListener('focus', arrived, { once: true });
      setTimeout(() => window.removeEventListener('focus', arrived), 6000);
    }
    quiet(
      helper('focusself').then(() => {
        inputRef.current?.focus();
        // try once more if Windows didn't let us take the keyboard
        setTimeout(() => {
          if (openRef.current && !document.hasFocus()) quiet(helper('focusself', { keep: true }).then(() => inputRef.current?.focus()));
        }, 250);
      }),
    );
    refreshApps();
    quiet(helper('indexstatus').then(s => s && setIndex(s)));
  };
  // why: 'key' / 'esc' hand the keyboard back; 'blur' / 'launch' don't
  const close = why => {
    if (!openRef.current) return;
    openRef.current = false;
    setOpen(false);
    setMenu(null);
    setConfirm(null);
    channel?.postMessage({ type: 'search', open: false });
    if (why === 'key' || why === 'esc') quiet(helper('restorefocus'));
    // if what we launched never comes up, don't leave the keyboard stuck here
    if (why === 'launch')
      setTimeout(() => {
        if (!openRef.current && document.hasFocus()) quiet(helper('restorefocus'));
      }, 2500);
    inputRef.current?.blur();
  };
  useEffect(() => {
    const blur = () => {
      if (picking.current) return;
      setTimeout(() => {
        if (!document.hasFocus() && !picking.current) close('blur');
      }, 60);
    };
    window.addEventListener('blur', blur);
    return () => window.removeEventListener('blur', blur);
  }, []);
  // Other widgets can open it too (e.g. a dock button).
  useEffect(() => {
    if (!channel) return;
    // a fresh start: whatever an earlier copy of this window said, it's closed
    channel.postMessage({ type: 'search', open: false });
    const on = e => {
      if (e.data?.type === 'search-toggle') toggle();
    };
    channel.addEventListener('message', on);
    return () => channel.removeEventListener('message', on);
  }, []);

  /* ---- data ---- */
  const appsTime = useRef(0);
  const refreshApps = () => {
    // every open (the helper keeps its own list and only rebuilds it when
    // apps were added or removed)
    if (!helperPort || Date.now() - appsTime.current < 3000) return;
    appsTime.current = Date.now();
    quiet(
      helper('applist').then(list => {
        if (Array.isArray(list) && list.length) {
          setApps(list);
          store.set('apps', list);
        }
      }),
    );
  };
  useEffect(() => {
    if (ready) refreshApps();
  }, [ready]);

  // start loading the dictionary as soon as a "spell …" search begins
  useEffect(() => {
    if (/^(spell|spelling|spellcheck)\b/i.test(query.trim()) && !spellerReady())
      loadSpeller().then(
        () => setToolsVersion(v => v + 1),
        () => {},
      );
  }, [query]);

  // exchange rates for currency conversion (refreshed every 6 hours)
  const needRates = useMemo(() => {
    const c = convert(query);
    return c && c.dim === 'money';
  }, [query]);
  useEffect(() => {
    if (!needRates) return;
    if (rates && Date.now() - rates.time < 6 * 3600000) return;
    fetch('https://open.er-api.com/v6/latest/USD')
      .then(r => r.json())
      .then(j => {
        if (j?.rates) {
          const r = { time: Date.now(), rates: j.rates };
          setRatesState(r);
          store.set('rates', r);
        }
      })
      .catch(() => {});
  }, [needRates]);
  useEffect(() => {
    if (rates?.rates) setRates(rates.rates);
  }, [rates]);

  // files: ask the index after a short pause in typing
  const fileSeq = useRef(0);
  const effectiveQ = query.trim().replace(/^[?/>]\s*/, '');
  const wantFiles = (filter === 'all' || filter === 'files' || /^\//.test(query.trim())) && !/^[?>]/.test(query.trim());
  useEffect(() => {
    if (!ready || !open || !wantFiles || effectiveQ.length < 2) {
      setLoadingFiles(false);
      return;
    }
    const seq = ++fileSeq.current;
    setLoadingFiles(true);
    const t = setTimeout(() => {
      helper('files', { q: effectiveQ, max: 60 })
        .then(list => {
          if (seq !== fileSeq.current) return;
          setFiles({ q: effectiveQ, list: Array.isArray(list) ? list : [] });
          setLoadingFiles(false);
        })
        .catch(() => seq === fileSeq.current && setLoadingFiles(false));
    }, SETTINGS.debounceMs);
    return () => clearTimeout(t);
  }, [ready, open, effectiveQ, wantFiles]);

  // index progress in the footer
  useEffect(() => {
    if (!ready || !open) return;
    const t = setInterval(() => quiet(helper('indexstatus').then(s => s && setIndex(s))), 1500);
    return () => clearInterval(t);
  }, [ready, open]);

  /* ---- results ---- */
  const [settingsVer, setSettingsVer] = useState(0);
  useEffect(() => onSettings(() => setSettingsVer(v => v + 1)), []);
  // timers listed in the results: redrawn when they change, and every
  // second while their times are on show
  const [timersVer, setTimersVer] = useState(0);
  useEffect(() => onTimers(() => setTimersVer(v => v + 1)), []);
  const listingTimers = open && /^(?:timers?|stopwatch(?:es)?|sw|alarm)$/i.test(query.trim());
  useEffect(() => {
    if (!listingTimers) return;
    const iv = setInterval(() => setTimersVer(v => v + 1), 1000);
    return () => clearInterval(iv);
  }, [listingTimers]);
  const { groups } = useMemo(
    () => buildResults({ query, filter, apps, customs, files, rates }),
    [query, filter, apps, customs, files, rates, session, toolsVersion, settingsVer, timersVer],
  );
  const flat = useMemo(() => groups.flatMap(g => g.items.map(it => ({ ...it, group: g.id }))), [groups]);
  useEffect(() => setSel(0), [query, filter]);
  useEffect(() => {
    if (sel >= flat.length) setSel(Math.max(0, flat.length - 1));
  }, [flat.length]);
  useEffect(() => setConfirm(null), [sel, query]);
  const selItem = flat[sel];

  // list height follows the content (animated in CSS)
  useLayoutEffect(() => {
    const el = rowsRef.current;
    if (!el) return;
    // On a short screen (a laptop at 150%, say) the list gets only what's
    // left above the dock after the search box and footer.
    const cap = () => {
      const panel = panelRef.current;
      const list = panel?.querySelector('.list');
      if (!panel || !list) return SETTINGS.maxList;
      const gap = parseFloat(getComputedStyle(panel).bottom) || 84;
      const other = panel.offsetHeight - list.offsetHeight;
      return Math.max(120, Math.min(SETTINGS.maxList, window.innerHeight - gap - other - 16));
    };
    const measure = () => setListH(Math.min(cap(), el.offsetHeight));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [view, session]);

  // sliding selection box: it glides when *you* move it, but when the
  // results change under it, it just jumps (a sweep there is disorienting)
  const hlFlat = useRef(null);
  const hlSel = useRef(-1);
  useLayoutEffect(() => {
    const rows = rowsRef.current;
    const el = rows?.querySelector(`.row[data-idx="${sel}"]`);
    if (!el) return setHl(null);
    const moved = hlSel.current !== sel && hlFlat.current === flat;
    hlFlat.current = flat;
    hlSel.current = sel;
    setHl({ top: el.offsetTop, height: el.offsetHeight, instant: !moved });
    el.scrollIntoView({ block: 'nearest' });
  }, [sel, flat, listH]);

  /* ---- actions ---- */
  const toastTimer = useRef(null);
  const notify = msg => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1600);
  };
  const run = (path, verb) => helper('run', { path, verb: verb || '' });

  const pick = async filterStr => {
    picking.current = true;
    try {
      const r = await helper('pickfile', { filter: filterStr });
      return r?.path || '';
    } catch {
      return '';
    } finally {
      await quiet(helper('focusself', { keep: true }));
      picking.current = false;
    }
  };
  const readImage = async p => {
    try {
      const r = await helper('image', { path: p, max: 64 });
      return r?.image || null;
    } catch {
      return null;
    }
  };

  const saveCustoms = list => {
    setCustoms(list);
    store.set('customs', list);
  };

  const launch = async (item, how = 'open') => {
    const path = item.kind === 'app' ? (how === 'admin' ? item.lnk || item.path : item.path) : item.path;
    learn.record(item, query);
    setLearnVersion(v => v + 1);
    close('launch');
    try {
      if (how === 'location') await helper('fileloc', { path });
      else await run(path, how === 'admin' ? 'runas' : how === 'openas' ? 'openas' : '');
    } catch (e) {
      log('launch failed: ' + (e?.message || e));
    }
  };

  const copy = text => quiet(helper('copy', { text }));

  const activate = (item, opts = {}) => {
    if (!item) return;
    if (item.kind === 'calc' || item.kind === 'convert') {
      if (!item.copy) return;
      copy(item.copy);
      setFlash(item.key);
      setTimeout(() => {
        setFlash(null);
        close('esc');
      }, 550);
      return;
    }
    if (item.kind === 'timer') {
      const a = item.act;
      if (a.timer === 'new') {
        if (a.kind === 'timer') addTimer(a.dur, a.label);
        else addStopwatch(a.label);
        setFlash(item.key);
        setTimeout(() => {
          setFlash(null);
          close('esc');
        }, 450);
      } else if (a.timer === 'toggle') {
        toggleTimer(a.id);
      } else if (a.timer === 'cancel') {
        cancelTimer(a.id);
      }
      return;
    }
    if (opts.location && (item.path || item.lnk)) return launch(item, 'location');
    if (opts.admin && item.kind !== 'web' && item.kind !== 'cmd' && item.kind !== 'setting') return launch(item, 'admin');
    if (item.kind === 'web') {
      close('launch');
      return quiet(run(item.path));
    }
    if (item.kind === 'cmd') {
      const a = item.act;
      if (a.confirm && confirm !== item.key) {
        setConfirm(item.key);
        return;
      }
      setConfirm(null);
      learn.record(item, query);
      if (a.view === 'edit') {
        setEditing(null);
        return setView('edit');
      }
      if (a.view === 'customs') return setView('customs');
      if (a.view === 'emoji' || a.view === 'spell' || a.view === 'youtube' || a.view === 'clipboard') {
        setToolSeed(a.seed || '');
        return setView(a.view);
      }
      if (a.clear) {
        learn.clear();
        setLearnVersion(v => v + 1);
        return notify('Search history cleared');
      }
      if (a.cmd === 'reindex') {
        quiet(helper('reindex'));
        setIndex(s => ({ ...s, status: 'refreshing' }));
        return notify('Rebuilding the file index…');
      }
      close('launch');
      if (a.power) return quiet(helper('power', { action: a.power }));
      if (a.media) return mediaCommand(a.media);
      if (a.pk === 'settings') return openSettingsWindow(zebar, '', log);
      if (a.pk === 'tour') return openTour(zebar, 'welcome', {}, log);
      if (a.pk === 'feedback') return openFeedback(zebar, {}, log);
      if (a.pk === 'whatsnew') return openTour(zebar, 'whatsnew', {}, log);
      // (Settings › System shows whether there's one, and installs it)
      if (a.pk === 'update') return openSettingsWindow(zebar, 'system', log);
      if (a.pk === 'desktop') return quiet(helper('showdesktop'));
      // (the main top bar does it: it hides the pill while the screen is black)
      if (a.pk === 'blackout' || a.pk === 'blackout-awake')
        return setTimeout(() => channel?.postMessage({ type: 'pk-blackout', awake: a.pk === 'blackout-awake' }), 350);
      if (a.cmd) return quiet(helper(a.cmd));
      if (a.shell) return quiet(helper('shell', { which: a.shell }));
      if (a.run) return quiet(run(a.run));
      return;
    }
    if (item.kind === 'setting') {
      learn.record(item, query);
      close('launch');
      return quiet(run(item.path));
    }
    launch(item, 'open');
  };

  const onMenuPick = action => {
    const item = flat[menu?.idx];
    setMenu(null);
    if (!item) return;
    const path = item.kind === 'app' ? item.lnk || item.path : item.path;
    switch (action) {
      case 'open':
        return activate(item);
      case 'admin':
        return launch(item, 'admin');
      case 'openas':
        return launch(item, 'openas');
      case 'location':
        return launch(item, 'location');
      case 'timerplus':
        return addTime(item.act.id, 60000);
      case 'timerreset':
        return resetStopwatch(item.act.id);
      case 'timercancel':
        return cancelTimer(item.act.id);
      case 'copy':
        copy(item.copy);
        return notify('Copied ' + item.copy);
      case 'copyfull':
        copy(item.sub + ' ' + item.name);
        return notify('Copied');
      case 'copylink':
        copy(item.path);
        return notify('Link copied');
      case 'copypath':
        copy(path);
        return notify('Path copied');
      case 'pin':
        quiet(
          helper('pin', { name: item.name, path }).then(() => {
            channel?.postMessage({ type: 'pins-changed' });
            notify('Pinned to the dock');
          }),
        );
        return;
      case 'addcustom':
        setEditing({ name: item.name.replace(/\.(exe|lnk|url)$/i, ''), path, iconMode: 'file' });
        return setView('edit');
      case 'edit':
        setEditing(item.custom);
        return setView('edit');
      case 'remove':
        saveCustoms(customs.filter(c => c.id !== item.custom.id));
        learn.forget(item.learnKey);
        return notify('Shortcut deleted');
      case 'props':
        picking.current = true; // the Properties window takes focus
        setTimeout(() => (picking.current = false), 1500);
        return quiet(run(path, 'properties'));
      case 'uninstall':
        close('launch');
        return quiet(run('ms-settings:appsfeatures'));
      case 'forget':
        learn.forget(item.learnKey);
        setLearnVersion(v => v + 1);
        return notify('Removed from history');
    }
  };

  const openMenu = (idx, x, y) => {
    const item = flat[idx];
    if (!item) return;
    const entries = menuFor(item);
    if (!entries.length) return;
    const pr = panelRef.current.getBoundingClientRect();
    setSel(idx);
    setMenu({ idx, x: x - pr.left, y: y - pr.top, entries });
  };

  /* ---- keyboard ---- */
  const onKeyDown = e => {
    if (view !== 'search' || menu) return;
    const n = flat.length;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (confirm) return setConfirm(null);
      if (query) return setQuery('');
      return close('esc');
    }
    // the list opens upward: Up goes away from the box
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (n) setSel(s => (s + 1) % n);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (n) setSel(s => (s - 1 + n) % n);
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      setSel(s => Math.min(n - 1, s + 6));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      setSel(s => Math.max(0, s - 6));
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const i = FILTERS.findIndex(f => f[0] === filter);
      setFilter(FILTERS[(i + (e.shiftKey ? FILTERS.length - 1 : 1)) % FILTERS.length][0]);
    } else if (e.ctrlKey && /^[1-4]$/.test(e.key)) {
      e.preventDefault();
      setFilter(FILTERS[Number(e.key) - 1][0]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      activate(selItem, { admin: e.shiftKey && e.ctrlKey, location: e.ctrlKey && !e.shiftKey });
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const el = rowsRef.current?.querySelector(`.row[data-idx="${sel}"]`);
      const r = el?.getBoundingClientRect();
      if (r) openMenu(sel, r.left + 60, r.top + r.height / 2);
    } else if (e.ctrlKey && e.key.toLowerCase() === 'c' && selItem && !window.getSelection().toString()) {
      const t = selItem.copy || (selItem.kind === 'app' ? selItem.lnk : selItem.path);
      if (t && inputRef.current.selectionStart === inputRef.current.selectionEnd) {
        e.preventDefault();
        copy(t);
        notify('Copied');
      }
    }
  };

  /* ---- render ---- */
  // groups bottom-up: the best result sits right above the search box
  const visual = [];
  let idx = 0;
  const indexed = groups.map(g => ({ ...g, items: g.items.map(it => ({ it, idx: idx++ })) }));
  for (let gi = indexed.length - 1; gi >= 0; gi--) {
    const g = indexed[gi];
    visual.push({ label: GROUP_LABEL[g.id], key: 'g:' + g.id });
    for (let k = g.items.length - 1; k >= 0; k--) visual.push(g.items[k]);
  }

  const indexText =
    index.status === 'indexing'
      ? `indexing… ${index.count.toLocaleString()}`
      : index.status === 'refreshing'
        ? `refreshing · ${index.count.toLocaleString()} files`
        : index.status === 'ready'
          ? `${index.count.toLocaleString()} files`
          : index.status?.startsWith('error')
            ? 'index error'
            : '';

  const hint =
    view !== 'search'
      ? ''
      : selItem?.kind === 'calc' || selItem?.kind === 'convert'
        ? '↵ copy'
        : selItem?.kind === 'timer'
          ? selItem.act.timer === 'new' ? '↵ start' : selItem.act.id ? '↵ ' + (selItem.act.timer === 'cancel' ? 'dismiss' : 'pause / go on') + ' · right-click more' : ''
        : selItem?.kind === 'cmd' || selItem?.kind === 'setting' || selItem?.kind === 'web'
          ? '↵ open'
          : selItem
            ? '↵ open · ctrl↵ location · ctrl⇧↵ admin · right-click more'
            : '? web · / files · > system';

  return (
    <div
      className={'shell ' + (open ? 'open' : 'closed')}
      onMouseDown={e => {
        if (!panelRef.current?.contains(e.target)) close('esc');
      }}
    >
      <div className={'panel' + (view === 'youtube' ? ' yt-mode' : '')} ref={panelRef} onKeyDown={onKeyDown} onMouseDown={() => menu && setMenu(null)}>
        {view === 'search' ? (
          <div className="list" style={{ height: listH }}>
            <div className="scroller">
              <div className="rows" ref={rowsRef} key={session}>
                {hl && flat.length > 0 && (
                  <div className={'hl' + (hl.instant ? ' instant' : '')} style={{ transform: `translateY(${hl.top}px)`, height: hl.height }} />
                )}
                {visual.map(v =>
                  v.label ? (
                    <div className="group" key={v.key}>
                      {v.label}
                      {v.key === 'g:files' && loadingFiles && <span className="spin" />}
                    </div>
                  ) : (
                    <Row
                      key={v.it.key + (v.it.top ? ':top' : '')}
                      item={v.it}
                      idx={v.idx}
                      sel={v.idx === sel}
                      query={query.trim().replace(/^[?/>]\s*/, '')}
                      confirming={confirm === v.it.key}
                      flash={flash === v.it.key}
                      onHover={i => i !== sel && setSel(i)}
                      onOpen={(i, e) => activate(flat[i], { admin: e.ctrlKey && e.shiftKey, location: e.ctrlKey && !e.shiftKey })}
                      onMenu={(i, e) => openMenu(i, e.clientX, e.clientY)}
                    />
                  ),
                )}
              </div>
            </div>
          </div>
        ) : view === 'youtube' ? (
          <YouTubeTool
            open={open}
            ready={ready}
            seed={toolSeed}
            onBack={() => {
              setView('search');
              setTimeout(() => inputRef.current?.focus(), 30);
            }}
          />
        ) : view === 'clipboard' ? (
          <ClipboardHistory
            initial={toolSeed}
            clip={clip}
            events={clipEvents}
            log={log}
            openSettings={() => openSettingsWindow(zebar, 'search', log)}
            onBack={() => {
              setView('search');
              setTimeout(() => inputRef.current?.focus(), 30);
            }}
            // pasting: step aside so the app you were in gets the keyboard
            // back (the helper presses Ctrl+V once it has)
            onPasted={() => close('esc')}
          />
        ) : view === 'emoji' || view === 'spell' ? (
          (() => {
            const back = () => {
              setView('search');
              setTimeout(() => inputRef.current?.focus(), 30);
            };
            const Tool = view === 'emoji' ? EmojiPicker : SpellChecker;
            // an emoji is copied to paste somewhere else: get out of the way
            // (the dock goes with the search) and hand the keyboard back
            const copied =
              view === 'emoji'
                ? t => {
                    copy(t);
                    setTimeout(() => close('esc'), 220);
                  }
                : t => copy(t);
            return <Tool initial={toolSeed} copy={copied} onBack={back} />;
          })()
        ) : view === 'edit' ? (
          <Editor
            initial={editing}
            pick={pick}
            readImage={readImage}
            onCancel={() => {
              setView('search');
              setTimeout(() => inputRef.current?.focus(), 30);
            }}
            onSave={c => {
              const list = customs.some(x => x.id === c.id) ? customs.map(x => (x.id === c.id ? c : x)) : [...customs, c];
              saveCustoms(list);
              setView('search');
              setQuery(c.name);
              notify('Shortcut saved');
              setTimeout(() => inputRef.current?.focus(), 30);
            }}
          />
        ) : (
          <CustomList
            customs={customs}
            onAdd={() => {
              setEditing(null);
              setView('edit');
            }}
            onEdit={c => {
              setEditing(c);
              setView('edit');
            }}
            onDelete={c => {
              saveCustoms(customs.filter(x => x.id !== c.id));
              learn.forget('custom:' + c.id);
            }}
            onBack={() => {
              setView('search');
              setTimeout(() => inputRef.current?.focus(), 30);
            }}
          />
        )}

        <div className={'bar' + (view !== 'search' ? ' muted' : '')}>
          <span className="lens">⌕</span>
          <input
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search apps, files, math, units…"
            spellCheck={false}
            autoComplete="off"
            disabled={view !== 'search'}
          />
          <div className="filters">
            {FILTERS.map(([id, label]) => (
              <button key={id} className={'filter' + (filter === id ? ' on' : '')} onMouseDown={e => e.preventDefault()} onClick={() => setFilter(id)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="foot">
          <span className="foot-hint">{toast || hint}</span>
          <span className="foot-right">
            {indexText && <span className={'idx' + (index.status === 'ready' ? '' : ' busy')}>{indexText}</span>}
            <button className="foot-btn" title="Add a custom shortcut" onMouseDown={e => e.preventDefault()} onClick={() => (setEditing(null), setView('edit'))}>
              +
            </button>
          </span>
        </div>
        {menu && <ContextMenu menu={menu} onPick={onMenuPick} onClose={() => setMenu(null)} />}
      </div>
    </div>
  );
}

document.getElementById('boot')?.remove();
createRoot(document.getElementById('root')).render(<App />);
