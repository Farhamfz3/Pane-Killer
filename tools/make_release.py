#!/usr/bin/env python3
"""Builds a Pane Killer release, and (with --publish) puts it on GitHub.

    python3 tools/make_release.py 1.0.1 --config path/to/config.json
    python3 tools/make_release.py 1.0.1 --config ... --setup Setup.exe --publish

Run it from a clone of the repo (github.com/Farhamfz3/Pane-Killer), with the
release's changes committed and pushed. It needs git, node (to read the patch
notes from shared/releases.js) and, for --publish, the gh command.

Before building it checks that the version is the same everywhere:
shared/version.js (VERSION), zpack.json ("version") and shared/releases.js
(an entry for it, which becomes the release's notes on GitHub).

The zip (dist/PaneKiller-<version>.zip) holds only what Pane Killer needs to
run, picked from the files git knows about by FILES below (an allowlist, so
logs, sources and dev tools never end up in it), plus:
  - config.json: the feedback link. It isn't in the repo (it's in
    .gitignore), so it comes from --config (the copy on the developer's PC).
  - release-files.txt: the list of every file in the zip. The updater
    (widget/update.ps1) uses it to know which files are Pane Killer's: it
    replaces those, removes the ones a newer release no longer has, and
    leaves everything else in the folder alone. Setup's uninstaller uses it
    the same way.

--publish makes the GitHub release v<version> (at the pushed main branch)
with the zip and, if given, Setup.exe. The app finds updates through
GitHub's "latest release", and checks the zip against GitHub's SHA-256 of it.
"""
import argparse
import fnmatch
import json
import os
import re
import subprocess
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = 'Farhamfz3/Pane-Killer'

# What goes in a release (matched against `git ls-files`).
WIDGETS = ['widget', 'dock', 'notify', 'search', 'settings', 'tour', 'feedback', 'confetti']
FILES = (
    ['zpack.json', 'LICENSE', 'README.md', 'resources/*', 'shared/fonts.css', 'shared/fonts/*']
    + [w + '/' + f for w in WIDGETS for f in ('index.html', 'app.js', 'styles.css')]
    + ['widget/helper.ps1', 'widget/RetroBar.cs', 'widget/winkey.ps1', 'widget/update.ps1']
)
# must be there, or the release is broken
REQUIRED = ['zpack.json', 'widget/helper.ps1', 'widget/RetroBar.cs', 'widget/update.ps1'] + [w + '/index.html' for w in WIDGETS] + [w + '/app.js' for w in WIDGETS]


def run(*cmd, **kw):
    return subprocess.run(cmd, cwd=ROOT, check=True, capture_output=True, text=True, **kw).stdout


def die(msg):
    print('make_release: ' + msg, file=sys.stderr)
    sys.exit(1)


def notes_for(version):
    from pathlib import Path
    uri = Path(ROOT, 'shared', 'releases.js').as_uri()
    js = "import('" + uri + "').then(m => console.log(JSON.stringify(m.RELEASES)))"
    releases = json.loads(subprocess.run(['node', '--input-type=module', '-e', js], check=True, capture_output=True, text=True, encoding='utf-8').stdout)
    rel = next((r for r in releases if r.get('version') == version), None)
    if not rel:
        die('shared/releases.js has no entry for ' + version + ' (its notes become the release notes)')
    out = []
    if rel.get('title'):
        out.append('**' + rel['title'] + '**\n')
    for f in rel.get('features') or []:
        out.append('### ' + f.get('title', ''))
        if f.get('text'):
            out.append(f['text'])
        out.extend('- ' + s for s in f.get('steps') or [])
        out.append('')
    for sec in rel.get('notes') or []:
        out.append('### ' + sec.get('head', ''))
        out.extend('- ' + i for i in sec.get('items') or [])
        out.append('')
    out.append('---\n')
    out.append('**New to Pane Killer?** Download **Setup.exe** below and run it. '
               'It installs Zebar if you don\'t have it, sets up Pane Killer and starts it.\n')
    out.append('**Already have it?** Pane Killer offers the update by itself (or: Settings › System › Updates).')
    return rel, '\n'.join(out)


def main():
    ap = argparse.ArgumentParser(description='Build (and publish) a Pane Killer release.')
    ap.add_argument('version')
    ap.add_argument('--config', required=True, help='config.json with the feedback link')
    ap.add_argument('--setup', help='Setup.exe to attach to the release')
    ap.add_argument('--publish', action='store_true', help='create the GitHub release')
    ap.add_argument('--out', default=os.path.join(ROOT, 'dist'))
    a = ap.parse_args()
    v = a.version
    if not re.fullmatch(r'\d+\.\d+\.\d+', v):
        die('the version should look like 1.2.3')

    # ---- the version, everywhere ----
    vjs = open(os.path.join(ROOT, 'shared', 'version.js'), encoding='utf-8').read()
    m = re.search(r"export const VERSION = '([^']+)'", vjs)
    if not m or m.group(1) != v:
        die('shared/version.js says ' + (m.group(1) if m else '?') + ', not ' + v)
    zp = json.load(open(os.path.join(ROOT, 'zpack.json'), encoding='utf-8'))
    if zp.get('version') != v:
        die('zpack.json says ' + str(zp.get('version')) + ', not ' + v)
    rel, notes = notes_for(v)

    # ---- config.json ----
    cfg = json.load(open(a.config, encoding='utf-8'))
    if not str(cfg.get('feedback', '')).startswith('pk1:'):
        die(a.config + ' has no feedback link (run tools/set-feedback-link.cmd on the PC)')

    # ---- the files ----
    tracked = run('git', 'ls-files').split('\n')
    files = sorted({f for f in tracked if f and any(fnmatch.fnmatchcase(f, p) for p in FILES)})
    missing = [f for f in REQUIRED if f not in files]
    if missing:
        die('missing from git: ' + ', '.join(missing))
    if run('git', 'status', '--porcelain', '--', *files).strip():
        die('these files have changes that aren\'t committed:\n' + run('git', 'status', '--short', '--', *files))

    os.makedirs(a.out, exist_ok=True)
    zpath = os.path.join(a.out, 'PaneKiller-' + v + '.zip')
    listing = '\n'.join(['# Pane Killer ' + v + ': the files that belong to this release'] + files + ['config.json']) + '\n'
    with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in files:
            z.write(os.path.join(ROOT, f), f)
        z.write(a.config, 'config.json')
        z.writestr('release-files.txt', listing)
    print('built ' + zpath + ' (' + str(len(files) + 2) + ' files, ' + str(os.path.getsize(zpath) // 1024) + ' KB)')

    if not a.publish:
        print('\n--- release notes ---\n' + notes)
        return

    # ---- on GitHub ----
    head = run('git', 'rev-parse', 'HEAD').strip()
    remote = run('git', 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0].strip()
    if head != remote:
        die('push first: main on GitHub is ' + remote[:7] + ', this clone is at ' + head[:7])
    assets = [zpath]
    if a.setup:
        if os.path.basename(a.setup) != 'Setup.exe':
            die('the installer should be called Setup.exe')
        assets.append(a.setup)
    title = 'Pane Killer ' + v + (' — ' + rel['title'] if rel.get('title') else '')
    subprocess.run(['gh', 'release', 'create', 'v' + v, *assets, '--repo', REPO, '--target', head, '--title', title, '--notes', notes, '--latest'], cwd=ROOT, check=True)
    print('published v' + v)


if __name__ == '__main__':
    main()
