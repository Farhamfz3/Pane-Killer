/* Updates: is there a newer Pane Killer on GitHub?

   The newest release (github.com/<REPO>/releases/latest) is read straight
   from GitHub's API (no sign-in; it allows 60 checks an hour per address,
   Pane Killer checks every 6 hours). A release counts when its tag is
   "v<version>" and it has a "PaneKiller-<version>.zip" (made by
   tools/make_release.py). What was found is kept in localStorage
   (pk-update) so every window (settings, search) sees the same thing, and
   announced on the channel ({type:'pk-update'}).

   Installing is done by the main top bar (one place, see widget/src/app.jsx):
   any window asks with startUpdate() ({type:'pk-update-go'}), and the bar
   reports {type:'pk-update-progress', stage, pct, error}. */
import { VERSION, REPO, compareVersions } from './version.js';

const KEY = 'pk-update';
const LATER = 'pk-update-later';
const channel = (() => {
  try {
    return new BroadcastChannel('retro-bar');
  } catch {
    return null;
  }
})();

export function readUpdate() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}
function save(st) {
  try {
    localStorage.setItem(KEY, JSON.stringify(st));
  } catch {}
  channel?.postMessage({ type: 'pk-update', state: st });
}

// the newer release, if there is one
export function newer(st = readUpdate()) {
  const l = st && st.latest;
  return l && compareVersions(l.version, VERSION) > 0 ? l : null;
}

export async function checkForUpdate() {
  const prev = readUpdate();
  try {
    const r = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    // (no releases yet)
    if (r.status === 404) {
      const st = { checkedAt: Date.now(), latest: null, error: null };
      save(st);
      return st;
    }
    if (r.status === 403 || r.status === 429) throw new Error('GitHub asked to wait a while before checking again');
    if (!r.ok) throw new Error('GitHub answered ' + r.status);
    const j = await r.json();
    const version = String(j.tag_name || '').replace(/^v/i, '');
    const zip = (j.assets || []).find(a => /^PaneKiller-[\d.]+\.zip$/i.test(a.name || ''));
    const latest =
      version && zip
        ? {
            version,
            name: j.name || 'Pane Killer ' + version,
            url: zip.browser_download_url,
            size: zip.size || 0,
            digest: zip.digest || '',
            page: j.html_url || 'https://github.com/' + REPO + '/releases',
            date: j.published_at || '',
          }
        : null;
    const st = { checkedAt: Date.now(), latest, error: null };
    save(st);
    return st;
  } catch (e) {
    const st = { ...prev, checkedAt: Date.now(), error: String(e?.message || e) };
    save(st);
    return st;
  }
}

// "Later": not announced again for a day (this version)
export function snoozed(version) {
  try {
    const l = JSON.parse(localStorage.getItem(LATER));
    return !!l && l.version === version && Date.now() < l.until;
  } catch {
    return false;
  }
}
export function snooze(version, ms = 24 * 3600 * 1000) {
  try {
    localStorage.setItem(LATER, JSON.stringify({ version, until: Date.now() + ms }));
  } catch {}
}

export function startUpdate() {
  channel?.postMessage({ type: 'pk-update-go' });
}
