// Pane Killer's tour window. Built into ../app.js.
//
// Two kinds of tour, in pages you go through with Next and Back:
//   welcome   the first time Pane Killer runs (or from the search or the
//             settings): what each part does, then a few things to set up
//   whatsnew  after an update: a page for each new feature, then the
//             written patch notes (shared/releases.js)
// Like the settings window it has no helper of its own: the main top bar
// shows, hides and drags it, and runs the few setup commands for it.
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import * as zebar from 'https://esm.sh/zebar@3.0';
import { lockDownPage, reportProblem } from '../../shared/life.js';
import { useGlassPiece } from '../../shared/glass.js';
import { makeWindowKit } from '../../shared/window-kit.js';
import { getSettings, setSettings, onSettings, ACCENTS } from '../../shared/settings.js';
import { VERSION, compareVersions } from '../../shared/version.js';
import { RELEASES, releasesBetween } from '../../shared/releases.js';
import { TOUR_ASK, readTour, writeTour } from '../../shared/open-tour.js';
import { openSettingsWindow } from '../../shared/open-settings.js';
import { openFeedback } from '../../shared/open-feedback.js';
import { SCENES, LookPreview } from './scenes.jsx';
import { useClock } from './stage.jsx';
lockDownPage();

const TITLE = 'Pane Killer tour';

/* ───────────────────────── the window ───────────────────────── */
const { channel, barHelper, winDo, glass, openUri, bringForward, closeWindow, dragWindow } = makeWindowKit({ zebar, title: TITLE, from: 'tour' });

function readAsk() {
  try {
    const a = JSON.parse(localStorage.getItem(TOUR_ASK) || 'null');
    localStorage.removeItem(TOUR_ASK);
    return a && Date.now() - (a.at || 0) < 60000 ? a : null;
  } catch {
    return null;
  }
}

/* ───────────────────────── small parts ───────────────────────── */
const Toggle = ({ on, onChange, disabled }) => (
  <button className={'toggle' + (on ? ' on' : '') + (disabled ? ' disabled' : '')} role="switch" aria-checked={!!on} onClick={() => !disabled && onChange(!on)}>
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
const Key = ({ children }) => <kbd className="key">{children}</kbd>;

// a scene, playing while its page is shown
function Scene({ name }) {
  const s = SCENES[name];
  const t = useClock(s?.loop || 1000, !!s);
  if (!s) return null;
  return <s.Scene t={t} />;
}

/* ───────────────────────── setup controls ───────────────────────── */
function LookSetup({ s }) {
  return (
    <div className="setup">
      <div className="setup-row col">
        <span className="setup-label">Accent colour</span>
        <span className="swatches">
          {Object.entries(ACCENTS).map(([id, a]) => (
            <button
              key={id}
              className={'swatch' + (s.accent === id ? ' on' : '')}
              style={{ background: a.color }}
              title={a.label}
              aria-label={a.label}
              onClick={() => setSettings({ accent: id })}
            />
          ))}
        </span>
        <span className="setup-sub">{(ACCENTS[s.accent] || ACCENTS.mono).label}. Used for highlights, switches and selected items.</span>
      </div>
      <div className="setup-row">
        <span className="setup-text">
          <span className="setup-label">Glass Mode</span>
          <span className="setup-sub">Frosted, see-through bars, menus and windows instead of solid black.</span>
        </span>
        <Toggle on={!!s.seeThrough} onChange={v => setSettings({ seeThrough: v })} />
      </div>
    </div>
  );
}

function TaskbarSetup({ s }) {
  return (
    <div className="setup">
      <div className="setup-row">
        <span className="setup-text">
          <span className="setup-label">Hide the Windows taskbar</span>
          <span className="setup-sub">{s.hideTaskbar ? 'On. The dock takes the taskbar’s place.' : 'Off. The Windows taskbar stays visible under the dock.'}</span>
        </span>
        <Toggle on={!!s.hideTaskbar} onChange={v => setSettings({ hideTaskbar: v })} />
      </div>
    </div>
  );
}

// "Run as administrator": the same steps as in the settings, then a
// restart (the tour carries on where it was afterwards: see onRestart)
function AdminSetup({ onRestart }) {
  const [st, setSt] = useState(null);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const poll = useRef(null);
  useEffect(() => {
    barHelper('adminstatus')
      .then(r => r && !r.error && setSt(r))
      .catch(err => setFailed(err.message));
    return () => clearInterval(poll.current);
  }, []);
  const restart = () => {
    onRestart();
    setNote('Restarting Pane Killer. The tour continues afterwards.');
    barHelper('shellquit', { restart: true }).catch(() => {
      setBusy(false);
      setNote('Couldn’t restart. Use “Restart Pane Killer” in the power menu.');
    });
  };
  const run = async () => {
    setBusy(true);
    setNote('Approve the Windows prompt…');
    const r = await barHelper('adminsetup', { on: true }, 120000).catch(() => null);
    if (!r || !r.ok) {
      setBusy(false);
      setNote(r?.error === 'declined' ? 'Not turned on: the Windows prompt was declined.' : 'Couldn’t start the setup.');
      return;
    }
    let tries = 0;
    clearInterval(poll.current);
    poll.current = setInterval(async () => {
      tries++;
      const s2 = await barHelper('adminstatus').catch(() => null);
      if (s2 && !s2.error) setSt(s2);
      const last = s2?.last || '';
      if (/^failed/.test(last)) {
        clearInterval(poll.current);
        setBusy(false);
        setNote('Setup failed: ' + last.slice(8, 120));
      } else if (last === 'ok') {
        clearInterval(poll.current);
        restart();
      } else if (tries > 60) {
        clearInterval(poll.current);
        setBusy(false);
        setNote('Still waiting. Try again.');
      }
    }, 750);
  };
  const on = !!st?.on;
  const status = failed
    ? failed
    : !st
      ? 'Checking…'
      : note ||
        (!st.canElevate
          ? 'This Windows account doesn’t have administrator rights, so this can’t be turned on. Everything else works without it.'
          : on && st.elevated
            ? 'On. Pane Killer is running with administrator rights.'
            : on
              ? 'Turned on, but Pane Killer is still running without administrator rights.'
              : 'Off.');
  return (
    <div className="setup">
      <div className="setup-row">
        <span className="setup-text">
          <span className="setup-label">Run as administrator</span>
          <span className="setup-sub">{status}</span>
        </span>
        {busy ? (
          <Dots />
        ) : on && st && !st.elevated ? (
          <button className="btn" onClick={restart}>
            Restart now
          </button>
        ) : !on && st?.canElevate ? (
          <button className="btn primary" onClick={run}>
            Turn on
          </button>
        ) : on ? (
          <span className="setup-done">{OK}</span>
        ) : null}
      </div>
    </div>
  );
}

function WinKeySetup() {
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
  const run = async () => {
    setBusy(true);
    setNote('Approve the Windows prompt…');
    const r = await barHelper('winkeysetup', { remove: false }, 120000).catch(() => null);
    if (!r || !r.ok) {
      setBusy(false);
      setNote(r?.error === 'declined' ? 'Not set up: the Windows prompt was declined.' : 'Couldn’t start the setup.');
      return;
    }
    let tries = 0;
    clearInterval(poll.current);
    poll.current = setInterval(async () => {
      tries++;
      const s2 = await barHelper('winkeystatus').catch(() => null);
      if (s2 && !s2.error) setSt(s2);
      const done = s2 && s2.installed && s2.current && s2.running;
      const failed = s2 && /^failed/.test(s2.last || '');
      if (done || failed || tries > 40) {
        clearInterval(poll.current);
        setBusy(false);
        setNote(done ? '' : failed ? 'Setup failed: ' + s2.last.slice(8, 100) : 'Still waiting. Try again.');
      }
    }, 750);
  };
  const status = note || (!st ? 'Checking…' : on ? 'Set up. The Windows key opens the search everywhere.' : st.installed ? 'Installed, but it needs fixing.' : 'Not set up.');
  return (
    <div className="setup">
      <div className="setup-row">
        <span className="setup-text">
          <span className="setup-label">Windows key in administrator apps</span>
          <span className="setup-sub">{status}</span>
        </span>
        {busy ? (
          <Dots />
        ) : on ? (
          <span className="setup-done">{OK}</span>
        ) : (
          <button className="btn primary" disabled={!st} onClick={run}>
            {st?.installed ? 'Fix' : 'Set up'}
          </button>
        )}
      </div>
    </div>
  );
}

function FeedbackCta() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn primary cta"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await openFeedback(zebar, {});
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
        <>
          <svg viewBox="0 0 16 16" className="cta-ico">
            <path d="M1.5 8l13-6-4 12.5-2.8-4.6zM7.7 9.9L14.5 2" />
          </svg>
          Send feedback now
        </>
      )}
    </button>
  );
}

const OK = (
  <svg viewBox="0 0 16 16" className="ok-ico">
    <path d="M3 8.5l3.2 3L13 4.5" />
  </svg>
);

/* ───────────────────────── the pages ───────────────────────── */
// welcome: the tour of the parts, then the setup, then done
const WELCOME = [
  {
    id: 'hello',
    chapter: 'Tour',
    scene: 'boot',
    kicker: 'Welcome',
    title: 'Welcome to Pane Killer',
    text: 'Pane Killer replaces the Windows taskbar with a top bar, a dock, a fast search and its own notifications, all in a black-and-white retro style.',
    steps: ['The next pages show how each part works.', 'After that you can set up a few things. It takes about three minutes.'],
    tip: (
      <>
        Use <Key>←</Key> <Key>→</Key> or the buttons below to move between pages.
      </>
    ),
  },
  {
    id: 'topbar',
    chapter: 'Tour',
    scene: 'topbar',
    kicker: 'The top bar',
    title: 'The pill and the top bar',
    text: 'The pill at the top of the screen shows what’s playing, your battery and the time. Move the pointer to the top edge of the screen and the full top bar slides out.',
    steps: [
      'Click an item for its menu: Wi-Fi, Bluetooth, volume, brightness, battery and more.',
      'Scroll over the volume or brightness icon to change it.',
      'The power button on the far left has Shut down, Restart, Sleep and Quit Pane Killer.',
    ],
  },
  {
    id: 'songcard',
    chapter: 'Tour',
    scene: 'songcard',
    kicker: 'Now playing',
    title: 'Song cards',
    text: 'When a new song or video starts, the pill grows into a card with its cover, title and artist, then shrinks back after a few seconds.',
    steps: [
      'Play, pause and skip from Now playing, in the middle of the top bar.',
      'Works with Spotify, web browsers, Media Player and any other app that shows media controls in Windows.',
    ],
  },
  {
    id: 'dock',
    chapter: 'Tour',
    scene: 'dock',
    kicker: 'The dock',
    title: 'Your apps, at the bottom',
    text: 'The dock holds your pinned apps and every app that’s open. Move the pointer to the bottom edge to bring it up. It tucks away again when you move off it.',
    steps: [
      'Click an app to open it, or to bring it to the front. A dot under an icon means it’s open.',
      'Rest the pointer on an open app to see previews of its windows.',
      'Right-click an app for more options, such as opening a new window or removing it from the dock.',
    ],
  },
  {
    id: 'search',
    chapter: 'Tour',
    scene: 'search',
    kicker: 'Search',
    title: 'Find anything with one key',
    text: 'Press the Windows key to search your apps, files, folders and the web. Start typing and press Enter to open the top result.',
    steps: [
      <>
        <Key>Ctrl</Key> <Key>Enter</Key> opens a file’s location. Right-click a result for more options.
      </>,
      'Type a sum like 12*7 or a conversion like 5 km in miles for an instant answer.',
      'Also in the search: an emoji picker, a spell checker and the Downloader.',
    ],
    tip: (
      <>
        <Key>⊞ Win</Key> opens and closes the search.
      </>
    ),
  },
  {
    id: 'timers',
    chapter: 'Tour',
    scene: 'timers',
    kicker: 'Timers',
    title: 'Timers and stopwatches',
    text: 'Type “timer 5m” in the search and press Enter. The timer counts down on the pill, and when time is up the pill shows a card and plays a chime.',
    steps: [
      'Type “stopwatch” to start a stopwatch.',
      'Type “timers” to see the ones running, and to pause or stop them.',
      'You can add a name: “timer 25m pizza”.',
    ],
  },
  {
    id: 'clipboard',
    chapter: 'Tour',
    scene: 'clipboard',
    kicker: 'Clipboard history',
    title: 'Paste what you copied earlier',
    text: 'Pane Killer keeps the text, links, images and files you copy. Type “clip” in the search to see them, pick one and press Enter to paste it where you were typing.',
    steps: [
      'Pin the items you use often. Pinned items are always kept.',
      'The history stays on this PC and is encrypted to your Windows account.',
      'Anything copied from a password manager is never kept.',
    ],
  },
  {
    id: 'notifications',
    chapter: 'Tour',
    scene: 'notifications',
    kicker: 'Notifications',
    title: 'Notifications from the pill',
    text: 'Notifications from your apps grow out of the pill at the top of the screen, so they don’t cover what you’re working on.',
    steps: [
      'Click a notification on the pill to open the app that sent it.',
      'Earlier ones wait in the notification area under the clock (out whenever the full top bar is), grouped by app. Click a group to spread it out.',
      'Swipe a notification sideways in the notification area to dismiss it. Ones on the pill go away by themselves.',
      'Windows’ own pop-ups stay hidden while Pane Killer runs, so nothing shows up twice.',
    ],
  },
  {
    id: 'downloader',
    chapter: 'Tour',
    scene: 'downloader',
    kicker: 'Downloader',
    title: 'Save videos and sounds',
    text: 'Type “downloader” in the search to look up videos on YouTube, free stock videos and sound effects on Pixabay, and meme sounds on MyInstants, all side by side. Preview anything before you save it.',
    steps: [
      'Pick a result, choose the part you want, the quality, or audio only, then select Download.',
      'Files are saved to your media folder in formats that open in editing apps, and can go straight into the open DaVinci Resolve project.',
      'Pixabay needs a free API key. Add it in Settings › Downloader.',
    ],
  },
  {
    id: 'tray',
    chapter: 'Tour',
    scene: 'tray',
    kicker: 'Tray icons',
    title: 'Pin the icons you need',
    text: 'Apps running in the background have their icons on the right of the top bar. Drag an icon to the right of the arrow to pin it, so it’s always visible.',
    steps: ['Drag icons to change their order. Pane Killer remembers it.', 'Drag a pinned icon back to the left of the arrow to unpin it.', 'Click the arrow to show or hide the rest.'],
  },
  {
    id: 'yours',
    chapter: 'Tour',
    scene: 'makeityours',
    kicker: 'Settings',
    title: 'Make it yours',
    text: 'Almost everything can be changed in the settings: colours, what’s on the top bar and the pill, how the dock and the search behave, and more.',
    steps: [
      'Open the settings with the gear on the top bar, or type “settings” in the search.',
      'In Top bar, drag items to rearrange the bar, or hide the ones you don’t use.',
      'Glass Mode makes the bars and menus frosted and see-through.',
    ],
  },
  {
    id: 'look',
    chapter: 'Set up',
    visual: 'look',
    kicker: 'Set up · 1 of 4',
    title: 'Choose your look',
    text: 'Pick an accent colour and choose between solid black and Glass Mode. Your choice applies right away, so you can try them out.',
    Controls: LookSetup,
  },
  {
    id: 'taskbar',
    chapter: 'Set up',
    scene: 'taskbar',
    kicker: 'Set up · 2 of 4',
    title: 'The Windows taskbar',
    text: 'The dock replaces the Windows taskbar, so Pane Killer hides the taskbar while it’s running. It comes back by itself when you quit Pane Killer.',
    Controls: TaskbarSetup,
  },
  {
    id: 'admin',
    chapter: 'Set up',
    scene: 'admin',
    kicker: 'Set up · 3 of 4 · Recommended',
    title: 'Administrator mode',
    text: 'Windows doesn’t let normal apps control apps that run as administrator, such as Task Manager. With administrator mode on, Pane Killer works over those apps too.',
    steps: ['Windows asks for permission once, then Pane Killer restarts.', 'This tour continues where you left off.'],
    Controls: AdminSetup,
  },
  {
    id: 'winkey',
    chapter: 'Set up',
    scene: 'winkey',
    kicker: 'Set up · 4 of 4 · Recommended',
    title: 'The Windows key, everywhere',
    text: 'While an administrator app is in front, Windows hides the Windows key from Pane Killer and opens the Start menu instead. A small helper fixes this, so the key always opens the search.',
    steps: ['Windows asks for permission once.', 'The helper starts by itself when you sign in.'],
    Controls: WinKeySetup,
  },
  {
    id: 'feedback',
    chapter: 'Feedback',
    scene: 'feedback',
    spotlight: true,
    kicker: 'Important · Please read',
    title: 'Help shape Pane Killer',
    text: 'Pane Killer is new, and you’re one of its first users. If something breaks, looks off, or could be better, tell the developer. It goes straight to them, and it’s how Pane Killer gets better.',
    steps: [
      'Type “feedback” in the search, or press Report it on a problem card.',
      <>
        Paste screenshots with <Key>Ctrl</Key> <Key>V</Key>, or drop in a short video.
      </>,
      'Keep “Include log files” on, so problems are quick to find.',
    ],
    Controls: FeedbackCta,
    hold: 4000,
  },
  {
    id: 'done',
    chapter: 'Done',
    scene: 'allset',
    kicker: 'All set',
    title: 'You’re ready to go',
    text: 'A few things to remember:',
    shortcuts: [
      [<Key>⊞ Win</Key>, 'Search apps, files and the web'],
      [<code>clip</code>, 'Clipboard history'],
      [<code>timer 5m</code>, 'Start a timer'],
      [<code>settings</code>, 'Pane Killer settings'],
      [<code>welcome</code>, 'See this tour again'],
      [<code>feedback</code>, 'Report a problem or send an idea'],
    ],
    next: 'Start using Pane Killer',
  },
];

// what's new: each new feature of the releases since `since`, then notes
function whatsNewPages(since) {
  let list = since ? releasesBetween(since, VERSION, compareVersions) : RELEASES.filter(r => compareVersions(r.version, VERSION) <= 0).slice(0, 1);
  if (!list.length) list = RELEASES.filter(r => r.version === VERSION);
  const oldestFirst = [...list].reverse();
  const pages = [];
  for (const r of oldestFirst)
    for (const f of r.features || [])
      pages.push({
        id: r.version + '-' + pages.length,
        chapter: 'New',
        scene: f.scene,
        kicker: f.kicker || 'New in ' + r.version,
        title: f.title,
        text: f.text,
        steps: f.steps,
        tip: f.keys?.length ? (
          <>
            Shortcut:{' '}
            {f.keys.map((k, i) => (
              <React.Fragment key={i}>
                {i > 0 && ' + '}
                <Key>{k}</Key>
              </React.Fragment>
            ))}
          </>
        ) : null,
      });
  pages.push({ id: 'notes', chapter: 'Notes', notes: list, kicker: 'Patch notes', title: list.length > 1 ? 'Everything that changed' : 'What changed in ' + (list[0]?.version || VERSION), next: 'Done' });
  return pages;
}

/* ───────────────────────── one page ───────────────────────── */
function Visual({ page, s }) {
  if (page.scene) return <Scene name={page.scene} />;
  if (page.visual === 'look') return <LookPreview accent={(ACCENTS[s.accent] || ACCENTS.mono).color} glass={!!s.seeThrough} />;
  return null;
}

function Notes({ list }) {
  return (
    <div className="notes">
      {list.map(r => (
        <section key={r.version} className="notes-rel">
          <div className="notes-head">
            <b>{r.version}</b>
            {r.title && <span>{r.title}</span>}
            {r.date && <span className="notes-date">{fmtDate(r.date)}</span>}
          </div>
          {(r.notes || []).map((sec, i) => (
            <div key={i} className="notes-sec">
              <div className="notes-sec-head">{sec.head}</div>
              <ul>
                {sec.items.map((it, j) => (
                  <li key={j}>{it}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
const fmtDate = d => {
  try {
    return new Date(d + 'T12:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  } catch {
    return d;
  }
};

function Page({ page, dir, s, onRestart }) {
  const wide = !!page.notes;
  return (
    <section className={'page ' + (dir < 0 ? 'enter-back' : 'enter-next') + (wide ? ' wide' : '') + (page.spotlight ? ' spotlight' : '')}>
      {!wide && (
        <div className="visual">
          <Visual page={page} s={s} />
        </div>
      )}
      <div className="words">
        <div className="kicker" style={{ '--d': '0ms' }}>
          {page.spotlight && <span className="kicker-dot" />}
          {page.kicker}
        </div>
        <h1 style={{ '--d': '40ms' }}>{page.title}</h1>
        {page.text && (
          <p className="lead" style={{ '--d': '80ms' }}>
            {page.text}
          </p>
        )}
        {page.spotlight && page.Controls && (
          <div className="controls cta-wrap" style={{ '--d': '110ms' }}>
            <page.Controls s={s} onRestart={onRestart} />
          </div>
        )}
        {page.steps?.length > 0 && (
          <ul className="steps" style={{ '--d': '120ms' }}>
            {page.steps.map((st, i) => (
              <li key={i}>{st}</li>
            ))}
          </ul>
        )}
        {page.shortcuts && (
          <div className="shortcuts" style={{ '--d': '120ms' }}>
            {page.shortcuts.map(([k, what], i) => (
              <div key={i} className="shortcut">
                <span className="shortcut-key">{k}</span>
                <span>{what}</span>
              </div>
            ))}
          </div>
        )}
        {page.Controls && !page.spotlight && (
          <div className="controls" style={{ '--d': '160ms' }}>
            <page.Controls s={s} onRestart={onRestart} />
          </div>
        )}
        {page.notes && (
          <div className="controls" style={{ '--d': '120ms' }}>
            <Notes list={page.notes} />
          </div>
        )}
        {page.tip && (
          <div className="tip" style={{ '--d': '200ms' }}>
            {page.tip}
          </div>
        )}
      </div>
    </section>
  );
}

/* ───────────────────────── the window ───────────────────────── */
function startFrom(ask) {
  const st = readTour();
  const resume = st.resume && Date.now() - (st.resume.at || 0) < 10 * 60000 ? st.resume : null;
  const a = ask || resume || { mode: 'welcome' };
  return { mode: a.mode === 'whatsnew' ? 'whatsnew' : 'welcome', since: a.since || '', page: Math.max(0, a.page | 0) };
}

function App() {
  const [s, setS] = useState(getSettings);
  const [at, setAt] = useState(() => startFrom(readAsk()));
  const [shown, setShown] = useState(false);
  // while it's hidden nothing is drawn (no animations running unseen)
  const [live, setLive] = useState(true);
  const panelRef = useRef(null);
  const pages = useMemo(() => (at.mode === 'whatsnew' ? whatsNewPages(at.since) : WELCOME), [at.mode, at.since]);
  const [idx, setIdx] = useState(() => Math.min(at.page, pages.length - 1));
  const [dir, setDir] = useState(1);
  useEffect(() => onSettings(n => setS(n)), []);
  useEffect(() => {
    if (!s.seeThrough) glass.off();
  }, [s.seeThrough]);
  useGlassPiece(glass, 'panel', panelRef, { show: shown, active: !!s.seeThrough, grow: 'down', ms: 320, hideMs: 180 });
  useEffect(() => {
    requestAnimationFrame(() => setShown(true));
    bringForward();
    // (it carried on after a restart: that's done now)
    writeTour({ resume: null });
  }, []);

  const go = useCallback(
    n => {
      setIdx(i => {
        const to = Math.max(0, Math.min(pages.length - 1, n(i)));
        setDir(to >= i ? 1 : -1);
        return to;
      });
    },
    [pages.length],
  );
  // Closing: remembered as seen, then the window is hidden (not closed:
  // like the settings window, it's shown again next time, instantly; a
  // Zebar window closed from its own page was left behind, empty).
  const closing = useRef(null);
  const close = useCallback(() => {
    if (closing.current) return;
    writeTour(at.mode === 'welcome' ? { welcomed: true, seen: VERSION, resume: null } : { seen: VERSION, resume: null });
    setShown(false);
    closing.current = setTimeout(async () => {
      if (!(await winDo('hide'))) {
        // (no top bar to hide it: close it for real)
        glass.off();
        setTimeout(closeWindow, 60);
        return;
      }
      setLive(false);
      closing.current = null;
    }, 220);
  }, [at.mode]);
  const holdRef = useRef(false);
  const next = useCallback(() => (holdRef.current ? null : idx >= pages.length - 1 ? close() : go(i => i + 1)), [idx, pages.length, close, go]);
  const back = useCallback(() => go(i => i - 1), [go]);

  // other widgets: "are you open?" / "show this"
  useEffect(() => {
    if (!channel) return;
    const on = e => {
      const m = e.data || {};
      if (m.type === 'tour-ping') channel.postMessage({ type: 'tour-here' });
      else if (m.type === 'tour-show') {
        try {
          localStorage.removeItem(TOUR_ASK);
        } catch {}
        // (opened again: from the start, or the page asked for)
        clearTimeout(closing.current);
        closing.current = null;
        const want = startFrom(m);
        setAt(want);
        setIdx(want.page);
        setDir(1);
        setLive(true);
        requestAnimationFrame(() => setShown(true));
        bringForward();
      }
    };
    channel.addEventListener('message', on);
    channel.postMessage({ type: 'tour-here' });
    return () => channel.removeEventListener('message', on);
  }, [at.mode, at.since]);

  useEffect(() => {
    const key = e => {
      if (!live || closing.current) return;
      if (e.target.closest?.('input, textarea')) return;
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [next, back, close, live]);

  // the tour goes on after "Run as administrator" restarts Pane Killer
  const onRestart = useCallback(() => writeTour({ resume: { mode: at.mode, since: at.since, page: idx, at: Date.now() } }), [at, idx]);

  const page = pages[Math.min(idx, pages.length - 1)];
  const last = idx >= pages.length - 1;
  // (a page that has to be read: Next waits a moment, the first time)
  const held = useRef(new Set());
  const [holding, setHolding] = useState(false);
  useEffect(() => {
    if (!page.hold || !live || held.current.has(at.mode + ':' + page.id)) return setHolding(false);
    held.current.add(at.mode + ':' + page.id);
    setHolding(true);
    const t = setTimeout(() => setHolding(false), page.hold);
    return () => clearTimeout(t);
  }, [page.id, live]);
  holdRef.current = holding;
  // the progress: one mark per page, grouped by chapter
  const chapters = [];
  pages.forEach((p, i) => {
    const c = chapters[chapters.length - 1];
    if (c && c.name === p.chapter) c.pages.push(i);
    else chapters.push({ name: p.chapter, pages: [i] });
  });
  return (
    <div ref={panelRef} className={'panel' + (shown ? ' shown' : '')}>
      <div className="title" onPointerDown={dragWindow}>
        <span className="title-name">Pane Killer</span>
        <span className="title-sep">/</span>
        <span className="title-page">{at.mode === 'whatsnew' ? 'What’s new · ' + VERSION : 'Welcome'}</span>
        <button className="close" title="Close (Esc)" onClick={close}>
          ×
        </button>
      </div>
      <div className="body">{live && <Page key={at.mode + ':' + page.id} page={page} dir={dir} s={s} onRestart={onRestart} />}</div>
      <div className="foot">
        <div className="progress">
          {chapters.map(c => (
            <div key={c.name} className={'chapter' + (c.pages.includes(idx) ? ' on' : '') + (c.name === 'Feedback' ? ' feedback' : '')} style={{ flexGrow: c.pages.length }}>
              <span className="chapter-name">{c.name}</span>
              <span className="marks">
                {c.pages.map(i => (
                  <button key={i} className={'mark' + (i === idx ? ' on' : i < idx ? ' past' : '')} title={pages[i].title} onClick={() => go(() => i)} />
                ))}
              </span>
            </div>
          ))}
        </div>
        <span className="count">
          {idx + 1} / {pages.length}
        </span>
        <button className="btn" disabled={idx === 0} onClick={back}>
          Back
        </button>
        <button className={'btn primary next' + (holding ? ' holding' : '')} disabled={holding} style={holding ? { '--hold': page.hold + 'ms' } : undefined} onClick={next}>
          {holding && <i className="next-fill" />}
          <span>{last ? page.next || 'Done' : 'Next'}</span>
        </button>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
