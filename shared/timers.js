// Timers and stopwatches, shared by the search (where you start them), the
// top bar (which shows them on the pill and in its timers menu, and rings
// when one is done) and anything else that wants to look. They live in the
// widgets' shared storage, so every widget sees the same list, and a
// broadcast tells the others the moment something changes.
//
// A timer: { id, kind: 'timer', label, dur, acc, start, running, doneAt, seen }
// A stopwatch: { id, kind: 'stopwatch', label, acc, start, running }
//   acc = time counted before the current run, start = when this run began.

const KEY = 'pk-timers';
const MAX = 12; // more than this at once is surely a mistake

const channel = (() => {
  try {
    return new BroadcastChannel('retro-bar');
  } catch {
    return null;
  }
})();
const local = new Set();

export function getTimers() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter(t => t && t.id && (t.kind === 'timer' || t.kind === 'stopwatch')) : [];
  } catch {
    return [];
  }
}

function save(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {}
  channel?.postMessage({ type: 'timers' });
  for (const fn of local) fn(list);
}

/** Call fn(list) whenever the timers change (here or in another widget). */
export function onTimers(fn) {
  const st = e => e.key === KEY && fn(getTimers());
  const ch = e => e.data?.type === 'timers' && fn(getTimers());
  window.addEventListener('storage', st);
  channel?.addEventListener('message', ch);
  local.add(fn);
  return () => {
    window.removeEventListener('storage', st);
    channel?.removeEventListener('message', ch);
    local.delete(fn);
  };
}

const update = (id, fn) => save(getTimers().map(t => (t.id === id ? fn({ ...t }) : t)));

export const elapsed = (t, now = Date.now()) => (t.acc || 0) + (t.running ? Math.max(0, now - t.start) : 0);
export const remaining = (t, now = Date.now()) => Math.max(0, (t.dur || 0) - elapsed(t, now));
export const isDone = t => t.kind === 'timer' && !!t.doneAt;

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function addTimer(dur, label = '') {
  const t = { id: newId(), kind: 'timer', label: label.trim(), dur, acc: 0, start: Date.now(), running: true, doneAt: null, seen: false };
  save([...getTimers(), t].slice(-MAX));
  return t;
}
export function addStopwatch(label = '') {
  const t = { id: newId(), kind: 'stopwatch', label: label.trim(), acc: 0, start: Date.now(), running: true };
  save([...getTimers(), t].slice(-MAX));
  return t;
}
export function toggleTimer(id) {
  const now = Date.now();
  update(id, t => {
    if (isDone(t)) return t;
    if (t.running) {
      t.acc = elapsed(t, now);
      t.running = false;
    } else {
      t.start = now;
      t.running = true;
    }
    return t;
  });
}
export function cancelTimer(id) {
  save(getTimers().filter(t => t.id !== id));
}
// +1 min on a timer (also brings back one that just finished)
export function addTime(id, ms) {
  const now = Date.now();
  update(id, t => {
    if (t.kind !== 'timer') return t;
    if (isDone(t)) {
      t.dur = ms;
      t.acc = 0;
      t.start = now;
      t.running = true;
      t.doneAt = null;
      t.seen = false;
    } else t.dur += ms;
    return t;
  });
}
export function resetStopwatch(id) {
  update(id, t => {
    t.acc = 0;
    t.start = Date.now();
    return t;
  });
}
/** Mark finished timers done; returns the ones that just finished. */
export function settleTimers(now = Date.now()) {
  const list = getTimers();
  const fresh = [];
  for (const t of list)
    if (t.kind === 'timer' && t.running && !t.doneAt && elapsed(t, now) >= t.dur) {
      t.acc = t.dur;
      t.running = false;
      t.doneAt = now;
      fresh.push(t);
    }
  if (fresh.length) save(list);
  return fresh;
}
export function markSeen(id) {
  const t = getTimers().find(x => x.id === id);
  if (t && !t.seen) update(id, x => ((x.seen = true), x));
}

/* ---- words ---- */
const UNITS = [
  [/^(h|hr|hrs|hour|hours)$/, 3600e3],
  [/^(m|min|mins|minute|minutes)$/, 60e3],
  [/^(s|sec|secs|second|seconds)$/, 1e3],
];
const unitMs = u => UNITS.find(([re]) => re.test(u))?.[1] || 0;

/** "5m", "1h 30m", "90 sec", "1:30", "10 minutes", "1.5 h" -> ms (or 0). */
export function parseDuration(text) {
  const s = text.trim().toLowerCase();
  let m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (m) return m[3] != null ? (+m[1] * 3600 + +m[2] * 60 + +m[3]) * 1e3 : (+m[1] * 60 + +m[2]) * 1e3;
  let total = 0;
  let rest = s.replace(/\band\b/g, ' ');
  const re = /(\d+(?:\.\d+)?)\s*([a-z]+)/g;
  let any = false;
  let last = 0;
  while ((m = re.exec(rest))) {
    if (rest.slice(last, m.index).trim()) return 0; // something that isn't a duration in between
    const ms = unitMs(m[2]);
    if (!ms) return 0;
    total += parseFloat(m[1]) * ms;
    any = true;
    last = re.lastIndex;
  }
  if (rest.slice(last).trim()) {
    // a bare number at the end means minutes ("timer 5")
    const bare = /^(\d+(?:\.\d+)?)$/.exec(rest.slice(last).trim());
    if (!bare || any) return 0;
    total = parseFloat(bare[1]) * 60e3;
    any = true;
  }
  return any ? Math.round(total) : 0;
}

/** What the search box asks for, if it's a timer or a stopwatch:
    "timer 5m", "5 min timer", "timer 10 minutes pizza", "set a timer for
    1:30", "25m timer for focus", "stopwatch", "sw lap test". */
export function parseTimerQuery(q) {
  const s = q.trim().replace(/\s+/g, ' ');
  if (!s) return null;
  let m = /^(?:start (?:a )?)?(?:stopwatch|stop watch|sw)(?: (.*))?$/i.exec(s);
  if (m) return { kind: 'stopwatch', label: (m[1] || '').trim() };
  // timer first: "timer 5m pizza", "set a timer for 5 minutes for pizza"
  m = /^(?:set (?:a )?|start (?:a )?)?timer(?: for)? (.+)$/i.exec(s);
  let body = m ? m[1] : null;
  // duration first: "5 min timer", "5 minute timer for pizza"
  if (!body) {
    m = /^(.+?) ?(?:minute |second |hour |min |sec |hr )?timer(?: (?:for )?(.*))?$/i.exec(s);
    if (m) {
      const unit = /(\d)\s*$/.test(m[1]) && /(minute|min) timer/i.test(s) ? ' min' : /(second|sec) timer/i.test(s) ? ' s' : /(hour|hr) timer/i.test(s) ? ' h' : '';
      const dur = parseDuration(m[1] + unit);
      if (dur) return { kind: 'timer', dur, label: (m[2] || '').replace(/^for /i, '').trim() };
    }
    return null;
  }
  // longest leading part that reads as a duration; the rest is the label
  const words = body.split(' ');
  for (let n = words.length; n > 0; n--) {
    const dur = parseDuration(words.slice(0, n).join(' '));
    if (dur) return { kind: 'timer', dur, label: words.slice(n).join(' ').replace(/^for /i, '').trim() };
  }
  return null;
}

const pad = n => String(n).padStart(2, '0');
/** 4:59, 12:00, 1:02:03 (a countdown rounds up, so it reads 5:00 at the start). */
export function fmtClock(ms, countdown = false) {
  const total = countdown ? Math.ceil(ms / 1000) : Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
}
/** 5 min, 1 h 30 min, 45 s */
export function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + ' s';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return [h && h + ' h', m && m + ' min', !h && r && r + ' s'].filter(Boolean).join(' ');
}
export const timerName = t => t.label || (t.kind === 'timer' ? fmtDur(t.dur) + ' timer' : 'Stopwatch');
