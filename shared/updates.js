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

// a release's zip, in the shape the rest of Pane Killer uses (or null)
function toLatest(j) {
  if (!j || j.draft || j.prerelease) return null;
  const version = String(j.tag_name || '').replace(/^v/i, '');
  const zip = (j.assets || []).find(a => /^PaneKiller-[\d.]+\.zip$/i.test(a.name || ''));
  if (!/^\d+(\.\d+)+$/.test(version) || !zip) return null;
  return {
    version,
    name: j.name || 'Pane Killer ' + version,
    url: zip.browser_download_url,
    size: zip.size || 0,
    digest: zip.digest || '',
    page: j.html_url || 'https://github.com/' + REPO + '/releases',
    date: j.published_at || '',
  };
}

async function getJson(path) {
  // (a new address every time, so no copy of an older answer can come back
  // from any cache on the way)
  const r = await fetch('https://api.github.com/repos/' + REPO + path + (path.includes('?') ? '&' : '?') + 't=' + Date.now(), {
    headers: { Accept: 'application/vnd.github+json' },
    cache: 'no-store',
  });
  if (r.status === 403 || r.status === 429) throw new Error('GitHub asked to wait a while before checking again (' + r.status + ')');
  if (r.status === 404) return { status: 404, json: null };
  if (!r.ok) throw new Error('GitHub answered ' + r.status);
  return { status: r.status, json: await r.json() };
}

/* What's the newest Pane Killer on GitHub? The list of releases (newest
   first) is read and the highest version that has a PaneKiller zip wins,
   so it doesn't matter which one GitHub has marked "latest". `seen` keeps
   what GitHub answered (for the logs and the Updates row). */
export async function checkForUpdate() {
  const prev = readUpdate();
  try {
    const list = await getJson('/releases?per_page=20');
    let all = Array.isArray(list.json) ? list.json : [];
    // (no list: try the "latest" one on its own)
    if (!all.length) {
      const one = await getJson('/releases/latest');
      if (one.json) all = [one.json];
    }
    let latest = null;
    for (const j of all) {
      const l = toLatest(j);
      if (l && (!latest || compareVersions(l.version, latest.version) > 0)) latest = l;
    }
    const seen = all.slice(0, 5).map(j => String(j.tag_name || '?') + (j.draft ? ' (draft)' : j.prerelease ? ' (pre)' : ''));
    const st = { checkedAt: Date.now(), latest, error: null, seen };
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
