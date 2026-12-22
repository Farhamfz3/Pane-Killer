// The tour's animated scenes (see stage.jsx for how they're drawn).
// Every scene is `({ t }) => …` for one pass of its loop; SCENES lists
// them by name with their loop length, for the welcome tour and for the
// "what's new" pages of future updates (a release names its scenes).
import React from 'react';
import {
  Stage, Cursor, Keys, Pill, pillParts, Bar, barRight, LEFT_X, BAR_H, Dock, dockSlots, DOCK_Y, AppWindow, Search, Menu,
  Ico, Cover, TRAY, TrayIcon, glassStyle, kf, seg, typed, during, clamp, E, blink, W, H,
} from './stage.jsx';

const SONG = 'Night Drive';
const SONG_FULL = 'Night Drive — Neon Coast';
const NEXT = { title: 'Golden Hour', artist: 'The Fades', colors: ['#7b5cff', '#ff5c8a'] };
const HIDDEN = -BAR_H - 2;
const slots = dockSlots();

// a pointer moving through [[time, [x, y]], …]
const path = (t, keys) => kf(t, keys, E.inOut);

/* ───────────────────────── welcome ───────────────────────── */
// Pane Killer switching on: the bar lights up like an old screen, the
// dock pops in, then the name.
function Boot({ t }) {
  const line = seg(t, 400, 750, E.out);
  const open = seg(t, 750, 1000, E.out);
  const content = seg(t, 1000, 1300);
  const name = typed(t, 'PANE KILLER', 2300, 85);
  const out = seg(t, 6500, 7000);
  return (
    <Stage>
      {t < 1000 ? (
        <div className="m-crt" style={{ transform: `scaleX(${line}) scaleY(${1 + open * (BAR_H / 2 - 1)})`, opacity: line ? 1 : 0 }} />
      ) : (
        <div style={{ opacity: content }}>
          <Bar song={null} app="Desktop" />
        </div>
      )}
      <Dock pop={(id, i) => seg(t, 1300 + i * 70, 1700 + i * 70, E.back)} />
      <div className="m-hello" style={{ opacity: t > 2250 ? 1 : 0 }}>
        <span className="m-hello-name">
          {name}
          {t < 3400 || blink(t) ? <span className="m-hello-caret" /> : null}
        </span>
        <span className="m-hello-sub" style={{ opacity: seg(t, 3400, 3900) }}>
          a retro desktop for Windows
        </span>
      </div>
      <div className="m-black" style={{ opacity: t < 400 ? 1 : out }} />
    </Stage>
  );
}

// The pill, and the full bar sliding out when the cursor reaches the top.
function TopBar({ t }) {
  const r = barRight();
  const p = path(t, [
    [0, [250, 150]],
    [1300, [205, 1]],
    [2500, [r.vol.c - 2, 8]],
    [4300, [r.vol.c - 2, 8]],
    [5100, [230, 165]],
    [7600, [250, 150]],
  ]);
  const out = seg(t, 1450, 1800, E.out) - seg(t, 5300, 5650, E.in);
  const vol = 42 + 2 * [3000, 3250, 3500, 3750].filter(v => t >= v).length;
  const scrolling = during(t, 2900, 3950);
  return (
    <Stage>
      <AppWindow x={60} y={46} w={280} h={150} title="Notes" kind="doc" />
      <Pill parts={pillParts({ song: SONG })} show={1 - out} />
      <Bar y={HIDDEN * (1 - out)} app="Notes" hi={scrolling || during(t, 2500, 4300) ? 'vol' : null} vol={vol} />
      {scrolling && (
        <span className="m-wheel" style={{ left: p[0] + 12, top: p[1] + 10, opacity: 0.4 + 0.6 * (Math.floor(t / 125) % 2) }}>
          ▲
        </span>
      )}
      <Dock y={40} />
      <Cursor x={p[0]} y={p[1]} />
    </Stage>
  );
}

// A new song: the pill grows into a card with the cover, then shrinks back.
function SongCard({ t }) {
  const grow = kf(t, [
    [0, 0],
    [900, 0],
    [1350, 1, E.out],
    [4500, 1],
    [4900, 0, E.inOut],
  ]);
  const isNew = t >= 900;
  const song = isNew ? NEXT : { title: SONG, artist: 'Neon Coast', colors: ['#ff6a3d', '#ffcf3d'] };
  const spin = isNew ? ((t - 900) * 0.22) % 360 : 0;
  const prog = clamp((t - 900) / 30000);
  return (
    <Stage>
      <AppWindow x={70} y={60} w={260} h={140} title="Spotify" />
      <Pill
        parts={pillParts({ song: song.title, turn: grow > 0.5 ? 0 : 0 })}
        grow={grow}
        cardW={226}
        cardH={66}
        glow={{ amount: grow * 0.55, colors: song.colors }}
        card={
          <div className="m-songcard">
            <Cover size={42} colors={song.colors} turn={spin} />
            <div className="m-songcard-text">
              <span className="m-kicker">Now playing</span>
              <b>{song.title}</b>
              <span className="m-dim">{song.artist}</span>
              <span className="m-prog">
                <i style={{ width: 4 + prog * 96 + '%' }} />
              </span>
            </div>
          </div>
        }
      />
      <Dock y={40} running={['spotify']} />
    </Stage>
  );
}

// The dock: icons grow under the cursor; a click opens the app.
function DockScene({ t }) {
  const sx = slots.spotify;
  const p = path(t, [
    [0, [420, 200]],
    [900, [slots.start, 226]],
    [2700, [slots.bin, 226]],
    [3500, [sx, 226]],
    [4400, [sx, 226]],
    [5400, [300, 150]],
    [7000, [330, 120]],
    [7800, [420, 200]],
  ]);
  const over = p[1] > DOCK_Y - 6 && p[0] > slots.start - 20 && p[0] < slots.bin + 20;
  const near = over ? Object.entries(slots).reduce((a, [id, x]) => (Math.abs(x - p[0]) < Math.abs(slots[a] - p[0]) ? id : a), 'start') : null;
  const down = during(t, 3750, 3900);
  const b1 = seg(t, 3900, 4250, E.out) - seg(t, 4250, 4550, E.in);
  const b2 = seg(t, 4550, 4800, E.out) - seg(t, 4800, 5050, E.in);
  const grow = seg(t, 4400, 4950, E.out) - seg(t, 7200, 7600, E.in);
  return (
    <Stage>
      <AppWindow x={70} y={30} w={260} h={160} title="Spotify" grow={grow} fromX={sx} fromY={DOCK_Y} />
      <Dock mx={over ? p[0] : null} tip={over ? near : null} bounce={{ id: 'spotify', h: (b1 * 10 + b2 * 5) | 0 }} running={t > 4400 && t < 7500 ? ['spotify', 'chrome'] : ['chrome']} />
      <Cursor x={p[0]} y={p[1]} down={down} />
    </Stage>
  );
}

// The search: the Windows key, a few letters, Enter.
const APP_ROWS = q => [
  { head: 'Web' },
  { icon: Ico.search, title: 'Search Google · ' + q },
  { head: 'Apps' },
  { icon: 'S', color: '#8a8a8a', title: 'Snipping Tool', kind: 'app' },
  { head: 'Top hit' },
  { icon: 'S', color: '#1db954', title: 'Spotify', hl: q.length, sub: 'App', kind: 'open ↵' },
];
const RECENT_ROWS = [
  { head: 'Recent' },
  { icon: 'C', color: '#4285f4', title: 'Chrome', kind: 'app' },
  { icon: 'F', color: '#f0b400', title: 'Downloads', sub: 'Folder', kind: 'folder' },
  { icon: 'V', color: '#0078d4', title: 'VS Code', kind: 'app' },
];
function SearchScene({ t }) {
  const show = seg(t, 700, 1000, E.out) - seg(t, 3500, 3700, E.in);
  const q = typed(t, 'spo', 1400, 240);
  const rows = q ? APP_ROWS(q) : RECENT_ROWS;
  const grow = seg(t, 3700, 4250, E.out) - seg(t, 7800, 8200, E.in);
  return (
    <Stage>
      <Pill parts={pillParts({ song: SONG })} />
      <AppWindow x={70} y={30} w={260} h={160} title="Spotify" grow={grow} fromX={200} fromY={190} />
      <Dock y={show * 40} />
      <Search show={show} query={q} rows={rows} sel={q ? rows.length - 1 : -1} caret={blink(t)} />
      <Keys x={200} y={30} keys={['⊞ Win']} show={seg(t, 200, 400) - seg(t, 1100, 1300)} down={during(t, 450, 800)} />
      <Keys x={200} y={30} keys={['Enter']} show={seg(t, 2800, 3000) - seg(t, 3500, 3700)} down={during(t, 3050, 3350)} />
    </Stage>
  );
}

// "timer 5m" in the search: a timer on the pill, then its card when done.
function Timers({ t }) {
  const show = seg(t, 500, 800, E.out) - seg(t, 3000, 3200, E.in);
  const q = typed(t, 'timer 5m', 1100, 120);
  const rows = q.length >= 7 ? [{ head: 'Timer' }, { icon: Ico.timer, title: 'Start a 5 min timer', sub: 'Counts down on the pill', kind: 'start ↵' }] : RECENT_ROWS;
  const run = clamp((t - 3400) / 3000); // (sped up)
  const left = Math.max(0, Math.round(300 * (1 - run)));
  const mmss = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
  const grow = kf(t, [
    [0, 0],
    [6450, 0],
    [6850, 1, E.out],
    [9000, 1],
    [9400, 0],
  ]);
  const shake = grow > 0.9 ? Math.sin(t / 45) * 12 * (Math.floor(t / 600) % 2 ? 0 : 1) : 0;
  const ring = (
    <svg viewBox="0 0 12 12" className="m-ring">
      <circle cx="6" cy="6" r="4.6" className="bg" />
      <circle cx="6" cy="6" r="4.6" className="fg" style={{ strokeDashoffset: 28.9 * run }} />
    </svg>
  );
  const parts =
    t > 3200
      ? pillParts({
          song: null,
          extra: [
            <>
              {ring} <b>{mmss}</b>
            </>,
          ],
        })
      : pillParts({ song: SONG });
  return (
    <Stage>
      <Pill
        parts={parts}
        grow={grow}
        cardW={200}
        cardH={58}
        card={
          <div className="m-timercard">
            <span className="m-bell" style={{ transform: `rotate(${shake}deg)` }}>
              {Ico.bell}
            </span>
            <div className="m-songcard-text">
              <span className="m-kicker">Timer</span>
              <b>Time’s up</b>
              <span className="m-dim">5 min timer</span>
            </div>
            <span className="m-pillbtn">Stop</span>
          </div>
        }
      />
      <Dock y={show * 40} />
      <Search show={show} query={q} rows={rows} sel={q.length >= 7 ? 1 : -1} caret={blink(t)} />
      <Keys x={200} y={30} keys={['⊞ Win']} show={seg(t, 100, 300) - seg(t, 900, 1100)} down={during(t, 350, 650)} />
      <Keys x={200} y={30} keys={['Enter']} show={seg(t, 2400, 2600) - seg(t, 3000, 3200)} down={during(t, 2650, 2950)} />
      {during(t, 3400, 6400) && <span className="m-badge">TIME-LAPSE</span>}
    </Stage>
  );
}

// Copy two things, then pick one from the clipboard history.
const CLIPS = [
  { icon: Ico.clip, title: 'pane-killer.zip', sub: 'File', kind: 'file' },
  { icon: Ico.clip, title: 'meet at 7, usual spot', sub: 'Text · 2 min ago' },
  { icon: Ico.clip, title: 'https://github.com/…', sub: 'Link · 1 min ago' },
];
function Clipboard({ t }) {
  const sel1 = during(t, 400, 1700);
  const sel2 = during(t, 1900, 3100);
  const show = seg(t, 3700, 4000, E.out) - seg(t, 5900, 6100, E.in);
  const q = typed(t, 'clip', 4200, 150);
  const rows = q === 'clip' ? [{ head: 'Clipboard history' }, ...CLIPS] : RECENT_ROWS;
  const sel = q !== 'clip' ? -1 : t > 5250 ? 2 : 3;
  const pasted = t > 6150;
  return (
    <Stage>
      <AppWindow x={60} y={28} w={280} h={150} title="Notes" kind="doc">
        <div className="m-doc">
          <span className={'m-text' + (sel1 ? ' sel' : '')}>meet at 7, usual spot</span>
          <span className={'m-text' + (sel2 ? ' sel' : '')}>https://github.com/…</span>
          <span className={'m-text field' + (pasted ? ' flash' : '')}>
            Reminder: {pasted ? 'meet at 7, usual spot' : ''}
            {pasted && blink(t) && <span className="m-caret" />}
          </span>
        </div>
      </AppWindow>
      <Pill parts={pillParts({ song: SONG })} />
      <Dock y={show * 40} />
      <Search show={show} query={q} rows={rows} sel={sel} caret={blink(t)} />
      <Keys x={200} y={196} keys={['Ctrl', 'C']} show={seg(t, 700, 900) - seg(t, 1500, 1700)} down={during(t, 950, 1250)} />
      <Keys x={200} y={196} keys={['Ctrl', 'C']} show={seg(t, 2100, 2300) - seg(t, 2900, 3100)} down={during(t, 2350, 2650)} />
      <Keys x={200} y={30} keys={['⊞ Win']} show={seg(t, 3300, 3500) - seg(t, 4000, 4200)} down={during(t, 3550, 3850)} />
      <Keys x={200} y={30} keys={['↑']} show={seg(t, 4950, 5100) - seg(t, 5400, 5550)} down={during(t, 5150, 5350)} />
      <Keys x={200} y={30} keys={['Enter']} show={seg(t, 5500, 5650) - seg(t, 5950, 6100)} down={during(t, 5700, 5900)} />
    </Stage>
  );
}

// A notification growing out of the pill.
function Notifications({ t }) {
  const grow = kf(t, [
    [0, 0],
    [900, 0],
    [1300, 1, E.out],
    [4400, 1],
    [4800, 0],
  ]);
  return (
    <Stage>
      <AppWindow x={70} y={60} w={260} h={140} title="Notes" kind="doc" />
      <Pill
        parts={pillParts({ song: SONG })}
        grow={grow}
        cardW={230}
        cardH={56}
        card={
          <div className="m-notif">
            <span className="m-notif-ico" style={{ background: '#5865f2' }}>
              D
            </span>
            <div className="m-songcard-text">
              <span className="m-kicker">Discord · now</span>
              <b>Alex</b>
              <span className="m-dim">are we still on for tonight?</span>
            </div>
          </div>
        }
      />
      <Dock y={40} />
    </Stage>
  );
}

// A download's progress on the pill, then in the bar's downloads menu.
function Downloads({ t }) {
  const pct = Math.round(kf(t, [
    [0, 22],
    [3200, 58],
    [5600, 100],
  ], E.lin));
  const done = t > 5600;
  const ring = (
    <svg viewBox="0 0 12 12" className="m-ring">
      <circle cx="6" cy="6" r="4.6" className="bg" />
      <circle cx="6" cy="6" r="4.6" className="fg" style={{ strokeDashoffset: 28.9 * (1 - pct / 100) }} />
    </svg>
  );
  const dl = { w: 30, node: done ? <span className="m-flash">{Ico.check}</span> : <>{Ico.down} {pct}%</> };
  const r = barRight({ dl: dl.w });
  const p = path(t, [
    [0, [250, 150]],
    [1200, [200, 1]],
    [2400, [r.dl.c, 8]],
    [7400, [r.dl.c, 8]],
    [8200, [250, 150]],
  ]);
  const out = seg(t, 1350, 1700, E.out) - seg(t, 7900, 8250, E.in);
  const menu = seg(t, 2800, 3050, E.out) - seg(t, 7400, 7600, E.in);
  return (
    <Stage>
      <AppWindow x={60} y={50} w={280} h={140} title="Chrome" color="#4285f4" kind="doc" />
      <Pill parts={pillParts({ song: null, extra: [<>{ring} {pct}%</>] })} show={1 - out} />
      <Bar y={HIDDEN * (1 - out)} app="Chrome" song={null} extra={{ dl }} hi={menu > 0.1 ? 'dl' : null} />
      <Menu x={r.dl.c - 150} w={170} show={menu}>
        <div className="m-menu-title">Downloads</div>
        <div className={'m-dl' + (done ? ' done' : '')}>
          <span className="m-dl-name">
            setup.exe <span className="m-tag">{done ? 'Done' : 'Chrome'}</span>
          </span>
          <span className="m-dl-bar">
            <i style={{ width: pct + '%' }} />
          </span>
          <span className="m-dim">{done ? '84 MB · finished' : `${pct}% · 8.2 MB/s · ${Math.max(1, Math.round((100 - pct) / 6))} s left`}</span>
        </div>
        <div className="m-dl paused">
          <span className="m-dl-name">
            project.zip <span className="m-tag">Paused</span>
          </span>
          <span className="m-dl-bar">
            <i style={{ width: '41%' }} />
          </span>
          <span className="m-dim">41% · Free Download Manager</span>
        </div>
      </Menu>
      <Dock y={40} />
      <Cursor x={p[0]} y={p[1]} down={during(t, 2650, 2800)} />
    </Stage>
  );
}

// The Downloader: opened from the search, then a search across YouTube,
// Pixabay and MyInstants, a preview, and a download.
const DLR_COLS = [
  { name: 'YouTube', rows: [['#c4302b', 'Rain on a window · 3 h', '12:04'], ['#8a2a2a', 'Thunderstorm ambience', '1:02:11'], ['#5a3b3b', 'Rain sounds for sleep', '8:00:00']] },
  { name: 'Pixabay', rows: [['#2e8b57', 'Rain on leaves', 'video · 0:24'], ['#3f6f8f', 'City rain at night', 'video · 0:18'], ['#5b7f4f', 'Light rain loop', 'sound · 1:10']] },
  { name: 'MyInstants', rows: [['#7b5cff', 'rain boom', '0:03'], ['#ff5c8a', 'it’s raining men', '0:05'], ['#ff9f0a', 'thunder crack', '0:02']] },
];
function Downloader({ t }) {
  const search = seg(t, 500, 800, E.out) - seg(t, 2100, 2300, E.in);
  const q = typed(t, 'downloader', 900, 70);
  const rows = q.length > 3 ? [{ head: 'Top hit' }, { icon: Ico.down, title: 'Downloader', hl: q.length, sub: 'YouTube, Pixabay and MyInstants', kind: 'open ↵' }] : RECENT_ROWS;
  const open = seg(t, 2250, 2700, E.out) - seg(t, 9500, 9900, E.in);
  const find = typed(t, 'rain sounds', 2900, 75);
  const cols = (i, j) => seg(t, 3800 + i * 120 + j * 70, 4150 + i * 120 + j * 70, E.out);
  // the result picked (Pixabay, first), its preview and its download
  const pickX = 190;
  const pickY = 76;
  const btn = [329, 151];
  const p = path(t, [
    [0, [330, 150]],
    [3900, [330, 150]],
    [4500, [pickX, pickY]],
    [4900, [pickX, pickY]],
    [6200, btn],
    [8800, btn],
    [9700, [330, 150]],
  ]);
  const picked = t > 4700;
  const playing = clamp((t - 4900) / 1600);
  const dl = clamp((t - 6500) / 1700);
  const saved = t > 8250;
  return (
    <Stage>
      <Pill parts={pillParts({ song: null })} />
      <Dock y={Math.max(search, open) * 40} />
      <Search show={search} query={q} rows={rows} sel={q.length > 3 ? 1 : -1} caret={blink(t)} />
      {open > 0.01 && (
        <div className="m-dlr" style={{ opacity: clamp(open * 1.6), transform: `translateY(${(1 - open) * 14}px) scale(${0.96 + 0.04 * open})` }}>
          <div className="m-dlr-top">
            <span className="m-kicker">Downloader</span>
            <span className="m-dlr-find">
              {Ico.search} {find}
              {t > 2900 && t < 3800 && blink(t) && <span className="m-caret" />}
            </span>
          </div>
          <div className="m-dlr-cols">
            {DLR_COLS.map((c, i) => (
              <div key={c.name} className="m-dlr-col">
                <span className="m-res-head">{c.name}</span>
                {c.rows.map(([color, title, sub], j) => (
                  <div key={j} className={'m-dlr-row' + (picked && i === 1 && j === 0 ? ' on' : '')} style={{ opacity: cols(i, j), transform: `translateY(${(1 - cols(i, j)) * 6}px)` }}>
                    <span className="m-thumb" style={{ background: color }} />
                    <span className="m-res-text">
                      <span className="m-res-title">{title}</span>
                      <span className="m-res-sub">{sub}</span>
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="m-dlr-player" style={{ opacity: picked ? 1 : 0.25 }}>
            <span className="m-play">{picked && t < 6500 ? '❚❚' : '▶'}</span>
            <span className="m-wave">
              {Array.from({ length: 26 }, (_, k) => (
                <i key={k} style={{ height: 3 + Math.abs(Math.sin(k * 1.7 + (picked && t < 6500 ? t / 140 : 0))) * 9, opacity: k / 26 < playing ? 1 : 0.35 }} />
              ))}
            </span>
            <span className={'m-dlr-btn' + (saved ? ' done' : '')}>
              {saved ? (
                <>
                  {Ico.check} Saved
                </>
              ) : dl > 0 ? (
                Math.round(dl * 100) + '%'
              ) : (
                <>
                  {Ico.down} Download
                </>
              )}
              {dl > 0 && !saved && <i className="m-dlr-fill" style={{ width: dl * 100 + '%' }} />}
            </span>
          </div>
          {saved && <span className="m-dlr-note">Saved to Videos · added to DaVinci Resolve</span>}
        </div>
      )}
      <Keys x={200} y={30} keys={['⊞ Win']} show={seg(t, 100, 300) - seg(t, 900, 1100)} down={during(t, 350, 650)} />
      <Keys x={200} y={30} keys={['Enter']} show={seg(t, 1750, 1900) - seg(t, 2200, 2350)} down={during(t, 1950, 2150)} />
      {open > 0.5 && <Cursor x={p[0]} y={p[1]} down={during(t, 4750, 4900) || during(t, 6350, 6500)} />}
    </Stage>
  );
}

// Dragging a tray icon past the arrow pins it; dragging it back unpins it.
function Tray({ t }) {
  const SLOT = 12;
  // spots: icons 0..2, the arrow at 3, the pinned spot at 4
  const OFF = [0, 12, 24, 37, 46];
  const trayW = OFF[4] + 10;
  const r = barRight({ tray: trayW });
  const x0 = r.tray.x;
  const spot = i => x0 + OFF[i];
  const pickAt = spot(1) + 6;
  const pinAt = spot(4) + 6;
  const p = path(t, [
    [0, [240, 120]],
    [1100, [pickAt, 9]],
    [1300, [pickAt, 9]],
    [2600, [pinAt, 9]],
    [2900, [pinAt, 9]],
    [4300, [pinAt, 9]],
    [5500, [spot(2) + 6, 9]],
    [5700, [spot(2) + 6, 9]],
    [7000, [240, 120]],
  ]);
  const dragging = during(t, 1300, 2700) || during(t, 4400, 5600);
  // 0 = in the tray, 1 = pinned
  const where = seg(t, 1300, 2600) - seg(t, 4400, 5500);
  const pinned = where > 0.5 && !dragging;
  const iconAt = id => {
    if (id === 'b') return dragging ? p[0] - 6 : where > 0.5 ? spot(4) : spot(1);
    if (id === 'c') return spot(2) - SLOT * clamp(where * 1.6);
    return spot(0);
  };
  return (
    <Stage>
      <AppWindow x={70} y={50} w={260} h={150} title="Notes" kind="doc" />
      <Bar app="Notes" song={null} extra={{ tray: { w: trayW, node: null } }} />
      {TRAY.map(tr => (
        <TrayIcon key={tr.id} t={tr} lifted={tr.id === 'b' && dragging} pinned={tr.id === 'b' && pinned} style={{ left: iconAt(tr.id), top: tr.id === 'b' && dragging ? 4 : 4 }} />
      ))}
      <span className="m-chevron" style={{ left: spot(3), top: 3 }}>
        ›
      </span>
      {dragging && where < 0.9 && where > 0.05 && <span className="m-pin-gap" style={{ left: spot(4) - 1, top: 3 }} />}
      <Dock y={40} />
      <Cursor x={p[0]} y={p[1]} grab={dragging} down={during(t, 1250, 1350) || during(t, 4350, 4450)} />
    </Stage>
  );
}

// The settings: an accent colour, then Glass Mode.
const SWATCHES = ['#f2f2f2', '#ff453a', '#ff9f0a', '#32d74b', '#409cff', '#bf5af2'];
function MakeItYours({ t }) {
  const panel = seg(t, 1050, 1350, E.out) - seg(t, 8500, 8800, E.in);
  // where things are in the little settings window
  const px = 110;
  const py = 46;
  const swatch = i => [px + 63 + i * 15, py + 43];
  const toggle = [px + 203, py + 84];
  const p = path(t, [
    [0, [200, 140]],
    [800, [LEFT_X.gear, 9]],
    [1100, [LEFT_X.gear, 9]],
    [2100, swatch(2)],
    [2700, swatch(2)],
    [3500, toggle],
    [6800, toggle],
    [7400, swatch(0)],
    [8000, swatch(0)],
    [8900, [200, 140]],
  ]);
  const orange = t > 2350 && t < 7650;
  const glass = seg(t, 3700, 4200) - seg(t, 7000, 7300);
  const acc = orange ? SWATCHES[2] : SWATCHES[0];
  return (
    <Stage className="yours">
      <div style={{ '--m-acc': acc, position: 'absolute', inset: 0 }}>
        <AppWindow x={40} y={110} w={200} h={90} title="Notes" kind="doc" />
        <Bar app="Pane Killer" glass={glass} hi={during(t, 800, 1200) ? 'gear' : null} />
        <Dock y={0} glass={glass} running={['chrome', 'spotify']} />
        {panel > 0.01 && (
          <div className="m-settings" style={{ left: px, top: py, opacity: clamp(panel * 1.5), transform: `scale(${0.96 + 0.04 * panel})`, ...glassStyle(glass) }}>
            <div className="m-settings-title">
              PANE KILLER <span className="m-dim">/ LOOK</span>
            </div>
            <div className="m-settings-main">
              <div className="m-settings-nav">
                <span className="m-nav on">Look</span>
                <span className="m-nav">Top bar</span>
                <span className="m-nav">Pill</span>
                <span className="m-nav">Dock</span>
              </div>
              <div className="m-settings-body">
                <div className="m-set-row">
                  <span>Accent colour</span>
                </div>
                <div className="m-swatches">
                  {SWATCHES.map(c => (
                    <span key={c} className={'m-swatch' + (c === acc ? ' on' : '')} style={{ background: c }} />
                  ))}
                </div>
                <div className="m-set-row">
                  <span>Start-up animation</span>
                  <span className="m-toggle on">
                    <i />
                  </span>
                </div>
                <div className="m-set-row">
                  <span>Glass Mode</span>
                  <span className={'m-toggle' + (glass > 0.5 ? ' on' : '')}>
                    <i />
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
        <Cursor x={p[0]} y={p[1]} down={during(t, 950, 1100) || during(t, 2300, 2450) || during(t, 3600, 3750) || during(t, 6900, 7050) || during(t, 7600, 7750)} />
      </div>
    </Stage>
  );
}

// Feedback: something goes wrong, "Report it", a few words and a
// screenshot, the logs, Send.
function FeedbackScene({ t }) {
  const glitch = during(t, 700, 1500);
  const card = seg(t, 1100, 1450, E.out) - seg(t, 2650, 2900, E.in);
  const win = seg(t, 2800, 3200, E.out) - seg(t, 10500, 10900, E.in);
  const typedMore = typed(t, 'It froze when I opened it from the dock.', 3400, 38);
  const shot = seg(t, 5000, 5350, E.back);
  const sending = clamp((t - 7000) / 1300);
  const sent = t > 8350;
  const fly = seg(t, 8300, 9100, E.in);
  const sendBtn = [276, 168];
  const p = path(t, [
    [0, [230, 170]],
    [1700, [230, 170]],
    [2450, [314, 71]],
    [2700, [314, 71]],
    [4500, [250, 150]],
    [5500, [112, 150]],
    [6100, [112, 150]],
    [6700, sendBtn],
    [7000, sendBtn],
    [9400, [300, 210]],
    [11000, [230, 170]],
  ]);
  return (
    <Stage>
      <AppWindow x={46} y={40} w={240} h={140} title="Notes" kind="doc">
        <div className={'m-doc' + (glitch ? ' m-glitch' : '')}>
          {[90, 76, 84, 40].map((v, i) => (
            <span key={i} className="m-line" style={{ width: v + '%', transform: glitch ? `translateX(${((t / 40 + i * 7) % 9) - 4}px)` : undefined }} />
          ))}
        </div>
      </AppWindow>
      <Pill parts={pillParts({ song: SONG })} />
      <Dock running={['chrome', 'spotify']} />
      {card > 0.01 && (
        <div className="m-problem" style={{ opacity: clamp(card * 1.4), transform: `translateX(${(1 - card) * 40}px)` }}>
          <span className="m-problem-mark">!</span>
          <span className="m-problem-text">
            <span className="m-kicker">Pane Killer · problem</span>
            <b>Couldn’t open Notes</b>
            <span className="m-problem-btn">Report it</span>
          </span>
        </div>
      )}
      {win > 0.01 && (
        <div className="m-fb" style={{ opacity: clamp(win * 1.5), transform: `scale(${0.94 + 0.06 * win})` }}>
          <div className="m-fb-title">
            PANE KILLER <span className="m-dim">/ FEEDBACK</span>
          </div>
          {sent ? (
            <div className="m-fb-sent">
              <span className="m-fb-check">{Ico.check}</span>
              <b>Thanks! It’s been sent.</b>
              <span className="m-dim">Straight to the developer</span>
            </div>
          ) : (
            <div className="m-fb-body">
              <div className="m-fb-kinds">
                <span className="on">Something’s wrong</span>
                <span>Idea</span>
                <span>Other</span>
              </div>
              <div className="m-fb-msg">
                This came up: Couldn’t open Notes
                <br />
                {typedMore}
                {t > 3400 && t < 5000 && blink(t) && <span className="m-caret" />}
              </div>
              <div className="m-fb-files">
                <span className="m-fb-shot" style={{ opacity: shot, transform: `scale(${0.5 + 0.5 * shot})` }} />
              </div>
              <div className={'m-fb-check-row' + (during(t, 5400, 6300) ? ' hi' : '')}>
                <span className="m-fb-box">{Ico.check}</span> Include log files
              </div>
              <div className="m-fb-foot">
                {t > 7000 ? (
                  <span className="m-fb-bar">
                    <i style={{ width: sending * 100 + '%' }} />
                  </span>
                ) : (
                  <span className="m-dim">Ctrl + Enter sends it</span>
                )}
                <span className="m-fb-send">Send</span>
              </div>
            </div>
          )}
        </div>
      )}
      {fly > 0 && fly < 1 && (
        <span className="m-plane" style={{ left: 200 + fly * 190, top: 120 - fly * 120 - Math.sin(fly * Math.PI) * 20, opacity: 1 - fly * 0.4, transform: `rotate(${-20 - fly * 15}deg) scale(${1 - fly * 0.4})` }}>
          <svg viewBox="0 0 16 16">
            <path d="M1 8l14-6-4 13-3-5zM8 10l7-8" />
          </svg>
        </span>
      )}
      <Keys x={350} y={130} keys={['Ctrl', 'V']} show={seg(t, 4550, 4750) - seg(t, 5300, 5500)} down={during(t, 4800, 5050)} />
      <Cursor x={p[0]} y={p[1]} down={during(t, 2550, 2700) || during(t, 6850, 7000)} />
    </Stage>
  );
}

/* ───────────────────────── setup previews ───────────────────────── */
// The look you picked, on a quiet desktop.
export function LookPreview({ accent, glass }) {
  return (
    <Stage>
      <div style={{ '--m-acc': accent, position: 'absolute', inset: 0 }}>
        <AppWindow x={60} y={44} w={280} h={140} title="Spotify" />
        <Bar app="Spotify" glass={glass ? 1 : 0} hi="media" />
        <Dock glass={glass ? 1 : 0} running={['spotify', 'chrome']} tip={null} />
      </div>
    </Stage>
  );
}

// Windows' taskbar going away and the dock taking its place.
function Taskbar({ t }) {
  const away = seg(t, 1200, 1700, E.in);
  const dock = seg(t, 1800, 2300, E.out);
  const back = seg(t, 5200, 5600);
  return (
    <Stage>
      <AppWindow x={60} y={36} w={280} h={150} title="Notes" kind="doc" />
      <div className="m-taskbar" style={{ transform: `translateY(${away * 30}px)`, opacity: 1 - back * 0 }}>
        <span className="m-tb-start" />
        {['#f0b400', '#4285f4', '#1db954', '#5865f2'].map(c => (
          <span key={c} className="m-tb-ico" style={{ background: c }} />
        ))}
        <span className="m-tb-clock">5:40 PM</span>
      </div>
      <Dock y={40 * (1 - dock)} />
      <div className="m-black" style={{ opacity: back }} />
    </Stage>
  );
}

// An administrator app in front, and Pane Killer still working with it.
function Admin({ t }) {
  const p = path(t, [
    [0, [250, 160]],
    [1200, [LEFT_X.power + 30, 1]],
    [4600, [LEFT_X.power + 30, 1]],
    [5600, [250, 160]],
  ]);
  const out = seg(t, 1350, 1700, E.out) - seg(t, 4700, 5000, E.in);
  return (
    <Stage>
      <AppWindow x={60} y={36} w={280} h={160} title="Task Manager · Administrator" color="#0078d4" kind="doc">
        <div className="m-tm">
          {[64, 38, 22, 12, 9].map((v, i) => (
            <span key={i} className="m-tm-row">
              <span className="m-line" style={{ width: 40 + i * 6 + '%' }} />
              <span className="m-tm-bar">
                <i style={{ width: v + '%' }} />
              </span>
            </span>
          ))}
        </div>
      </AppWindow>
      <span className="m-shield" style={{ left: 300, top: 160 }}>
        <svg viewBox="0 0 16 16">
          <path d="M8 1l6 2.2v4.3c0 3.6-2.5 6.4-6 7.5-3.5-1.1-6-3.9-6-7.5V3.2z" />
        </svg>
      </span>
      <Pill parts={pillParts({ song: SONG })} show={1 - out} />
      <Bar y={HIDDEN * (1 - out)} app="Task Manager" />
      <Dock y={40} />
      <Cursor x={p[0]} y={p[1]} />
    </Stage>
  );
}

// The Windows key opening the search, over an administrator app.
function WinKey({ t }) {
  const show = seg(t, 900, 1200, E.out) - seg(t, 4200, 4400, E.in);
  return (
    <Stage>
      <AppWindow x={60} y={30} w={280} h={150} title="Task Manager · Administrator" color="#0078d4" kind="doc" />
      <Pill parts={pillParts({ song: SONG })} />
      <Dock y={show * 40} />
      <Search show={show} query="" rows={RECENT_ROWS} caret={blink(t)} />
      <Keys x={200} y={30} keys={['⊞ Win']} show={seg(t, 300, 500) - seg(t, 1300, 1500)} down={during(t, 550, 900)} />
    </Stage>
  );
}

// The end: the whole desktop, gently alive.
function AllSet({ t }) {
  const stars = [
    [60, 70],
    [330, 60],
    [100, 160],
    [300, 150],
    [200, 46],
    [250, 180],
  ];
  return (
    <Stage>
      <Pill parts={pillParts({ song: SONG, turn: (t * 0.08) % 360 })} />
      <Dock running={['chrome', 'spotify', 'discord']} />
      {stars.map(([x, y], i) => {
        const k = (t / 1400 + i * 0.37) % 1;
        return <span key={i} className="m-star" style={{ left: x, top: y, opacity: Math.sin(k * Math.PI), transform: `scale(${0.6 + Math.sin(k * Math.PI) * 0.6})` }} />;
      })}
      <div className="m-hello">
        <span className="m-hello-name">READY</span>
      </div>
    </Stage>
  );
}

/* ───────────────────────── the list ───────────────────────── */
// Show desktop: the pointer pushes into the bottom-right corner, a small
// bar comes out of the edge, a click sends the windows away (the desktop
// shows), another click brings them back.
function ShowDesktop({ t }) {
  const p = path(t, [
    [0, [210, 120]],
    [1500, [W - 3, H - 18]],
    [5000, [W - 3, H - 18]],
    [6400, [250, 150]],
    [8400, [210, 120]],
  ]);
  const bar = seg(t, 1500, 1800, E.out) - seg(t, 5300, 5600, E.in);
  const click1 = during(t, 2200, 2380);
  const click2 = during(t, 4200, 4380);
  // the windows go (toward the corner, fading) and come back
  const away = seg(t, 2380, 2900, E.inOut) - seg(t, 4380, 4900, E.inOut);
  const g = 1 - away;
  return (
    <Stage>
      <Bar app={away > 0.5 ? 'Desktop' : 'Spotify'} />
      <AppWindow x={40} y={36} w={230} h={140} title="Notes" kind="doc" grow={g} fromX={W} fromY={H} />
      <AppWindow x={120} y={62} w={240} h={150} title="Spotify" grow={g} fromX={W} fromY={H} />
      <div className="m-corner" style={{ opacity: bar, transform: `translateX(${(1 - bar) * 8}px)` }}>
        <i className={click1 || click2 ? 'down' : ''} />
      </div>
      <Cursor x={p[0]} y={p[1]} down={click1 || click2} />
    </Stage>
  );
}

// Screen dimmer: after staying idle, a smooth dark veil and optional
// Gaussian blur glide over the desktop; moving the mouse clears them at once.
function DimmerScene({ t }) {
  const dim = seg(t, 1500, 2900, E.out) - seg(t, 5600, 6050, E.out);
  const idleTag = seg(t, 700, 1050, E.out) - seg(t, 1900, 2300, E.in);
  const p = path(t, [
    [0, [225, 138]],
    [5450, [225, 138]],
    [6250, [145, 96]],
    [7600, [225, 138]],
    [8400, [225, 138]],
  ]);
  return (
    <Stage>
      <AppWindow x={54} y={38} w={292} h={154} title="Spotify" />
      <Pill parts={pillParts({ song: SONG })} />
      <Dock running={['chrome', 'spotify']} />
      {dim > 0.005 && (
        <div
          className="m-dim-veil"
          style={{
            background: `rgb(0 0 0 / ${(dim * 0.62).toFixed(3)})`,
            backdropFilter: `blur(${(dim * 6.5).toFixed(2)}px)`,
          }}
        >
          <span className="m-dim-moon" style={{ opacity: clamp((dim - 0.35) * 1.6) }}>
            ☾ Dimmed &amp; blurred
          </span>
        </div>
      )}
      {idleTag > 0.01 && (
        <span className="m-badge" style={{ opacity: idleTag }}>
          IDLE · 2:00
        </span>
      )}
      <Cursor x={p[0]} y={p[1]} />
    </Stage>
  );
}

// Scheduled power timer: open the power menu, click Schedule power, pick
// Sleep in 1 hr, and start the countdown.
function PowerTimerScene({ t }) {
  const bar = seg(t, 450, 780, E.out) - seg(t, 6050, 6380, E.in);
  const menu = seg(t, 1400, 1680, E.out) - seg(t, 5950, 6220, E.in);
  const sub = seg(t, 2500, 2780, E.out) - seg(t, 5950, 6220, E.in);
  const pillCard = seg(t, 6500, 6900, E.out) - seg(t, 9350, 9700, E.in);
  const pickedAct = t > 3620;
  const pickedTime = t > 4620;
  const started = t > 5680;

  // exact centres matching the fixed-height menu geometry in tour/styles.css
  const p = path(t, [
    [0, [210, 148]],
    [450, [130, 1]],
    [1200, [LEFT_X.power, 9]],
    [1550, [LEFT_X.power, 9]],
    [2300, [59, 95]],
    [2650, [59, 95]],
    [3400, [184, 56]],
    [3780, [184, 56]],
    [4400, [184, 76]],
    [4780, [184, 76]],
    [5450, [184, 97]],
    [5880, [184, 97]],
    [6850, [265, 162]],
    [9700, [265, 162]],
    [10200, [210, 148]],
  ]);
  const click =
    during(t, 1280, 1440) ||
    during(t, 2380, 2540) ||
    during(t, 3520, 3680) ||
    during(t, 4520, 4680) ||
    during(t, 5580, 5740);

  return (
    <Stage>
      <AppWindow x={76} y={48} w={264} h={150} title="Notes" kind="doc" />
      <Pill
        parts={pillParts({ song: SONG })}
        show={1 - bar}
        grow={pillCard}
        cardW={206}
        cardH={52}
        card={
          <div className="m-timercard">
            <span className="m-bell">{Ico.power}</span>
            <div className="m-songcard-text">
              <span className="m-kicker">Power timer</span>
              <b>Sleep in 1 hr</b>
              <span className="m-dim">Warning 1 min before</span>
            </div>
            <span className="m-pillbtn">Cancel</span>
          </div>
        }
      />
      <Bar y={HIDDEN * (1 - bar)} app="Notes" song={null} hi={menu > 0.1 ? 'power' : null} />
      <Menu x={6} y={22} w={106} show={menu}>
        <div className="m-pm-row">Sleep</div>
        <div className="m-pm-row">Hibernate</div>
        <div className="m-pm-row">Shut down</div>
        <div className="m-pm-row">Restart</div>
        <div className="m-pm-sep" />
        <div className={'m-pm-row' + (t > 2100 && t < 5950 ? ' hi' : '')}>
          <span>Schedule power</span>
          <span className="m-dim">›</span>
        </div>
      </Menu>
      <Menu x={116} y={28} w={136} show={sub}>
        <div className="m-menu-title m-pt-head">Schedule power</div>
        <div className="m-pt-pills">
          <span className={!pickedAct ? 'on' : ''}>Shut down</span>
          <span className={pickedAct ? 'on' : ''}>Sleep</span>
          <span>Hibernate</span>
        </div>
        <div className="m-pt-pills">
          <span>30m</span>
          <span className={pickedTime ? 'on' : ''}>1 hr</span>
          <span>2 hr</span>
        </div>
        <div className={'m-pt-go' + (started ? ' done' : '')}>{started ? 'Scheduled ✓' : 'Start timer'}</div>
      </Menu>
      <Dock y={40} />
      <Cursor x={p[0]} y={p[1]} down={click} />
    </Stage>
  );
}

// Notification controls: unread bell button at top right opens the
// notification sheet on click, and the header mute bell toggles quiet mode.
function NotifControlsScene({ t }) {
  const notifBtnW = 24;
  const r = barRight({ notif: notifBtnW });
  const bar = seg(t, 450, 780, E.out) - seg(t, 7650, 8000, E.in);
  const sheet = seg(t, 1950, 2320, E.out) - seg(t, 6950, 7250, E.in);
  const muted = t > 4350 && t < 6450;
  const unread = t > 2200 ? 2 : 2;

  const btnPos = [r.notif.c, 9];
  const mutePos = [W - 40, 33];
  const p = path(t, [
    [0, [215, 145]],
    [450, [240, 1]],
    [1650, btnPos],
    [2050, btnPos],
    [4050, mutePos],
    [4500, mutePos],
    [6100, mutePos],
    [6550, mutePos],
    [7600, [215, 145]],
    [8600, [215, 145]],
  ]);
  const click = during(t, 1800, 1960) || during(t, 4220, 4380) || during(t, 6320, 6480);

  const notifExtra = {
    notif: {
      w: notifBtnW,
      node: (
        <span className={'m-nb-btn' + (muted ? ' muted' : '') + (sheet > 0.2 ? ' on' : '')}>
          {Ico.bell}
          <i className="m-nb-count">{unread}</i>
        </span>
      ),
    },
  };

  return (
    <Stage>
      <AppWindow x={36} y={44} w={228} h={146} title="Spotify" />
      <Pill parts={pillParts({ song: SONG })} show={1 - bar} />
      <Bar y={HIDDEN * (1 - bar)} app="Spotify" song={null} extra={notifExtra} hi={sheet > 0.2 ? 'notif' : null} />
      {sheet > 0.01 && (
        <div
          className="m-nsheet"
          style={{
            opacity: clamp(sheet * 1.5),
            transform: `translateY(${(1 - sheet) * -8}px)`,
          }}
        >
          <div className="m-nsheet-head">
            <span>NOTIFICATIONS</span>
            <span className="m-nsheet-acts">
              <span className={'m-nsheet-mute' + (muted ? ' on' : '')} title="Mute">
                {Ico.bell}
                {muted && <i className="m-slash" />}
              </span>
              <span className="m-dim">Clear</span>
            </span>
          </div>
          {muted && <div className="m-nsheet-banner">Pop-ups muted · still saved here</div>}
          <div className="m-nsheet-item">
            <span className="m-notif-ico" style={{ background: '#5865f2' }}>D</span>
            <span className="m-nsheet-txt">
              <b>Alex</b>
              <span className="m-dim">Hopping on in 5</span>
            </span>
          </div>
          <div className="m-nsheet-item">
            <span className="m-notif-ico" style={{ background: '#1db954' }}>S</span>
            <span className="m-nsheet-txt">
              <b>Steam</b>
              <span className="m-dim">Update finished</span>
            </span>
          </div>
        </div>
      )}
      <Dock y={40} />
      <Cursor x={p[0]} y={p[1]} down={click} />
    </Stage>
  );
}

// Separate scale sliders for the top bar, pill and dock.
function ScalingScene({ t }) {
  const drag = kf(t, [
    [0, 0],
    [1700, 0],
    [3500, 1, E.inOut],
    [5200, 1],
    [6600, 0, E.inOut],
    [7800, 0],
  ]);
  const scale = 1 + 0.35 * drag;
  const pct = Math.round(scale * 100);
  const trackX0 = 152;
  const trackX1 = 248;
  const knobX = trackX0 + (trackX1 - trackX0) * drag;
  const knobY = 128;
  const p = path(t, [
    [0, [220, 168]],
    [1450, [trackX0, knobY]],
    [1700, [trackX0, knobY]],
    [3500, [trackX1, knobY]],
    [5200, [trackX1, knobY]],
    [6600, [trackX0, knobY]],
    [7400, [220, 168]],
    [7800, [220, 168]],
  ]);
  const grabbing = during(t, 1600, 3600) || during(t, 5100, 6700);
  return (
    <Stage>
      <div style={{ position: 'absolute', inset: 0, transformOrigin: '50% 0%', transform: `scale(${scale.toFixed(3)})` }}>
        <Pill parts={pillParts({ song: SONG })} y={6} />
      </div>
      <div className="m-scale-card">
        <div className="m-menu-title">SCALE</div>
        <div className="m-scale-row">
          <span>Top bar · Pill · Dock</span>
          <b>{pct}%</b>
        </div>
        <div className="m-scale-track">
          <i className="m-scale-fill" style={{ width: drag * 100 + '%' }} />
          <i className="m-scale-knob" style={{ left: drag * 100 + '%' }} />
        </div>
      </div>
      <div style={{ position: 'absolute', inset: 0, transformOrigin: '50% 100%', transform: `scale(${scale.toFixed(3)})` }}>
        <Dock running={['chrome', 'spotify']} />
      </div>
      <Cursor x={p[0]} y={p[1]} grab={grabbing} down={grabbing} />
    </Stage>
  );
}

export const SCENES = {
  boot: { loop: 7000, Scene: Boot },
  topbar: { loop: 7600, Scene: TopBar },
  songcard: { loop: 6000, Scene: SongCard },
  dock: { loop: 7800, Scene: DockScene },
  search: { loop: 8400, Scene: SearchScene },
  timers: { loop: 9600, Scene: Timers },
  clipboard: { loop: 9000, Scene: Clipboard },
  notifications: { loop: 6000, Scene: Notifications },
  downloads: { loop: 8600, Scene: Downloads },
  downloader: { loop: 10000, Scene: Downloader },
  tray: { loop: 7600, Scene: Tray },
  makeityours: { loop: 9200, Scene: MakeItYours },
  feedback: { loop: 11000, Scene: FeedbackScene },
  taskbar: { loop: 6000, Scene: Taskbar },
  admin: { loop: 6000, Scene: Admin },
  winkey: { loop: 5000, Scene: WinKey },
  showdesktop: { loop: 8400, Scene: ShowDesktop },
  dimmer: { loop: 8400, Scene: DimmerScene },
  powertimer: { loop: 10200, Scene: PowerTimerScene },
  notifcontrols: { loop: 8600, Scene: NotifControlsScene },
  scaling: { loop: 7800, Scene: ScalingScene },
  allset: { loop: 1400 * 1000, Scene: AllSet },
};
export { W, H };
