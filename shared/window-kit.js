/* The plumbing for Pane Killer's own windows that have no helper of their
   own (the tour, feedback): the main top bar runs a few helper commands for
   them, and shows, hides and drags them (see the bar's "helper-call" relay
   and SettingsWin in RetroBar.cs). `from` is how the bar knows which window
   is asking; `title` is the window's title (the C# finds it by that);
   `zebar` is the window's Zebar module. */
import { reportProblem } from './life.js';
import { makeGlass } from './glass.js';

export function makeWindowKit({ zebar, title, from }) {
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
    quiet(win?.setTitle(title));
  } catch {}
  try {
    localStorage.removeItem('pk-' + from + '-starting');
  } catch {}
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const channel = (() => {
    try {
      return new BroadcastChannel('retro-bar');
    } catch {
      return null;
    }
  })();

  // Run one of the main top bar helper's commands (only the few it allows).
  let reqN = 0;
  function barHelper(cmd, args = {}, timeout = 15000) {
    return new Promise((resolve, reject) => {
      if (!channel) return reject(new Error('no channel'));
      const req = from + '-' + Date.now().toString(36) + '-' + ++reqN;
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
      channel.postMessage({ type: 'helper-call', req, cmd, args, from });
    });
  }
  const winDo = (what, extra = {}) =>
    barHelper('settingswin', { do: what, win: from, ...extra }, 4000)
      .then(r => !!r?.ok)
      .catch(() => false);
  const glass = makeGlass((cmd, args) => barHelper(cmd, args, 4000));
  const openUri = uri => barHelper('open', { uri }).catch(err => reportProblem({ title: 'Couldn’t open that', detail: err.message, key: from + '-open' }));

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
  function closeWindow() {
    try {
      if (widget?.close) return quiet(widget.close());
    } catch {}
    window.close();
  }
  function dragWindow(e) {
    if (e.button !== 0 || e.target.closest('button, input, textarea')) return;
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

  return { zebar, widget, channel, barHelper, winDo, glass, openUri, bringForward, closeWindow, dragWindow, sleep };
}
