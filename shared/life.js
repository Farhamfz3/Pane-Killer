// Shared by all four widgets (bundled into each one's app.js).
//
// Keeps a widget's PowerShell helper running, and keeps the widget's mostly
// invisible window from blocking clicks while there is no helper to clip it:
//  - until the helper reports its port, the window ignores the mouse
//    (Zebar 3.2+); older Zebar falls back to shrinking an invisible window
//  - if the helper ever stops, the window goes click-through again and the
//    helper is started again (a few times, with growing pauses)
// Zebar's own client library prints every update it receives to the
// console (the tray's update carries every tray icon's picture, and some
// tray icons redraw every second). The web view keeps the last ~1000
// console messages, with everything attached to them, in case its developer
// tools are opened later, which added up to hundreds of MB in the menu
// bar's process. Zebar's chatter is dropped here; warnings and errors still
// go through.
(() => {
  for (const m of ['log', 'debug', 'info']) {
    const original = console[m];
    if (typeof original !== 'function') continue;
    console[m] = function (...args) {
      // Zebar's messages (whatever their wording, which differs between its
      // versions) and anything carrying data objects: these are what the
      // web view would keep alive. Our own logs are plain text.
      if (args.some(a => (a !== null && typeof a === 'object') || typeof a === 'function')) return;
      if (typeof args[0] === 'string' && args[0].includes('[Zebar]')) return;
      return original.apply(console, args);
    };
  }
})();

// Requests to the helper. When Wi-Fi turns off or on, the web view cancels
// whatever requests are in flight at that moment, even ones to this PC's own
// helper. Requests that only read something, or that can safely happen
// twice, are tried once more instead of failing.
const SAFE_TWICE = new Set([
  'alive', 'apps', 'applist', 'bin', 'bt', 'btpairstatus', 'cursor', 'fginfo', 'files', 'icon', 'image',
  'indexstatus', 'jobpoll', 'layouts', 'notifs', 'pins', 'region', 'stats', 'status', 'taskbar', 'thumbs',
  'trayowners', 'wifi', 'wins', 'ytcheck', 'ytfolders', 'ytinfo', 'ytplaylist', 'ytproxystatus', 'ytsearch',
  'ytsuggest', 'ytfile', 'focusself', 'reserve', 'snaps', 'winkeystatus', 'dockspan',
]);
export async function callHelper(port, token, cmd, args = {}) {
  if (!port) throw new Error('helper not ready');
  const go = () =>
    fetch(`http://127.0.0.1:${port}/${token}`, { method: 'POST', body: JSON.stringify({ cmd, ...args }) }).then(r => r.json());
  try {
    return await go();
  } catch (e) {
    if (!SAFE_TWICE.has(cmd) || !(e instanceof TypeError)) throw e;
    await new Promise(r => setTimeout(r, 250));
    return go();
  }
}

// ───────── logging ─────────
// Each widget's log lines go to its helper, which adds them to
// %LOCALAPPDATA%\RetroBar\logs\<widget>.log (the same file as the helper's
// own lines), so writing a line costs one small local request instead of
// starting a PowerShell. Lines from before the helper is up wait for it;
// if it never comes, they're written straight to <widget>-page.log there.
// The same line is only written once every 10 seconds.
const encodePs = script => {
  let bin = '';
  for (let i = 0; i < script.length; i++) {
    const c = script.charCodeAt(i);
    bin += String.fromCharCode(c & 255, c >> 8);
  }
  return btoa(bin);
};
export function makeLog({ zebar, mode, tag }) {
  const recent = new Map();
  let port = null;
  let token = null;
  let queue = [];
  let direct = null;
  const stamp = () => new Date().toTimeString().slice(0, 8);
  const send = text => callHelper(port, token, 'log', { text }).catch(() => {});
  const writeDirect = () => {
    direct = null;
    if (port || !queue.length) return;
    const lines = queue;
    queue = [];
    const q = v => "'" + String(v).replace(/'/g, "''") + "'";
    const script =
      "$d = Join-Path $env:LOCALAPPDATA 'RetroBar\\logs'; $null = New-Item -ItemType Directory -Force -Path $d; " +
      'Add-Content -LiteralPath (Join-Path $d ' + q(mode + '-page.log') + ') -Value @(' +
      lines.map(l => q(new Date().toISOString().slice(0, 10) + ' ' + l)).join(',') + ')';
    zebar
      ?.shellExec('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encodePs(script)])
      .catch(() => {});
  };
  function log(msg) {
    msg = String(msg);
    console.log(tag, msg);
    const now = Date.now();
    if (now - (recent.get(msg) || 0) < 10000) return;
    recent.set(msg, now);
    if (recent.size > 100) for (const [k, t] of recent) if (now - t >= 10000) recent.delete(k);
    if (port) return send(msg);
    queue.push(stamp() + ' ' + msg);
    if (queue.length > 200) queue.shift();
    // no helper half a minute later: write them directly
    if (!direct) direct = setTimeout(writeDirect, 30000);
  }
  log.connect = (p, t) => {
    port = p;
    token = t;
    clearTimeout(direct);
    direct = null;
    const waiting = queue;
    queue = [];
    for (const l of waiting) send('(at ' + l.slice(0, 8) + ') ' + l.slice(9));
  };
  log.disconnect = () => {
    port = null;
  };
  return log;
}

// ───────── problem cards ─────────
// Anything that goes wrong (a pinned app that's gone, a folder that can't
// be opened, a download that failed…) is shown as a small card by the
// notifications widget, whichever widget it happened in. A card can carry
// buttons; pressing one calls back into the widget that reported it.
const pkChannel = (() => {
  try {
    return new BroadcastChannel('retro-bar');
  } catch {
    return null;
  }
})();
const problemActions = new Map();
export function reportProblem({ title, detail = '', key, actions = [], kind = 'error' }, onAction) {
  if (!title) return;
  const id = Math.random().toString(36).slice(2, 12);
  if (onAction && actions.length) {
    problemActions.set(id, onAction);
    setTimeout(() => problemActions.delete(id), 10 * 60 * 1000);
  }
  try {
    pkChannel?.postMessage({ type: 'pk-problem', id, title: String(title), detail: String(detail || ''), key: key || String(title), actions, kind });
  } catch {}
}
pkChannel?.addEventListener('message', e => {
  const m = e.data || {};
  if (m.type !== 'pk-problem-action') return;
  const f = problemActions.get(m.id);
  if (!f) return;
  problemActions.delete(m.id);
  try {
    f(m.action);
  } catch {}
});
// What a widget is called in messages about it.
const WIDGET_NAMES = { bar: 'top bar', dock: 'dock', notify: 'notifications', search: 'search' };

export function runHelper({ zebar, mode, path, title, token, log, tauriWin, onLine, onPort, onExit, shrinkWhenParked = false }) {
  let parked = null; // 'ignore' | 'shrunk'
  let geo = null;
  let starts = [];
  let stopped = false;
  let aliveTimer = null;
  // tells the helper "this page is still alive" (the menu bar's helper
  // restarts Pane Killer if its page goes quiet for minutes)
  let memTimer = null;
  const startAlive = port => {
    clearInterval(aliveTimer);
    const ping = () => callHelper(port, token, 'alive').catch(() => {});
    ping();
    aliveTimer = setInterval(ping, 10000);
    // memory report into the helper's log: every 15 s for the first 10
    // minutes, then every 5 minutes
    clearTimeout(memTimer);
    const began = Date.now();
    const report = () => {
      try {
        const m = performance.memory || {};
        const mb = v => (v ? Math.round(v / 1048576) : '?');
        const st = window.__pkStats || {};
        const counts = Object.keys(st).map(k => k + ' ' + st[k]).join(', ');
        for (const k in st) st[k] = 0;
        const text =
          'memory: js ' + mb(m.usedJSHeapSize) + ' of ' + mb(m.totalJSHeapSize) + ' MB, ' +
          document.getElementsByTagName('*').length + ' elements, ' + document.images.length + ' images' +
          (counts ? ' | since last: ' + counts : '');
        callHelper(port, token, 'log', { text }).catch(() => {});
      } catch {}
      memTimer = setTimeout(report, Date.now() - began < 600000 ? 15000 : 300000);
    };
    memTimer = setTimeout(report, 3000);
  };

  const park = async () => {
    if (parked) return;
    const t = tauriWin();
    if (!t) return;
    try {
      await t.setIgnoreCursorEvents(true);
      parked = 'ignore';
      return;
    } catch {}
    if (!shrinkWhenParked) return;
    try {
      const [pos, size] = await Promise.all([t.outerPosition(), t.outerSize()]);
      geo = { x: pos.x, y: pos.y, w: size.width, h: size.height };
      await t.setSize({ type: 'Physical', width: 1, height: 1 });
      parked = 'shrunk';
    } catch (e) {
      log('could not park the window: ' + (e?.message || e));
    }
  };
  const unpark = async () => {
    const t = tauriWin();
    const was = parked;
    parked = null;
    if (!t || !was) return;
    try {
      if (was === 'ignore') await t.setIgnoreCursorEvents(false);
      else if (geo) {
        await t.setPosition({ type: 'Physical', x: geo.x, y: geo.y });
        await t.setSize({ type: 'Physical', width: geo.w, height: geo.h });
      }
    } catch (e) {
      log('could not unpark the window: ' + (e?.message || e));
    }
  };

  const retry = why => {
    if (stopped) return;
    const now = Date.now();
    starts = starts.filter(s => now - s < 10 * 60 * 1000);
    if (starts.length >= 6) {
      reportProblem({
        title: 'The ' + (WIDGET_NAMES[mode] || mode) + ' stopped working',
        detail: 'Its background helper keeps closing. Restart Pane Killer from the power menu; if it happens again, the log in %LOCALAPPDATA%\\RetroBar\\logs says why.',
        key: 'helper-dead-' + mode,
      });
      return log('helper keeps stopping (' + why + '); not restarting it again');
    }
    const wait = 1500 * starts.length;
    log('restarting the helper in ' + wait + ' ms (' + why + ')');
    setTimeout(start, wait);
  };

  const start = () => {
    starts.push(Date.now());
    let buf = '';
    let gotPort = false;
    Promise.resolve(tauriWin()?.setTitle(title)).catch(() => {});
    zebar
      .shellSpawn('powershell', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', path, '-title', title, '-token', token, '-mode', mode,
      ])
      .then(p => {
        log('helper started');
        p.onStdout(out => {
          buf += String(out) + '\n';
          const lines = buf.split(/\r?\n/);
          buf = lines.pop();
          for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;
            if (line.startsWith('PORT:')) {
              gotPort = true;
              const port = Number(line.slice(5));
              log.connect?.(port, token);
              log('helper server on port ' + port);
              onPort(port);
              startAlive(port);
              // let the widget clip its window first, then take the mouse back
              setTimeout(unpark, 80);
            } else if (line.startsWith('LOG:')) console.log('helper:', line.slice(4)); // (already in the log file)
            else if (line.startsWith('CARD:')) {
              // the helper reporting a problem by itself
              try {
                reportProblem(JSON.parse(line.slice(5)));
              } catch {}
            } else onLine?.(line);
          }
        });
        p.onStderr(err => log('helper stderr: ' + String(err).slice(0, 400)));
        p.onExit?.(e => {
          log.disconnect?.();
          log('helper exited ' + JSON.stringify(e));
          clearInterval(aliveTimer);
          clearTimeout(memTimer);
          onExit?.();
          park();
          retry(gotPort ? 'it exited' : 'it exited before starting');
        });
      })
      .catch(err => {
        log('helper failed to start: ' + (err?.message || err));
        retry('spawn failed');
      });
  };

  park();
  start();
  return () => {
    stopped = true;
    clearInterval(aliveTimer);
  };
}

// These widgets are web pages inside Zebar, so the browser's own features
// are still there underneath: its right-click menu (Back / Refresh / Print /
// Inspect), reload and zoom keys, the mouse's back button, and dropping a
// file onto the page (which navigates to it). Any of them can wreck a widget
// or leave it stuck, so they're switched off. Text boxes keep their
// right-click menu for copy / paste.
export function lockDownPage() {
  const editable = t => t?.closest?.('input, textarea, [contenteditable="true"]');
  document.addEventListener('contextmenu', e => {
    if (!editable(e.target)) e.preventDefault();
  });
  window.addEventListener(
    'keydown',
    e => {
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (
        k === 'f5' ||
        k === 'f3' ||
        k === 'f7' ||
        k === 'browserback' ||
        k === 'browserforward' ||
        (e.altKey && (k === 'arrowleft' || k === 'arrowright' || k === 'home' || k === 'f4')) ||
        (ctrl && ['r', 'p', 's', 'u', 'f', 'g', 'j', 'h', 'o', 'n', 't', 'w', '+', '=', '-', '_', '0'].includes(k)) ||
        (ctrl && e.shiftKey && ['i', 'j', 'c', 'r', 'delete'].includes(k))
      )
        e.preventDefault();
    },
    true,
  );
  // ctrl + wheel would zoom the page
  window.addEventListener('wheel', e => e.ctrlKey && e.preventDefault(), { passive: false });
  // mouse back / forward buttons
  const navButtons = e => (e.button === 3 || e.button === 4) && e.preventDefault();
  window.addEventListener('mouseup', navButtons, true);
  window.addEventListener('auxclick', navButtons, true);
  // a dropped file must not replace the page (drop targets still work)
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());
}
