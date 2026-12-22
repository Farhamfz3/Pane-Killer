// Pane Killer's settings, shared by all four widgets.
//
// They live in the widgets' shared browser storage (all widgets of the pack
// are one web origin), so a change made in the settings panel reaches the
// dock, the notifications and the search at once: other widgets hear about
// it through the storage event (and a broadcast, as a backup).

export const ACCENTS = {
  mono: { label: 'Mono', color: '#f2f2f2' },
  red: { label: 'Red', color: '#ff453a' },
  orange: { label: 'Orange', color: '#ff9f0a' },
  yellow: { label: 'Yellow', color: '#ffd60a' },
  green: { label: 'Green', color: '#32d74b' },
  mint: { label: 'Mint', color: '#63e6be' },
  blue: { label: 'Blue', color: '#409cff' },
  purple: { label: 'Purple', color: '#bf5af2' },
  pink: { label: 'Pink', color: '#ff5c8a' },
};

/* Everything that can sit on the top bar, in its usual order. The bar's
   layout setting says which of these go left, in the middle or right, and
   which are hidden; anything it doesn't mention (a newer item, say) goes
   where it normally sits. */
/* Features that are switched off for now (still in the code, so they can
   come back): downloads from Free Download Manager and Chrome on the pill
   and the top bar. */
export const FEATURES = { downloads: false };

const ALL_BAR_ITEMS = [
  { id: 'power', label: 'Power menu', side: 'left' },
  { id: 'settings', label: 'Settings', side: 'left' },
  { id: 'airplane', label: 'Airplane mode', side: 'left' },
  { id: 'pill', label: 'Pill on / off', side: 'left' },
  { id: 'app', label: 'App in front', side: 'left' },
  { id: 'media', label: 'Now playing', side: 'center' },
  { id: 'tray', label: 'Tray icons', side: 'right' },
  { id: 'stats', label: 'Power draw', side: 'right' },
  { id: 'network', label: 'Wi-Fi', side: 'right' },
  { id: 'bluetooth', label: 'Bluetooth', side: 'right' },
  { id: 'brightness', label: 'Brightness', side: 'right' },
  { id: 'volume', label: 'Volume', side: 'right' },
  { id: 'keyboard', label: 'Keyboard', side: 'right' },
  { id: 'battery', label: 'Battery', side: 'right' },
  { id: 'timers', label: 'Timers', side: 'right' },
  { id: 'downloads', label: 'Downloads', side: 'right' },
  { id: 'weather', label: 'Weather', side: 'right' },
  { id: 'clock', label: 'Clock', side: 'right' },
  { id: 'notifications', label: 'Notifications', side: 'right' },
];
export const BAR_ITEMS = ALL_BAR_ITEMS.filter(i => i.id !== 'downloads' || FEATURES.downloads);
export const BAR_SIDES = ['left', 'center', 'right'];
export function barLayout(st = getSettings()) {
  const saved = st.barLayout && typeof st.barLayout === 'object' ? st.barLayout : {};
  const known = new Set(BAR_ITEMS.map(i => i.id));
  const seen = new Set();
  const out = { left: [], center: [], right: [], hidden: [] };
  for (const side of [...BAR_SIDES, 'hidden'])
    for (const id of Array.isArray(saved[side]) ? saved[side] : [])
      if (known.has(id) && !seen.has(id)) {
        seen.add(id);
        out[side].push(id);
      }
  for (const item of BAR_ITEMS) if (!seen.has(item.id)) out[item.side].push(item.id);
  return out;
}

// search engines for the "Search the web" result
export const ENGINES = {
  google: { label: 'Google', url: 'https://www.google.com/search?q=' },
  duckduckgo: { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  bing: { label: 'Bing', url: 'https://www.bing.com/search?q=' },
  brave: { label: 'Brave', url: 'https://search.brave.com/search?q=' },
  startpage: { label: 'Startpage', url: 'https://www.startpage.com/do/search?q=' },
  ecosia: { label: 'Ecosia', url: 'https://www.ecosia.org/search?q=' },
};

export const DEFAULTS = {
  accent: 'mono',
  seeThrough: false, // blur what's behind the top bar and the dock instead of the black
  bootAnimation: true, // the retro switch-on when Pane Killer starts

  // top bar
  barLayout: null, // see barLayout(); null = the usual layout
  barAutoHide: true,
  barRevealDelay: 150, // ms the cursor rests on the top edge before the bar opens
  barHideDelay: 350, // ms after leaving before it tucks away
  barTriggerWidth: 0, // % of screen width at the top edge that opens the bar (0 = around the pill)
  clock24: false,
  clockSeconds: false,
  clockDate: true, // the day and date next to the time
  tempUnit: 'c',
  volumeStep: 2, // % per scroll notch
  brightnessStep: 5,

  // the pill
  pillOpacity: 62, // how solid the top pill's background is, in % (0 = clear)
  pillGlow: 'changes', // the cover's colours behind the pill: 'changes' (with each new song's card) | 'always'
  pillSong: true,
  pillBattery: true,
  pillPower: true, // power draw while on battery
  pillTimeLeft: true, // battery time left
  pillClock: true,
  pillSongCards: true, // the pill grows into a card for each new song
  pillNotifCards: true, // ...and for notifications (otherwise they pop up in the corner)
  pillCardSeconds: 4.5, // how long a song card stays

  // dock
  dockAutoHide: true,
  dockSize: 46, // icon size in px

  // scale (Settings › Top bar / Pill / Dock › Scale): 1 = 100%; see
  // shared/zoom.js. The top bar's also covers its menus and the
  // notification area and pop-ups.
  barScale: 1,
  pillScale: 1,
  dockScale: 1,
  dockMagnify: true,
  dockMagnifyAmount: 1.4, // how big the icon under the cursor gets
  dockRevealDelay: 60,
  dockHideDelay: 450,
  dockPreviewDelay: 380, // ms on an open app before its window previews show
  hideTaskbar: true,
  desktopCorner: true, // the "show desktop" bar in the bottom-right corner

  // notifications
  popupSeconds: 6,
  maxPopups: 3,
  hideWindowsPopups: true, // Windows' own notification pop-ups off while Pane Killer runs
  notifsMuted: false, // mute notification pop-ups and pill cards (still kept in the notification centre)
  muteNotifsInGame: true, // automatically mute notifications while a game is detected
  notifCenterTrigger: 'auto', // 'auto' (opens with the top bar) | 'click' (opens only from the top-right bell button)

  // screen dimmer (idle dim + optional smooth blur overlay)
  dimEnabled: false,
  dimAfter: 120, // seconds of inactivity before dimming
  dimAmount: 60, // dimming darkness % (10-95)
  dimBlur: false, // smoothly blur the screen along with dimming
  dimBlurAmount: 70, // blur strength % (10-100)
  dimSkipFullscreen: true, // pause while a game or full-screen app/video is in front

  // updates
  checkUpdates: true, // look for a newer Pane Killer on GitHub (every 6 hours)

  // search
  searchEngine: 'google',
  searchFiles: 6, // files listed under "All"
  searchRecent: 8, // recent items shown when the box is empty
  pillDownloads: true, // Free Download Manager's downloads on the pill while they run
  pillTimers: true, // running timers / stopwatches on the pill, and their "time's up" card
  clipHistory: true, // keep what you copy, for the search's clipboard history
  clipMax: 50, // how many (pinned ones don't count)

  // downloader
  mediaFolder: '', // where the Downloader saves ('' = not chosen yet)
  pixabayKey: '', // your own free Pixabay API key (for Pixabay videos)
};

// a number setting, kept within its range (bad saved values fall back)
export function num(v, lo, hi, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
}

const KEY = 'pk-settings';
let current = null;
const subs = new Set();
const channel = (() => {
  try {
    return new BroadcastChannel('retro-bar');
  } catch {
    return null;
  }
})();

function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return { ...DEFAULTS, ...(v && typeof v === 'object' ? v : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function getSettings() {
  if (!current) current = read();
  return current;
}

function changed(next) {
  const before = current;
  current = next;
  if (JSON.stringify(before) === JSON.stringify(next)) return;
  applyLook(next);
  subs.forEach(f => {
    try {
      f(next, before);
    } catch {}
  });
}

export function setSettings(patch) {
  const next = { ...getSettings(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {}
  changed(next);
  try {
    channel?.postMessage({ type: 'pk-settings' });
  } catch {}
}

export function resetSettings() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
  changed({ ...DEFAULTS });
  try {
    channel?.postMessage({ type: 'pk-settings' });
  } catch {}
}

// fn(next, before) whenever a setting changes (here or in another widget)
export function onSettings(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

window.addEventListener('storage', e => {
  if (e.key === KEY || e.key === null) changed(read());
});
channel?.addEventListener('message', e => {
  if (e.data?.type === 'pk-settings') changed(read());
});

/* ───────── the look: accent colour ───────── */
const hexRgb = h => {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
// the opposite colour (for drawing under the bar's inverting highlight)
export const invertRgb = rgb => rgb.map(v => 255 - v);
const css = rgb => `rgb(${rgb.join(' ')})`;
const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

export function applyLook(s = getSettings()) {
  const root = document.documentElement;
  const acc = (ACCENTS[s.accent] || ACCENTS.mono).color;
  const rgb = hexRgb(acc);
  // text on the accent: dark on light accents, white on dark ones
  const onRgb = lum(rgb) > 0.55 ? [5, 5, 5] : [255, 255, 255];
  const show = css;
  root.style.setProperty('--accent', show(rgb));
  root.style.setProperty('--on-accent', show(onRgb));
  root.style.setProperty('--accent-soft', show(rgb).replace(')', ' / 28%)'));
  root.dataset.accent = s.accent === 'mono' ? 'mono' : 'color';
  // the top pill's background
  const po = Number(s.pillOpacity);
  const pa = Number.isFinite(po) ? Math.max(0, Math.min(100, po)) : 62;
  root.style.setProperty('--pill-alpha', pa + '%');
  // (mostly see-through: the pill's text gets a soft shadow to stay readable)
  root.dataset.pillClear = pa < 40 ? '1' : '0';
  root.style.setProperty('--danger', css([255, 69, 58]));
  // see-through bars: a light tint over the blur (see Backdrop in RetroBar.cs)
  root.dataset.seeThrough = s.seeThrough ? '1' : '0';
}

// apply right away, before anything is drawn
try {
  applyLook(getSettings());
} catch {}
