/* Opens one of Pane Killer's own windows (settings, the tour), or brings
   it forward if it's already open. Each window answers "<prefix>-ping"
   with "<prefix>-here" on the shared channel, and takes "<prefix>-show"
   (with what to show) while it's running; `stash` leaves the same for it
   in storage, for when it has to be started first. Never throws: if it
   can't open, it says so in a notification. */
import { reportProblem } from './life.js';

// waits up to `ms` for the window to say it's there
function hearFrom(ch, type, ms) {
  return new Promise(resolve => {
    if (!ch) return resolve(false);
    const done = v => {
      clearTimeout(t);
      ch.removeEventListener('message', on);
      resolve(v);
    };
    const on = e => e.data?.type === type && done(true);
    const t = setTimeout(() => done(false), ms);
    ch.addEventListener('message', on);
  });
}

export function windowOpener({ name, label, placement, prefix, stash = () => {}, describe = () => label }) {
  const startingKey = 'pk-' + prefix + '-starting';
  async function open(zebar, payload, log) {
    let ch = null;
    let marked = false;
    try {
      ch = new BroadcastChannel('retro-bar');
    } catch {}
    try {
      stash(payload);
    } catch {}
    try {
      // already there (maybe hidden)? It answers within a moment.
      const answer = hearFrom(ch, prefix + '-here', 400);
      ch?.postMessage({ type: prefix + '-ping' });
      if (await answer) {
        log(name + ' window: showing it');
        ch.postMessage({ type: prefix + '-show', ...payload });
        return;
      }
      // (a second click while it's still starting doesn't open a second one)
      let starting = 0;
      try {
        starting = Number(localStorage.getItem(startingKey) || 0);
      } catch {}
      if (Date.now() - starting < 6000) return log(name + ' window: still starting');
      try {
        localStorage.setItem(startingKey, String(Date.now()));
        marked = true;
      } catch {}
      log(name + ' window: starting it');
      // (the first time takes a few seconds: the top bar's pill says so)
      ch?.postMessage({ type: 'pk-opening', name, on: true, what: describe(payload) });
      const arrived = hearFrom(ch, prefix + '-here', 6000);
      let first = null;
      try {
        await zebar.startWidgetPreset(name, 'default');
      } catch (err) {
        first = err;
        log(name + ' window: starting its preset failed: ' + (err?.message || err));
      }
      if (!first && (await arrived)) return;
      // Zebar didn't start it from its preset: start it by name instead
      if (!first) log(name + ' window: didn’t appear; trying again');
      const second = hearFrom(ch, prefix + '-here', 6000);
      try {
        await zebar.startWidget(name, placement, {});
      } catch (err) {
        throw new Error('Zebar couldn’t open ' + label + ' (' + (err?.message || err) + '). Quit Pane Killer and start it again.');
      }
      if (!(await second)) throw new Error(label[0].toUpperCase() + label.slice(1) + ' didn’t open. Quit Pane Killer and start it again.');
    } finally {
      try {
        if (marked) localStorage.removeItem(startingKey);
      } catch {}
      if (marked) ch?.postMessage({ type: 'pk-opening', name, on: false });
      ch?.close();
    }
  }
  return async (zebar, payload = {}, log = () => {}) => {
    try {
      await open(zebar, payload, log);
    } catch (err) {
      log(name + ' window: ' + (err?.message || err));
      reportProblem({ title: 'Couldn’t open ' + label, detail: String(err?.message || err), key: name + '-window' });
    }
  };
}
