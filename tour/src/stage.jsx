// The tour's motion graphics: a small pretend desktop (400 × 250) with
// miniature versions of Pane Killer's parts, animated by a clock.
//
// Each scene is a function of time: it gets `t` (milliseconds into its
// loop) and draws everything where it should be at that moment, so the
// cursor, the clicks and what they do always stay in step. Nothing here
// touches the real top bar, dock or search.
import React, { useEffect, useState } from 'react';

/* ───────────────────────── timing ───────────────────────── */
export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const E = {
  lin: x => x,
  out: x => 1 - Math.pow(1 - x, 3),
  in: x => x * x * x,
  inOut: x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2),
  // overshoots a little, then settles (like var(--spring))
  back: x => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  },
};
// how far t is through [a, b], eased (0 before, 1 after)
export const seg = (t, a, b, ease = E.inOut) => ease(clamp((t - a) / (b - a || 1)));
// keyframes [[time, value, ease?], …]: the value at t (numbers or arrays)
export function kf(t, keys, ease = E.inOut) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1, e1] = keys[i];
    if (t <= t1) {
      const [t0, v0] = keys[i - 1];
      const p = (e1 || ease)(clamp((t - t0) / (t1 - t0 || 1)));
      return Array.isArray(v0) ? v0.map((a, j) => a + (v1[j] - a) * p) : v0 + (v1 - v0) * p;
    }
  }
  return keys[keys.length - 1][1];
}
export const during = (t, a, b) => t >= a && t < b;
// text typed one character every `per` ms from `start`
export const typed = (t, text, start, per = 110) =>
  t < start ? '' : text.slice(0, clamp(Math.floor((t - start) / per) + 1, 0, text.length));
// a blinking caret
export const blink = t => Math.floor(t / 530) % 2 === 0;

// time in the loop, restarting whenever the scene is shown again
export function useClock(loop, playing = true) {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const t0 = performance.now();
    const tick = now => {
      setT(loop ? (now - t0) % loop : now - t0);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [loop, playing]);
  return t;
}

/* ───────────────────────── the stage ───────────────────────── */
export const W = 400;
export const H = 250;

// the pretend desktop: a wallpaper, then whatever the scene draws
export function Stage({ children, wall = 'dusk', className = '' }) {
  return (
    <div className={'stage ' + className}>
      <div className={'stage-in wall-' + wall}>
        <div className="wall-glow" />
        {children}
      </div>
    </div>
  );
}

const at = (x, y, extra = {}) => ({ position: 'absolute', left: x, top: y, ...extra });

/* ───────────────────────── pointer + keys ───────────────────────── */
// The mouse pointer. `down`: pressed (a ring shows where it clicked).
export function Cursor({ x, y, down = false, hide = false, grab = false }) {
  return (
    <div className={'m-cursor' + (down ? ' down' : '') + (hide ? ' hide' : '')} style={at(x, y)}>
      {down && <span className="m-click" />}
      {grab ? (
        <svg viewBox="0 0 14 14" width="14" height="14" shapeRendering="crispEdges">
          <path d="M3 6h1V3h2v3h1V2h2v4h1V3h2v6h-1v2h-1v2H5v-2H4V9H3V6z" fill="#f2f2f2" stroke="#050505" strokeWidth="1" />
        </svg>
      ) : (
        <svg viewBox="0 0 12 18" width="12" height="18" shapeRendering="crispEdges">
          <path d="M1 1v14l4-4 3 6 2-1-3-6h5L1 1z" fill="#f2f2f2" stroke="#050505" strokeWidth="1.1" strokeLinejoin="miter" />
        </svg>
      )}
    </div>
  );
}

// a key being pressed, shown floating over the desktop
export function Keys({ x, y, keys, show = 1, down = false }) {
  if (show <= 0.01) return null;
  return (
    <div className="m-keys" style={at(x, y, { opacity: show, transform: `translate(-50%, ${(1 - show) * 6}px)` })}>
      {keys.map((k, i) => (
        <React.Fragment key={i}>
          {i > 0 && <span className="m-plus">+</span>}
          <span className={'m-key' + (down ? ' down' : '')}>{k}</span>
        </React.Fragment>
      ))}
    </div>
  );
}

/* ───────────────────────── small icons ───────────────────────── */
export const Ico = {
  power: (
    <svg viewBox="0 0 16 16" className="m-ico stroke">
      <path d="M8 1.8v5.6" />
      <path d="M4.6 4.2a5.4 5.4 0 1 0 6.8 0" />
    </svg>
  ),
  gear: (
    <svg viewBox="0 0 16 16" className="m-ico" shapeRendering="crispEdges">
      <path d="M6 1h4v2h1v1h2v2h2v4h-2v2h-2v1h-1v2H6v-2H5v-1H3v-2H1V6h2V4h2V3h1V1zm0 5v4h4V6H6z" />
    </svg>
  ),
  wifi: (
    <svg viewBox="0 0 16 16" className="m-ico stroke">
      <path d="M2 6.2a8.5 8.5 0 0 1 12 0" />
      <path d="M4.3 8.6a5.2 5.2 0 0 1 7.4 0" />
      <path d="M6.6 11a2 2 0 0 1 2.8 0" />
    </svg>
  ),
  vol: (
    <svg viewBox="0 0 16 16" className="m-ico">
      <path d="M2 6h3l4-3v10L5 10H2z" />
      <path d="M11 5.5a3.5 3.5 0 0 1 0 5" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  ),
  bt: (
    <svg viewBox="0 0 16 16" className="m-ico stroke">
      <path d="M5 4.5l6 6-3 3V2.5l3 3-6 6" />
    </svg>
  ),
  search: (
    <svg viewBox="0 0 16 16" className="m-ico stroke">
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2L14 14" />
    </svg>
  ),
  down: (
    <svg viewBox="0 0 16 16" className="m-ico stroke">
      <path d="M8 2v9M4.5 7.5L8 11l3.5-3.5M3 14h10" />
    </svg>
  ),
  timer: (
    <svg viewBox="0 0 16 16" className="m-ico stroke">
      <circle cx="8" cy="9" r="5.2" />
      <path d="M8 9V6.2M6.5 1.8h3" />
    </svg>
  ),
  bell: (
    <svg viewBox="0 0 16 16" className="m-ico">
      <path d="M8 1.5a4.5 4.5 0 0 0-4.5 4.5v3L2 11.5h12L12.5 9V6A4.5 4.5 0 0 0 8 1.5zM6.3 13a1.8 1.8 0 0 0 3.4 0z" />
    </svg>
  ),
  clip: (
    <svg viewBox="0 0 16 16" className="m-ico stroke">
      <rect x="3.5" y="3" width="9" height="11.5" rx="1" />
      <path d="M6 3V1.8h4V3" />
    </svg>
  ),
  check: (
    <svg viewBox="0 0 16 16" className="m-ico stroke">
      <path d="M3 8.5l3.2 3L13 4.5" />
    </svg>
  ),
  pin: (
    <svg viewBox="0 0 16 16" className="m-ico">
      <path d="M6 1.5h4l-.6 4.2 2.4 2.4v1.3H8.7V14l-.7 1-.7-1V9.4H4.2V8.1l2.4-2.4z" />
    </svg>
  ),
};

export function Battery({ pct = 58 }) {
  return (
    <span className="m-batt">
      <span className="m-batt-fill" style={{ width: pct + '%' }} />
    </span>
  );
}

// an album cover (a colour gradient), turning like the real one
export function Cover({ size = 9, colors = ['#ff6a3d', '#ffcf3d'], turn = 0 }) {
  return (
    <span
      className="m-cover"
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, ${colors[0]}, ${colors[1]})`,
        transform: turn ? `perspective(${size * 5}px) rotateY(${turn}deg)` : undefined,
      }}
    />
  );
}

/* ───────────────────────── the pill ───────────────────────── */
// The top pill, centred at the top. `parts` are separated by thin lines.
// `grow` (0..1) and `card` turn it into a bigger card (a song, a
// notification, a finished timer): it grows to cardW × cardH.
export function Pill({ parts, y = 5, show = 1, grow = 0, cardW = 210, cardH = 64, card = null, glow = null }) {
  const h = 15 + (cardH - 15) * grow;
  const minW = 150;
  const w = minW + (cardW - minW) * grow;
  return (
    <div
      className="m-pill"
      style={at(W / 2 - w / 2, y, {
        width: w,
        height: h,
        borderRadius: 7.5 + 4.5 * grow,
        opacity: show,
        transform: `translateY(${(1 - show) * -8}px)`,
      })}
    >
      {glow && <span className="m-pill-glow" style={{ opacity: glow.amount, background: `radial-gradient(ellipse at 20% 50%, ${glow.colors[0]}, transparent 70%), radial-gradient(ellipse at 80% 50%, ${glow.colors[1]}, transparent 70%)` }} />}
      <div className="m-pill-row" style={{ opacity: 1 - clamp(grow * 2.2) }}>
        {parts.map((p, i) => (
          <React.Fragment key={i}>
            {i > 0 && <span className="m-sep" />}
            <span className="m-part">{p}</span>
          </React.Fragment>
        ))}
      </div>
      {card && (
        <div className="m-pill-card" style={{ opacity: clamp(grow * 2 - 1), transform: `scale(${0.94 + 0.06 * grow})` }}>
          {card}
        </div>
      )}
    </div>
  );
}

// the usual pill contents: song, battery, time
export const pillParts = ({ song = 'Night Drive', cover = true, turn = 0, extra = [], time = '5:40' } = {}) => [
  song && (
    <>
      {cover && <Cover turn={turn} />}
      <span className="m-song">{song}</span>
    </>
  ),
  ...extra,
  <>
    <Battery /> 58%
  </>,
  <b>
    {time}
    <small>PM</small>
  </b>,
].filter(Boolean);

/* ───────────────────────── the top bar ───────────────────────── */
// The right side of the bar is laid out by hand (right to left), so the
// scenes know where each item is and can point the cursor at it.
export const BAR_H = 18;
const RIGHT_W = { wifi: 11, bt: 9, vol: 23, batt: 29, clock: 31 };
export const RIGHT_ITEMS = ['wifi', 'bt', 'vol', 'batt', 'clock'];
// {id: {x, w}} for the right side's items (`extra`: {id: width} placed
// before Wi-Fi, in order)
export function barRight(extra = {}) {
  const ids = [...Object.keys(extra), ...RIGHT_ITEMS];
  const out = {};
  let x = W - 8;
  for (let i = ids.length - 1; i >= 0; i--) {
    const w = extra[ids[i]] ?? RIGHT_W[ids[i]];
    x -= w;
    out[ids[i]] = { x, w, c: x + w / 2 };
    x -= 6;
  }
  out.start = x; // where the right side begins
  return out;
}
export const LEFT_X = { power: 10, gear: 25 }; // centres

// The full top bar. `y`: 0 = out, -BAR_H-2 = tucked away. `hi`: an item
// that's highlighted (hovered). `extra`: {id: {w, node}} items before
// Wi-Fi (timers, downloads, the tray…).
export function Bar({ y = 0, app = 'Spotify', song = 'Night Drive — Neon Coast', hi = null, vol = 42, extra = {}, glass = 0 }) {
  const pos = barRight(Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, v.w])));
  const item = (id, kids, cls = '', style) => (
    <span className={'m-item ' + cls + (hi === id ? ' hi' : '')} style={style}>
      {kids}
    </span>
  );
  const right = (id, kids) => item(id, kids, 'r', { left: pos[id].x, width: pos[id].w });
  return (
    <div className="m-bar" style={at(0, 0, { transform: `translateY(${y}px)`, ...glassStyle(glass) })}>
      {item('power', Ico.power, 'l', { left: LEFT_X.power - 6, width: 12 })}
      {item('gear', Ico.gear, 'l', { left: LEFT_X.gear - 6, width: 12 })}
      {item('app', <b>{app}</b>, 'l m-app', { left: 36 })}
      {song && item('media', <><span className="m-acc-line" /> {song}</>, 'm-media')}
      {Object.entries(extra).map(([id, v]) => right(id, v.node))}
      {right('wifi', Ico.wifi)}
      {right('bt', Ico.bt)}
      {right('vol', <>{Ico.vol} {vol}</>)}
      {right('batt', <><Battery /> 58%</>)}
      {right('clock', <span className="m-clock"><b>5:40</b><small>PM</small></span>)}
    </div>
  );
}
// black → frosted glass (0..1): see Glass Mode
export const glassStyle = g =>
  g > 0
    ? {
        background: `rgb(8 8 8 / ${Math.round(100 - 68 * g)}%)`,
        backdropFilter: `blur(${(5 * g).toFixed(1)}px) saturate(${1 + 0.5 * g}) brightness(${1 + 0.25 * g})`,
        boxShadow: `inset 0 0 0 0.6px rgb(255 255 255 / ${Math.round(14 + 14 * g)}%)`,
      }
    : {};

// three tray icons and the arrow (see the tray scene for dragging them)
export const TRAY = [
  { id: 'a', color: '#5865f2', glyph: 'D' },
  { id: 'b', color: '#1db954', glyph: 'S' },
  { id: 'c', color: '#ff9f0a', glyph: 'G' },
];
export function TrayIcon({ t, style, lifted = false, pinned = false }) {
  return (
    <span className={'m-tray-ico' + (lifted ? ' lifted' : '') + (pinned ? ' pinned' : '')} style={{ background: t.color, ...style }}>
      {t.glyph}
    </span>
  );
}

/* ───────────────────────── the dock ───────────────────────── */
export const DOCK_APPS = [
  { id: 'files', glyph: 'F', color: '#f0b400', name: 'File Explorer' },
  { id: 'chrome', glyph: 'C', color: '#4285f4', name: 'Chrome' },
  { id: 'spotify', glyph: 'S', color: '#1db954', name: 'Spotify' },
  { id: 'discord', glyph: 'D', color: '#5865f2', name: 'Discord' },
  { id: 'steam', glyph: 'S', color: '#1b2838', name: 'Steam' },
  { id: 'code', glyph: 'V', color: '#0078d4', name: 'VS Code' },
];
const DOCK_BASE = 19;
const DOCK_GAP = 4;
// Where each dock icon is (centre x) at rest; for the scenes' cursor.
export function dockSlots(apps = DOCK_APPS) {
  const n = apps.length + 3; // start + apps + downloads + bin
  const seps = 2;
  const total = n * DOCK_BASE + (n - 1) * DOCK_GAP + seps * 8;
  let x = W / 2 - total / 2;
  const out = {};
  const ids = ['start', '|', ...apps.map(a => a.id), '|', 'dl', 'bin'];
  for (const id of ids) {
    if (id === '|') {
      x += 8;
      continue;
    }
    out[id] = x + DOCK_BASE / 2;
    x += DOCK_BASE + DOCK_GAP;
  }
  return out;
}
export const DOCK_Y = 214; // the dock's top edge, at rest

// The dock. `mx`: the cursor's x while it's over the dock (icons grow
// near it), or null. `bounce`: {id, h}. `running`: ids with a dot.
// `tip`: the id whose name shows above it.
export function Dock({ apps = DOCK_APPS, mx = null, mag = 1.55, bounce = null, running = [], tip = null, y = 0, glass = 0, pop = null }) {
  const ids = ['start', '|', ...apps.map(a => a.id), '|', 'dl', 'bin'];
  const rest = dockSlots(apps);
  const scale = id => (mx == null ? 1 : 1 + (mag - 1) * Math.exp(-Math.pow((mx - rest[id]) / 30, 2)));
  const SEP = 8 - DOCK_GAP; // a divider's own width
  const sizes = ids.map(id => (id === '|' ? SEP : DOCK_BASE * scale(id)));
  const span = sz => sz.reduce((a, b) => a + b, 0) + (ids.length - 1) * DOCK_GAP;
  const total = span(sizes);
  const restTotal = span(ids.map(id => (id === '|' ? SEP : DOCK_BASE)));
  // the plate stays its resting width unless the grown icons need more
  const plate = Math.max(restTotal, total) + 14;
  const left = W / 2 - plate / 2;
  let x = plate / 2 - total / 2; // (inside the plate)
  const items = [];
  ids.forEach((id, i) => {
    const s = sizes[i];
    if (id === '|') {
      items.push(<span key={'sep' + i} className="m-dock-sep" style={at(x + s / 2, 8)} />);
      x += s + DOCK_GAP;
      return;
    }
    const app = apps.find(a => a.id === id);
    const b = bounce && bounce.id === id ? bounce.h : 0;
    const p = pop ? pop(id, i) : 1;
    const cls = id === 'start' ? 'start' : id === 'dl' || id === 'bin' ? 'tool' : '';
    items.push(
      <span
        key={id}
        className={'m-dock-ico ' + cls}
        style={at(x, 25 - s - b, {
          width: s,
          height: s,
          fontSize: s * 0.52,
          background: app?.color,
          transform: `scale(${p})`,
          opacity: clamp(p * 1.5),
        })}
      >
        {id === 'start' ? <StartGlyph /> : id === 'dl' ? Ico.down : id === 'bin' ? <BinGlyph /> : app.glyph}
        {tip === id && <span className="m-tip">{app?.name || (id === 'dl' ? 'Downloads' : id === 'bin' ? 'Recycle Bin' : 'Search')}</span>}
      </span>,
    );
    if (running.includes(id)) items.push(<span key={id + '-dot'} className="m-run" style={at(x + s / 2 - 1.5, 27)} />);
    x += s + DOCK_GAP;
  });
  return (
    <div className="m-dock" style={at(left, DOCK_Y + y, { width: plate, ...glassStyle(glass) })}>
      {items}
    </div>
  );
}
const StartGlyph = () => (
  <svg viewBox="0 0 16 16" width="58%" height="58%" shapeRendering="crispEdges">
    <path d="M7 1h2v4h1v1h1v1h4v2h-4v1h-1v1H9v4H7v-4H6v-1H5V9H1V7h4V6h1V5h1z" fill="#050505" />
  </svg>
);
const BinGlyph = () => (
  <svg viewBox="0 0 24 24" width="62%" height="62%" className="stroke-w">
    <path d="M5 7h14M9.5 7V5h5v2M6.5 7l1 13h9l1-13" fill="none" stroke="#f2f2f2" strokeWidth="1.6" />
    <path d="M10.5 10v7M13.5 10v7" stroke="#f2f2f2" strokeWidth="1.4" />
  </svg>
);

/* ───────────────────────── windows ───────────────────────── */
// An app's window. `grow` 0..1 opens it from (fromX, fromY).
export function AppWindow({ x = 70, y = 40, w = 260, h = 160, title = 'Spotify', color = '#1db954', grow = 1, fromX, fromY, kind = 'music', children }) {
  if (grow <= 0.001) return null;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const ox = fromX == null ? 0 : (fromX - cx) * (1 - grow);
  const oy = fromY == null ? 0 : (fromY - cy) * (1 - grow);
  return (
    <div className="m-win" style={at(x, y, { width: w, height: h, opacity: clamp(grow * 1.6), transform: `translate(${ox}px, ${oy}px) scale(${0.25 + 0.75 * grow})` })}>
      <div className="m-win-title">
        <span>{title}</span>
        <span className="m-win-btns">
          <i>–</i>
          <i>□</i>
          <i>×</i>
        </span>
      </div>
      <div className="m-win-body">
        {children ||
          (kind === 'music' ? (
            <div className="m-music">
              <div className="m-music-side">
                {[70, 55, 62, 48].map((v, i) => (
                  <span key={i} className="m-line" style={{ width: v + '%' }} />
                ))}
              </div>
              <div className="m-music-main">
                <span className="m-art" style={{ background: `linear-gradient(135deg, #ff6a3d, #ffcf3d)` }} />
                <div className="m-music-rows">
                  {[0, 1, 2, 3].map(i => (
                    <span key={i} className="m-row">
                      <span className="m-dot" style={{ background: i === 0 ? color : undefined }} />
                      <span className="m-line" style={{ width: [64, 50, 72, 44][i] + '%' }} />
                    </span>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="m-doc">
              {[90, 76, 84, 40].map((v, i) => (
                <span key={i} className="m-line" style={{ width: v + '%' }} />
              ))}
            </div>
          ))}
      </div>
    </div>
  );
}

/* ───────────────────────── the search ───────────────────────── */
// The search box, rising above the dock. `show` 0..1. `rows` are
// results from the bottom up's opposite: listed top to bottom, the last
// one is the top hit (nearest the box, as in the real one).
export function Search({ show = 1, query = '', rows = [], sel = -1, caret = true, placeholder = 'Search apps, files and the web' }) {
  if (show <= 0.01) return null;
  return (
    <div className="m-search" style={at(80, 0, { bottom: 46, top: 'auto', opacity: clamp(show * 1.4), transform: `translateY(${(1 - show) * 10}px) scale(${0.97 + 0.03 * show})` })}>
      <div className="m-results">
        {rows.map((r, i) =>
          r.head ? (
            <div key={i} className="m-res-head">
              {r.head}
            </div>
          ) : (
            <div key={i} className={'m-res' + (i === sel ? ' sel' : '')}>
              <span className="m-res-ico" style={{ background: r.color }}>
                {r.icon}
              </span>
              <span className="m-res-text">
                <span className="m-res-title">
                  {r.hl ? (
                    <>
                      <b>{r.title.slice(0, r.hl)}</b>
                      {r.title.slice(r.hl)}
                    </>
                  ) : (
                    r.title
                  )}
                </span>
                {r.sub && <span className="m-res-sub">{r.sub}</span>}
              </span>
              {r.kind && <span className="m-res-kind">{r.kind}</span>}
            </div>
          ),
        )}
      </div>
      <div className="m-search-box">
        {Ico.search}
        <span className={'m-query' + (query ? '' : ' empty')}>
          {query || placeholder}
          {caret && <span className="m-caret" />}
        </span>
      </div>
    </div>
  );
}

/* ───────────────────────── a menu under the bar ───────────────────────── */
export function Menu({ x, y = 22, w = 180, show = 1, children }) {
  if (show <= 0.01) return null;
  return (
    <div className="m-menu" style={at(x, y, { width: w, opacity: clamp(show * 1.5), transform: `translateY(${(1 - show) * -6}px)` })}>
      {children}
    </div>
  );
}
