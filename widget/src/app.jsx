// Source for the retro bar. The bar runs ../app.js, which is built from
// this file (JSX compiled + React bundled), so nothing has to be compiled
// on your PC at startup.
      import React, {
        useState,
        useEffect,
        useLayoutEffect,
        useRef,
        useCallback,
        useMemo,
      } from 'react';
      import { createRoot } from 'react-dom/client';
      import * as zebar from 'https://esm.sh/zebar@3.0';
      import { runHelper, lockDownPage, callHelper, reportProblem, makeLog } from '../../shared/life.js';
      import { getSettings, onSettings, invertRgb, barLayout, BAR_SIDES, num, FEATURES } from '../../shared/settings.js';
      import { scaleOf } from '../../shared/zoom.js';
      import { useImageColors } from '../../shared/colors.js';
      import { startDragReorder, clickAllowed, moveItem, markDragged } from '../../shared/drag.js';
      import { openSettingsWindow } from '../../shared/open-settings.js';
      import { openTour, readTour, writeTour } from '../../shared/open-tour.js';
      import { VERSION, compareVersions } from '../../shared/version.js';
      import { releasesBetween } from '../../shared/releases.js';
      import { checkForUpdate, newer, snoozed, snooze } from '../../shared/updates.js';
      import { makeGlass, useGlassPiece, EASE } from '../../shared/glass.js';
      import {
        getTimers, onTimers, elapsed, remaining, isDone, toggleTimer, cancelTimer, addTime, resetStopwatch,
        settleTimers, markSeen, fmtClock, fmtDur, timerName,
      } from '../../shared/timers.js';
      lockDownPage();

      /* ───────────────────────── settings ───────────────────────── */
      const SETTINGS = {
        use24h: false,
        showSeconds: false,
        tempUnit: 'c', // 'c' or 'f'
        volumeStep: 2,
        brightnessStep: 5, // per scroll notch

        autoHide: true, // false = full bar always visible
        revealDelay: 150, // ms the cursor must rest on the top edge to open
        hideDelay: 350, // ms after the cursor leaves before it closes
        introDuration: 2200, // ms the full bar shows when Zebar starts
      };

      // the parts of SETTINGS that the settings panel controls
      const syncSettings = st => {
        SETTINGS.use24h = !!st.clock24;
        SETTINGS.showSeconds = !!st.clockSeconds;
        SETTINGS.tempUnit = st.tempUnit === 'f' ? 'f' : 'c';
        SETTINGS.autoHide = st.barAutoHide !== false;
        SETTINGS.revealDelay = num(st.barRevealDelay, 0, 1000, 150);
        SETTINGS.hideDelay = num(st.barHideDelay, 100, 2000, 350);
        SETTINGS.volumeStep = num(st.volumeStep, 1, 10, 2);
        SETTINGS.brightnessStep = num(st.brightnessStep, 1, 20, 5);
      };
      syncSettings(getSettings());
      onSettings(syncSettings);

      // the settings, kept up to date (for parts of the page that show them)
      function useSettingsNow() {
        const [st, setSt] = useState(getSettings);
        useEffect(() => onSettings(n => setSt(n)), []);
        return st;
      }

      const providers = zebar.createProviderGroup({
        cpu: { type: 'cpu', refreshInterval: 3000 },
        memory: { type: 'memory', refreshInterval: 6000 },
        battery: { type: 'battery', refreshInterval: 4000 },
        weather: { type: 'weather' },
        media: { type: 'media' },
        audio: { type: 'audio' },
        network: { type: 'network', refreshInterval: 10000 },
        // (tray icons come from our helper: see useTray)
        ip: { type: 'ip' },
      });

      /* Which media session the bar follows. Windows' "current" session can
         stick to an app that stopped (a paused browser tab, say) for a long
         while after another starts playing: Media Player playing went
         unnoticed that way. So: whatever is playing, the one that started
         playing last first; with nothing playing, Windows' pick, or the one
         that played last. The buttons act on that same session. */
      const sessionPlayFrom = new Map(); // session -> when its current play started
      const sessionLastPlayed = new Map(); // session -> when it was last seen playing
      let pickCache = { raw: null, picked: null };
      function pickMedia(raw) {
        if (!raw) return raw;
        const all = Array.isArray(raw.allSessions) ? raw.allSessions.filter(x => x && x.sessionId) : [];
        const now = Date.now();
        for (const x of all) {
          if (x.isPlaying) {
            if (!sessionPlayFrom.has(x.sessionId)) sessionPlayFrom.set(x.sessionId, now);
            sessionLastPlayed.set(x.sessionId, now);
          } else sessionPlayFrom.delete(x.sessionId);
        }
        const ids = new Set(all.map(x => x.sessionId));
        for (const id of [...sessionLastPlayed.keys()]) if (!ids.has(id)) (sessionLastPlayed.delete(id), sessionPlayFrom.delete(id));
        if (pickCache.raw === raw) return pickCache.picked;
        const playing = all.filter(x => x.isPlaying).sort((a, b) => (sessionPlayFrom.get(b.sessionId) || 0) - (sessionPlayFrom.get(a.sessionId) || 0));
        const cur = raw.currentSession;
        let chosen = playing[0] || null;
        if (!chosen && cur) chosen = all.find(x => x.sessionId === cur.sessionId) || cur;
        if (!chosen && all.length) chosen = [...all].sort((a, b) => (sessionLastPlayed.get(b.sessionId) || 0) - (sessionLastPlayed.get(a.sessionId) || 0))[0];
        const target = () => (chosen?.sessionId ? { sessionId: chosen.sessionId } : undefined);
        const picked = {
          ...raw,
          currentSession: chosen,
          windowsSession: cur,
          togglePlayPause: () => raw.togglePlayPause(target()),
          play: () => raw.play(target()),
          pause: () => raw.pause(target()),
          next: () => raw.next(target()),
          previous: () => raw.previous(target()),
        };
        pickCache = { raw, picked };
        return picked;
      }
      // what the providers say, with the media session picked as above
      const readOutput = () => ({ ...providers.outputMap, media: pickMedia(providers.outputMap.media) });

      const widget = (() => {
        try {
          return zebar.currentWidget();
        } catch {
          return null;
        }
      })();



      /* ───────────────────────── helpers ───────────────────────── */
      const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));

      // PowerShell scripts are passed base64-encoded so quotes and line
      // breaks inside them can't get mangled on the way in.
      const encodePs = script => {
        let bin = '';
        for (let i = 0; i < script.length; i++) {
          const c = script.charCodeAt(i);
          bin += String.fromCharCode(c & 255, c >> 8);
        }
        return btoa(bin);
      };
      const psArgs = script => [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-EncodedCommand',
        encodePs(script),
      ];
      const runPs = script =>
        zebar.shellExec('powershell', psArgs(script)).catch(err =>
          console.warn('powershell failed', err),
        );

      // Unique window title: lets the helper notice when this bar's window
      // is gone and quit by itself (Zebar's own "kill process" call doesn't
      // work with this library version).
      const WINDOW_TITLE = 'retro-bar-' + Math.random().toString(36).slice(2, 10);

      // Secret for the helper's local connection, so only this bar can send
      // it commands.
      const HELPER_TOKEN =
        Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);

      // helper.ps1 (+ RetroBar.cs) live next to this file.
      const WIDGET_DIR = widget?.htmlPath
        ? widget.htmlPath.replace(/[\\/][^\\/]*$/, '')
        : null;
      const HELPER_PATH = WIDGET_DIR ? WIDGET_DIR + '\\helper.ps1' : null;

      /* Talks to the helper's local server. */
      let helperPort = null;
      async function helper(cmd, args = {}) {
        return callHelper(helperPort, HELPER_TOKEN, cmd, args);
      }
      // see-through bars: glass under the band and the menus
      const glass = makeGlass(helper);
      const openUri = uri =>
        helperPort
          ? helper('open', { uri }).catch(() => {})
          : runPs(`Start-Process '${uri}'`);

      const APP_RENAMES = {
        'windows explorer': 'Explorer',
        'search application': 'Search',
        'shellexperiencehost': 'Windows',
        'startmenuexperiencehost': 'Start',
      };

      function useWatcher() {
        const [app, setApp] = useState('Desktop');
        const [zone, setZone] = useState('out');
        const [ok, setOk] = useState(false);
        const [ready, setReady] = useState(false); // local server up
        const [lang, setLang] = useState(null); // { code, hkl }
        const [bright, setBright] = useState(null); // 0-100, -1 = not adjustable
        const [game, setGame] = useState(false); // a game is in front
        const [blackout, setBlackout] = useState(false); // the screen is blacked out
        const [monitor, setMonitor] = useState(null); // the screen this bar is on (physical px, dpi)
        useEffect(() => {
          if (!HELPER_PATH) {
            log('no widget path; helper not started');
            return;
          }
          return runHelper({
            zebar,
            mode: 'bar',
            path: HELPER_PATH,
            title: WINDOW_TITLE,
            token: HELPER_TOKEN,
            log,
            tauriWin,
            onPort: port => {
              helperPort = port;
              setOk(true);
              setReady(true);
            },
            onExit: () => {
              setOk(false);
              setReady(false);
              helperPort = null;
            },
            onLine: line => {
              setOk(true); // the helper is talking
              if (line.startsWith('ZONE:')) setZone(line.slice(5));
              else if (line.startsWith('APP:')) {
                let n = line.slice(4).trim();
                if (!n || /zebar/i.test(n)) return;
                n = APP_RENAMES[n.toLowerCase()] || n;
                setApp(n);
              } else if (line.startsWith('BRIGHT:')) {
                const v = Number(line.slice(7));
                if (Number.isFinite(v)) setBright(v);
              } else if (line.startsWith('LANG:')) {
                const [code, hkl] = line.slice(5).split('|');
                setLang({ code, hkl: Number(hkl) });
              } else if (line.startsWith('GAME:')) setGame(line.slice(5) === '1');
              else if (line.startsWith('BLACKOUT:')) setBlackout(line.slice(9).trim() === 'on');
              else if (line.startsWith('FROZE:'))
                reportProblem({
                  title: 'Pane Killer was restarted',
                  detail: 'It stopped responding for 20 seconds, so it restarted itself. Your settings are kept. If this keeps happening, the log files in Settings › System can help find the cause.',
                  key: 'froze',
                  kind: 'info',
                });
              else if (line.startsWith('UPDATED:')) {
                // how the last update went (widget/update.ps1); a good one
                // opens What's new by itself (the tour sees the new version)
                try {
                  const r = JSON.parse(line.slice(8));
                  if (r && r.ok === false)
                    reportProblem({
                      title: 'The update to ' + (r.to || 'the new version') + ' didn’t finish',
                      detail: 'Pane Killer put the files from ' + (r.from || 'before') + ' back, so nothing changed. ' + (r.error ? 'What went wrong: ' + r.error : ''),
                      key: 'update-result',
                    });
                } catch {}
              } else if (line.startsWith('MONITOR:')) {
                try {
                  const m = JSON.parse(line.slice(8));
                  if (m && m.w > 0 && m.h > 0) setMonitor(m);
                } catch {}
              }
            },
          });
        }, []);
        // also ask directly once the helper is up (in case its first
        // brightness report got lost)
        useEffect(() => {
          if (!ready) return;
          helper('brightness')
            .then(r => {
              if (r && Number.isFinite(r.level)) {
                setBright(b => (b == null ? r.level : b));
                log('brightness: ' + r.level);
              } else log('brightness check failed: ' + JSON.stringify(r));
            })
            .catch(e => log('brightness check failed: ' + (e?.message || e)));
        }, [ready]);
        return { app, zone, ok, ready, lang, bright, game, blackout, monitor };
      }

      // Wakes exactly when the minute turns (every second only if the clock
      // shows seconds). Also catches up right after the PC wakes from sleep.
      /* Timers and stopwatches (started from the search, see shared/timers.js):
         the list, and the time, ticking every second while any of them runs. */
      function useTimers() {
        const [list, setList] = useState(getTimers);
        const [now, setNow] = useState(Date.now);
        useEffect(() => onTimers(l => (setList(l), setNow(Date.now()))), []);
        const running = list.some(t => t.running);
        useEffect(() => {
          if (!running) return;
          let t;
          const tick = () => {
            const n = Date.now();
            setNow(n);
            t = setTimeout(tick, 1000 - (n % 1000) + 5);
          };
          tick();
          return () => clearTimeout(t);
        }, [running]);
        return { list, now };
      }
      // the one the pill shows: a finished timer, else the one ending soonest,
      // else a running stopwatch, else whatever is paused
      function pillTimer(list, now) {
        if (!list.length) return null;
        const done = list.filter(isDone);
        const timers = list.filter(t => t.kind === 'timer' && !isDone(t));
        const runT = timers.filter(t => t.running).sort((a, b) => remaining(a, now) - remaining(b, now));
        const runS = list.filter(t => t.kind === 'stopwatch' && t.running);
        const t = done[0] || runT[0] || runS[0] || list[0];
        const text = isDone(t) ? '0:00' : t.kind === 'timer' ? fmtClock(remaining(t, now), true) : fmtClock(elapsed(t, now));
        return { t, text, done: isDone(t), paused: !isDone(t) && !t.running, more: list.length - 1 };
      }
      function TimerIcon({ kind, className = '' }) {
        return kind === 'stopwatch' ? (
          <svg className={'ico timer-ico ' + className} viewBox="0 0 16 16">
            <circle cx="8" cy="9.25" r="5.25" />
            <path d="M6.25 1.75h3.5M8 1.75v2.25M8 9.25V6.5M12.25 4.5l1-1" />
          </svg>
        ) : (
          <svg className={'ico timer-ico ' + className} viewBox="0 0 16 16">
            <path d="M3.75 1.75h8.5M3.75 14.25h8.5M5 1.75v1.5c0 1.75 3 3.25 3 4.75s-3 3-3 4.75v1.5M11 1.75v1.5c0 1.75-3 3.25-3 4.75s3 3 3 4.75v1.5" />
            <path className="fill sand" d="M6.2 4h3.6L8 6.4zM8 10.2l2.4 2.8H5.6z" />
          </svg>
        );
      }

      /* Free Download Manager's downloads (the helper follows FDM's log, see
         Fdm in RetroBar.cs): one shared list, asked for every 1.5 s while
         anything on the bar wants it, plus what just happened to each
         download (finished, paused, removed, failed) for the animations. */
      const fdm = { list: [], subs: new Set(), events: new Set(), timer: null, states: new Map(), lastErr: '' };
      async function fdmLook() {
        fdm.timer = null;
        if (!fdm.subs.size) return;
        try {
          const r = helperPort ? await helper('fdm') : null;
          if (r?.error && r.error !== fdm.lastErr) log('FDM downloads: ' + (fdm.lastErr = r.error));
          const next = Array.isArray(r?.items) ? r.items : [];
          // what changed since last time
          const seen = new Set();
          for (const d of next) {
            seen.add(d.id);
            const was = fdm.states.get(d.id);
            fdm.states.set(d.id, d.state);
            const fresh = was === undefined && (d.state === 'done' || d.state === 'canceled' || d.state === 'failed') && d.age < 4000;
            if ((was && was !== d.state) || fresh) for (const fn of fdm.events) fn({ kind: d.state, d, was });
          }
          for (const id of [...fdm.states.keys()]) if (!seen.has(id)) fdm.states.delete(id);
          if (JSON.stringify(next) !== JSON.stringify(fdm.list)) {
            fdm.list = next;
            for (const fn of fdm.subs) fn(next);
          }
        } catch {}
        if (fdm.subs.size && !fdm.timer) fdm.timer = setTimeout(fdmLook, 1500);
      }
      // ask again right away (after doing something to a download)
      function fdmRefresh() {
        clearTimeout(fdm.timer);
        fdm.timer = null;
        fdmLook();
      }
      function useFdm(on) {
        const [list, setList] = useState(() => (on ? fdm.list : []));
        useEffect(() => {
          if (!on) return setList([]);
          fdm.subs.add(setList);
          setList(fdm.list);
          if (!fdm.timer) fdm.timer = setTimeout(fdmLook, 0);
          return () => {
            fdm.subs.delete(setList);
            if (!fdm.subs.size && fdm.timer) {
              clearTimeout(fdm.timer);
              fdm.timer = null;
            }
          };
        }, [on]);
        return list;
      }
      function onFdmEvent(fn) {
        fdm.events.add(fn);
        return () => fdm.events.delete(fn);
      }
      const fmtLeftSecs = sec => {
        if (!Number.isFinite(sec) || sec <= 0) return null;
        if (sec < 60) return Math.ceil(sec) + ' s left';
        const m = Math.round(sec / 60);
        if (m < 60) return m + ' min left';
        return Math.floor(m / 60) + ' h ' + (m % 60) + ' min left';
      };
      // all the downloads going: their total progress
      function dlSum(list) {
        const going = list.filter(d => d.state === 'downloading');
        const done = going.reduce((a, d) => a + d.done, 0);
        const total = going.length && going.every(d => d.total > 0) ? going.reduce((a, d) => a + d.total, 0) : 0;
        const speed = going.reduce((a, d) => a + (d.speed || 0), 0);
        return { going, done, total, speed, pct: total ? Math.min(99, Math.floor((100 * done) / total)) : null };
      }
      const DL_FLASH = { done: ['Done', 2600], canceled: ['Canceled', 2000], paused: ['Paused', 2600], failed: ['Failed', 3400], downloading: ['Going', 1400] };
      function DlIcon({ state, className = '' }) {
        return (
          <svg className={'ico dl-ico ' + className} viewBox="0 0 16 16">
            {state === 'done' ? (
              <path className="dl-check" d="M3 8.5 6.5 12 13 4.5" />
            ) : state === 'canceled' ? (
              <path className="dl-x" d="M4 4l8 8M12 4l-8 8" />
            ) : state === 'paused' ? (
              <path className="dl-pause" d="M5.5 3.5v9M10.5 3.5v9" />
            ) : state === 'failed' ? (
              <path className="dl-bang" d="M8 2.5v7M8 12.75v.5" />
            ) : (
              <path className="dl-arrow" d="M8 2v8M4.5 6.75 8 10.25l3.5-3.5M3 13.5h10" />
            )}
          </svg>
        );
      }

      const fmtBytes = b => (b >= 1e9 ? (b / 1e9).toFixed(b >= 1e11 ? 0 : 1) + ' GB' : b >= 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB');

      function useNow() {
        const [now, setNow] = useState(() => new Date());
        useEffect(() => {
          let t;
          let shownRef = new Date().getMinutes();
          const schedule = () => {
            const d = new Date();
            const ms = SETTINGS.showSeconds ? 1000 - d.getMilliseconds() : 60000 - (d.getSeconds() * 1000 + d.getMilliseconds());
            t = setTimeout(() => {
              const n = new Date();
              shownRef = n.getMinutes();
              setNow(n);
              schedule();
            }, ms + 15);
          };
          schedule();
          const offSettings = onSettings((n, b) => {
            if (n.clockSeconds === b.clockSeconds && n.clock24 === b.clock24) return;
            clearTimeout(t);
            setNow(new Date());
            schedule();
          });
          // cheap safety net: after the PC sleeps, timers can come back late
          const check = setInterval(() => {
            const m = new Date().getMinutes();
            if (m !== shownRef) {
              shownRef = m;
              setNow(new Date());
              clearTimeout(t);
              schedule();
            }
          }, 10000);
          return () => {
            clearTimeout(t);
            clearInterval(check);
            offSettings();
          };
        }, []);
        return now;
      }

      function formatTime(now) {
        let h = now.getHours();
        const ampm = h >= 12 ? 'PM' : 'AM';
        if (!SETTINGS.use24h) h = h % 12 || 12;
        const mm = String(now.getMinutes()).padStart(2, '0');
        const ss = String(now.getSeconds()).padStart(2, '0');
        const time =
          (SETTINGS.use24h ? String(h).padStart(2, '0') : h) +
          ':' + mm + (SETTINGS.showSeconds ? ':' + ss : '');
        return { time, ampm: SETTINGS.use24h ? '' : ampm };
      }

      /* Rolls each changed character in with a little slide. */
      function Roll({ text, className = '', dir = '' }) {
        return (
          <span className={'roll ' + className + (dir ? ' dir-' + dir : '')}>
            {[...String(text)].map((c, i) => (
              <span key={i + ':' + c} className="roll-ch">
                {c === ' ' ? ' ' : c}
              </span>
            ))}
          </span>
        );
      }

      /* Crossfades whole words when they change. */
      function Swap({ value, className = '' }) {
        return (
          <span className={'swap ' + className} key={value}>
            {value}
          </span>
        );
      }

      const isDragging = () => !!document.querySelector('.dragging');

      // Some tray apps don't accept hover/click events; ignore those errors.
      const quiet = promise => Promise.resolve(promise).catch(() => {});


      // Small wrapper around this widget's saved settings.
      const store = {
        get(key, fallback) {
          try {
            const v = localStorage.getItem(key);
            return v ? JSON.parse(v) : fallback;
          } catch {
            return fallback;
          }
        },
        set(key, v) {
          try {
            localStorage.setItem(key, JSON.stringify(v));
          } catch {}
        },
      };



      /* ─────────────── the sliding, inverting hover highlight ─────────────── */
      function useHighlight(barRef) {
        const elRef = useRef(null);
        const target = useRef(null);
        const st = useRef({ x: 0, w: 0, jump: true });
        const [on, setOn] = useState(false);

        // Glide toward where the hovered item is *now*, so items growing,
        // shrinking or shifting can't leave the highlight behind. It only
        // runs while something is moving, then sleeps until the next hover
        // or a size change in the bar.
        const kick = useRef(() => {});
        useEffect(() => {
          let raf = 0;
          let still = 0;
          const tick = () => {
            raf = 0;
            const el = elRef.current;
            const t = target.current;
            const bar = barRef.current;
            if (!el || !t || !bar || !t.isConnected) return;
            const r = t.getBoundingClientRect();
            const b = bar.getBoundingClientRect();
            const tx = r.left - b.left;
            const tw = r.width;
            const s = st.current;
            const px = s.x;
            const pw = s.w;
            if (s.jump) {
              s.x = tx;
              s.w = tw;
              s.jump = false;
            } else {
              s.x += (tx - s.x) * 0.3;
              s.w += (tw - s.w) * 0.3;
              if (Math.abs(tx - s.x) < 0.25) s.x = tx;
              if (Math.abs(tw - s.w) < 0.25) s.w = tw;
            }
            if (s.x !== px || s.w !== pw) {
              // (measured on screen; drawn inside the zoomed bar)
              el.style.translate = (s.x / BZ).toFixed(2) + 'px 0';
              el.style.width = (s.w / BZ).toFixed(2) + 'px';
              // the accent colour layer rides along
              const tint = el.nextElementSibling;
              if (tint?.classList.contains('highlight-tint')) {
                tint.style.translate = el.style.translate;
                tint.style.width = el.style.width;
              }
              still = 0;
            } else still++;
            // keep watching a few frames after settling (CSS transitions
            // on the item can still be under way), then rest
            if (still < 8) raf = requestAnimationFrame(tick);
          };
          const run = () => {
            still = 0;
            if (!raf) raf = requestAnimationFrame(tick);
          };
          kick.current = run;
          // anything in the bar changing size can move the hovered item
          const ro = new ResizeObserver(run);
          const watch = () => {
            ro.disconnect();
            barRef.current?.querySelectorAll('.item').forEach(n => ro.observe(n));
            if (barRef.current) ro.observe(barRef.current);
          };
          watch();
          const mo = new MutationObserver(() => {
            watch();
            run();
          });
          if (barRef.current) mo.observe(barRef.current, { childList: true, subtree: true });
          const bar = barRef.current;
          bar?.addEventListener('transitionrun', run);
          bar?.addEventListener('transitionend', run);
          return () => {
            cancelAnimationFrame(raf);
            ro.disconnect();
            mo.disconnect();
            bar?.removeEventListener('transitionrun', run);
            bar?.removeEventListener('transitionend', run);
          };
        }, []);

        const hide = () => {
          target.current = null;
          st.current.jump = true; // next time, appear in place
          setOn(false);
        };
        const onPointerOver = e => {
          if (isDragging()) return; // stay put while dragging a slider
          const t = e.target.closest('.item');
          if (!t) {
            if (target.current) hide();
            return;
          }
          if (t === target.current) return;
          target.current = t;
          setOn(true);
          kick.current();
        };
        const onPointerLeave = () => {
          if (!isDragging()) hide();
        };

        return { on, elRef, onPointerOver, onPointerLeave };
      }

      /* ───────────────────────── icons ───────────────────────── */
      // Pixel sun: a round core with eight rays that light up one by one as
      // the brightness goes up; it glows warmer the brighter it is.
      const SUN_CORE = [
        [6, 5, 4, 1], [5, 6, 6, 4], [6, 10, 4, 1], // rounded 6x6 disc
      ];
      const SUN_RAYS = [
        [7, 1, 2, 2], [11, 3, 2, 1], [11, 3, 1, 2], [13, 7, 2, 2],
        [11, 12, 2, 1], [12, 11, 1, 2], [7, 13, 2, 2], [3, 12, 2, 1],
        [3, 11, 1, 2], [1, 7, 2, 2], [3, 3, 2, 1], [3, 3, 1, 2],
      ];
      // which rays (grouped: diagonals are two rects) light at each step
      const SUN_STEPS = [[0], [1, 2], [3], [4, 5], [6], [7, 8], [9], [10, 11]];
      const SunIcon = ({ level }) => (
        <svg className="ico sun-ico" viewBox="0 0 16 16" shapeRendering="crispEdges" style={{ '--sun': Math.max(0, Math.min(1, level / 100)) }}>
          {SUN_CORE.map(([x, y, w, h], k) => (
            <rect key={'c' + k} className="sun-core" x={x} y={y} width={w} height={h} />
          ))}
          {SUN_STEPS.map((rays, step) =>
            rays.map(r => {
              const [x, y, w, h] = SUN_RAYS[r];
              return (
                <rect
                  key={'r' + r}
                  className={'ray ' + (level > (step * 100) / SUN_STEPS.length ? 'on' : '')}
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                />
              );
            }),
          )}
        </svg>
      );

      const SpeakerIcon = ({ volume, muted }) => (
        <svg className="ico" viewBox="0 0 16 16">
          <path d="M2 6h3l4-3v10l-4-3H2z" className="fill" />
          <path d="M11 5.5a3.5 3.5 0 0 1 0 5" className={'wave ' + (!muted && volume > 0 ? 'on' : '')} />
          <path d="M12.5 3.5a6 6 0 0 1 0 9" className={'wave ' + (!muted && volume > 50 ? 'on' : '')} />
          <path d="M11 5l4 6M15 5l-4 6" className={'wave ' + (muted ? 'on' : '')} />
        </svg>
      );

      const WifiIcon = ({ strength }) => {
        const bars = strength == null ? 3 : Math.ceil((strength / 100) * 3);
        return (
          <svg className="ico" viewBox="0 0 16 16">
            <path d="M8 13.2l1.4-1.6a2 2 0 0 0-2.8 0z" className="fill" />
            <path d="M4.6 9.6a4.8 4.8 0 0 1 6.8 0" className={'wave ' + (bars >= 1 ? 'on' : 'dim')} />
            <path d="M2.6 7.3a7.6 7.6 0 0 1 10.8 0" className={'wave ' + (bars >= 2 ? 'on' : 'dim')} />
            <path d="M0.7 5a10.4 10.4 0 0 1 14.6 0" className={'wave ' + (bars >= 3 ? 'on' : 'dim')} />
          </svg>
        );
      };

      const EthernetIcon = () => (
        <svg className="ico" viewBox="0 0 16 16">
          <path d="M3 4h10v6H3z M5 10v3M8 10v3M11 10v3" className="wave on" />
        </svg>
      );

      const WEATHER_GLYPH = {
        clear_day: '☀', clear_night: '☾',
        cloudy_day: '☁', cloudy_night: '☁',
        light_rain_day: '☂', light_rain_night: '☂',
        heavy_rain_day: '☔', heavy_rain_night: '☔',
        snow_day: '❄', snow_night: '❄',
        thunder_day: 'ϟ', thunder_night: 'ϟ',
      };

      /* On battery, a few always-running animations switch to lighter
         versions (smooth ones need the screen redrawn every frame). */
      const power = { onBattery: false, subs: new Set() };
      function setOnBattery(v) {
        if (power.onBattery === v) return;
        power.onBattery = v;
        document.documentElement.classList.toggle('on-battery', v);
        power.subs.forEach(f => f(v));
      }
      function useOnBattery() {
        const [v, setV] = useState(power.onBattery);
        useEffect(() => {
          power.subs.add(setV);
          setV(power.onBattery);
          return () => power.subs.delete(setV);
        }, []);
        return v;
      }

      // Plugged in: smooth bouncing bars. On battery: a choppy retro
      // equalizer that only changes ~4 times a second.
      function Eq({ playing }) {
        const ref = useRef(null);
        const battery = useOnBattery();
        const stepped = playing && battery;
        useEffect(() => {
          if (!stepped || !ref.current) return;
          const bars = [...ref.current.children];
          const hidden = () => ref.current?.closest('.is-mini .bar, .is-full .mini, .pill-away .mini');
          const step = () => {
            if (hidden()) return; // out of sight: don't bother
            bars.forEach(b => (b.style.height = 2 + Math.floor(Math.random() * 5) * 2 + 'px'));
          };
          step();
          const t = setInterval(step, 240);
          return () => {
            clearInterval(t);
            bars.forEach(b => (b.style.height = ''));
          };
        }, [stepped]);
        return (
          <span ref={ref} className={'eq ' + (playing ? 'playing' : '') + (stepped ? ' stepped' : '')}>
            <i /><i /><i />
          </span>
        );
      }

      function BatteryIcon({ battery }) {
        const pct = Math.round(battery.chargePercent);
        return (
          <span
            className={
              'batt ' +
              (battery.isCharging ? 'charging ' : '') +
              (pct <= 20 && !battery.isCharging ? 'low' : '')
            }
          >
            <span className="batt-fill" style={{ width: pct + '%' }} />
            <svg className="bolt" viewBox="0 0 10 12">
              <path d="M6 0L1 7h3l-1 5 5-7H5z" />
            </svg>
          </span>
        );
      }

      // (plugged in but not charging, e.g. held at a charge limit, reads
      // as "unknown": still a battery)
      const hasBattery = b => b && Number.isFinite(b.chargePercent);
      // battery at 20% or less goes red
      const battLow = b => hasBattery(b) && Math.round(b.chargePercent) <= 20;
      // power draw: under 17 W normal, 17-30 W yellow, over 30 W red
      const wattClass = w => (w == null ? '' : w > 30 ? 'w-hot' : w >= 17 ? 'w-warn' : '');
      const fmtWatts = w => w.toFixed(w >= 100 ? 0 : 1) + 'W';
      // battery time left, short: "3h05m" / "42m" (nothing while Windows is still estimating)
      const fmtLeft = ms => {
        if (!Number.isFinite(ms) || ms <= 0 || ms > 48 * 3600e3) return null;
        const m = Math.max(1, Math.round(ms / 60000));
        const h = Math.floor(m / 60);
        return h ? h + 'h' + String(m % 60).padStart(2, '0') + 'm' : m + 'm';
      };

      /* Battery time left, estimated the way download timers are: the power
         draw is averaged over the last couple of minutes (so one spike doesn't
         swing it), and divided into the energy still in the battery. How much
         energy 1% holds is learned from Windows' own readings, kept as a
         running median (it barely changes) and remembered between runs. */
      const battEst = (() => {
        let perPct = null; // Wh per 1%
        try {
          const v = parseFloat(localStorage.getItem('pk-wh-per-pct'));
          if (v > 0.1 && v < 2.5) perPct = v;
        } catch (e) {}
        const samples = [];
        let pAvg = null, winAvg = null, since = 0, lastAt = 0, shown = null, shownAt = 0, savedAt = 0;
        const reset = () => { pAvg = winAvg = null; since = lastAt = 0; shown = null; };
        return b => {
          if (!hasBattery(b) || !discharging(b)) { reset(); return null; }
          const now = Date.now();
          const p = watts(b), pct = b.chargePercent, tte = b.timeTillEmpty;
          if (now - lastAt >= 1000) {
            const dt = lastAt ? Math.min(30, (now - lastAt) / 1000) : 0;
            if (!since || now - lastAt > 120e3) { reset(); since = now; } // fresh unplug / woke up
            lastAt = now;
            // averaging window grows from ~15 s right after unplugging to ~3 min
            const tau = Math.min(180, 15 + (now - since) / 1000);
            const a = dt ? 1 - Math.exp(-dt / tau) : 1;
            if (p != null) pAvg = pAvg == null ? p : pAvg + a * (p - pAvg);
            const okTte = Number.isFinite(tte) && tte > 0 && tte < 72 * 3600e3;
            if (okTte) winAvg = winAvg == null ? tte : winAvg + a * (tte - winAvg);
            // learn the battery size from readings where both numbers agree
            if (okTte && p != null && pct > 3) {
              const w = ((tte / 3600e3) * p) / pct;
              if (w > 0.1 && w < 2.5) {
                samples.push(w);
                if (samples.length > 60) samples.shift();
                const sorted = samples.slice().sort((x, y) => x - y);
                const med = sorted[sorted.length >> 1];
                perPct = perPct == null || samples.length >= 8 ? med : perPct;
                if (now - savedAt > 60e3) {
                  savedAt = now;
                  try { localStorage.setItem('pk-wh-per-pct', perPct.toFixed(4)); } catch (e) {}
                }
              }
            }
          }
          let ms = null;
          if (perPct != null && pAvg > 0.5) ms = ((perPct * pct) / pAvg) * 3600e3;
          else if (winAvg != null) ms = winAvg; // no battery size yet: smoothed Windows estimate
          if (!(ms > 0) || ms > 48 * 3600e3) return null;
          // don't flicker: round (5 min over an hour, 1 min under), and only
          // change what's shown when it's really moved or every 20 s
          const step = ms >= 3600e3 ? 300e3 : 60e3;
          const r = Math.max(60e3, Math.round(ms / step) * step);
          if (shown == null || Math.abs(r - shown) >= 2 * step || now - shownAt > 20e3) {
            if (r !== shown) { shown = r; shownAt = now; }
          }
          return shown;
        };
      })();

      /* ───────── cover art ─────────
         The cover of what's playing (asked from the helper, which reads it
         from Windows' media sessions), or the playing app's icon when the
         song has none. One copy shared by the full bar and the pill. */
      const artStore = { key: '', val: null, subs: new Set() };
      function useMediaArt(s, ready) {
        const [val, setVal] = useState(artStore.val);
        const key = s?.title ? [s.sessionId, s.title, s.artist, s.albumTitle].join('|') : '';
        useEffect(() => {
          artStore.subs.add(setVal);
          return () => artStore.subs.delete(setVal);
        }, []);
        useEffect(() => {
          if (!ready || !key || key === artStore.key) return;
          artStore.key = key;
          const want = key;
          const ask = tries =>
            helper('mediaart', { id: s.sessionId, key: want + '#' + tries, size: 96 })
              .then(r => {
                if (artStore.key !== want) return;
                const v = r && (r.art || r.icon) ? { url: r.art || r.icon, cover: !!r.art, key: want } : artStore.val?.key === want ? artStore.val : null;
                artStore.val = v;
                artStore.subs.forEach(f => f(v));
                // apps often hand over the cover a moment after the song
                // changes: look again shortly
                if (!r?.art && tries < 2) setTimeout(() => artStore.key === want && ask(tries + 1), 1800);
              })
              .catch(() => {});
          ask(0);
        }, [ready, key]);
        return key ? val : null;
      }
      // a song's cover turns slowly in 3D while it plays (and holds still,
      // where it is, while paused); an app's icon just sits there
      /* The song cover's slow turn (and the light catching it) is stepped
         from here, 20 times a second (12 on battery), rather than run as a
         CSS animation: those make everything be redrawn 60 times a second
         for as long as music plays, which was most of Pane Killer's CPU
         use. At the cover's size the turn looks the same. One timer drives
         every cover, and only while one is turning and can be seen. */
      const spinners = new Map(); // cover element -> { deg, sheen, held }
      let spinTimer = null;
      let spinLast = 0;
      function spinTick() {
        const now = performance.now();
        const dt = Math.min(200, now - spinLast);
        spinLast = now;
        const pillOnly = document.querySelector('.shell')?.classList.contains('is-mini');
        let turning = false;
        for (const [el, st] of spinners) {
          if (!el.isConnected) {
            spinners.delete(el);
            continue;
          }
          if (st.held) continue;
          turning = true;
          if (pillOnly && el.closest('.bar')) continue; // the tucked-away bar's cover
          st.deg = (st.deg + dt * 0.06) % 360; // a full turn every 6 s
          st.sheen = (st.sheen + dt / 3000) % 1; // a sweep every 3 s
          el.style.transform = 'perspective(70px) rotateY(' + st.deg.toFixed(1) + 'deg)';
          el.style.setProperty('--sheen', st.sheen.toFixed(3));
        }
        spinTimer = turning ? setTimeout(spinTick, power.onBattery ? 83 : 50) : null;
      }
      function kickSpin() {
        if (spinTimer) return;
        spinLast = performance.now();
        spinTimer = setTimeout(spinTick, 50);
      }

      /* still: don't turn at all (the pill's small cover on battery): it
         settles face-on and stays there. */
      function Cover({ art, playing, still = false }) {
        const ref = useRef(null);
        const spin = !!art?.cover;
        const turns = playing && !still;
        useEffect(() => {
          const el = ref.current;
          if (!el || !spin) return;
          spinners.set(el, { deg: 0, sheen: 0, held: !turns });
          kickSpin();
          return () => spinners.delete(el);
        }, [spin]);
        useEffect(() => {
          const el = ref.current;
          const st = el && spinners.get(el);
          if (!st) return;
          st.held = !turns;
          if (turns) {
            el.style.transition = '';
            kickSpin();
          } else if (still) {
            // back to face-on (the shortest way round), then rest
            // (jump to the same angle counted the other way first, so the
            // ease never takes the long way round)
            const from = st.deg > 180 ? st.deg - 360 : st.deg;
            el.style.transition = 'none';
            el.style.transform = 'perspective(70px) rotateY(' + from.toFixed(1) + 'deg)';
            void el.offsetWidth;
            el.style.transition = 'transform 700ms cubic-bezier(0.22, 1, 0.36, 1)';
            el.style.transform = 'perspective(70px) rotateY(0deg)';
            st.deg = 0;
            const t = setTimeout(() => el.isConnected && (el.style.transition = ''), 720);
            return () => clearTimeout(t);
          }
        }, [turns, still, spin]);
        if (!art) return null;
        return (
          <span ref={ref} className={'cover' + (art.cover ? ' spin' + (turns ? '' : ' held') + (still ? ' still' : '') : ' app-ico')}>
            <img key={art.url.length + art.url.slice(-24)} src={art.url} draggable="false" />
          </span>
        );
      }

      /* ───────────────────────── boot ─────────────────────────
         When Pane Killer starts: the band switches on like an old CRT (a
         line from the middle, then it opens up), "PANE KILLER" types itself
         out with a block cursor, then glitches away as the bar's items drop
         in. About a second and a half; all CSS (see .boot in styles.css). */
      const BOOT_MS = 1250; // when the items start coming in
      const BOOT_WORD = 'PANE KILLER';
      function Boot() {
        return (
          <div className="boot" aria-hidden="true">
            <span className="boot-flash" />
            <span className="boot-line" />
            <span className="boot-word">
              {[...BOOT_WORD].map((ch, k) => (
                <span key={k} className="boot-ch" style={{ '--k': k }}>
                  {ch === ' ' ? '\u00a0' : ch}
                </span>
              ))}
              <span className="boot-cursor" style={{ '--k': BOOT_WORD.length }} />
            </span>
          </div>
        );
      }

      /* ───────────────────────── mini mode ───────────────────────── */
      /* The pill (shown while the bar is tucked away). Now and then it grows
         into a bigger card for a few seconds: a new notification (click it
         to open, like Windows' own) or the song that just started. The
         card's size change glides (see the pill effect in App); the old
         content fades out on top while the new fades in. */
      function Mini({ output, ready, stage, onStageClick, onStageHover }) {
        const now = useNow();
        const onBattery = useOnBattery();
        const show = useSettingsNow();
        const { time, ampm } = formatTime(now);
        const s = output.media?.currentSession;
        const art = useMediaArt(s, ready);
        const b = output.battery;
        // power draw only while running on battery
        const w = hasBattery(b) && discharging(b) ? watts(b) : null;
        const left = hasBattery(b) && discharging(b) ? fmtLeft(battEst(b)) : null;
        const { list: timers, now: tNow } = useTimers();
        const dlOn = FEATURES.downloads && show.pillDownloads !== false && ready;
        const dlList = useFdm(dlOn);
        const dl = dlSum(dlList);
        // a download just finished / was paused / removed / failed: the pill
        // shows it with a little animation for a moment (a finished one gets
        // the bigger card instead, when the pill can show one)
        const [dlFlash, setDlFlash] = useState(null);
        useEffect(() => {
          if (!dlOn) return;
          let t;
          const off = onFdmEvent(ev => {
            if (ev.kind === 'downloading' && ev.was !== 'paused' && ev.was !== 'failed') return;
            // (after every listener has had it: the bar may have shown a card)
            queueMicrotask(() => {
              if (ev.kind === 'done' && ev.carded) return;
              clearTimeout(t);
              setDlFlash({ ...ev, key: ev.d.id + ':' + ev.kind + ':' + Date.now() });
              t = setTimeout(() => setDlFlash(null), DL_FLASH[ev.kind]?.[1] || 2000);
            });
          });
          return () => {
            off();
            clearTimeout(t);
          };
        }, [dlOn]);
        const tm = show.pillTimers !== false ? pillTimer(timers, tNow) : null;
        const { sched: pwrSched, now: pwrNow } = usePowerSched();
        const pwrLeft = pwrSched ? Math.max(0, pwrSched.at - pwrNow) : 0;
        const pwrMeta = pwrSched ? POWER_SCHED[pwrSched.action] : null;
        const normal = () => (
          <>
            {pwrMeta && pwrLeft > 0 && (
              <span className="mini-part mini-power-sched" title={pwrMeta.label + ' in ' + fmtClock(pwrLeft, true)}>
                <span className="mini-pwr-glyph">{pwrMeta.glyph}&#xFE0E;</span>
                <Roll text={fmtClock(pwrLeft, true)} />
              </span>
            )}
            {tm && (
              <span className={'mini-part mini-timer' + (tm.done ? ' done' : '') + (tm.paused ? ' paused' : '')}>
                <TimerIcon kind={tm.t.kind} className="mini-ico" />
                {tm.paused && <span className="timer-paused">‖</span>}
                <Roll text={tm.text} />
                {tm.more > 0 && <span className="timer-more">+{tm.more}</span>}
              </span>
            )}
            {dlFlash ? (
              <span
                key={dlFlash.key}
                className={'mini-part mini-dl flash dl-' + dlFlash.kind}
                title={dlFlash.d.name}
                style={{
                  '--p': dlFlash.kind === 'done' ? 1 : dlFlash.d.total ? Math.min(1, dlFlash.d.done / dlFlash.d.total) : 0,
                  '--p0': dlFlash.d.total ? Math.min(1, dlFlash.d.done / dlFlash.d.total) : 0,
                }}
              >
                <DlIcon state={dlFlash.kind} className="mini-ico" />
                <span className="dl-word">{DL_FLASH[dlFlash.kind]?.[0]}</span>
                <span className="dl-track" />
              </span>
            ) : (
              dl.going.length > 0 && (
                <span
                  className="mini-part mini-dl"
                  title={dl.going.map(d => d.name + (d.total ? ' · ' + fmtBytes(d.done) + ' of ' + fmtBytes(d.total) : '') + (d.speed ? ' · ' + fmtBytes(d.speed) + '/s' : '')).join('\n')}
                  style={dl.pct != null ? { '--p': dl.pct / 100 } : undefined}
                >
                  <DlIcon state="downloading" className="mini-ico" />
                  <Roll text={dl.pct != null ? dl.pct + '%' : fmtBytes(dl.done)} />
                  {dl.going.length > 1 && <span className="timer-more">×{dl.going.length}</span>}
                  {dl.pct != null && <span className="dl-track" />}
                </span>
              )
            )}
            {show.pillSong !== false && s?.title && (
              <span className="mini-part mini-media">
                {/* (on battery the small pill's cover holds still: it turns when the song changes and the pill grows) */}
                <Cover art={art} playing={s.isPlaying} still={onBattery} />
                <span className="mini-title">
                  <Swap value={s.title} />
                </span>
              </span>
            )}
            {show.pillBattery !== false && hasBattery(b) && (
              <span className={'mini-part' + (battLow(b) ? ' batt-low' : '')}>
                <BatteryIcon battery={b} />
                <Roll text={Math.round(b.chargePercent) + '%'} />
              </span>
            )}
            {show.pillPower !== false && w != null && (
              <span className={'mini-part mini-watts ' + wattClass(w)}>
                <Roll text={fmtWatts(w)} />
              </span>
            )}
            {show.pillTimeLeft !== false && left && (
              <span className={'mini-part mini-left' + (battLow(b) ? ' batt-low' : '')}>
                <Roll text={left} />
              </span>
            )}
            {show.pillClock !== false && (
              <span className="mini-part mini-time">
                <Roll text={time} />
                {ampm && <span className="ampm">{ampm}</span>}
              </span>
            )}
          </>
        );
        const big = st =>
          st.kind === 'opening' ? (
            <span className="mini-part big-card big-opening">
              <span className="big-icon opening-icon">
                <span className="opening-dots">
                  <i />
                  <i />
                  <i />
                </span>
              </span>
              <span className="big-text">
                <span className="big-app">Pane Killer</span>
                <span className="big-title">Opening {st.what}…</span>
                <span className="big-body">This takes a few seconds the first time</span>
              </span>
            </span>
          ) : st.kind === 'updating' ? (
            <span className="mini-part big-card big-opening big-updating">
              <span className="big-icon opening-icon">
                <span className="opening-dots">
                  <i />
                  <i />
                  <i />
                </span>
              </span>
              <span className="big-text">
                <span className="big-app">Update to {st.version}</span>
                <span className="big-title">{st.stage === 'restarting' ? 'Installing…' : 'Downloading…'}</span>
                <span className="big-body">
                  {st.stage === 'restarting' ? 'Restarts by itself in a few seconds' : st.pct > 0 ? Math.round(st.pct * 100) + '% done' : 'Starting…'}
                </span>
              </span>
            </span>
          ) : st.kind === 'dl' ? (
            <span className="mini-part big-card big-dl">
              <span className="big-icon dl-done-icon">
                <DlIcon state="done" />
              </span>
              <span className="big-text">
                <span className="big-app">Download complete</span>
                <span className="big-title">{st.d.name}</span>
                <span className="big-body">{(st.d.total ? fmtBytes(st.d.total) + ' · ' : '') + 'click to show it'}</span>
              </span>
            </span>
          ) : st.kind === 'timer' ? (
            <span className="mini-part big-card big-timer">
              <span className="big-icon timer-ring">
                <TimerIcon kind="timer" />
              </span>
              <span className="big-text">
                <span className="big-app">Time's up</span>
                <span className="big-title">{st.t.label || fmtDur(st.t.dur) + ' timer'}</span>
                <span className="big-body">{st.t.label ? fmtDur(st.t.dur) + ' · ' : ''}click to dismiss</span>
              </span>
            </span>
          ) : st.kind === 'notif' ? (
            <span className="mini-part big-card big-notif">
              <span className="big-icon">
                {st.n.icon ? <img src={st.n.icon} draggable="false" /> : <span className="big-letter">{(st.n.app || '?').slice(0, 1)}</span>}
              </span>
              <span className="big-text">
                <span className="big-app">{st.n.app || 'Notification'}</span>
                <span className="big-title">{st.n.title || st.n.body || ''}</span>
                {st.n.title && st.n.body && <span className="big-body">{st.n.body}</span>}
              </span>
              {st.n.image && <img className="big-img" src={st.n.image} draggable="false" />}
            </span>
          ) : (
            <span className="mini-part big-card big-media">
              <span className="big-cover">
                <Cover art={st.title === s?.title ? art : null} playing={s?.isPlaying} />
              </span>
              <span className="big-text">
                <span className="big-app">{st.playing ? 'Now playing' : 'Up next'}</span>
                <span className="big-title">{st.title}</span>
                {st.artist && <span className="big-body">{st.artist}</span>}
              </span>
            </span>
          );
        // The glow behind the pill, in a picture's colours: the cover while
        // a song card shows (or all the time, if set to: then it's softer
        // and still), a notification's app icon while its card shows. It
        // keeps its colours while it fades away with the card.
        const [pillGlow, setPillGlow] = useState(() => getSettings().pillGlow);
        useEffect(() => onSettings(n => setPillGlow(n.pillGlow)), []);
        const hasCover = !!(art?.cover && s?.title);
        const songCard = stage?.kind === 'media' && hasCover && stage.title === s?.title;
        const steady = !stage && pillGlow === 'always' && hasCover;
        const glowSrc = songCard || steady ? art.url : stage?.kind === 'notif' ? stage.n.icon || stage.n.image || null : null;
        const glow = useImageColors(glowSrc);
        const glowOn = !!(glowSrc && glow);
        const [ghost, setGhost] = useState(null);
        const shown = useRef({ key: 'normal', render: null });
        const key = stage ? stage.key : 'normal';
        const render = stage ? () => big(stage) : normal;
        if (shown.current.key !== key) {
          const before = shown.current;
          shown.current = { key, render };
          if (before.render) queueMicrotask(() => setGhost({ id: before.key + '>' + key, node: before.node }));
        }
        const node = render();
        shown.current.render = render;
        shown.current.node = node;
        useEffect(() => {
          if (!ghost) return;
          const t = setTimeout(() => setGhost(g => (g === ghost ? null : g)), 260);
          return () => clearTimeout(t);
        }, [ghost]);
        return (
          <div
            className={'mini' + (stage ? ' big big-' + stage.kind : '')}
            onClick={stage ? () => onStageClick?.(stage) : undefined}
            onMouseEnter={stage ? () => onStageHover?.(true) : undefined}
            onMouseLeave={() => onStageHover?.(false)}
          >
            <span
              className={'mini-glow' + (glowOn ? ' on' : '') + (steady ? ' steady' : '')}
              style={glow ? { '--g1': glow[0], '--g2': glow[1] } : undefined}
              aria-hidden="true"
            />
            {ghost && (
              <span className="mini-ghost" key={ghost.id} aria-hidden="true">
                {ghost.node}
              </span>
            )}
            <span className="mini-content" key={key}>
              {node}
            </span>
          </div>
        );
      }

      /* ───────────────────────── bar items ───────────────────────── */
      /* The power button (top left): opens the power menu. */
      const SHELL_NAME = 'Pane Killer';
      // what the settings window may ask the bar's helper to do
      const SETTINGS_HELPER_CMDS = ['adminstatus', 'adminsetup', 'winkeystatus', 'winkeysetup', 'pickfolder', 'shellquit', 'open', 'reindex', 'indexstatus', 'settingswin', 'backdrop', 'fbinfo', 'feedback', 'fbstatus', 'ytinstall', 'fbupload', 'dimmer'];
      // Pane Killer's own windows, by who's asking (see the relay below)
      const PK_WINDOWS = { settings: 'Pane Killer settings', tour: 'Pane Killer tour', feedback: 'Pane Killer feedback' };
      function PowerButton({ i, onMenu, active }) {
        return (
          <div
            className={'item logo power-btn menu-trigger ' + (active ? 'active' : '')}
            style={{ '--i': i }}
            title="Power"
            onClick={e => onMenu('sys', e.currentTarget)}
          >
            <svg className="ico power-ico" viewBox="0 0 16 16">
              <path d="M8 1.8v5.6" />
              <path d="M4.6 4.2a5.4 5.4 0 1 0 6.8 0" />
            </svg>
          </div>
        );
      }

      /* The settings button (top left, right of the power button). */
      const GEAR_PX = [
        [6, 1, 4, 2], [2, 3, 3, 2], [11, 3, 3, 2], [4, 4, 8, 1], [3, 5, 10, 1],
        [1, 6, 4, 4], [11, 6, 4, 4], [3, 10, 10, 1], [4, 11, 8, 1],
        [2, 11, 3, 2], [11, 11, 3, 2], [6, 13, 4, 2], [5, 6, 1, 4], [10, 6, 1, 4],
      ];
      function SettingsButton({ i }) {
        return (
          <div
            className="item settings-btn"
            style={{ '--i': i }}
            title="Pane Killer settings"
            onClick={() => openSettingsWindow(zebar, '', log)}
          >
            <svg className="ico gear-ico" viewBox="0 0 16 16" shapeRendering="crispEdges">
              {GEAR_PX.map(([x, y, w, h], k) => (
                <rect key={k} x={x} y={y} width={w} height={h} />
              ))}
            </svg>
          </div>
        );
      }

      /* Scheduled power action (shut down / sleep / hibernate in X time),
         stored in localStorage so every monitor's top bar sees it; only the
         main bar actually triggers it when the countdown finishes. */
      const POWER_SCHED_KEY = 'pk-power-schedule';
      const POWER_SCHED = {
        shutdown: { label: 'Shut down', verb: 'Shutting down', glyph: '⏻' },
        sleep: { label: 'Sleep', verb: 'Sleeping', glyph: '☾' },
        hibernate: { label: 'Hibernate', verb: 'Hibernating', glyph: '❄' },
      };
      const powerSchedSubs = new Set();
      function getPowerSched() {
        try {
          const v = JSON.parse(localStorage.getItem(POWER_SCHED_KEY) || 'null');
          if (!v || !POWER_SCHED[v.action] || !Number.isFinite(v.at)) return null;
          return v;
        } catch {
          return null;
        }
      }
      function setPowerSched(next) {
        try {
          if (next) localStorage.setItem(POWER_SCHED_KEY, JSON.stringify(next));
          else localStorage.removeItem(POWER_SCHED_KEY);
        } catch {}
        powerSchedSubs.forEach(fn => {
          try {
            fn(next);
          } catch {}
        });
        try {
          channel?.postMessage({ type: 'pk-power-sched' });
        } catch {}
      }
      function usePowerSched() {
        const [sched, setSched] = useState(getPowerSched);
        const [now, setNow] = useState(Date.now);
        useEffect(() => {
          const sync = () => {
            setSched(getPowerSched());
            setNow(Date.now());
          };
          powerSchedSubs.add(sync);
          const onStore = e => (e.key === POWER_SCHED_KEY || e.key === null) && sync();
          const onMsg = e => e.data?.type === 'pk-power-sched' && sync();
          window.addEventListener('storage', onStore);
          channel?.addEventListener('message', onMsg);
          return () => {
            powerSchedSubs.delete(sync);
            window.removeEventListener('storage', onStore);
            channel?.removeEventListener('message', onMsg);
          };
        }, []);
        useEffect(() => {
          if (!sched) return;
          const iv = setInterval(() => setNow(Date.now()), 1000);
          return () => clearInterval(iv);
        }, [!!sched]);
        return { sched, now };
      }

      function PowerScheduleView({ ready, sched, now, onBack }) {
        const [action, setAction] = useState(() => sched?.action || 'shutdown');
        const [hours, setHours] = useState('0');
        const [mins, setMins] = useState('30');
        const [armed, setArmed] = useState(false);
        const armTimer = useRef(null);
        useEffect(() => () => clearTimeout(armTimer.current), []);
        const h = Math.max(0, Math.min(24, parseInt(hours, 10) || 0));
        const m = Math.max(0, Math.min(59, parseInt(mins, 10) || 0));
        const totalMs = (h * 60 + m) * 60000;
        const meta = POWER_SCHED[action];
        const left = sched ? Math.max(0, sched.at - now) : 0;
        const activeMeta = sched ? POWER_SCHED[sched.action] : null;
        const presets = [
          { label: '15m', h: 0, m: 15 },
          { label: '30m', h: 0, m: 30 },
          { label: '1h', h: 1, m: 0 },
          { label: '2h', h: 2, m: 0 },
          { label: '3h', h: 3, m: 0 },
        ];
        const disarm = () => {
          clearTimeout(armTimer.current);
          setArmed(false);
        };
        const pickPreset = p => {
          setHours(String(p.h));
          setMins(String(p.m));
          disarm();
        };
        const submit = () => {
          if (!ready || totalMs <= 0) return;
          if (!armed) {
            setArmed(true);
            clearTimeout(armTimer.current);
            armTimer.current = setTimeout(() => setArmed(false), 4000);
            return;
          }
          disarm();
          setPowerSched({ action, at: Date.now() + totalMs, dur: totalMs });
          log('scheduled ' + action + ' in ' + fmtDur(totalMs));
        };
        const targetClock = at => {
          const { time, ampm } = formatTime(new Date(at));
          return time + (ampm ? ' ' + ampm : '');
        };
        return (
          <div className="sched-view">
            <div className="sched-head">
              <button className="sched-back" onClick={onBack}>
                ‹ Power
              </button>
              <span className="menu-label">Schedule</span>
            </div>
            {activeMeta && left > 0 && (
              <div className="sched-active">
                <div className="sched-active-info">
                  <span className="sched-active-title">
                    <span className="sys-glyph">{activeMeta.glyph}&#xFE0E;</span> {activeMeta.label} in{' '}
                    <strong>{fmtClock(left, true)}</strong>
                  </span>
                  <span className="sched-active-sub">at {targetClock(sched.at)}</span>
                </div>
                <button
                  className="mini-btn"
                  onClick={() => {
                    setPowerSched(null);
                    log('scheduled power cancelled');
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
            <div className="sched-actions">
              {Object.entries(POWER_SCHED).map(([k, info]) => (
                <button
                  key={k}
                  className={'sched-act' + (action === k ? ' on' : '')}
                  onClick={() => {
                    setAction(k);
                    disarm();
                  }}
                >
                  <span className="sys-glyph">{info.glyph}&#xFE0E;</span>
                  <span>{info.label}</span>
                </button>
              ))}
            </div>
            <div className="sched-presets">
              {presets.map(p => (
                <button
                  key={p.label}
                  className={'sched-preset' + (h === p.h && m === p.m ? ' on' : '')}
                  onClick={() => pickPreset(p)}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="sched-custom">
              <label className="sched-field">
                <input
                  type="number"
                  min={0}
                  max={24}
                  value={hours}
                  onChange={e => {
                    setHours(e.target.value.replace(/[^\d]/g, '').slice(0, 2));
                    disarm();
                  }}
                  onKeyDown={e => e.key === 'Enter' && submit()}
                />
                <span>h</span>
              </label>
              <label className="sched-field">
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={mins}
                  onChange={e => {
                    setMins(e.target.value.replace(/[^\d]/g, '').slice(0, 2));
                    disarm();
                  }}
                  onKeyDown={e => e.key === 'Enter' && submit()}
                />
                <span>m</span>
              </label>
              <span className="sched-at">{totalMs > 0 ? 'at ' + targetClock(Date.now() + totalMs) : 'Pick a time'}</span>
            </div>
            <button
              className={'menu-row clickable sched-go' + (armed ? ' armed' : '')}
              disabled={!ready || totalMs <= 0}
              onClick={submit}
            >
              <span className="sys-glyph">{meta.glyph}&#xFE0E;</span>
              <span className="net-name">
                {armed ? 'Click again to confirm' : totalMs > 0 ? meta.label + ' in ' + fmtDur(totalMs) : 'Set a time'}
              </span>
            </button>
          </div>
        );
      }

      function SysMenu({ ready, close }) {
        const [view, setView] = useState('main');
        const [armed, setArmed] = useState(null);
        const [doing, setDoing] = useState(null);
        const timer = useRef(null);
        const { sched, now } = usePowerSched();
        const schedLeft = sched ? Math.max(0, sched.at - now) : 0;
        const schedMeta = sched && schedLeft > 0 ? POWER_SCHED[sched.action] : null;
        useEffect(() => () => clearTimeout(timer.current), []);
        if (view === 'schedule') {
          return <PowerScheduleView ready={ready} sched={sched} now={now} onBack={() => setView('main')} />;
        }
        const rows = [
          { id: 'shutdown', label: 'Shut down', glyph: '⏻', ask: 'Click again to shut down' },
          { id: 'restart', label: 'Restart', glyph: '↻', ask: 'Click again to restart' },
          { id: 'sleep', label: 'Sleep', glyph: '☾', ask: 'Click again to sleep' },
          { id: 'hibernate', label: 'Hibernate', glyph: '❄', ask: 'Click again to hibernate' },
          {
            id: 'schedule',
            label: schedMeta ? schedMeta.label + ' in ' + fmtClock(schedLeft, true) : 'Schedule power…',
            glyph: schedMeta ? schedMeta.glyph : '⏱',
            sub: true,
            active: !!schedMeta,
          },
          { sep: true },
          // (no asking twice: a click anywhere brings the screen back)
          { id: 'blackout', label: 'Blackout', glyph: '■', now: true },
          { id: 'blackout-awake', label: 'Blackout and stay awake', glyph: '■', now: true },
          { sep: true },
          { id: 'shell-restart', label: 'Restart ' + SHELL_NAME, glyph: '⟳', ask: 'Click again to restart ' + SHELL_NAME },
          { id: 'shell-quit', label: 'Quit ' + SHELL_NAME, glyph: '✕', ask: 'Click again to quit' },
        ];
        const run = async r => {
          if (doing) return;
          if (r.sub) {
            clearTimeout(timer.current);
            setArmed(null);
            setView('schedule');
            return;
          }
          if (r.now) {
            close();
            // let the menu fold away first so the blackout fades in cleanly
            setTimeout(() => helper('blackout', { awake: r.id === 'blackout-awake' }).catch(() => {}), 220);
            return;
          }
          if (armed !== r.id) {
            setArmed(r.id);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setArmed(null), 3500);
            return;
          }
          clearTimeout(timer.current);
          setArmed(null);
          setDoing(r.id);
          if (r.id === 'shell-restart' || r.id === 'shell-quit') {
            await helper('shellquit', { restart: r.id === 'shell-restart' }).catch(() => setDoing(null));
            return; // Zebar is about to close
          }
          close();
          // sleep/hibernate: let the menu fold away first
          setTimeout(() => helper('power', { action: r.id }).catch(() => {}), r.id === 'sleep' || r.id === 'hibernate' ? 350 : 0);
        };
        return (
          <>
            <div className="menu-label">Power</div>
            {rows.map((r, n) =>
              r.sep ? (
                <div key={'sep' + n} className="menu-sep" />
              ) : (
                <button
                  key={r.id}
                  className={
                    'menu-row clickable sys-row' +
                    (armed === r.id ? ' armed' : '') +
                    (r.active ? ' sched-on' : '') +
                    (r.id.startsWith('shell') ? ' shell' : '')
                  }
                  style={{ '--n': n }}
                  disabled={!ready || (!!doing && doing !== r.id)}
                  onClick={() => run(r)}
                >
                  <span className="sys-glyph">{r.glyph}&#xFE0E;</span>
                  <span className="net-name">{doing === r.id ? (r.id === 'shell-quit' ? 'Quitting…' : r.id === 'shell-restart' ? 'Restarting…' : r.label) : armed === r.id ? r.ask : r.label}</span>
                  {r.sub && <span className="sys-chev">›</span>}
                  {doing === r.id && <Dots />}
                </button>
              ),
            )}
            <div className="menu-sep" />
            <MenuLink uri="ms-settings:" onDone={close}>
              Windows settings
            </MenuLink>
          </>
        );
      }

      function AppName({ name, i, onMenu, active }) {
        return (
          <div
            className={'item app-name menu-trigger ' + (active ? 'active' : '')}
            style={{ '--i': i }}
            onContextMenu={e => {
              e.preventDefault();
              onMenu('app', e.currentTarget);
            }}
          >
            <Swap value={name} />
          </div>
        );
      }

      function Media({ media, ready }) {
        const s = media?.currentSession;
        const art = useMediaArt(s, ready);
        const boxRef = useRef(null);
        const textRef = useRef(null);
        const [scroll, setScroll] = useState(0);
        const label = s ? [s.title, s.artist].filter(Boolean).join(' — ') : '';

        useLayoutEffect(() => {
          const box = boxRef.current;
          const txt = textRef.current;
          if (!box || !txt) return;
          const check = () => {
            const over = txt.scrollWidth - box.clientWidth;
            setScroll(over > 4 ? over : 0);
          };
          check();
          const ro = new ResizeObserver(check);
          ro.observe(box);
          return () => ro.disconnect();
        }, [label]);

        if (!s || !label) return null;

        // Act on press, not click: a click only fires if press and release
        // land on the same element, which tiny buttons can easily miss.
        const press = fn => ({
          onPointerDown: e => {
            if (e.button !== 0) return;
            e.stopPropagation();
            const el = e.currentTarget;
            el.classList.remove('pop');
            void el.offsetWidth;
            el.classList.add('pop');
            fn();
          },
          onClick: e => e.stopPropagation(),
        });

        return (
          <div
            className="item media"
            title="Open the app that's playing"
            {...press(() => {
              if (helperPort) helper('focusapp', { id: s.sessionId }).catch(() => {});
            })}
          >
            <Cover art={art} playing={s.isPlaying} />
            <span className="marquee" ref={boxRef}>
              <span
                key={label}
                ref={textRef}
                className={'marquee-text ' + (scroll ? 'scrolling' : '')}
                style={{ '--dist': `-${scroll}px`, '--dur': `${4 + scroll / 25}s` }}
              >
                {label}
              </span>
            </span>
            <span className="reveal media-ctrls">
              <button {...press(() => media.previous())}>
                <svg className="ico mini-ico" viewBox="0 0 16 16"><path className="fill" d="M3 3h2v10H3zM14 3v10L6 8z" /></svg>
              </button>
              <button {...press(() => media.togglePlayPause())}>
                <svg className="ico mini-ico" viewBox="0 0 16 16">
                  {s.isPlaying
                    ? <path className="fill" d="M4 3h3v10H4zM9 3h3v10H9z" />
                    : <path className="fill" d="M4 2.5v11L13 8z" />}
                </svg>
              </button>
              <button {...press(() => media.next())}>
                <svg className="ico mini-ico" viewBox="0 0 16 16"><path className="fill" d="M11 3h2v10h-2zM2 3v10l8-5z" /></svg>
              </button>
            </span>
          </div>
        );
      }

      /* Where a tray icon goes in a saved list: its own key, or else (an app
         that numbers its icons differently this time) the first saved one
         from the same program. -1 = not in the list. */
      function trayRank(list, key) {
        const at = list.indexOf(key);
        if (at >= 0) return at;
        const exe = key.split(':')[0];
        return exe ? list.findIndex(k => k.split(':')[0] === exe) : -1;
      }

      /* Dragging a tray icon: along the tray to reorder, past the arrow to
         pin it (pinned ones stay out when the tray is folded away), back
         again to unpin. The icons, the arrow and the pinned icons are one
         row while dragging: the others slide out of the way, and where the
         arrow ends up says which side each icon is on. */
      function startTrayDrag(e, { tray, el, onDrop }) {
        if (e.button !== 0) return;
        const open = tray.classList.contains('open');
        const row = [...tray.querySelectorAll(open ? '.tray-icon, .chevron, .tray-pin' : '.chevron, .tray-pin')];
        const index = row.indexOf(el);
        if (index < 0) return;
        const startX = e.clientX;
        let moved = false;
        let target = index;
        // where each one sits before anything moves
        const base = row.map(it => {
          const r = it.getBoundingClientRect();
          return r.left + r.width / 2;
        });
        const grab = startX - base[index];
        const w = el.getBoundingClientRect().width;
        const move = ev => {
          const dx = ev.clientX - startX;
          if (!moved) {
            if (Math.abs(dx) < 6) return;
            moved = true;
            tray.classList.add('dragging');
            el.classList.add('drag-item');
            row.forEach(it => (it.style.transition = 'translate 220ms cubic-bezier(0.22, 1, 0.36, 1)'));
            el.style.transition = 'none';
          }
          const cur = ev.clientX - grab;
          el.style.translate = (cur - base[index]) / BZ + 'px 0';
          let t = 0;
          for (let n = 0; n < row.length; n++) if (n !== index && base[n] < cur) t++;
          target = t;
          row.forEach((it, n) => {
            if (n === index) return;
            let shift = 0;
            if (index < target && n > index && n <= target) shift = -w;
            if (index > target && n >= target && n < index) shift = w;
            it.style.translate = shift / BZ + 'px 0';
          });
          // past the arrow or not: it says so
          const chev = row.findIndex(it => it.classList.contains('chevron'));
          const order = moveItem(row, index, target);
          tray.classList.toggle('pin-side', order.indexOf(el) > order.indexOf(row[chev]));
        };
        let ended = false;
        const up = () => {
          if (ended) return;
          ended = true;
          window.removeEventListener('pointermove', guard);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          window.removeEventListener('blur', up);
          if (!moved) return;
          markDragged();
          row.forEach(it => {
            it.style.transition = 'none';
            it.style.translate = '';
          });
          el.classList.remove('drag-item');
          tray.classList.remove('dragging', 'pin-side');
          requestAnimationFrame(() => row.forEach(it => (it.style.transition = '')));
          if (target === index) return;
          // read the new row: icons before the arrow are in the tray, after it pinned
          const order = moveItem(row, index, target);
          const chev = order.findIndex(it => it.classList.contains('chevron'));
          const keys = it => it.dataset.key;
          onDrop(
            order.slice(0, chev).map(keys),
            order.slice(chev + 1).map(keys),
          );
        };
        const guard = ev => (ev.buttons === 0 ? up() : move(ev));
        window.addEventListener('pointermove', guard);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
        window.addEventListener('blur', up);
      }

      function Tray({ systray, i, ready }) {
        // open or folded away, as you last left it
        const [open, setOpenState] = useState(() => store.get('trayOpen', true) !== false);
        const setOpen = f =>
          setOpenState(o => {
            const n = typeof f === 'function' ? f(o) : f;
            store.set('trayOpen', n);
            return n;
          });
        // your order for the tray, and the pinned ones (in their order)
        const [order, setOrder] = useState(() => store.get('trayOrder', []));
        const [pinned, setPinned] = useState(() => store.get('trayPinned', []));
        const [owners, setOwners] = useState({}); // window handle -> exe name (Zebar's tray only)
        const trayRef = useRef(null);
        const icons = systray?.icons ?? [];
        const ids = icons.map(ic => ic.id).join(',');

        // Zebar's own tray (the fallback) has no lasting key: icons named
        // "window:number" get a new window number every start, so those are
        // keyed by their app's exe name instead.
        useEffect(() => {
          if (!ready) return;
          const need = icons
            .filter(ic => !ic.key && ic.id.includes(':'))
            .map(ic => ic.id.split(':')[0])
            .filter(h => !(h in owners));
          if (!need.length) return;
          helper('trayowners', { handles: need })
            .then(m => m && !m.error && setOwners(o => ({ ...o, ...m })))
            .catch(() => {});
        }, [ids, ready]);

        const keyOf = ic => {
          if (ic.key) return ic.key;
          if (!ic.id.includes(':')) return ic.id.toLowerCase();
          const [h, uid] = ic.id.split(':');
          return owners[h] ? owners[h] + ':' + uid : null; // (not known yet)
        };
        // until every icon's key is known, keep them out of the way of the
        // saved order (so nothing jumps around, or gets saved wrongly)
        const allKnown = icons.every(ic => keyOf(ic));
        const withKeys = icons.map((ic, n) => ({ ic, n, k: keyOf(ic) || 'pending:' + ic.id }));
        const isPinned = x => allKnown && trayRank(pinned, x.k) >= 0;
        const byList = list => (a, b) => {
          const ia = trayRank(list, a.k);
          const ib = trayRank(list, b.k);
          if (ia < 0 && ib < 0) return a.n - b.n;
          if (ia < 0) return 1;
          if (ib < 0) return -1;
          return ia - ib || a.n - b.n;
        };
        const inTray = withKeys.filter(x => !isPinned(x)).sort(byList(order));
        const atPin = withKeys.filter(isPinned).sort(byList(pinned));

        if (!icons.length) return null;
        const drop = (trayKeys, pinKeys) => {
          if (!allKnown) return;
          // keep what's saved for apps that aren't running now
          const here = new Set([...trayKeys, ...pinKeys]);
          const nextOrder = [...trayKeys, ...order.filter(k => !here.has(k) && trayRank(trayKeys, k) < 0 && trayRank(pinKeys, k) < 0)];
          const nextPinned = [...pinKeys, ...pinned.filter(k => !here.has(k) && trayRank(pinKeys, k) < 0 && trayRank(trayKeys, k) < 0)];
          setOrder(nextOrder);
          setPinned(nextPinned);
          store.set('trayOrder', nextOrder);
          store.set('trayPinned', nextPinned);
        };
        const iconEl = ({ ic, k }, n, cls) => (
          <div
            key={ic.id}
            data-key={k}
            className={cls}
            style={{ '--n': n }}
            title={ic.tooltip}
            onPointerDown={e => startTrayDrag(e, { tray: trayRef.current, el: e.currentTarget, onDrop: drop })}
            onClick={() => clickAllowed() && quiet(systray.onLeftClick(ic.id))}
            onContextMenu={e => {
              e.preventDefault();
              quiet(systray.onRightClick(ic.id));
            }}
            onMouseEnter={() => quiet(systray.onHoverEnter(ic.id))}
            onMouseLeave={() => quiet(systray.onHoverLeave(ic.id))}
          >
            <img src={ic.iconUrl} draggable="false" />
          </div>
        );
        return (
          <div ref={trayRef} className={'tray ' + (open ? 'open' : '')} style={{ '--i': i }}>
            <div className="tray-icons">{inTray.map((x, n) => iconEl(x, n, 'tray-icon'))}</div>
            <div
              className="item chevron"
              title={open ? 'Fold the tray away (drag an icon past this arrow to keep it out)' : 'Show the tray'}
              onClick={() => clickAllowed() && setOpen(o => !o)}
            >
              <span>‹</span>
            </div>
            {atPin.length > 0 && <div className="tray-pinned">{atPin.map((x, n) => iconEl(x, n, 'tray-icon tray-pin'))}</div>}
          </div>
        );
      }

      /* Meter: the bar swaps for the number in place on hover, so nothing
         around it moves. */
      function Meter({ label, value, i }) {
        if (value == null) return null;
        const v = Math.round(value);
        return (
          <div className={'item meter ' + (v >= 85 ? 'hot' : '')} style={{ '--i': i }}>
            <span className="tag">{label}</span>
            <span className="slot">
              <span className="meter-track">
                <span className="meter-fill" style={{ width: v + '%' }} />
              </span>
              <span className="slot-alt">
                <Roll text={v + '%'} />
              </span>
            </span>
          </div>
        );
      }

      /* Sends values one at a time: while one is in flight only the newest
         value waits, so fast drags never pile up and freeze. */
      function useSender(fn) {
        const fnRef = useRef(fn);
        fnRef.current = fn;
        const st = useRef({ inflight: false, pending: null });
        return useCallback(v => {
          const s = st.current;
          s.pending = v;
          const flush = () => {
            if (s.inflight || s.pending == null) return;
            const val = s.pending;
            s.pending = null;
            s.inflight = true;
            Promise.resolve()
              .then(() => fnRef.current(val))
              .catch(() => {})
              .finally(() => {
                s.inflight = false;
                flush();
              });
          };
          flush();
        }, []);
      }

      /* Bluetooth rune. */
      const BtIcon = ({ state, connected }) => (
        <svg className={'ico bt-ico ' + (state === 'off' ? 'is-off' : '')} viewBox="0 0 16 16">
          <path d="M4.5 5l7 6-3.5 3V2l3.5 3-7 6" className="wave on" />
          <circle cx="13.5" cy="3" r="1.6" className={'bt-dot ' + (connected ? 'on' : '')} />
        </svg>
      );

      function Network({ network, status, i, onMenu, active }) {
        const type = network?.defaultInterface?.type;
        const off = status?.wifi === 'off';
        const offline = !network?.defaultInterface;
        return (
          <div
            className={'item net menu-trigger ' + (offline || off ? 'offline ' : '') + (active ? 'active' : '')}
            style={{ '--i': i }}
            onClick={e => onMenu('wifi', e.currentTarget)}
          >
            {type === 'ethernet' ? (
              <EthernetIcon />
            ) : (
              <WifiIcon strength={off ? 0 : network?.defaultGateway?.signalStrength} />
            )}
          </div>
        );
      }

      function Bluetooth({ status, i, onMenu, active }) {
        if (status && status.bt === 'none') return null;
        return (
          <div
            className={'item bt menu-trigger ' + (active ? 'active' : '')}
            style={{ '--i': i }}
            onClick={e => onMenu('bt', e.currentTarget)}
          >
            <BtIcon state={status?.bt} connected={status?.btConnected > 0} />
          </div>
        );
      }

      /* Volume: press on it and drag left/right to change the number; a
         click without dragging opens the mixer. Scrolling works too. */
      function Volume({ audio, i, onMenu, active }) {
        const dev = audio?.defaultPlaybackDevice;
        const [local, setLocal] = useState(null);
        const [dir, setDir] = useState('up');
        const [drag, setDrag] = useState(false);
        const st = useRef(null);
        const holdTimer = useRef(null);
        const send = useSender(v => audio?.setVolume(v));
        useEffect(() => () => clearTimeout(holdTimer.current), []);
        if (!dev) return null;

        const vol = local ?? Math.round(dev.volume);
        // Keep showing our own value until Windows catches up, so the
        // number never jumps back.
        const release = () => {
          clearTimeout(holdTimer.current);
          holdTimer.current = setTimeout(() => setLocal(null), 900);
        };
        const setV = (v, from) => {
          v = clamp(Math.round(v));
          if (v === from) return;
          setDir(v > from ? 'up' : 'down');
          setLocal(v);
          send(v);
        };

        return (
          <div
            className={
              'item vol menu-trigger ' +
              (dev.isMuted ? 'muted ' : '') +
              (drag ? 'dragging ' : '') +
              (active ? 'active' : '')
            }
            style={{ '--i': i, '--level': vol / 100 }}
            onPointerDown={e => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              clearTimeout(holdTimer.current);
              st.current = { x: e.clientX, start: vol, moved: false, el: e.currentTarget };
            }}
            onPointerMove={e => {
              const s = st.current;
              if (!s) return;
              const dx = e.clientX - s.x;
              if (!s.moved && Math.abs(dx) < 3) return;
              if (!s.moved) {
                s.moved = true;
                setDrag(true);
              }
              // 2px of mouse travel = 1%
              setV(s.start + dx / 2, local ?? vol);
            }}
            onPointerUp={() => {
              const s = st.current;
              st.current = null;
              if (!s) return;
              if (s.moved) {
                setDrag(false);
                release();
              } else onMenu('audio', s.el);
            }}
            onLostPointerCapture={() => {
              if (st.current?.moved) {
                setDrag(false);
                release();
              }
              st.current = null;
            }}
            onWheel={e => {
              setV(vol + (e.deltaY < 0 ? SETTINGS.volumeStep : -SETTINGS.volumeStep), vol);
              release();
            }}
          >
            <SpeakerIcon volume={vol} muted={dev.isMuted} />
            <span className="vol-gauge">
              <span className="vol-gauge-fill" />
            </span>
            <span className="vol-num">
              <Roll text={String(vol)} dir={dir} />
            </span>
          </div>
        );
      }

      /* Screen brightness: drag sideways or scroll like the volume; click
         for the blackout menu. Hidden when the screen can't be dimmed. */
      const brightSend = v => helperPort && helper('setbrightness', { level: v });
      function Brightness({ level, i, onMenu, active }) {
        const [local, setLocal] = useState(null);
        const [dir, setDir] = useState('up');
        const [drag, setDrag] = useState(false);
        const st = useRef(null);
        const holdTimer = useRef(null);
        const send = useSender(brightSend);
        useEffect(() => () => clearTimeout(holdTimer.current), []);
        if (level == null || level < 0) return null;

        const val = local ?? Math.round(level);
        const release = () => {
          clearTimeout(holdTimer.current);
          holdTimer.current = setTimeout(() => setLocal(null), 1200);
        };
        const setV = (v, from) => {
          v = clamp(Math.round(v));
          if (v === from) return;
          setDir(v > from ? 'up' : 'down');
          setLocal(v);
          send(v);
        };

        return (
          <div
            className={'item vol bright menu-trigger ' + (drag ? 'dragging ' : '') + (active ? 'active' : '')}
            title="Brightness: drag or scroll · click for Blackout"
            style={{ '--i': i, '--level': val / 100 }}
            onPointerDown={e => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              clearTimeout(holdTimer.current);
              st.current = { x: e.clientX, start: val, moved: false, el: e.currentTarget };
            }}
            onPointerMove={e => {
              const s = st.current;
              if (!s) return;
              const dx = e.clientX - s.x;
              if (!s.moved && Math.abs(dx) < 3) return;
              if (!s.moved) {
                s.moved = true;
                setDrag(true);
              }
              // 2px of mouse travel = 1%
              setV(s.start + dx / 2, local ?? val);
            }}
            onPointerUp={() => {
              const s = st.current;
              st.current = null;
              if (!s) return;
              if (s.moved) {
                setDrag(false);
                release();
              } else onMenu('bright', s.el);
            }}
            onLostPointerCapture={() => {
              if (st.current?.moved) {
                setDrag(false);
                release();
              }
              st.current = null;
            }}
            onWheel={e => {
              setV(val + (e.deltaY < 0 ? SETTINGS.brightnessStep : -SETTINGS.brightnessStep), val);
              release();
            }}
          >
            <SunIcon level={val} />
            <span className="vol-gauge">
              <span className="vol-gauge-fill" />
            </span>
            <span className="vol-num">
              <Roll text={String(val)} dir={dir} />
            </span>
          </div>
        );
      }

      function BrightMenu({ level, ready, close }) {
        const send = useSender(brightSend);
        const go = awake => {
          close();
          // let the menu fold away first so the blackout fades in cleanly
          setTimeout(() => helper('blackout', { awake }).catch(() => {}), 220);
        };
        return (
          <>
            <div className="menu-label">Display</div>
            {level != null && level >= 0 && (
              <div className="menu-row master" style={{ '--n': 0 }}>
                <span className="app-icon speaker">
                  <SunIcon level={level} />
                </span>
                <div className="row-main">
                  <div className="row-title">Brightness</div>
                  <Slider value={level} onChange={send} />
                </div>
              </div>
            )}
            <div className="menu-list">
              <button className="menu-row clickable blackout-row" style={{ '--n': 1 }} disabled={!ready} onClick={() => go(false)}>
                <span className="blackout-swatch" />
                <span className="row-main">
                  <span className="row-title">Blackout</span>
                  <span className="row-sub">Black screen until you click</span>
                </span>
              </button>
              <button className="menu-row clickable blackout-row" style={{ '--n': 2 }} disabled={!ready} onClick={() => go(true)}>
                <span className="blackout-swatch awake">
                  <i />
                </span>
                <span className="row-main">
                  <span className="row-title">Blackout and Stay Awake</span>
                  <span className="row-sub">Also keeps the PC from sleeping</span>
                </span>
              </button>
            </div>
            <div className="menu-sep" />
            <MenuLink uri="ms-settings:display" onDone={close}>
              Display settings
            </MenuLink>
          </>
        );
      }

      /* ───────────────────────── menus ───────────────────────── */
      const Toggle = ({ on, onChange, disabled }) => (
        <button
          className={'toggle ' + (on ? 'on ' : '') + (disabled ? 'disabled' : '')}
          onClick={() => !disabled && onChange(!on)}
        >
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

      function MenuLink({ uri, children, onDone }) {
        return (
          <button
            className="menu-link"
            onClick={() => {
              openUri(uri);
              onDone?.();
            }}
          >
            {children}
            <span className="menu-link-arrow">↗&#xFE0E;</span>
          </button>
        );
      }

      /* Horizontal slider used inside menus. */
      function Slider({ value, onChange, muted }) {
        const [local, setLocal] = useState(null);
        const [drag, setDrag] = useState(false);
        const [dir, setDir] = useState('up');
        const ref = useRef(null);
        const hold = useRef(null);
        useEffect(() => () => clearTimeout(hold.current), []);
        const v = Math.round(local ?? value ?? 0);
        const at = e => {
          const r = ref.current.getBoundingClientRect();
          return clamp(Math.round(((e.clientX - r.left) / r.width) * 100));
        };
        const set = x => {
          if (x === v) return;
          setDir(x > v ? 'up' : 'down');
          setLocal(x);
          onChange(x);
        };
        const end = () => {
          if (!drag) return;
          setDrag(false);
          clearTimeout(hold.current);
          hold.current = setTimeout(() => setLocal(null), 1500);
        };
        return (
          <div className={'mslider ' + (muted ? 'muted ' : '') + (drag ? 'dragging' : '')}>
            <span
              className="mslider-track"
              ref={ref}
              onPointerDown={e => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                clearTimeout(hold.current);
                setDrag(true);
                set(at(e));
              }}
              onPointerMove={e => drag && (e.buttons === 0 ? end() : set(at(e)))}
              onPointerUp={end}
              onPointerCancel={end}
              onLostPointerCapture={end}
            >
              <span className="mslider-fill" style={{ width: v + '%' }} />
              <span className="mslider-knob" style={{ left: v + '%' }} />
            </span>
            <span className="mslider-num">
              <Roll text={String(v)} dir={dir} />
            </span>
          </div>
        );
      }

      function AppRow({ app, n }) {
        const send = useSender(v => helper('appvol', { name: app.name, v }));
        const [muted, setMuted] = useState(app.muted);
        useEffect(() => setMuted(app.muted), [app.muted]);
        return (
          <div className="menu-row app-row" style={{ '--n': n }}>
            <button
              className={'app-icon ' + (muted ? 'muted' : '')}
              title={muted ? 'Unmute' : 'Mute'}
              onClick={() => {
                setMuted(!muted);
                helper('appmute', { name: app.name, m: !muted }).catch(() => {});
              }}
            >
              {app.icon ? (
                <img src={app.icon} draggable="false" />
              ) : (
                <span className="app-fallback">{app.name.slice(0, 1)}</span>
              )}
            </button>
            <div className="row-main">
              <div className="row-title">
                {app.name}
                {app.active && <Eq playing />}
              </div>
              <Slider value={app.volume} onChange={send} muted={muted} />
            </div>
          </div>
        );
      }

      function AudioMenu({ audio, ready, close }) {
        const dev = audio?.defaultPlaybackDevice;
        const [apps, setApps] = useState(null);
        const [err, setErr] = useState(null);
        const [pick, setPick] = useState(false); // device list open
        const [switching, setSwitching] = useState(null);
        const sendMaster = useSender(v => audio?.setVolume(v));
        const outputs = [].concat(audio?.playbackDevices || []);
        const pickOutput = async d => {
          if (d.deviceId === dev?.deviceId) return setPick(false);
          setSwitching(d.deviceId);
          await helper('setoutput', { id: d.deviceId }).catch(() => {});
          // Zebar notices the new default by itself; give it a moment
          setTimeout(() => {
            setSwitching(null);
            setPick(false);
          }, 450);
        };
        useEffect(() => {
          if (!ready) return;
          let alive = true;
          const refresh = () =>
            helper('apps')
              .then(a => {
                if (!alive) return;
                if (Array.isArray(a)) {
                  setApps(a);
                  setErr(null);
                } else setErr(a?.error || 'unavailable');
              })
              .catch(e => alive && setErr(e.message));
          refresh();
          const t = setInterval(refresh, 2500);
          return () => {
            alive = false;
            clearInterval(t);
          };
        }, [ready]);

        return (
          <>
            <div className="menu-label">Output</div>
            {dev && (
              <div className="menu-row master" style={{ '--n': 0 }}>
                <button
                  className={'app-icon speaker ' + (dev.isMuted ? 'muted' : '')}
                  title={dev.isMuted ? 'Unmute' : 'Mute'}
                  onClick={() => audio.setMute(!dev.isMuted)}
                >
                  <SpeakerIcon volume={dev.volume} muted={dev.isMuted} />
                </button>
                <div className="row-main">
                  <button
                    className={'row-title out-pick ' + (pick ? 'open' : '')}
                    title="Choose output"
                    disabled={!ready || outputs.length < 2}
                    onClick={() => setPick(p => !p)}
                  >
                    <span className="out-name">{dev.name}</span>
                    {outputs.length > 1 && <span className="out-caret">▾&#xFE0E;</span>}
                  </button>
                  <Slider value={dev.volume} onChange={sendMaster} muted={dev.isMuted} />
                </div>
              </div>
            )}
            {pick && (
              <div className="menu-list out-list">
                {outputs.map((d, k) => {
                  const cur = d.deviceId === dev?.deviceId;
                  return (
                    <button
                      key={d.deviceId}
                      className={'menu-row clickable out-row ' + (cur ? 'current' : '')}
                      style={{ '--n': k }}
                      onClick={() => pickOutput(d)}
                    >
                      <span className="check">{cur ? '✓\uFE0E' : ''}</span>
                      <span className="net-name">{d.name}</span>
                      {switching === d.deviceId && <Dots />}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="menu-label">Apps</div>
            {!ready ? (
              <div className="menu-note">
                Starting helper <Dots />
              </div>
            ) : err && !apps ? (
              <div className="menu-note">App volumes unavailable</div>
            ) : apps === null ? (
              <div className="menu-note">
                Loading <Dots />
              </div>
            ) : apps.length === 0 ? (
              <div className="menu-note">Nothing is playing sound</div>
            ) : (
              <div className="menu-list">
                {apps.map((a, n) => (
                  <AppRow key={a.name} app={a} n={n + 1} />
                ))}
              </div>
            )}
            <div className="menu-sep" />
            <MenuLink uri="ms-settings:apps-volume" onDone={close}>
              Volume mixer
            </MenuLink>
            <MenuLink uri="ms-settings:sound" onDone={close}>
              Sound settings
            </MenuLink>
          </>
        );
      }

      const LockIcon = () => (
        <svg className="lock" viewBox="0 0 10 12">
          <path d="M2.5 5V3.5a2.5 2.5 0 0 1 5 0V5" />
          <rect x="1" y="5" width="8" height="6.5" rx="1" />
        </svg>
      );

      const SignalBars = ({ signal }) => {
        const bars = signal == null ? 0 : signal > 75 ? 4 : signal > 50 ? 3 : signal > 25 ? 2 : 1;
        return (
          <span className="sig">
            {[1, 2, 3, 4].map(b => (
              <i key={b} className={b <= bars ? 'on' : ''} style={{ height: 2 + b * 2 }} />
            ))}
          </span>
        );
      };

      function WifiMenu({ ready, close }) {
        const [data, setData] = useState(null);
        const [busy, setBusy] = useState(null);
        const [pw, setPw] = useState({ ssid: null, value: '', bad: false });
        const [msg, setMsg] = useState(null);
        const [forget, setForget] = useState(null); // ssid asking "forget?"
        const alive = useRef(true);
        const busyRef = useRef(null);
        busyRef.current = busy;
        const refresh = useCallback(
          () =>
            helper('wifi')
              .then(d => {
                if (alive.current && d && !d.error) setData(d);
                return d;
              })
              .catch(() => null),
          [],
        );
        useEffect(() => {
          alive.current = true;
          if (!ready) return;
          refresh();
          const t = setInterval(() => !busyRef.current && refresh(), 5000);
          return () => {
            alive.current = false;
            clearInterval(t);
          };
        }, [ready]);

        const toggle = async on => {
          setData(d => d && { ...d, radio: on ? 'on' : 'off' });
          await helper('wifiradio', { on }).catch(() => {});
          setTimeout(refresh, 1500);
        };

        // Joins, then watches until Windows is really on the network.
        const connect = async (net, password) => {
          setBusy(net.ssid);
          setMsg(null);
          setForget(null);
          const r = await helper('wificonnect', {
            ssid: net.ssid,
            auth: net.auth,
            password: password || '',
          }).catch(e => ({ ok: false, error: e.message }));
          if (r.error === 'password') {
            setPw({ ssid: net.ssid, value: '', bad: false });
            setBusy(null);
            return;
          }
          if (r.error === 'unsupported') {
            setMsg('Work/school networks need a sign-in Windows has to handle');
            setBusy(null);
            return;
          }
          if (!r.ok) {
            setBusy(null);
            if (r.created) setPw({ ssid: net.ssid, value: '', bad: true });
            else setMsg("Couldn't connect to " + net.ssid);
            return;
          }
          const start = Date.now();
          let tried = false;
          while (alive.current) {
            await wait(800);
            const d = await refresh();
            const st = String(d?.state || '').toLowerCase();
            if (d?.current === net.ssid && st === 'connected') {
              setPw({ ssid: null, value: '', bad: false });
              setBusy(null);
              return;
            }
            if (/associat|authenticat|connecting|discover/.test(st)) tried = true;
            const gaveUp =
              Date.now() - start > 16000 ||
              (st === 'disconnected' && (tried || Date.now() - start > 4000));
            if (gaveUp) break;
          }
          if (!alive.current) return;
          setBusy(null);
          if (r.created) {
            // a new network that didn't take: almost always the password
            await helper('wififorget', { ssid: net.ssid }).catch(() => {});
            setPw({ ssid: net.ssid, value: '', bad: true });
          } else setMsg("Couldn't connect to " + net.ssid);
          refresh();
        };
        const disconnect = async () => {
          setBusy('__disconnect');
          await helper('wifidisconnect').catch(() => {});
          setTimeout(() => {
            refresh();
            setBusy(null);
          }, 1500);
        };
        const doForget = async ssid => {
          setForget(null);
          setBusy(ssid);
          await helper('wififorget', { ssid }).catch(() => {});
          await refresh();
          setBusy(null);
        };

        const on = data ? data.radio !== 'off' : true;
        const others = (data?.networks || []).filter(n => n.ssid !== data?.current);
        const current = data?.current
          ? (data.networks || []).find(n => n.ssid === data.current) || {
              ssid: data.current,
              signal: data.signal,
              known: true,
            }
          : null;
        const ForgetAsk = ({ ssid }) => (
          <div className="pw-row confirm-row">
            <span className="confirm-text">Forget this network?</span>
            <button className="mini-btn" onClick={() => doForget(ssid)}>Forget</button>
            <button className="mini-btn ghost" onClick={() => setForget(null)}>Keep</button>
          </div>
        );

        return (
          <>
            <div className="menu-head">
              <span className="menu-label inline">Wi-Fi</span>
              <Toggle on={on} onChange={toggle} disabled={!ready || data?.radio === 'none'} />
            </div>
            {!ready ? (
              <div className="menu-note">
                Starting helper <Dots />
              </div>
            ) : !data ? (
              <div className="menu-note">
                Scanning <Dots />
              </div>
            ) : !on ? (
              <div className="menu-note">Wi-Fi is off</div>
            ) : (
              <>
                {current && (
                  <div className={'net-wrap ' + (forget === current.ssid ? 'asking' : '')}>
                    <div className="menu-row net-row current" style={{ '--n': 0 }}>
                      <span className="check">✓&#xFE0E;</span>
                      <span className="net-name">{current.ssid}</span>
                      <SignalBars signal={current.signal} />
                      <button className="mini-btn" onClick={disconnect} disabled={!!busy}>
                        {busy === '__disconnect' ? <Dots /> : 'Disconnect'}
                      </button>
                      <button
                        className="row-x"
                        title="Forget network"
                        onClick={() => setForget(f => (f === current.ssid ? null : current.ssid))}
                      >
                        ×
                      </button>
                    </div>
                    {forget === current.ssid && <ForgetAsk ssid={current.ssid} />}
                  </div>
                )}
                <div className="menu-label">Networks</div>
                <div className="menu-list">
                  {others.length === 0 && <div className="menu-note">No other networks found</div>}
                  {others.map((n, k) => {
                    const secured = n.auth && n.auth !== 'Open';
                    const asking = pw.ssid === n.ssid;
                    return (
                      <div key={n.ssid} className={'net-wrap ' + (asking || forget === n.ssid ? 'asking' : '')}>
                        <div
                          role="button"
                          className="menu-row net-row clickable"
                          style={{ '--n': k + 1 }}
                          onClick={() => {
                            if (busy) return;
                            setForget(null);
                            if (n.known || !secured) connect(n);
                            else
                              setPw(p =>
                                p.ssid === n.ssid ? { ssid: null, value: '', bad: false } : { ssid: n.ssid, value: '', bad: false },
                              );
                          }}
                        >
                          <span className="net-name">{n.ssid}</span>
                          {busy === n.ssid ? (
                            <Dots />
                          ) : (
                            <>
                              {secured && <LockIcon />}
                              {n.known && <span className="tag">saved</span>}
                            </>
                          )}
                          <SignalBars signal={n.signal} />
                          {n.known && busy !== n.ssid && (
                            <button
                              className="row-x"
                              title="Forget network"
                              onClick={e => {
                                e.stopPropagation();
                                setPw({ ssid: null, value: '', bad: false });
                                setForget(f => (f === n.ssid ? null : n.ssid));
                              }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                        {forget === n.ssid && <ForgetAsk ssid={n.ssid} />}
                        {asking && (
                          <>
                            {pw.bad && <div className="pw-err">Wrong password — try again</div>}
                            <div className="pw-row">
                              <input
                                type="password"
                                placeholder="Password"
                                autoFocus
                                value={pw.value}
                                className={pw.bad ? 'bad' : ''}
                                onChange={e => setPw({ ssid: n.ssid, value: e.target.value, bad: pw.bad })}
                                onKeyDown={e => e.key === 'Enter' && pw.value.length >= 8 && !busy && connect(n, pw.value)}
                              />
                              <button
                                className="mini-btn"
                                disabled={pw.value.length < 8 || !!busy}
                                onClick={() => connect(n, pw.value)}
                              >
                                {busy === n.ssid ? <Dots /> : 'Join'}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            {msg && <div className="menu-note warn">{msg}</div>}
            <div className="menu-sep" />
            <MenuLink uri="ms-settings:network-wifi" onDone={close}>
              Wi-Fi settings
            </MenuLink>
          </>
        );
      }

      /* Little device glyphs for the Bluetooth list. */
      function DevGlyph({ d }) {
        const t = String(d.type || '').toLowerCase();
        let path;
        if (d.audio || /audio|headset|headphone|speaker/.test(t))
          path = 'M3 9V8a5 5 0 0 1 10 0v1M3 9h2.5v4H4a1 1 0 0 1-1-1zM13 9h-2.5v4H12a1 1 0 0 0 1-1z';
        else if (/mouse/.test(t)) path = 'M5 6a3 3 0 0 1 6 0v4a3 3 0 0 1-6 0zM8 3v3';
        else if (/keyboard/.test(t)) path = 'M2 5h12v7H2zM4 7h1M7 7h1M10 7h1M5 10h6';
        else if (/phone/.test(t)) path = 'M5 2h6v12H5zM7.5 12h1';
        else if (/computer/.test(t)) path = 'M3 4h10v7H3zM2 13h12';
        else if (/gamepad|gamecontrol|peripheral/.test(t)) path = 'M3 6h10l1 5-3-1H5l-3 1zM5 8h2M6 7v2M10.5 8h.1';
        else path = 'M5.5 5l5 4.5L8 11.5V3.5L10.5 5.5l-5 4.5';
        return (
          <svg className="dev-glyph" viewBox="0 0 16 16">
            <path d={path} />
          </svg>
        );
      }

      // when each paired device was last seen connected (kept between restarts)
      const btSeen = (() => {
        try {
          return JSON.parse(localStorage.getItem('pk-bt-seen')) || {};
        } catch {
          return {};
        }
      })();
      const btNoteConnected = devs => {
        let changed = false;
        const now = Date.now();
        for (const d of devs || [])
          if (d.connected) {
            btSeen[d.id] = now;
            changed = true;
          }
        if (changed)
          try {
            localStorage.setItem('pk-bt-seen', JSON.stringify(btSeen));
          } catch {}
      };
      const btLast = d => (d.connected ? Date.now() : Math.max(Number(d.last) || 0, btSeen[d.id] || 0));
      function BtMenu({ ready, close, onStatus }) {
        const [data, setData] = useState(null);
        const [view, setView] = useState('list'); // list | add
        const [busy, setBusy] = useState(null); // device id
        const [ask, setAsk] = useState(null); // device id asking "remove?"
        const [msg, setMsg] = useState(null);
        const [found, setFound] = useState(null);
        const [pairing, setPairing] = useState(null);
        const alive = useRef(true);
        const busyRef = useRef(null);
        busyRef.current = busy;
        const refresh = useCallback(
          () =>
            helper('bt')
              .then(d => {
                if (d && !d.error) btNoteConnected([].concat(d.devices || []));
                if (alive.current && d && !d.error) setData({ ...d, devices: [].concat(d.devices || []) });
                return d;
              })
              .catch(() => null),
          [],
        );
        useEffect(() => {
          alive.current = true;
          if (!ready) return;
          refresh();
          const t = setInterval(() => !busyRef.current && view === 'list' && refresh(), 6000);
          return () => {
            alive.current = false;
            clearInterval(t);
          };
        }, [ready, view]);

        // scanning for new devices while the "add" view is open
        useEffect(() => {
          if (view !== 'add' || !ready) return;
          let live = true;
          let first = true;
          const tick = () =>
            helper('btscan', { restart: first })
              .then(r => {
                first = false;
                if (live && r && !r.error) setFound([].concat(r.devices || []));
              })
              .catch(() => {});
          tick();
          const t = setInterval(tick, 1200);
          return () => {
            live = false;
            clearInterval(t);
          };
        }, [view, ready]);

        const toggle = async on => {
          setData(d => d && { ...d, state: on ? 'on' : 'off', devices: on ? d.devices : [] });
          await helper('btradio', { on }).catch(() => {});
          setTimeout(() => {
            refresh();
            onStatus?.();
          }, 1500);
        };

        const connectToggle = async d => {
          if (busy) return;
          setMsg(null);
          setAsk(null);
          const want = !d.connected;
          setBusy(d.id);
          const r = await helper('btconnect', { name: d.name, address: d.address, connect: want }).catch(() => ({ ok: false }));
          if (!r.ok) {
            setBusy(null);
            setMsg(
              d.audio
                ? 'Windows didn’t take the request for ' + d.name + ' — try again'
                : want
                  ? d.name + ' connects by itself when it’s turned on and nearby'
                  : d.name + ' can’t be disconnected from here — turn it off, or remove it',
            );
            return;
          }
          const start = Date.now();
          while (alive.current && Date.now() - start < 12000) {
            await wait(1000);
            const fresh = await refresh();
            const now = [].concat(fresh?.devices || []).find(x => x.id === d.id);
            if (now && now.connected === want) break;
          }
          if (!alive.current) return;
          const last = await refresh();
          const now = [].concat(last?.devices || []).find(x => x.id === d.id);
          if (now && now.connected !== want)
            setMsg(want ? 'Couldn’t reach ' + d.name + ' — is it on and nearby?' : 'Couldn’t disconnect ' + d.name);
          setBusy(null);
          onStatus?.();
        };

        const remove = async d => {
          setAsk(null);
          setBusy(d.id);
          const r = await helper('btremove', { id: d.id }).catch(() => ({ ok: false }));
          if (!r.ok) setMsg('Couldn’t remove ' + d.name);
          await refresh();
          setBusy(null);
          onStatus?.();
        };

        const pair = async d => {
          if (pairing) return;
          setMsg(null);
          setPairing(d.id);
          const r = await helper('btpair', { id: d.id }).catch(() => ({ ok: false }));
          let res = r;
          if (r.ok && r.pending) {
            const start = Date.now();
            while (alive.current && Date.now() - start < 45000) {
              await wait(700);
              res = await helper('btpairstatus').catch(() => ({ pending: false, ok: false }));
              if (!res.pending) break;
            }
          }
          if (!alive.current) return;
          setPairing(null);
          if (res.ok) {
            setView('list');
            setMsg(null);
            await refresh();
            onStatus?.();
          } else if (/pin|password|custom|protection|authentication/i.test(res.status || '')) {
            setMsg(d.name + ' needs a PIN — pair it in Bluetooth settings');
          } else if (res.status === 'RejectedByHandler' || res.status === 'Rejected') {
            setMsg(d.name + ' turned down the pairing');
          } else {
            setMsg('Couldn’t pair with ' + d.name + ' — put it in pairing mode and try again');
          }
        };

        // connected ones first, then the most recently connected (what
        // Windows says, or what this menu last saw connected), then by name
        const devices = [...(data?.devices || [])].sort(
          (a, b) => b.connected - a.connected || btLast(b) - btLast(a) || String(a.name).localeCompare(String(b.name)),
        );

        if (view === 'add')
          return (
            <>
              <div className="menu-head">
                <button className="menu-back" onClick={() => { setView('list'); setMsg(null); }}>
                  ‹&#xFE0E; <span className="menu-label inline">Add a device</span>
                </button>
                <Dots />
              </div>
              <div className="menu-note">Put the device in pairing mode.</div>
              <div className="menu-list">
                {(found || []).map((d, k) => (
                  <button
                    key={d.id}
                    className="menu-row dev-row clickable"
                    style={{ '--n': k + 1 }}
                    disabled={!!pairing && pairing !== d.id}
                    onClick={() => pair(d)}
                  >
                    <DevGlyph d={d} />
                    <span className="net-name">{d.name}</span>
                    {pairing === d.id ? <Dots /> : <span className="tag">pair</span>}
                  </button>
                ))}
                {found && found.length === 0 && <div className="menu-note">Searching nearby…</div>}
              </div>
              {msg && <div className="menu-note warn">{msg}</div>}
              <div className="menu-sep" />
              <MenuLink uri="ms-settings:bluetooth" onDone={close}>
                Bluetooth settings
              </MenuLink>
            </>
          );

        return (
          <>
            <div className="menu-head">
              <span className="menu-label inline">Bluetooth</span>
              <Toggle
                on={data?.state === 'on'}
                onChange={toggle}
                disabled={!ready || !data || data.state === 'none'}
              />
            </div>
            {!ready ? (
              <div className="menu-note">
                Starting helper <Dots />
              </div>
            ) : !data ? (
              <div className="menu-note">
                Looking for devices <Dots />
              </div>
            ) : data.state === 'none' ? (
              <div className="menu-note">No Bluetooth adapter found</div>
            ) : data.state !== 'on' ? (
              <div className="menu-note">Bluetooth is off</div>
            ) : (
              <>
                <div className="menu-label">Devices</div>
                <div className="menu-list">
                  {devices.length === 0 && <div className="menu-note">No paired devices</div>}
                  {devices.map((d, k) => (
                    <div key={d.id || d.name} className={'net-wrap ' + (ask === d.id ? 'asking' : '')}>
                      <div
                        role="button"
                        className={'menu-row dev-row clickable ' + (d.connected ? 'connected' : '')}
                        style={{ '--n': k }}
                        onClick={() => connectToggle(d)}
                      >
                        <DevGlyph d={d} />
                        <span className="row-main">
                          <span className="row-title">{d.name}</span>
                          <span className="row-sub">
                            {busy === d.id
                              ? d.connected
                                ? 'Disconnecting…'
                                : 'Connecting…'
                              : d.connected
                                ? 'Connected'
                                : 'Not connected'}
                          </span>
                        </span>
                        {busy === d.id ? (
                          <Dots />
                        ) : (
                          <button
                            className="row-x"
                            title="Remove device"
                            onClick={e => {
                              e.stopPropagation();
                              setAsk(a => (a === d.id ? null : d.id));
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                      {ask === d.id && (
                        <div className="pw-row confirm-row">
                          <span className="confirm-text">Remove this device?</span>
                          <button className="mini-btn" onClick={() => remove(d)}>Remove</button>
                          <button className="mini-btn ghost" onClick={() => setAsk(null)}>Keep</button>
                        </div>
                      )}
                    </div>
                  ))}
                  <button
                    className="menu-row clickable add-row"
                    style={{ '--n': devices.length + 1 }}
                    onClick={() => {
                      setMsg(null);
                      setFound(null);
                      setView('add');
                    }}
                  >
                    <span className="add-plus">+</span>
                    <span className="net-name">Add device</span>
                  </button>
                </div>
              </>
            )}
            {msg && <div className="menu-note warn">{msg}</div>}
            <div className="menu-sep" />
            <MenuLink uri="ms-settings:bluetooth" onDone={close}>
              Bluetooth settings
            </MenuLink>
          </>
        );
      }

      function KbdMenu({ ready, close, lang }) {
        const [data, setData] = useState(null);
        const [picked, setPicked] = useState(null);
        useEffect(() => {
          if (!ready) return;
          helper('layouts')
            .then(d => d && !d.error && setData(d))
            .catch(() => {});
        }, [ready]);
        const current = picked ?? lang?.hkl ?? data?.current;
        return (
          <>
            <div className="menu-label">Keyboard</div>
            {!ready ? (
              <div className="menu-note">
                Starting helper <Dots />
              </div>
            ) : !data ? (
              <div className="menu-note">
                Loading <Dots />
              </div>
            ) : (
              <div className="menu-list">
                {data.layouts.map((l, k) => (
                  <button
                    key={l.hkl}
                    className={'menu-row clickable kbd-row ' + (l.hkl === current ? 'on' : '')}
                    style={{ '--n': k }}
                    onClick={() => {
                      setPicked(l.hkl);
                      helper('setlayout', { hkl: l.hkl }).catch(() => {});
                      setTimeout(close, 250);
                    }}
                  >
                    <span className="kbd-badge">{l.code}</span>
                    <span className="row-main">
                      <span className="row-title">{l.name}</span>
                      <span className="row-sub">{l.layout}</span>
                    </span>
                    <span className="check">{l.hkl === current ? '✓\uFE0E' : ''}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="menu-sep" />
            <MenuLink uri="ms-settings:regionlanguage" onDone={close}>
              Language settings
            </MenuLink>
          </>
        );
      }

      function AppMenu({ ready, close }) {
        const [info, setInfo] = useState(null);
        const [ending, setEnding] = useState(false);
        useEffect(() => {
          if (!ready) return;
          helper('fginfo')
            .then(d => setInfo(d || {}))
            .catch(() => setInfo({}));
        }, [ready]);
        const path = info?.path;
        return (
          <>
            <div className="menu-label">{info?.name || 'App'}</div>
            {!ready || !info ? (
              <div className="menu-note">
                Loading <Dots />
              </div>
            ) : !path ? (
              <div className="menu-note">No app selected</div>
            ) : (
              <>
                <div className="menu-note app-path" title={path}>
                  {path}
                </div>
                <button
                  className="menu-row clickable"
                  style={{ '--n': 1 }}
                  onClick={() => {
                    helper('fileloc', { path })
                      .then(r => r && r.ok === false && reportProblem({ title: 'Couldn’t open the file location', detail: path + ' isn’t there any more.', key: 'bar-fileloc' }))
                      .catch(() => reportProblem({ title: 'Couldn’t open the file location', detail: 'The top bar’s helper isn’t answering.', key: 'bar-helper' }));
                    close();
                  }}
                >
                  Open file location
                </button>
                <button
                  className="menu-row clickable danger"
                  style={{ '--n': 2 }}
                  onClick={() => {
                    setEnding(true);
                    helper('endtask', { path })
                      .then(r => {
                        if (r && r.killed === 0)
                          reportProblem({
                            title: 'Couldn’t end ' + (info?.name || 'that app'),
                            detail: 'Windows refused. If it runs as administrator, turn on “Run as administrator” in Pane Killer’s settings, or use Task Manager.',
                            key: 'bar-endtask',
                          });
                      })
                      .catch(() => reportProblem({ title: 'Couldn’t end ' + (info?.name || 'that app'), detail: 'The top bar’s helper isn’t answering.', key: 'bar-helper' }))
                      .finally(() => setTimeout(close, 200));
                  }}
                >
                  {ending ? <Dots /> : 'End task'}
                </button>
              </>
            )}
          </>
        );
      }

      /* ───────────────────────── weather card ───────────────────────── */
      const WMO = code => {
        if (code === 0) return ['Clear', 'clear'];
        if (code === 1) return ['Mostly clear', 'clear'];
        if (code === 2) return ['Partly cloudy', 'partly'];
        if (code === 3) return ['Overcast', 'cloud'];
        if (code === 45 || code === 48) return ['Fog', 'fog'];
        if (code >= 51 && code <= 57) return ['Drizzle', 'rain'];
        if (code >= 61 && code <= 67) return [code >= 66 ? 'Freezing rain' : code === 65 ? 'Heavy rain' : 'Rain', 'rain'];
        if (code >= 71 && code <= 77) return [code === 75 ? 'Heavy snow' : 'Snow', 'snow'];
        if (code >= 80 && code <= 82) return ['Showers', 'rain'];
        if (code === 85 || code === 86) return ['Snow showers', 'snow'];
        if (code >= 95) return ['Thunderstorm', 'thunder'];
        return ['—', 'cloud'];
      };
      const W_GLYPH = { clear: '☀', clearNight: '☾', partly: '⛅', cloud: '☁', fog: '≡', rain: '☂', snow: '❄', thunder: 'ϟ' };
      const wGlyph = (kind, day = true) => (kind === 'clear' && !day ? W_GLYPH.clearNight : W_GLYPH[kind] || '☁') + '︎';

      /* ───────── temperature colours ─────────
         Blue when it's cold, white when it's mild, orange when it's hot
         (worked out in °C whichever unit is shown). */
      const TEMP_STOPS = [
        [-20, [58, 110, 255]],
        [-8, [86, 150, 255]],
        [2, [146, 203, 255]],
        [12, [242, 242, 242]],
        [20, [255, 212, 140]],
        [27, [255, 160, 70]],
        [35, [255, 100, 38]],
      ];
      function tempRgb(t) {
        const stops = TEMP_STOPS;
        if (!Number.isFinite(t)) return stops[3][1];
        const c = SETTINGS.tempUnit === 'f' ? ((t - 32) * 5) / 9 : t;
        if (c <= stops[0][0]) return stops[0][1];
        for (let i = 1; i < stops.length; i++) {
          const [t1, c1] = stops[i];
          const [t0, c0] = stops[i - 1];
          if (c <= t1) {
            const k = (c - t0) / (t1 - t0);
            return c0.map((v, j) => Math.round(v + (c1[j] - v) * k));
          }
        }
        return stops[stops.length - 1][1];
      }
      const tempColor = t => 'rgb(' + tempRgb(t).join(' ') + ')';
      // for under the bar's inverting hover highlight
      const tempColorInv = t => 'rgb(' + invertRgb(tempRgb(t)).join(' ') + ')';

      /* ───────── the weather card's living background ─────────
         Rain that falls faster and thicker the harder it really rains (and
         leans with the wind), snow, fog, drifting clouds, a sunny glow,
         stars at night, lightning in a thunderstorm, hail. Drawn only while
         the card is open. */
      function skyFor(code, day, mm, wind, windDir) {
        let kind = 'cloud';
        let level = 0;
        if (code === 0 || code === 1) kind = 'clear';
        else if (code === 2) kind = 'partly';
        else if (code === 3) kind = 'cloud';
        else if (code === 45 || code === 48) kind = 'fog';
        else if (code >= 51 && code <= 57) {
          kind = code >= 56 ? 'ice' : 'drizzle';
          level = { 51: 0.15, 53: 0.25, 55: 0.35, 56: 0.25, 57: 0.4 }[code] ?? 0.2;
        } else if (code >= 61 && code <= 67) {
          kind = code >= 66 ? 'ice' : 'rain';
          level = { 61: 0.35, 63: 0.6, 65: 0.9, 66: 0.45, 67: 0.85 }[code] ?? 0.5;
        } else if (code >= 71 && code <= 77) {
          kind = 'snow';
          level = { 71: 0.3, 73: 0.6, 75: 0.9, 77: 0.25 }[code] ?? 0.5;
        } else if (code >= 80 && code <= 82) {
          kind = 'rain';
          level = { 80: 0.45, 81: 0.7, 82: 1 }[code];
        } else if (code === 85 || code === 86) {
          kind = 'snow';
          level = code === 86 ? 0.9 : 0.5;
        } else if (code >= 95) {
          kind = 'storm';
          level = code === 95 ? 0.75 : 0.95;
        }
        // how hard it's really coming down (mm in the last hour)
        const rate = Math.max(0, Number(mm) || 0);
        if (kind === 'rain' || kind === 'drizzle' || kind === 'ice' || kind === 'storm') level = Math.max(level, Math.min(1, rate / 8));
        else if (kind === 'snow') level = Math.max(level, Math.min(1, rate / 3));
        else if (rate > 0.1) {
          kind = 'drizzle';
          level = Math.min(1, Math.max(0.2, rate / 8));
        }
        const kmh = (Number(wind) || 0) * (SETTINGS.tempUnit === 'f' ? 1.609 : 1);
        // the wind blows *from* its direction: rain leans the other way
        const across = Number.isFinite(windDir) ? Math.sin((((windDir + 180) % 360) * Math.PI) / 180) : 1;
        const lean = Math.min(0.6, kmh / 70) * across;
        return { kind, level, night: !day, lean, hail: code === 96 || code === 99 };
      }

      const SKY_TINT = {
        clear: ['255 176 70 / 17%', '40 70 160 / 24%'],
        partly: ['255 190 110 / 11%', '40 64 150 / 18%'],
        cloud: ['150 160 176 / 13%', '90 100 130 / 15%'],
        fog: ['176 180 186 / 15%', '120 126 140 / 15%'],
        drizzle: ['90 130 180 / 16%', '60 90 150 / 18%'],
        rain: ['80 120 175 / 20%', '50 80 150 / 22%'],
        ice: ['130 205 235 / 18%', '90 160 210 / 20%'],
        snow: ['195 218 255 / 15%', '140 170 230 / 17%'],
        storm: ['115 85 175 / 22%', '80 60 150 / 26%'],
      };

      // colours of the weather card's sky
      const SKY_INK = { rain: '175 205 255', ice: '200 240 255', flake: '255 255 255', star: '235 240 255', cloud: '225 230 240', fog: '205 210 218', glow: '255 205 100', ray: '255 214 120', mote: '255 230 170', moon: '232 238 255', moonGlow: '200 215 255', flash: '225 215 255', bolt: '255 255 255', boltGlow: '200 180 255', hail: '240 248 255', shoot: '255 255 255' };
      function WeatherSky({ fx }) {
        const ref = useRef(null);
        useEffect(() => {
          const cv = ref.current;
          if (!cv || !fx) return;
          const P = SKY_INK;
          const ctx = cv.getContext('2d');
          let W = 1;
          let H = 1;
          const fit = () => {
            const r = cv.getBoundingClientRect();
            const dpr = window.devicePixelRatio || 1;
            W = Math.max(1, r.width);
            H = Math.max(1, r.height);
            cv.width = Math.round(W * dpr);
            cv.height = Math.round(H * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          };
          fit();
          const ro = new ResizeObserver(fit);
          ro.observe(cv);
          const R = (a, b) => a + Math.random() * (b - a);
          const L = fx.level;
          const wet = fx.kind === 'rain' || fx.kind === 'drizzle' || fx.kind === 'ice' || fx.kind === 'storm';
          const fine = fx.kind === 'drizzle';

          // rain
          const speed = fine ? 230 + 150 * L : 430 + 600 * L;
          const len = fine ? 5 + 4 * L : 10 + 18 * L;
          const drops = [];
          const spawnDrop = (d, anywhere) => {
            d.x = R(-60, W + 60);
            d.y = anywhere ? R(-H, H) : R(-50, -6);
            d.v = speed * R(0.82, 1.18);
            d.l = len * R(0.7, 1.2);
            d.a = R(0.22, 0.55) + 0.15 * L;
          };
          const nDrops = wet ? Math.round((fine ? 70 : 30) + (fine ? 130 : 250) * L) : 0;
          for (let i = 0; i < nDrops; i++) {
            const d = {};
            spawnDrop(d, true);
            drops.push(d);
          }
          const splashes = [];
          const rainCol = fx.kind === 'ice' ? P.ice : P.rain;

          // snow
          const flakes = [];
          const spawnFlake = (f, anywhere) => {
            f.x = R(-10, W + 10);
            f.y = anywhere ? R(-10, H) : R(-24, -4);
            f.r = R(0.8, 1.5 + 1.6 * L);
            f.v = R(20, 42) + 55 * L;
            f.ph = R(0, 6.28);
            f.sw = R(0.6, 1.7);
            f.a = R(0.45, 0.95);
          };
          const nFlakes = fx.kind === 'snow' ? Math.round(34 + 170 * L) : 0;
          for (let i = 0; i < nFlakes; i++) {
            const f = {};
            spawnFlake(f, true);
            flakes.push(f);
          }

          // hail
          const stones = [];
          if (fx.hail)
            for (let i = 0; i < 18; i++) stones.push({ x: R(0, W), y: R(-H, 0), vy: R(420, 620), r: R(1.3, 2.4), bounced: false });

          // clouds
          const clouds = [];
          const nClouds = fx.kind === 'partly' ? 3 : fx.kind === 'cloud' ? 6 : wet || fx.kind === 'snow' ? 4 : 0;
          const cloudA = fx.kind === 'cloud' || wet ? 0.13 : 0.09;
          for (let i = 0; i < nClouds; i++)
            clouds.push({ x: R(-80, W), y: R(-14, H * 0.32), s: R(0.7, 1.45), v: R(4, 11) * (fx.lean < 0 ? -1 : 1), a: R(0.6, 1) * cloudA });

          // fog
          const bands = fx.kind === 'fog' ? Array.from({ length: 6 }, (_, i) => ({ y: (H / 6) * i + R(0, H / 6), x: R(0, W), v: R(6, 16) * (i % 2 ? -1 : 1), w: R(W * 0.6, W * 1.2), h: R(26, 54) })) : [];

          // night sky
          const starry = fx.night && (fx.kind === 'clear' || fx.kind === 'partly');
          const stars = starry ? Array.from({ length: 48 }, () => ({ x: R(0, W), y: R(0, H * 0.8), r: R(0.4, 1.3), ph: R(0, 6.28), sp: R(0.7, 2.6) })) : [];
          let shoot = null;
          let nextShoot = performance.now() + R(2500, 8000);

          // sunny day: dust drifting in the light
          const sunny = !fx.night && (fx.kind === 'clear' || fx.kind === 'partly');
          const motes = sunny ? Array.from({ length: 14 }, () => ({ x: R(0, W), y: R(0, H), v: R(4, 12), ph: R(0, 6.28), r: R(0.6, 1.4) })) : [];

          // thunder
          let flash = 0;
          let bolt = null;
          let nextFlash = performance.now() + R(1200, 4000);
          let flicker = 0;
          const makeBolt = () => {
            const pts = [[R(W * 0.15, W * 0.85), -4]];
            let [x, y] = pts[0];
            const end = R(H * 0.45, H * 0.8);
            while (y < end) {
              x += R(-18, 18);
              y += R(10, 24);
              pts.push([x, y]);
            }
            return pts;
          };

          const t0 = performance.now();
          let last = t0;
          let raf = 0;
          const frame = now => {
            raf = requestAnimationFrame(frame);
            // on battery about 30 frames a second is plenty
            if (power.onBattery && now - last < 30) return;
            const dt = Math.min(0.05, (now - last) / 1000);
            last = now;
            const t = (now - t0) / 1000;
            ctx.clearRect(0, 0, W, H);

            // tint: strongest at the top
            const tint = (SKY_TINT[fx.kind] || SKY_TINT.cloud)[fx.night ? 1 : 0];
            const g = ctx.createLinearGradient(0, 0, 0, H);
            g.addColorStop(0, 'rgb(' + tint + ')');
            g.addColorStop(1, 'rgb(' + tint.replace(/\/ [\d.]+%/, '/ 0%') + ')');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, W, H);

            // sun or moon, top right
            const cx = W - 44;
            const cy = 30;
            if (sunny) {
              const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 120);
              glow.addColorStop(0, 'rgb(' + P.glow + ' / ' + (fx.kind === 'clear' ? 38 : 24) + '%)');
              glow.addColorStop(1, 'rgb(' + P.glow + ' / 0%)');
              ctx.fillStyle = glow;
              ctx.fillRect(0, 0, W, H);
              ctx.save();
              ctx.translate(cx, cy);
              ctx.rotate(t * 0.06);
              ctx.strokeStyle = 'rgb(' + P.ray + ' / ' + 9 + '%)';
              ctx.lineWidth = 5;
              for (let i = 0; i < 10; i++) {
                ctx.rotate((Math.PI * 2) / 10);
                ctx.beginPath();
                ctx.moveTo(22, 0);
                ctx.lineTo(70 + 18 * Math.sin(t * 0.8 + i), 0);
                ctx.stroke();
              }
              ctx.restore();
              for (const m of motes) {
                m.y -= m.v * dt;
                m.x += Math.sin(t * 0.7 + m.ph) * 6 * dt;
                if (m.y < -4) {
                  m.y = H + 4;
                  m.x = R(0, W);
                }
                ctx.fillStyle = 'rgb(' + P.mote + ' / ' + Math.round(12 + 10 * Math.sin(t * 1.3 + m.ph)) + '%)';
                ctx.beginPath();
                ctx.arc(m.x, m.y, m.r, 0, 6.283);
                ctx.fill();
              }
            } else if (starry) {
              for (const st of stars) {
                ctx.fillStyle = 'rgb(' + P.star + ' / ' + Math.round(25 + 55 * (0.5 + 0.5 * Math.sin(t * st.sp + st.ph))) + '%)';
                ctx.fillRect(st.x, st.y, st.r, st.r);
              }
              if (!shoot && now > nextShoot) shoot = { x: R(W * 0.1, W * 0.7), y: R(4, H * 0.3), life: 0 };
              if (shoot) {
                shoot.life += dt;
                const p = shoot.life / 0.7;
                const hx = shoot.x + p * 140;
                const hy = shoot.y + p * 50;
                const tail = ctx.createLinearGradient(hx - 40, hy - 14, hx, hy);
                tail.addColorStop(0, 'rgb(' + P.shoot + ' / 0%)');
                tail.addColorStop(1, 'rgb(' + P.shoot + ' / ' + Math.round(70 * (1 - p)) + '%)');
                ctx.strokeStyle = tail;
                ctx.lineWidth = 1.2;
                ctx.beginPath();
                ctx.moveTo(hx - 40, hy - 14);
                ctx.lineTo(hx, hy);
                ctx.stroke();
                if (p >= 1) {
                  shoot = null;
                  nextShoot = now + R(5000, 12000);
                }
              }
              // the moon, with a bite out of it
              const mg = ctx.createRadialGradient(cx, cy, 0, cx, cy, 60);
              mg.addColorStop(0, 'rgb(' + P.moonGlow + ' / 20%)');
              mg.addColorStop(1, 'rgb(' + P.moonGlow + ' / 0%)');
              ctx.fillStyle = mg;
              ctx.fillRect(0, 0, W, H);
              ctx.fillStyle = 'rgb(' + P.moon + ' / 55%)';
              ctx.beginPath();
              ctx.arc(cx, cy, 11, 0, 6.283);
              ctx.fill();
              ctx.globalCompositeOperation = 'destination-out';
              ctx.beginPath();
              ctx.arc(cx + 5, cy - 3, 10, 0, 6.283);
              ctx.fill();
              ctx.globalCompositeOperation = 'source-over';
            }

            // clouds
            for (const c of clouds) {
              c.x += c.v * dt;
              if (c.v > 0 && c.x > W + 90) c.x = -90;
              if (c.v < 0 && c.x < -90) c.x = W + 90;
              const puffs = [[0, 0, 22], [20, -6, 18], [38, 2, 16], [-18, 4, 15]];
              for (const [px, py, pr] of puffs) {
                const r = pr * c.s;
                const x = c.x + px * c.s;
                const y = c.y + py * c.s;
                const pg = ctx.createRadialGradient(x, y, 0, x, y, r * 1.4);
                pg.addColorStop(0, 'rgb(' + P.cloud + ' / ' + Math.round(c.a * 100) + '%)');
                pg.addColorStop(1, 'rgb(' + P.cloud + ' / 0%)');
                ctx.fillStyle = pg;
                ctx.beginPath();
                ctx.arc(x, y, r * 1.4, 0, 6.283);
                ctx.fill();
              }
            }

            // fog
            for (const b of bands) {
              b.x += b.v * dt;
              if (b.x > W + b.w / 2) b.x = -b.w / 2;
              if (b.x < -b.w / 2) b.x = W + b.w / 2;
              const fg = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.w / 2);
              fg.addColorStop(0, 'rgb(' + P.fog + ' / ' + 13 + '%)');
              fg.addColorStop(1, 'rgb(' + P.fog + ' / 0%)');
              ctx.save();
              ctx.translate(b.x, b.y);
              ctx.scale(1, b.h / (b.w / 2));
              ctx.translate(-b.x, -b.y);
              ctx.fillStyle = fg;
              ctx.beginPath();
              ctx.arc(b.x, b.y, b.w / 2, 0, 6.283);
              ctx.fill();
              ctx.restore();
            }

            // thunder: a flash (often two) and a bolt
            if (fx.kind === 'storm') {
              if (now > nextFlash) {
                flash = 1;
                bolt = Math.random() < 0.75 ? makeBolt() : null;
                flicker = Math.random() < 0.6 ? now + R(90, 180) : 0;
                nextFlash = now + R(2200, 6500) * (1.35 - L * 0.6);
              }
              if (flicker && now > flicker) {
                flash = Math.max(flash, 0.75);
                flicker = 0;
              }
              if (flash > 0) {
                ctx.fillStyle = 'rgb(' + P.flash + ' / ' + Math.round(flash * 30) + '%)';
                ctx.fillRect(0, 0, W, H);
                if (bolt && flash > 0.35) {
                  ctx.strokeStyle = 'rgb(' + P.bolt + ' / ' + Math.round(flash * 90) + '%)';
                  ctx.lineWidth = 1.6;
                  ctx.shadowColor = 'rgb(' + P.boltGlow + ' / 90%)';
                  ctx.shadowBlur = 10;
                  ctx.beginPath();
                  bolt.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
                  ctx.stroke();
                  ctx.shadowBlur = 0;
                }
                flash = Math.max(0, flash - dt * 3.2);
              }
            }

            // rain
            if (drops.length) {
              ctx.lineCap = 'round';
              ctx.lineWidth = fine ? 0.9 : 1 + 0.4 * L;
              for (const d of drops) {
                d.y += d.v * dt;
                d.x += d.v * fx.lean * dt;
                if (d.y - d.l > H) {
                  if (!fine && L > 0.3 && Math.random() < 0.5) splashes.push({ x: d.x, y: H - R(0, 10), life: 0 });
                  spawnDrop(d, false);
                  continue;
                }
                ctx.strokeStyle = 'rgb(' + rainCol + ' / ' + Math.round(d.a * 100) + '%)';
                ctx.beginPath();
                ctx.moveTo(d.x, d.y);
                ctx.lineTo(d.x - fx.lean * d.l, d.y - d.l);
                ctx.stroke();
              }
              for (let i = splashes.length - 1; i >= 0; i--) {
                const sp = splashes[i];
                sp.life += dt;
                if (sp.life > 0.28) {
                  splashes.splice(i, 1);
                  continue;
                }
                const k = sp.life / 0.28;
                ctx.strokeStyle = 'rgb(' + rainCol + ' / ' + Math.round(45 * (1 - k)) + '%)';
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.ellipse(sp.x, sp.y, 2 + 7 * k, 1 + 2 * k, 0, Math.PI, 0);
                ctx.stroke();
              }
            }

            // hail: bounces once
            for (const h of stones) {
              h.y += h.vy * dt;
              if (!h.bounced && h.y > H - 3) {
                h.bounced = true;
                h.vy = -h.vy * 0.28;
              }
              if (h.bounced) h.vy += 1400 * dt;
              if (h.y > H + 6 && h.bounced) Object.assign(h, { x: R(0, W), y: R(-60, -6), vy: R(420, 620), bounced: false });
              ctx.fillStyle = 'rgb(' + P.hail + ' / 80%)';
              ctx.beginPath();
              ctx.arc(h.x, h.y, h.r, 0, 6.283);
              ctx.fill();
            }

            // snow
            for (const f of flakes) {
              f.y += f.v * dt;
              f.x += (Math.sin(t * f.sw + f.ph) * 14 + fx.lean * 60) * dt;
              if (f.y > H + 4 || f.x < -14 || f.x > W + 14) {
                spawnFlake(f, false);
                continue;
              }
              ctx.fillStyle = 'rgb(' + P.flake + ' / ' + Math.round(f.a * 100) + '%)';
              ctx.beginPath();
              ctx.arc(f.x, f.y, f.r, 0, 6.283);
              ctx.fill();
            }
          };
          raf = requestAnimationFrame(frame);
          return () => {
            cancelAnimationFrame(raf);
            ro.disconnect();
          };
        }, [fx?.kind, fx?.level, fx?.night, fx?.lean, fx?.hail]);
        return <canvas ref={ref} className="wx-sky" />;
      }

      function WeatherMenu({ ip, close }) {
        const [data, setData] = useState(null);
        const [err, setErr] = useState(null);
        const lat = ip?.approxLatitude;
        const lon = ip?.approxLongitude;
        useEffect(() => {
          if (lat == null || lon == null) return;
          const unit = SETTINGS.tempUnit === 'f' ? '&temperature_unit=fahrenheit&wind_speed_unit=mph' : '';
          const url =
            `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
            '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,is_day,precipitation' +
            '&hourly=temperature_2m,weather_code,precipitation_probability,is_day' +
            '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset' +
            '&timezone=auto' + unit;
          // asking for today's dates makes every day's address new, so no
          // copy of an older forecast can be handed back
          const iso = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
          const today = new Date();
          const last = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 5);
          fetch(url + `&start_date=${iso(today)}&end_date=${iso(last)}`, { cache: 'no-store' })
            .then(r => r.json())
            .then(d => (d.error || !d.current ? setErr(d.reason || 'error') : setData(d)))
            .catch(e => setErr(e.message));
        }, [lat, lon]);

        if (lat == null) return <div className="menu-note">Finding your location <Dots /></div>;
        if (err) return <div className="menu-note">Couldn't load the forecast</div>;
        if (!data) return <div className="menu-note">Loading forecast <Dots /></div>;

        const c = data.current;
        const [label, kind] = WMO(c.weather_code);
        const u = '°';
        const windUnit = SETTINGS.tempUnit === 'f' ? 'mph' : 'km/h';
        const d = { time: [], temperature_2m_min: [], temperature_2m_max: [], weather_code: [], precipitation_probability_max: [], sunrise: [], sunset: [], ...(data.daily || {}) };
        const hr = { time: [], temperature_2m: [], weather_code: [], is_day: [], precipitation_probability: [], ...(data.hourly || {}) };
        // next 10 hours from now
        const pad = n => String(n).padStart(2, '0');
        const now = new Date();
        const nowIso = c.time
          ? String(c.time).slice(0, 13)
          : `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}`;
        let start = hr.time.findIndex(t => String(t).slice(0, 13) === nowIso);
        if (start < 0) start = 0;
        const hours = hr.time.slice(start, start + 10).map((t, k) => ({
          t,
          temp: hr.temperature_2m[start + k],
          code: hr.weather_code[start + k],
          day: hr.is_day[start + k],
          rain: hr.precipitation_probability[start + k],
        }));
        const lo = Math.min(...d.temperature_2m_min.slice(0, 5));
        const hi = Math.max(...d.temperature_2m_max.slice(0, 5));
        const hm = s => {
          const dt = new Date(s);
          let h = dt.getHours();
          if (SETTINGS.use24h) return String(h).padStart(2, '0');
          const ap = h >= 12 ? 'p' : 'a';
          h = h % 12 || 12;
          return h + ap;
        };
        const sun = s => new Date(s).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });

        const fx = skyFor(c.weather_code, c.is_day, c.precipitation, c.wind_speed_10m, c.wind_direction_10m);
        return (
          <div className={'wx sky-' + fx.kind}>
            <WeatherSky fx={fx} />
            <div className="menu-label">{ip?.approxCity || 'Your area'}</div>
            <div className="wx-now">
              <span className="wx-big-glyph">{wGlyph(kind, c.is_day)}</span>
              <span className="wx-temp" style={{ color: tempColor(c.temperature_2m) }}>
                <Roll text={Math.round(c.temperature_2m) + u} />
              </span>
              <span className="wx-now-side">
                <span className="wx-cond">{label}</span>
                <span className="wx-sub">
                  Feels {Math.round(c.apparent_temperature)}
                  {u} · H {Math.round(d.temperature_2m_max[0])}
                  {u} L {Math.round(d.temperature_2m_min[0])}
                  {u}
                </span>
              </span>
            </div>
            <div className="wx-stats">
              <span>
                <i>Humidity</i>
                {c.relative_humidity_2m}%
              </span>
              <span>
                <i>Wind</i>
                {Math.round(c.wind_speed_10m)} {windUnit}
              </span>
              <span>
                <i>Rain</i>
                {d.precipitation_probability_max[0] ?? 0}%
              </span>
              <span>
                <i>Sun</i>
                {sun(d.sunrise[0])}–{sun(d.sunset[0])}
              </span>
            </div>
            <div className="wx-hours">
              {hours.map((h, k) => (
                <span key={h.t} className="wx-hour" style={{ '--n': k }}>
                  <i>{k === 0 ? 'Now' : hm(h.t)}</i>
                  <b>{wGlyph(WMO(h.code)[1], h.day)}</b>
                  <span style={{ color: tempColor(h.temp) }}>{Math.round(h.temp)}{u}</span>
                  <em style={{ opacity: h.rain >= 20 ? 1 : 0 }}>{h.rain}%</em>
                </span>
              ))}
            </div>
            <div className="wx-days">
              {d.time.slice(0, 5).map((t, k) => {
                const min = d.temperature_2m_min[k];
                const max = d.temperature_2m_max[k];
                const left = ((min - lo) / Math.max(1, hi - lo)) * 100;
                const width = ((max - min) / Math.max(1, hi - lo)) * 100;
                const dayName =
                  k === 0 ? 'Today' : new Date(t + 'T12:00').toLocaleDateString('en-CA', { weekday: 'short' });
                return (
                  <div key={t} className="wx-day" style={{ '--n': k }}>
                    <span className="wx-dname">{dayName}</span>
                    <b>{wGlyph(WMO(d.weather_code[k])[1])}</b>
                    <span className="wx-rain">{d.precipitation_probability_max[k] >= 20 ? d.precipitation_probability_max[k] + '%' : ''}</span>
                    <span className="wx-lo" style={{ color: tempColor(min) }}>{Math.round(min)}{u}</span>
                    <span className="wx-range">
                      <span style={{ left: left + '%', width: Math.max(6, width) + '%', background: `linear-gradient(90deg, ${tempColor(min)}, ${tempColor(max)})` }} />
                    </span>
                    <span className="wx-hi" style={{ color: tempColor(max) }}>{Math.round(max)}{u}</span>
                  </div>
                );
              })}
            </div>
            <div className="menu-sep" />
            <MenuLink uri="msnweather:" onDone={close}>
              Weather app
            </MenuLink>
          </div>
        );
      }

      const MENU_WIDTH = { dls: 340, timers: 290, sys: 292, bright: 290, audio: 290, wifi: 290, bt: 290, stats: 300, power: 260, airplane: 250, kbd: 260, app: 280, weather: 340 };

      /* Positions the open menu under its icon, animates it in and out, and
         asks the window to grow so the menu fits. */
      // A broken dropdown only breaks itself, never the whole bar.
      class MenuBoundary extends React.Component {
        constructor(p) {
          super(p);
          this.state = { err: null };
        }
        static getDerivedStateFromError(err) {
          return { err };
        }
        componentDidCatch(err) {
          log('menu error: ' + (err?.message || err));
        }
        render() {
          return this.state.err ? <div className="menu-note">Something went wrong here</div> : this.props.children;
        }
      }

      function MenuHost({ main, menu, close, onHeight, audio, ready, onStatus, lang, ip, bright, output, status }) {
        const [current, setCurrent] = useState(null);
        const [open, setOpen] = useState(false);
        const panelRef = useRef(null);

        useEffect(() => {
          if (menu) {
            setOpen(false);
            setCurrent(menu);
            return;
          }
          if (!current) return;
          setOpen(false);
          const t = setTimeout(() => {
            setCurrent(null);
            onHeight(0);
          }, 220);
          return () => clearTimeout(t);
        }, [menu]);

        useLayoutEffect(() => {
          if (!current) return;
          const el = panelRef.current;
          let alive = true;
          // (layout px of the zoomed menu → on-screen px)
          const fit = () => onHeight((el.offsetTop + el.offsetHeight + 14) * BZ);
          Promise.resolve(fit()).then(() => {
            if (alive) requestAnimationFrame(() => alive && setOpen(true));
          });
          const ro = new ResizeObserver(() => fit());
          ro.observe(el);
          return () => {
            alive = false;
            ro.disconnect();
          };
        }, [current?.id, current?.x]);

        // see-through bars: glass under the menu, unrolling with it (see
        // :root[data-see-through] .menu in styles.css)
        const seeThrough = !!useSettingsNow().seeThrough;
        useGlassPiece(glass, 'menu', panelRef, { show: !!current && open, active: seeThrough && ready && !!helperPort, grow: 'down', ms: 320, hideMs: 180 });
        // the notification sheet rolls up out of the way of a menu above it
        // (it hangs from the bar's right end: see notify)
        const menuSpan = !menu ? null : (() => {
          const w = (MENU_WIDTH[menu.id] || 280) * BZ;
          const x0 = clamp(menu.x - w / 2, 8, window.innerWidth - w - 8);
          return x0 + ',' + (x0 + w);
        })();
        useEffect(() => {
          if (!main?.()) return;
          const [x0, x1] = menuSpan ? menuSpan.split(',').map(Number) : [0, 0];
          channel?.postMessage({ type: 'bar-menu', open: !!menuSpan, x0, x1, winW: window.innerWidth });
        }, [menuSpan]);

        if (!current) return null;
        // placed on screen (current.x is the trigger's middle, on-screen
        // px), drawn in the menu's own zoomed px
        const w = MENU_WIDTH[current.id] || 280;
        const leftV = clamp(current.x - (w * BZ) / 2, 8, window.innerWidth - w * BZ - 8);
        const left = leftV / BZ;
        return (
          <div
            ref={panelRef}
            key={current.id}
            className={'menu menu-' + current.id + (open ? ' open' : '')}
            style={{ left, width: w, '--origin': (current.x - leftV) / BZ + 'px' }}
          >
            <MenuBoundary key={current.id}>
            {current.id === 'audio' && <AudioMenu audio={audio} ready={ready} close={close} />}
            {current.id === 'wifi' && <WifiMenu ready={ready} close={close} />}
            {current.id === 'bt' && <BtMenu ready={ready} close={close} onStatus={onStatus} />}
            {current.id === 'kbd' && <KbdMenu ready={ready} close={close} lang={lang} />}
            {current.id === 'timers' && <TimersMenu close={close} />}
            {current.id === 'dls' && <DownloadsMenu close={close} />}
            {current.id === 'app' && <AppMenu ready={ready} close={close} />}
            {current.id === 'weather' && <WeatherMenu ip={ip} close={close} />}
            {current.id === 'bright' && <BrightMenu level={bright} ready={ready} close={close} />}
            {current.id === 'stats' && <StatsMenu output={output} ready={ready} close={close} />}
            {current.id === 'power' && <PowerMenu battery={output.battery} close={close} />}
            {current.id === 'sys' && <SysMenu ready={ready} close={close} />}
            {current.id === 'airplane' && (
              <AirplaneMenu on={!!status?.airplane} ready={ready} close={close} onStatus={onStatus} />
            )}
            </MenuBoundary>
          </div>
        );
      }

      /* Timers and stopwatches: on the bar only while there are any; click
         for the menu (pause, +1 min, reset, dismiss). */
      function TimersItem({ i, onMenu, active }) {
        const { list, now } = useTimers();
        const tm = pillTimer(list, now);
        if (!tm) return null;
        return (
          <div
            className={'item timers menu-trigger ' + (active ? 'active ' : '') + (tm.done ? 'done ' : '') + (tm.paused ? 'paused' : '')}
            style={{ '--i': i }}
            title={list.length === 1 ? timerName(tm.t) : list.length + ' timers'}
            onClick={e => onMenu('timers', e.currentTarget)}
          >
            <TimerIcon kind={tm.t.kind} />
            <Roll text={tm.text} className="timers-time" />
            {tm.more > 0 && <span className="timer-more">+{tm.more}</span>}
          </div>
        );
      }
      function TimersMenu({ close }) {
        const { list, now } = useTimers();
        useEffect(() => {
          if (!list.length) setTimeout(close, 400);
        }, [list.length]);
        const btn = (label, title, fn) => (
          <button className="mini-btn" title={title} onClick={fn}>
            {label}
          </button>
        );
        return (
          <>
            <div className="menu-label">Timers</div>
            <div className="menu-list">
              {list.map((t, k) => {
                const done = isDone(t);
                const left = t.kind === 'timer' ? remaining(t, now) : 0;
                return (
                  <div key={t.id} className={'menu-row timer-row' + (done ? ' done' : '') + (t.running ? '' : ' paused')} style={{ '--n': k }}>
                    <TimerIcon kind={t.kind} />
                    <span className="row-main">
                      <span className="row-title timer-clock">{done ? "Time's up" : t.kind === 'timer' ? fmtClock(left, true) : fmtClock(elapsed(t, now))}</span>
                      <span className="row-sub">
                        {timerName(t)}
                        {!done && !t.running ? ' · paused' : ''}
                      </span>
                    </span>
                    {t.kind === 'timer' && t.dur > 0 && !done && (
                      <span className="timer-track">
                        <i style={{ width: (100 * left) / t.dur + '%' }} />
                      </span>
                    )}
                    {done ? (
                      <>
                        {btn('+1 min', 'Another minute', () => addTime(t.id, 60000))}
                        {btn('Dismiss', 'Stop ringing and remove it', () => cancelTimer(t.id))}
                      </>
                    ) : (
                      <>
                        {t.kind === 'timer' ? btn('+1', 'One more minute', () => addTime(t.id, 60000)) : btn('↺', 'Back to 0:00', () => resetStopwatch(t.id))}
                        {btn(t.running ? '‖' : '▶\uFE0E', t.running ? 'Pause' : 'Go on', () => toggleTimer(t.id))}
                        {btn('✕', 'Cancel', () => cancelTimer(t.id))}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="menu-sep" />
            <div className="menu-note small">Start more from the search: “timer 5m pizza”, “stopwatch”</div>
          </>
        );
      }

      /* Free Download Manager's downloads: on the bar while there are any
         (going, paused, failed, or just finished or removed); click for the
         details. */
      function DownloadsItem({ i, onMenu, active }) {
        const list = useFdm(true);
        const sum = dlSum(list);
        // a download's state just changed: the item plays it too
        const [flash, setFlash] = useState(null);
        useEffect(() => {
          let t;
          const off = onFdmEvent(ev => {
            clearTimeout(t);
            setFlash({ kind: ev.kind, key: ev.d.id + ':' + ev.kind + ':' + Date.now() });
            t = setTimeout(() => setFlash(null), DL_FLASH[ev.kind]?.[1] || 2000);
          });
          return () => {
            off();
            clearTimeout(t);
          };
        }, []);
        if (!list.length) return null;
        const lead = sum.going.length ? 'downloading' : list[list.length - 1].state;
        const shown = flash?.kind || lead;
        return (
          <div
            key={flash?.key || 'dl'}
            className={'item dls menu-trigger dl-' + shown + (flash ? ' flash' : '') + (active ? ' active' : '')}
            style={{ '--i': i }}
            title={list.length === 1 ? list[0].name : list.length + ' downloads'}
            onClick={e => onMenu('dls', e.currentTarget)}
          >
            <DlIcon state={shown} />
            {sum.going.length > 0 ? (
              <>
                <Roll text={sum.pct != null ? sum.pct + '%' : fmtBytes(sum.done)} className="dls-pct" />
                {sum.speed > 0 && <span className="dls-speed">{fmtBytes(sum.speed)}/s</span>}
              </>
            ) : (
              <span className="dls-word">{DL_FLASH[lead]?.[0]}</span>
            )}
          </div>
        );
      }
      const DL_STATE_WORD = { downloading: 'Downloading', paused: 'Paused', failed: 'Failed', done: 'Done', canceled: 'Canceled' };
      function DownloadsMenu({ close }) {
        const list = useFdm(true);
        useEffect(() => {
          if (!list.length) {
            const t = setTimeout(close, 600);
            return () => clearTimeout(t);
          }
        }, [list.length]);
        const order = { downloading: 0, paused: 1, failed: 2, done: 3, canceled: 4 };
        const rows = [...list].sort((a, b) => (order[a.state] ?? 5) - (order[b.state] ?? 5));
        return (
          <>
            <div className="menu-label">Downloads</div>
            <div className="menu-list">
              {rows.map((d, k) => {
                const pct = d.total ? Math.min(100, (100 * d.done) / d.total) : null;
                const left = d.state === 'downloading' && d.speed > 0 && d.total ? fmtLeftSecs((d.total - d.done) / d.speed) : null;
                const line =
                  d.state === 'downloading'
                    ? [
                        d.total ? fmtBytes(d.done) + ' of ' + fmtBytes(d.total) : fmtBytes(d.done),
                        d.speed > 0 ? fmtBytes(d.speed) + '/s' : d.src === 'chrome' ? 'paused or waiting' : 'waiting…',
                        left,
                        d.src === 'chrome' ? 'Chrome' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : d.state === 'done'
                      ? (d.total ? fmtBytes(d.total) + ' · ' : '') + 'finished'
                      : d.state === 'canceled'
                        ? 'removed from FDM'
                        : (pct != null ? Math.floor(pct) + '% · ' : '') +
                          (d.state === 'paused' ? 'paused' : d.src === 'chrome' ? 'interrupted (resume it in Chrome)' : 'stopped on its own (FDM may retry)');
                return (
                  <div key={d.id} className={'menu-row dl-row dl-' + d.state} style={{ '--n': k }}>
                    <span className="dl-row-ico">
                      <DlIcon state={d.state} />
                    </span>
                    <span className="row-main">
                      <span className="row-title dl-name">
                        <span className="dl-name-text">{d.name}</span>
                        {d.state === 'downloading' && pct != null && <span className="dl-pct">{Math.floor(pct)}%</span>}
                        {d.state !== 'downloading' && <span className="tag">{DL_STATE_WORD[d.state]}</span>}
                      </span>
                      {pct != null && d.state !== 'canceled' && (
                        <span className="dl-bar">
                          <i style={{ width: pct + '%' }} />
                        </span>
                      )}
                      <span className="row-sub">{line}</span>
                    </span>
                    {d.state === 'done' && (
                      <button className="mini-btn" onClick={() => (quiet(helper('fdm', { op: 'reveal', id: d.id, name: d.name, src: d.src || 'fdm', path: d.path || '' })), close())}>
                        Show
                      </button>
                    )}
                    {(d.state === 'paused' || d.state === 'failed') && (
                      // (dealt with in FDM: take it off the bar; it comes back if it starts again)
                      <button className="mini-btn dl-hide" title="Remove from the list" aria-label="Remove from the list" onClick={() => (quiet(helper('fdm', { op: 'hide', id: d.id, src: d.src || 'fdm' })), setTimeout(fdmRefresh, 120))}>
                        <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
                          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                        </svg>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="menu-sep" />
            {list.some(d => (d.src || 'fdm') === 'fdm') && (
              <button className="menu-link" onClick={() => (quiet(helper('fdm', { op: 'open' })), close())}>
                Open Free Download Manager <span className="menu-link-arrow">↗&#xFE0E;</span>
              </button>
            )}
            {list.some(d => d.src === 'chrome') && (
              <button className="menu-link" onClick={() => (quiet(helper('fdm', { op: 'open', src: 'chrome' })), close())}>
                Open Chrome downloads <span className="menu-link-arrow">↗&#xFE0E;</span>
              </button>
            )}
          </>
        );
      }

      /* Keyboard layout (EN, FR, …); click for the list. */
      function Keyboard({ lang, i, onMenu, active }) {
        if (!lang?.code) return null;
        return (
          <div
            className={'item kbd menu-trigger ' + (active ? 'active' : '')}
            style={{ '--i': i }}
            onClick={e => onMenu('kbd', e.currentTarget)}
          >
            <Swap value={lang.code} className="kbd-code" />
          </div>
        );
      }

      const GB = 1024 ** 3;
      const fmtGB = b => (b / GB).toFixed(b >= 100 * GB ? 0 : 1);
      const watts = b => {
        const w = Math.abs(Number(b?.powerConsumption));
        return Number.isFinite(w) && w > 0.05 ? w : null;
      };
      const discharging = b => b && (b.state === 'discharging' || b.state === 'empty');
      function fmtDuration(ms) {
        if (!Number.isFinite(ms) || ms <= 0) return null;
        const m = Math.round(ms / 60000);
        const h = Math.floor(m / 60);
        const mm = m % 60;
        if (h === 0) return mm + ' min';
        return h + ' h' + (mm ? ' ' + mm + ' min' : '');
      }

      /* One card: watts being drawn on battery (like G-Helper), RAM in use
         when plugged in. Click for everything else. */
      function PowerCard({ output, i, onMenu, active }) {
        const b = output.battery;
        const mem = output.memory;
        const onBatt = hasBattery(b) && discharging(b);
        const w = onBatt ? watts(b) : null;
        let tag, text, hot = false;
        let tone = '';
        if (onBatt && w != null) {
          tag = 'PWR';
          text = fmtWatts(w);
          tone = wattClass(w);
        } else if (mem?.usedMemory != null) {
          tag = 'RAM';
          text = fmtGB(mem.usedMemory) + 'G';
          hot = mem.usage >= 90;
        } else if (output.cpu?.usage != null) {
          tag = 'CPU';
          text = Math.round(output.cpu.usage) + '%';
        } else return null;
        return (
          <div
            className={'item power-card menu-trigger ' + (hot ? 'hot ' : '') + tone + (active ? ' active' : '')}
            style={{ '--i': i }}
            onClick={e => onMenu('stats', e.currentTarget)}
          >
            <span className="tag">{tag}</span>
            <span className="power-num">
              <Roll text={text} />
            </span>
          </div>
        );
      }

      const shortGpu = n =>
        String(n || 'GPU')
          .replace(/\((R|TM)\)/gi, '')
          .replace(/^NVIDIA GeForce /i, '')
          .replace(/^NVIDIA /i, '')
          .replace(/^AMD /i, '')
          .replace(/^Intel /i, '')
          .replace(/ Laptop GPU$/i, '')
          .replace(/\s+/g, ' ')
          .trim();

      function StatRow({ label, sub, value, pct, temp, n }) {
        const p = pct == null ? null : clamp(Math.round(pct));
        return (
          <div className={'menu-row stat-row ' + (p != null && p >= 90 ? 'hot' : '')} style={{ '--n': n }}>
            <span className="stat-label">{label}</span>
            <span className="row-main">
              <span className="row-title">
                <span className="stat-sub">{sub}</span>
                <span className="stat-val">
                  <Roll text={value} />
                </span>
              </span>
              <span className="stat-track">
                <span className="stat-fill" style={{ width: (p ?? 0) + '%' }} />
              </span>
            </span>
            <span className={'stat-temp ' + (temp == null ? 'none' : temp >= 85 ? 'hot' : '')}>
              {temp == null ? '—' : <Roll text={temp + '°'} />}
            </span>
          </div>
        );
      }

      function StatsMenu({ output, ready, close }) {
        const [s, setS] = useState(null);
        useEffect(() => {
          if (!ready) return;
          let live = true;
          const tick = () =>
            helper('stats')
              .then(r => live && r && !r.error && setS(r))
              .catch(() => {});
          tick();
          // the GPU numbers need two readings, so the first one comes fast
          const t1 = setTimeout(tick, 400);
          const t = setInterval(tick, 1500);
          return () => {
            live = false;
            clearTimeout(t1);
            clearInterval(t);
          };
        }, [ready]);
        const cpu = output.cpu;
        const mem = output.memory;
        const b = output.battery;
        const w = watts(b);
        const gpus = [...(s?.gpus || [])].sort((a, z) => a.integrated - z.integrated);
        let n = 0;
        return (
          <>
            <div className="menu-label">System</div>
            {cpu?.usage != null && (
              <StatRow
                n={n++}
                label="CPU"
                sub={cpu.physicalCoreCount ? cpu.physicalCoreCount + ' cores' : ''}
                value={Math.round(cpu.usage) + '%'}
                pct={cpu.usage}
                temp={s?.cpuTemp ?? null}
              />
            )}
            {gpus.map(g => (
              <StatRow
                key={g.name}
                n={n++}
                label={g.integrated ? 'iGPU' : 'GPU'}
                sub={shortGpu(g.name)}
                value={g.usage + '%'}
                pct={g.usage}
                temp={g.integrated ? null : g.temp ?? null}
              />
            ))}
            {ready && !s && (
              <div className="menu-note">
                Reading sensors <Dots />
              </div>
            )}
            {mem?.usedMemory != null && (
              <StatRow
                n={n++}
                label="RAM"
                sub={fmtGB(mem.usedMemory) + ' / ' + fmtGB(mem.totalMemory) + ' GB'}
                value={Math.round(mem.usage) + '%'}
                pct={mem.usage}
                temp={null}
              />
            )}
            {hasBattery(b) && (
              <>
                <div className="menu-label">Power</div>
                <div className="menu-row stat-line" style={{ '--n': n++ }}>
                  <span className="net-name">
                    {discharging(b) ? 'Discharging' : b.isCharging ? 'Charging' : 'Plugged in'}
                  </span>
                  <span className={'stat-val ' + (discharging(b) ? wattClass(w) : '')}>{w != null ? <Roll text={w.toFixed(1) + ' W'} /> : '—'}</span>
                </div>
              </>
            )}
            <div className="menu-sep" />
            <MenuLink uri="taskmgr" onDone={close}>
              Task Manager
            </MenuLink>
          </>
        );
      }

      function Battery({ battery, i, onMenu, active }) {
        if (!hasBattery(battery)) return null;
        return (
          <div
            className={'item battery menu-trigger ' + (battLow(battery) ? 'batt-low ' : '') + (active ? 'active' : '')}
            style={{ '--i': i }}
            onClick={e => onMenu('power', e.currentTarget)}
          >
            <BatteryIcon battery={battery} />
            <Roll text={Math.round(battery.chargePercent) + '%'} />
          </div>
        );
      }

      function PowerMenu({ battery: b, close }) {
        if (!hasBattery(b)) return <div className="menu-note">No battery</div>;
        const pct = Math.round(b.chargePercent);
        const w = watts(b);
        let big, sub;
        if (discharging(b)) {
          const left = fmtDuration(battEst(b));
          big = left ? left + ' left' : 'Estimating…';
          sub = 'on battery';
        } else if (b.isCharging) {
          const full = fmtDuration(b.timeTillFull);
          big = full ? 'Full in ' + full : 'Charging';
          sub = 'plugged in';
        } else {
          big = pct >= 99 ? 'Fully charged' : 'Plugged in';
          sub = pct >= 99 ? 'plugged in' : 'not charging';
        }
        const rows = [
          ['Charge', pct + '%', pct <= 20 ? 'w-hot' : ''],
          w != null && [discharging(b) ? 'Draw' : 'Rate', w.toFixed(1) + ' W', discharging(b) ? wattClass(w) : ''],
          Number.isFinite(b.healthPercent) && b.healthPercent > 0 && ['Health', Math.round(b.healthPercent) + '%'],
          Number.isFinite(b.cycleCount) && b.cycleCount > 0 && ['Cycles', String(b.cycleCount)],
        ].filter(Boolean);
        return (
          <>
            <div className="menu-label">Battery</div>
            <div className="menu-row batt-big" style={{ '--n': 0 }}>
              <BatteryIcon battery={b} />
              <span className="row-main">
                <span className="row-title batt-time">{big}</span>
                <span className="row-sub">{sub}</span>
              </span>
            </div>
            {rows.map(([k, v, tone], n) => (
              <div key={k} className="menu-row stat-line" style={{ '--n': n + 1 }}>
                <span className="net-name">{k}</span>
                <span className={'stat-val ' + (tone || '')}>
                  <Roll text={v} />
                </span>
              </div>
            ))}
            <div className="menu-sep" />
            <MenuLink uri="ms-settings:batterysaver" onDone={close}>
              Power &amp; battery settings
            </MenuLink>
          </>
        );
      }

      /* Airplane mode: a click asks first. */
      const PlaneIcon = () => (
        <svg className="ico plane-ico" viewBox="0 0 16 16">
          <path
            className="fill"
            d="M8 1.2c.55 0 .95.5.95 1.15V6.1l5.05 3v1.45L8.95 8.95v2.85l1.5 1.15v1.25L8 13.45l-2.45.75V12.95l1.5-1.15V8.95L2 10.55V9.1l5.05-3V2.35C7.05 1.7 7.45 1.2 8 1.2z"
          />
        </svg>
      );
      function AirplaneButton({ on, i, onMenu, active }) {
        return (
          <div
            className={'item plane menu-trigger ' + (on ? 'on ' : '') + (active ? 'active' : '')}
            style={{ '--i': i }}
            title="Airplane mode"
            onClick={e => onMenu('airplane', e.currentTarget)}
          >
            <PlaneIcon />
          </div>
        );
      }
      function AirplaneMenu({ on, ready, close, onStatus }) {
        const [busy, setBusy] = useState(false);
        const [failed, setFailed] = useState(false);
        const go = async () => {
          setBusy(true);
          setFailed(false);
          const r = await helper('airplane', { on: !on }).catch(() => ({ ok: false }));
          setBusy(false);
          onStatus?.();
          if (!r.ok) return setFailed(true);
          setTimeout(close, 250);
        };
        return (
          <>
            <div className="menu-label">Airplane mode</div>
            <div className="menu-note confirm-note" style={{ '--n': 0 }}>
              {on
                ? 'Turn airplane mode off? Wi-Fi and Bluetooth come back on.'
                : 'Turn airplane mode on? This switches off Wi-Fi and Bluetooth.'}
            </div>
            {failed && <div className="menu-note warn">Windows didn’t allow the change</div>}
            <div className="menu-row confirm-btns" style={{ '--n': 1 }}>
              <button className="mini-btn ghost" onClick={close}>
                Cancel
              </button>
              <button className="mini-btn strong" disabled={!ready || busy} onClick={go}>
                {busy ? <Dots /> : on ? 'Turn off' : 'Turn on'}
              </button>
            </div>
          </>
        );
      }

      /* Hides the mini pill (the full bar still opens from the top edge). */
      function PillButton({ hidden, i, onToggle }) {
        return (
          <div
            className={'item pill-btn ' + (hidden ? 'on' : '')}
            style={{ '--i': i }}
            title={hidden ? 'Show mini bar' : 'Hide mini bar'}
            onClick={onToggle}
          >
            <svg className="ico pill-ico" viewBox="0 0 16 16">
              <rect x="2" y="5" width="12" height="6" rx="3" className="pill-shape" />
              <path d="M3 13.5L13 2.5" className="pill-slash" />
            </svg>
          </div>
        );
      }

      function Weather({ weather, i, onMenu, active }) {
        if (!weather) return null;
        const t = Math.round(
          SETTINGS.tempUnit === 'f' ? weather.fahrenheitTemp : weather.celsiusTemp,
        );
        return (
          <div
            className={'item weather menu-trigger ' + (active ? 'active' : '')}
            style={{ '--i': i }}
            onClick={e => onMenu('weather', e.currentTarget)}
          >
            <span className="glyph">{(WEATHER_GLYPH[weather.status] || '☁') + '︎'}</span>
            <span className="wtemp" style={{ '--tc': tempColor(t), '--tci': tempColorInv(t) }}>
              <Roll text={t + '°'} />
            </span>
          </div>
        );
      }

      // Talks to the notifications widget (same pack = same browser storage).
      const channel = (() => {
        try {
          return new BroadcastChannel('retro-bar');
        } catch {
          return null;
        }
      })();

      function Clock({ i }) {
        const now = useNow();
        const [unread, setUnread] = useState(0);
        const [open, setOpen] = useState(false);
        useEffect(() => {
          if (!channel) return;
          const on = e => {
            if (e.data?.type === 'unread') setUnread(e.data.count || 0);
            if (e.data?.type === 'center') setOpen(!!e.data.open);
          };
          channel.addEventListener('message', on);
          channel.postMessage({ type: 'hello' });
          return () => channel.removeEventListener('message', on);
        }, []);
        const st = useSettingsNow();
        const showDate = st.clockDate !== false;
        const clickMode = st.notifCenterTrigger === 'click';
        const day = now.toLocaleDateString('en-CA', { weekday: 'short' });
        const date = now.toLocaleDateString('en-CA', { day: 'numeric', month: 'short' });
        const { time, ampm } = formatTime(now);
        return (
          <div
            className={'item clock ' + (open && !clickMode ? 'center-open ' : '') + (unread && !clickMode ? 'has-unread' : '')}
            style={{ '--i': i }}
          >
            {!clickMode && <span className="unread-dot" />}
            {showDate && (
              <span className="clock-date">
                {day} {date}
              </span>
            )}
            <Roll text={time} className="clock-time" />
            {ampm && <span className="ampm">{ampm}</span>}
          </div>
        );
      }

      /* Top-right notifications button (shown when Settings › Notifications ›
         Notification area is set to "On click"). Indicates unread count and
         muted state before you click it. */
      function NotifButton({ i, onOpen }) {
        const st = useSettingsNow();
        const [unread, setUnread] = useState(0);
        const [open, setOpen] = useState(false);
        useEffect(() => {
          if (!channel) return;
          const on = e => {
            if (e.data?.type === 'unread') setUnread(e.data.count || 0);
            if (e.data?.type === 'center') setOpen(!!e.data.open);
          };
          channel.addEventListener('message', on);
          channel.postMessage({ type: 'hello' });
          return () => channel.removeEventListener('message', on);
        }, []);
        if (st.notifCenterTrigger !== 'click') return null;
        const muted = !!st.notifsMuted;
        return (
          <div
            className={'item notif-btn' + (open ? ' active' : '') + (unread > 0 ? ' has-unread' : '') + (muted ? ' muted' : '')}
            style={{ '--i': i }}
            title={unread > 0 ? unread + ' unread notification' + (unread === 1 ? '' : 's') : muted ? 'Notifications (muted)' : 'Notifications'}
            onClick={() => {
              onOpen?.();
              channel?.postMessage({ type: 'center-toggle' });
            }}
          >
            <svg className="ico notif-ico" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4.2 10.6c.7-.8 1.1-1.9 1.1-3.3a2.7 2.7 0 0 1 5.4 0c0 1.4.4 2.5 1.1 3.3H4.2z" />
              <path d="M6.6 12.6a1.6 1.6 0 0 0 2.8 0" />
              {muted && <path d="M2.6 2.6l10.8 10.8" />}
            </svg>
            {unread > 0 && <span className="notif-badge">{unread > 99 ? '99+' : unread}</span>}
          </div>
        );
      }

      /* ───────────────────────── full bar ───────────────────────── */
      function Bar({ output, app, status, onMenu, menu, lang, ready, bright, hideMini, onHideMini, onOpenCenter }) {
        // what's on the bar, and where, is a setting (see BAR_ITEMS)
        const layout = barLayout(useSettingsNow());
        const item = (id, i) => {
          switch (id) {
            case 'power':
              return <PowerButton key={id} i={i} onMenu={onMenu} active={menu === 'sys'} />;
            case 'settings':
              return <SettingsButton key={id} i={i} />;
            case 'airplane':
              return <AirplaneButton key={id} on={!!status?.airplane} i={i} onMenu={onMenu} active={menu === 'airplane'} />;
            case 'pill':
              return <PillButton key={id} hidden={hideMini} i={i} onToggle={onHideMini} />;
            case 'app':
              return <AppName key={id} name={app} i={i} onMenu={onMenu} active={menu === 'app'} />;
            case 'media':
              return <Media key={id} media={output.media} ready={ready} />;
            case 'tray':
              return <Tray key={id} systray={output.systray} i={i} ready={ready} />;
            case 'stats':
              return <PowerCard key={id} output={output} i={i} onMenu={onMenu} active={menu === 'stats'} />;
            case 'network':
              return <Network key={id} network={output.network} status={status} i={i} onMenu={onMenu} active={menu === 'wifi'} />;
            case 'bluetooth':
              return <Bluetooth key={id} status={status} i={i} onMenu={onMenu} active={menu === 'bt'} />;
            case 'brightness':
              return <Brightness key={id} level={bright} i={i} onMenu={onMenu} active={menu === 'bright'} />;
            case 'volume':
              return <Volume key={id} audio={output.audio} i={i} onMenu={onMenu} active={menu === 'audio'} />;
            case 'keyboard':
              return <Keyboard key={id} lang={lang} i={i} onMenu={onMenu} active={menu === 'kbd'} />;
            case 'battery':
              return <Battery key={id} battery={output.battery} i={i} onMenu={onMenu} active={menu === 'power'} />;
            case 'weather':
              return <Weather key={id} weather={output.weather} i={i} onMenu={onMenu} active={menu === 'weather'} />;
            case 'clock':
              return <Clock key={id} i={i} />;
            case 'notifications':
              return <NotifButton key={id} i={i} onOpen={onOpenCenter} />;
            case 'timers':
              return <TimersItem key={id} i={i} onMenu={onMenu} active={menu === 'timers'} />;
            case 'downloads':
              return <DownloadsItem key={id} i={i} onMenu={onMenu} active={menu === 'dls'} />;
            default:
              return null;
          }
        };
        const barRef = useRef(null);
        const { on: hlOn, elRef: hlRef, onPointerOver, onPointerLeave } = useHighlight(barRef);
        return (
          <div
            className="bar"
            ref={barRef}
            onPointerOver={onPointerOver}
            onPointerLeave={onPointerLeave}
          >
            {BAR_SIDES.map(side => (
              <div key={side} className={side === 'center' ? 'center' : 'side ' + side}>
                {layout[side].map((id, k) => item(id, k + (side === 'right' ? 2 : 0)))}
              </div>
            ))}

            <div ref={hlRef} className={'highlight ' + (hlOn ? 'on' : '')} />
            <div className={'highlight-tint ' + (hlOn ? 'on' : '')} />
          </div>
        );
      }

      /* ───────────────────────── window control ───────────────────────── */
      // The online Zebar library can be older than the installed app, so
      // look the window helpers up defensively.
      const tauriWin = () => widget?.tauriWindow || widget?.window?.tauri || null;

      async function setTopMost() {
        try {
          if (typeof widget?.setZOrder === 'function') return await widget.setZOrder('top_most');
          if (typeof widget?.window?.setZOrder === 'function')
            return await widget.window.setZOrder('top_most');
          await tauriWin()?.setAlwaysOnTop(true);
        } catch (err) {
          log('top-most failed: ' + (err?.message || err));
        }
      }

      // Full-size window geometry (physical px): captured at start, then
      // taken from the screen itself whenever that changes.
      const BAR_CSS_H = 50; // the bar window's height (zpack.json)
      // The scale of the full bar (with its menus) and of the pill
      // (Settings › Top bar / Pill › Scale; see shared/zoom.js): CSS zoom
      // via --bar-zoom / --pill-zoom. The window is as tall as the bigger
      // of the two needs (never less than 50 px).
      let BZ = scaleOf(getSettings(), 'barScale');
      let PZ = scaleOf(getSettings(), 'pillScale');
      const barCssH = () => BAR_CSS_H * Math.max(1, BZ, PZ);
      const applyZoomVars = () => {
        document.documentElement.style.setProperty('--bar-zoom', String(BZ));
        document.documentElement.style.setProperty('--pill-zoom', String(PZ));
      };
      applyZoomVars();
      let fullGeo = null;
      async function captureGeometry() {
        const t = tauriWin();
        if (!t) return null;
        try {
          const [pos, size, scale] = await Promise.all([
            t.outerPosition(),
            t.outerSize(),
            t.scaleFactor(),
          ]);
          fullGeo = { x: pos.x, y: pos.y, w: size.width, h: Math.max(size.height, Math.round(barCssH() * scale)), scale };
          winBox = { x: pos.x, y: pos.y, w: size.width, h: size.height };
          log('window ' + JSON.stringify(fullGeo));
        } catch (err) {
          log('could not read window size: ' + (err?.message || err));
        }
        return fullGeo;
      }

      // Where the window is now (physical px). Only moves/resizes that
      // actually change something are sent: each one can show a stale
      // frame for a moment.
      let winBox = null;
      async function placeWindow(x, y, w, h) {
        const t = tauriWin();
        const b = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
        const moved = !winBox || b.x !== winBox.x || b.y !== winBox.y;
        const sized = !winBox || b.w !== winBox.w || b.h !== winBox.h;
        winBox = b;
        if (moved) await t.setPosition({ type: 'Physical', x: b.x, y: b.y });
        if (sized) await t.setSize({ type: 'Physical', width: b.w, height: b.h });
      }

      // Fallback for when the helper isn't running (it normally clips the
      // window to the pill instead, which never moves anything): shrink
      // the window to just the pill.
      let shrunk = false;
      async function shrinkToPill() {
        const pill = document.querySelector('.mini');
        if (!fullGeo || !pill) throw new Error('no geometry');
        const s = fullGeo.scale;
        // its real on-screen size (the pill is zoomed, so offset sizes lie)
        const r = pill.getBoundingClientRect();
        const w = Math.ceil((r.width + 12) * s);
        const h = Math.ceil((r.bottom + 4) * s);
        await placeWindow(fullGeo.x + (fullGeo.w - w) / 2, fullGeo.y, w, h);
        shrunk = true;
      }

      async function growToFull() {
        if (!fullGeo) return;
        shrunk = false;
        await placeWindow(fullGeo.x, fullGeo.y, fullGeo.w, fullGeo.h);
      }

      const wait = ms => new Promise(r => setTimeout(r, ms));

      // While the bar folds away and the pill settles in, the window lets
      // every click through to what's underneath, so the top of the screen
      // is usable the moment the bar is gone (not once the pill has
      // finished settling, a second or so later).
      let passThrough = false;
      async function setPassThrough(on) {
        if (passThrough === on) return;
        passThrough = on;
        try {
          await tauriWin()?.setIgnoreCursorEvents(on);
        } catch (err) {
          log('click-through ' + (on ? 'on' : 'off') + ' failed: ' + (err?.message || err));
        }
      }

      /* Tray icons. Zebar sends every icon's picture again each time any tray
         icon or tooltip changes (Task Manager's redraws every second), and
         its client can turn each of those into a fresh picture that is never
         thrown away. Those piled up as gigabytes in WebView2's main process.
         Here each icon gets one picture, replaced only when it really
         changes, and the client's copies are let go right away. */
      const trayPics = new Map(); // icon id -> { sig, url }
      const picSig = bytes => {
        let h = 2166136261 >>> 0;
        const n = bytes.length;
        const step = n > 4096 ? Math.ceil(n / 4096) : 1;
        for (let i = 0; i < n; i += step) h = Math.imul(h ^ bytes[i], 16777619) >>> 0;
        return n + ':' + h;
      };
      function steadyTray(tray) {
        if (!tray || !Array.isArray(tray.icons)) return tray;
        const live = new Set();
        const icons = tray.icons.map(icon => {
          const bytes = icon.iconBytes;
          if (!bytes || !bytes.length) return icon;
          live.add(icon.id);
          const sig = picSig(bytes);
          let pic = trayPics.get(icon.id);
          if (!pic || pic.sig !== sig) {
            if (pic) URL.revokeObjectURL(pic.url);
            pic = { sig, url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' })) };
            trayPics.set(icon.id, pic);
          }
          if (icon.iconUrl && icon.iconUrl !== pic.url) {
            try { URL.revokeObjectURL(icon.iconUrl); } catch {}
          }
          const { iconBytes, iconBlob, ...rest } = icon;
          return { ...rest, iconUrl: pic.url };
        });
        for (const [id, pic] of trayPics)
          if (!live.has(id)) {
            URL.revokeObjectURL(pic.url);
            trayPics.delete(id);
          }
        return { ...tray, icons };
      }
      // Only hand React a new tray when something visible changed, so the bar
      // doesn't redraw on every tooltip tick.
      let lastTray = null, lastTrayKey = '';
      function trayFrom(raw) {
        const t = steadyTray(raw);
        if (!t || !Array.isArray(t.icons)) return t;
        const key = t.icons.map(i => i.id + '|' + i.iconUrl + '|' + (i.tooltip || '')).join('\n');
        if (key === lastTrayKey && lastTray) return { ...lastTray, ...t, icons: lastTray.icons };
        lastTrayKey = key;
        lastTray = t;
        return t;
      }

      /* Tray icons from our helper, which reads the tray itself and only
         reports real changes (Zebar's tray watcher re-sent every icon's
         picture on every tiny update, dozens of times a second). Asked
         about twice a second while the full bar is open, rarely otherwise;
         each picture is fetched once. If the helper can't read the tray,
         Zebar's tray watcher is used instead. */
      function useTray(ready, active) {
        const [tray, setTray] = useState(null);
        const [fallback, setFallback] = useState(false);
        // with more than one screen, only the main screen's bar reads the
        // tray; the others ("guests") show what it sends over and pass
        // their clicks back to it
        const [guest, setGuest] = useState(false);
        const lastSent = useRef(null);
        const ver = useRef(0);
        const pics = useRef({});
        const activeRef = useRef(active);
        const kick = useRef(null);
        const actions = useMemo(() => {
          const act = action => id =>
            guestRef.current ? channel?.postMessage({ type: 'tray-act', id, action }) : helper('trayact', { id, action });
          return {
            onLeftClick: act('left'),
            onRightClick: act('right'),
            onMiddleClick: act('middle'),
            onLeftDoubleClick: act('double'),
            onHoverEnter: act('enter'),
            onHoverLeave: act('leave'),
            onHoverMove: act('move'),
          };
        }, []);
        const guestRef = useRef(false);
        guestRef.current = guest;
        useEffect(() => {
          activeRef.current = active;
          if (active) kick.current?.();
        }, [active]);
        // host: share the tray with the other screens' bars, and do their clicks
        useEffect(() => {
          if (!channel) return;
          const on = e => {
            const m = e.data;
            if (!m) return;
            if (m.type === 'tray-state' && guestRef.current) setTray({ icons: m.icons || [], ...actions });
            else if (m.type === 'tray-ask' && !guestRef.current && lastSent.current) channel.postMessage(lastSent.current);
            else if (m.type === 'tray-act' && !guestRef.current && ready) helper('trayact', { id: m.id, action: m.action }).catch(() => {});
          };
          channel.addEventListener('message', on);
          return () => channel.removeEventListener('message', on);
        }, [ready]);
        useEffect(() => {
          if (guest) channel?.postMessage({ type: 'tray-ask' });
        }, [guest]);
        useEffect(() => {
          if (!ready || fallback || guest) return;
          let alive = true;
          let timer = null;
          const tick = async () => {
            clearTimeout(timer);
            try {
              const r = await helper('tray', { since: ver.current });
              if (!alive) return;
              if (r && r.error === 'elsewhere') {
                log('tray: shown from the main screen\'s bar');
                setGuest(true);
                return;
              }
              if (r && r.error) {
                log('tray: our tray reader is unavailable (' + (r.status || r.error) + '); using Zebar\'s');
                setFallback(true);
                return;
              }
              if (r && r.pending) {
                if (alive) timer = setTimeout(tick, 500);
                return;
              }
              if (r && r.ok && !r.same) {
                const list = r.icons || [];
                const need = [...new Set(list.map(i => i.img))].filter(k => !pics.current[k]);
                if (need.length) {
                  const got = await helper('traypics', { keys: need }).catch(() => null);
                  if (got && !got.error) Object.assign(pics.current, got);
                }
                if (!alive) return;
                const used = new Set(list.map(i => i.img));
                for (const k in pics.current) if (!used.has(k)) delete pics.current[k];
                // only call this version seen once every picture arrived
                if (list.every(i => pics.current[i.img])) ver.current = r.v;
                const st = (window.__pkStats = window.__pkStats || {});
                st.tray = (st.tray || 0) + 1;
                const icons = list.filter(i => pics.current[i.img]).map(i => ({ id: i.id, key: i.key, tooltip: i.tooltip, iconUrl: pics.current[i.img] }));
                setTray({ icons, ...actions });
                lastSent.current = { type: 'tray-state', icons };
                channel?.postMessage(lastSent.current);
              }
            } catch {}
            if (alive) timer = setTimeout(tick, activeRef.current ? 600 : 4000);
          };
          kick.current = tick;
          tick();
          return () => {
            alive = false;
            kick.current = null;
            clearTimeout(timer);
          };
        }, [ready, fallback, guest]);
        // fallback: Zebar's own tray watcher, with the leak guards above
        useEffect(() => {
          if (!fallback) return;
          let prov = null;
          let pending = null;
          let latest = null;
          try {
            prov = zebar.createProvider({ type: 'systray' });
            prov.onOutput(o => {
              latest = trayFrom(o);
              if (pending) return;
              pending = setTimeout(() => {
                pending = null;
                setTray(latest);
              }, 250);
            });
          } catch (e) {
            log('tray: Zebar tray unavailable too: ' + (e?.message || e));
          }
          return () => {
            clearTimeout(pending);
            try { prov?.stop?.(); } catch {}
          };
        }, [fallback]);
        return tray;
      }

      /* ───────────────────────── app: mini ⇄ full ───────────────────────── */
      // modes: full → collapsing → mini → expanding → full
      function App() {
        const [output, setOutput] = useState(readOutput);
        const pendingOut = useRef(null);
        const outBehind = useRef(false);
        // on battery, a few always-running animations go lighter
        const battState = output.battery?.state;
        useEffect(() => setOnBattery(battState === 'discharging' || battState === 'empty'), [battState]);
        useEffect(() => {
          window.__pkStats = window.__pkStats || {};
          let lastMedia = providers.outputMap.media;
          let lastBatt = providers.outputMap.battery;
          providers.onOutput(() => {
            const st = window.__pkStats;
            st.updates = (st.updates || 0) + 1;
            // While only the pill shows, only what the pill shows (the song,
            // and the battery for its power reading) is worth a redraw; the
            // rest is picked up when the bar comes out.
            const o = providers.outputMap;
            if (modeRef.current === 'mini' && o.media === lastMedia && o.battery === lastBatt) {
              outBehind.current = true;
              st.skipped = (st.skipped || 0) + 1;
              return;
            }
            lastMedia = o.media;
            lastBatt = o.battery;
            outBehind.current = false;
            // redraw at most 4 times a second
            if (pendingOut.current) return;
            pendingOut.current = setTimeout(() => {
              pendingOut.current = null;
              setOutput(readOutput());
            }, 250);
          });
        }, []);

        const { app, zone, ready, lang, bright, game, blackout, monitor } = useWatcher();
        // the main screen's bar is the one that shows notification cards and
        // answers the search's media buttons (with more than one screen,
        // there's a bar on each)
        const monitorRef = useRef(null);
        monitorRef.current = monitor;
        const isMain = () => monitorRef.current?.primary !== false;

        // The pill can be hidden by hand, and hides itself while a game is
        // in front.
        const [hideMini, setHideMini] = useState(() => {
          try {
            return localStorage.getItem('retro-hide-mini') === '1';
          } catch {
            return false;
          }
        });
        const toggleHideMini = () =>
          setHideMini(h => {
            try {
              localStorage.setItem('retro-hide-mini', h ? '0' : '1');
            } catch {}
            return !h;
          });
        // (blacked out: the pill stays away instead of fighting the black
        // screen for the top spot, which made it blink)
        const pillHidden = hideMini || game || blackout;
        const pillHiddenRef = useRef(pillHidden);
        pillHiddenRef.current = pillHidden;
        const gameRef = useRef(game);
        gameRef.current = game;
        useEffect(() => {
          log('game in front: ' + game);
          if (isMainRef.current()) channel?.postMessage({ type: 'pk-game', on: !!game });
        }, [game]);

        // Wi-Fi / Bluetooth state for the bar icons.
        const [status, setStatus] = useState(null);
        const pollStatus = useCallback(() => {
          helper('status')
            .then(s => s && !s.error && setStatus(s))
            .catch(() => {});
        }, []);


        // Dropdown menus.
        const [menu, setMenu] = useState(null); // { id, x }
        const menuRef = useRef(null);
        menuRef.current = menu;
        const menuLeaveTimer = useRef(null);
        const toggleMenu = (id, el) => {
          const r = el.getBoundingClientRect();
          setMenu(m => (m?.id === id ? null : { id, x: r.left + r.width / 2 }));
        };
        const closeMenu = () => setMenu(null);
        // Grow the window to fit the open menu (0 = back to bar height).
        const menuHeight = async cssPx => {
          if (!fullGeo || modeRef.current !== 'full') return;
          const h = Math.max(fullGeo.h, Math.ceil(cssPx * fullGeo.scale));
          try {
            await placeWindow(fullGeo.x, fullGeo.y, fullGeo.w, h);
          } catch (err) {
            log('menu resize failed: ' + (err?.message || err));
          }
        };
        useEffect(() => {
          const key = e => e.key === 'Escape' && closeMenu();
          const blur = () => closeMenu();
          window.addEventListener('keydown', key);
          window.addEventListener('blur', blur);
          return () => {
            window.removeEventListener('keydown', key);
            window.removeEventListener('blur', blur);
          };
        }, []);
        // When a menu closes, tuck the bar away if the cursor has left.
        useEffect(() => {
          if (!menu && !hovering.current && modeRef.current === 'full')
            scheduleClose(SETTINGS.hideDelay + 300);
        }, [menu]);
        const [mode, setModeState] = useState('full');
        // the boot animation, once, when the bar starts (if it's on)
        const [booting, setBooting] = useState(() => getSettings().bootAnimation !== false);
        useEffect(() => {
          if (!booting) return;
          const t = setTimeout(() => setBooting(false), BOOT_MS + 900);
          return () => clearTimeout(t);
        }, []);
        const barOut = mode === 'full' || mode === 'expanding';
        const tray = useTray(ready, barOut);
        // Wi-Fi / Bluetooth icons: only looked at while the bar is out (the
        // pill doesn't show them), and straight away when it comes out
        useEffect(() => {
          if (!ready || !barOut) return;
          pollStatus();
          const t = setInterval(pollStatus, 12000);
          return () => clearInterval(t);
        }, [ready, barOut]);
        const trayOutput = useMemo(() => ({ ...output, systray: tray }), [output, tray]);
        const modeRef = useRef('full');
        const setMode = m => {
          modeRef.current = m;
          setModeState(m);
          // coming out: catch up on what was skipped while it was the pill
          if (m !== 'mini' && outBehind.current) {
            outBehind.current = false;
            setOutput(readOutput());
          }
          // the notification center floats in under the clock while the
          // full bar is out (not during the start-up preview)
          channel?.postMessage({ type: 'bar-mode', mode: m, intro: Date.now() < introEnds.current, main: isMainRef.current(), title: WINDOW_TITLE });
        };
        // See-through bars: glass under the band, sliding with it (same
        // timing as .bar in styles.css; see shared/glass.js)
        const seeThrough = !!useSettingsNow().seeThrough;
        useEffect(() => {
          glass.reset(); // a (re)started helper knows nothing yet
        }, [ready]);
        useEffect(() => {
          if (!ready || !helperPort) return;
          if (!seeThrough) return glass.off();
          const cs = getComputedStyle(document.documentElement);
          // (the band is zoomed: its on-screen height)
          const band = (parseFloat(cs.getPropertyValue('--band')) || 26) * BZ;
          const fade = (parseFloat(cs.getPropertyValue('--fade')) || 24) * BZ;
          const on = mode === 'full';
          const at = { x: 0, y: 0, w: window.innerWidth, h: band };
          const away = { ...at, y: -(band + fade) }; // the bar slides up by its own height
          glass.set('band', on, on ? at : away, { from: away, ms: on ? 480 : 320, ease: on ? EASE.bar : EASE.out });
        });
        // while the cursor is over the notifications, the bar stays out
        const centerHover = useRef(false);
        const centerRect = useRef(null);
        const centerWatch = useRef(null);
        // If "the cursor left the notifications" never arrives (a menu or
        // another window grabbed the mouse), check where the cursor really
        // is instead of staying open forever.
        const watchCenter = () => {
          clearInterval(centerWatch.current);
          let misses = 0;
          centerWatch.current = setInterval(async () => {
            const r = centerRect.current;
            if (!centerHover.current || !r || !helperPort) return clearInterval(centerWatch.current);
            const c = await helper('cursor').catch(() => null);
            if (!c || !Number.isFinite(c.x)) return;
            const m = 24;
            const inside = c.x >= r.x - m && c.x <= r.x + r.w + m && c.y >= r.y - m && c.y <= r.y + r.h + m;
            misses = inside ? 0 : misses + 1;
            if (misses >= 2) {
              log('cursor left the notifications without a leave event');
              centerHover.current = false;
              clearInterval(centerWatch.current);
              if (modeRef.current === 'full' && !hovering.current) scheduleClose(SETTINGS.hideDelay);
            }
          }, 700);
        };
        useEffect(() => () => clearInterval(centerWatch.current), []);
        useEffect(() => {
          if (!channel) return;
          const on = e => {
            const t = e.data?.type;
            if (t === 'center-hover') {
              centerHover.current = !!e.data.on;
              if (e.data.rect) centerRect.current = e.data.rect;
              if (e.data.on) watchCenter();
              else clearInterval(centerWatch.current);
              if (!e.data.on && modeRef.current === 'full' && !hovering.current) scheduleClose(SETTINGS.hideDelay);
            } else if (t === 'bar-mode?') {
              channel.postMessage({ type: 'bar-mode', mode: modeRef.current, intro: Date.now() < introEnds.current, main: isMainRef.current(), title: WINDOW_TITLE });
            } else if (t === 'pk-game?') {
              if (isMainRef.current()) channel.postMessage({ type: 'pk-game', on: !!gameRef.current });
            } else if (t === 'helper-call') {
              // The settings and tour windows have no helper of their own:
              // the main bar runs these few things for them.
              if (!isMainRef.current()) return;
              const reply = r => channel.postMessage({ type: 'helper-reply', req: e.data.req, ...r });
              if (!SETTINGS_HELPER_CMDS.includes(e.data.cmd)) return reply({ error: 'not allowed' });
              const from = PK_WINDOWS[e.data.from] ? e.data.from : 'settings';
              // (a window's glass is always under that window itself, and
              // each moves only its own window)
              let args = { ...(e.data.args || {}) };
              if (e.data.cmd === 'backdrop') args.owner = PK_WINDOWS[from];
              if (e.data.cmd === 'settingswin') {
                if (from === 'settings') delete args.win;
                else args.win = from;
              }
              // a picture or video for feedback: its bytes, straight to the
              // helper (see Feedback.Receive)
              if (e.data.cmd === 'fbupload') {
                if (from !== 'feedback' || !(args.blob instanceof Blob) || !helperPort) return reply({ error: 'not allowed' });
                fetch(`http://127.0.0.1:${helperPort}/${HELPER_TOKEN}/upload?name=${encodeURIComponent(String(args.name || 'file'))}`, { method: 'POST', body: args.blob })
                  .then(r => r.json())
                  .then(result => reply({ result }))
                  .catch(err => reply({ error: String(err?.message || err) }));
                return;
              }
              helper(e.data.cmd, args)
                .then(result => reply({ result }))
                .catch(err => reply({ error: String(err?.message || err) }));
            } else if (t === 'pill-notif') {
              takeNotifs.current(e.data);
            } else if (t === 'media-cmd') {
              // the search's Next / Previous / Pause/Play: the same as the
              // bar's own media buttons (done once: by the main screen's bar)
              if (!isMainRef.current()) return;
              const m = mediaRef.current;
              const fn = m && { next: m.next, prev: m.previous, playpause: m.togglePlayPause }[e.data.cmd];
              let ok = false;
              if (typeof fn === 'function') {
                try {
                  Promise.resolve(fn.call(m)).catch(err => log('media ' + e.data.cmd + ' failed: ' + (err?.message || err)));
                  ok = true;
                } catch (err) {
                  log('media ' + e.data.cmd + ' failed: ' + (err?.message || err));
                }
              }
              channel?.postMessage({ type: 'media-cmd-ack', req: e.data.req, ok, playing: !!m?.currentSession });
            }
          };
          channel.addEventListener('message', on);
          return () => channel.removeEventListener('message', on);
        }, []);
        const isMainRef = useRef(() => true);
        const mediaRef = useRef(null);
        mediaRef.current = output.media;
        const takeNotifs = useRef(m => channel?.postMessage({ type: 'pill-notif-ack', req: m.req, ok: false }));
        const [opens, setOpens] = useState(0); // remounts bar → replays entrance
        const [canShrink, setCanShrink] = useState(false);
        const hovering = useRef(false);
        const hideTimer = useRef(null);
        const showTimer = useRef(null);
        const retryTimer = useRef(null);
        const busy = useRef(false);
        // (the bar shows a little longer after the boot animation)
        const introEnds = useRef(Date.now() + SETTINGS.introDuration + (getSettings().bootAnimation !== false ? BOOT_MS : 0));

        useEffect(() => {
          document.getElementById('boot')?.remove();
          log('started');
          setTopMost();
          captureGeometry().then(g => setCanShrink(!!g));
        }, []);

        // Pill stepping aside: it fades out and lets clicks through until
        // the cursor moves away.
        const [pillAway, setPillAway] = useState(false);
        const pillAwayRef = useRef(false);
        const pillTimer = useRef(null);
        const settling = useRef(false); // the pill is still animating in
        const settleTimer = useRef(null);

        // The one place that decides which part of the (never-moving)
        // window catches the mouse: all of it while the bar is out, just
        // the pill in pill mode, nothing while the pill is away or hidden.
        const regionKey = useRef('');
        // the notification sheet hanging from the band's right end (its
        // width, 0 when it's away): see notify. The band's edge line leaves
        // a gap there (see --nc-gap in styles.css).
        const sheetW = useRef(0);
        useEffect(() => {
          if (!channel) return;
          const on = e => {
            const d = e.data || {};
            if (d.type !== 'center') return;
            const w = isMainRef.current() && d.open ? Math.max(0, Number(d.w) || 0) : 0;
            if (w === sheetW.current) return;
            sheetW.current = w;
            document.documentElement.style.setProperty('--nc-gap', w + 'px');
            applyRegionRef.current?.();
          };
          channel.addEventListener('message', on);
          return () => channel.removeEventListener('message', on);
        }, []);
        const applyRegionRef = useRef(null);
        const pillFitW = useRef(0); // the pill's size while it glides to a new one
        const pillFitH = useRef(0);
        const applyRegion = () => {
          if (!helperPort) return;
          const m = modeRef.current;
          let args;
          if (m !== 'mini' || settling.current || shrunk) {
            args = { x: 0, y: 0, w: -1, h: -1, r: 0 };
            // all of it, but not where the notification sheet hangs below the
            // band (the clear part of this window lies over its top)
            const sw = sheetW.current;
            if (sw > 0 && m !== 'mini' && !shrunk) {
              const s = window.devicePixelRatio || 1;
              const band = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--band')) || 26) * BZ;
              Object.assign(args, { cx: Math.floor((window.innerWidth - sw) * s), cy: Math.round(band * s), cw: Math.ceil(sw * s) + 2, ch: 100000 });
            }
          }
          else if (pillAwayRef.current || pillHiddenRef.current) args = { x: 0, y: 0, w: 0, h: 0, r: 0 };
          else {
            const pill = document.querySelector('.mini');
            if (!pill) return;
            // measure the pill's real size, not how it's drawn mid-animation
            // (it comes back scaled down, which used to clip its edges)
            const t = pill.getBoundingClientRect();
            const z = parseFloat(getComputedStyle(pill).zoom) || 1; // pill size setting
            // (while it glides to a new size, the larger of the two counts)
            const w0 = Math.max(pill.offsetWidth, pillFitW.current) * z, h0 = Math.max(pill.offsetHeight, pillFitH.current) * z;
            let top = 0;
            for (let el = pill; el; el = el.offsetParent) top += el.offsetTop;
            const r = { left: t.left + t.width / 2 - w0 / 2, top: top * z, width: w0, height: h0 };
            const s = window.devicePixelRatio || 1;
            const pad = 3;
            args = {
              x: Math.max(0, Math.floor((r.left - pad) * s)),
              y: Math.max(0, Math.floor((r.top - pad) * s)),
              w: Math.ceil((r.width + pad * 2) * s),
              h: Math.ceil((r.height + pad * 2) * s),
              // (rounded like the pill: fully round, or a card's corners)
              r: Math.round((Math.min(r.height / 2, (parseFloat(getComputedStyle(pill).borderTopLeftRadius) || 999) * z) + pad) * s),
            };
          }
          const key = JSON.stringify(args);
          if (key === regionKey.current) return;
          regionKey.current = key;
          helper('region', args).catch(() => (regionKey.current = ''));
          if (args.w > 0) {
            lastPillArgs.current = args;
            reportSpan(args);
          }
        };
        applyRegionRef.current = applyRegion;
        // Tell the helper which stretch of the top edge opens the bar: either
        // the user's chosen % of the screen width (centred), or around the pill
        // when set to Auto (0).
        const spanKey = useRef('');
        const winX = useRef(null);
        const lastPillArgs = useRef(null);
        const reportSpan = async a => {
          try {
            if (winX.current == null) winX.current = (await tauriWin()?.outerPosition())?.x ?? 0;
          } catch {
            winX.current = 0;
          }
          const s = window.devicePixelRatio || 1;
          const pct = num(getSettings().barTriggerWidth, 0, 100, 0);
          const near = Math.round((26 + 24 + 40) * BZ * s);
          let l = 0;
          let r = 0;
          if (pct > 0) {
            const monX = monitorRef.current?.x ?? winX.current;
            const monW = monitorRef.current?.w || Math.round(window.innerWidth * s);
            const mid = monX + monW / 2;
            const half = (monW * pct) / 200;
            l = Math.round(mid - half);
            r = Math.round(mid + half);
          } else if (a && a.w > 0) {
            const room = 40 * s;
            const mid = winX.current + a.x + a.w / 2;
            const half = Math.max(a.w / 2 + room, 130 * s);
            l = Math.round(mid - half);
            r = Math.round(mid + half);
          }
          const span = { l, r, near };
          const k = span.l + ':' + span.r + ':' + span.near;
          if (k === spanKey.current) return;
          spanKey.current = k;
          helper('barspan', span).catch(() => (spanKey.current = ''));
        };
        // a restarted helper: put the clipping back
        useEffect(() => {
          if (!ready) return;
          regionKey.current = '';
          spanKey.current = '';
          applyRegion();
          reportSpan(lastPillArgs.current);
          // (the bar folded away before the helper was up: room for cards now)
          if (modeRef.current === 'mini' && !settling.current) setTall(true);
        }, [ready]);

        const hidePill = () => {
          // only while it's really just the pill (not while opening)
          if (pillAwayRef.current || modeRef.current !== 'mini' || busy.current) return;
          pillAwayRef.current = true;
          setPillAway(true);
          clearTimeout(pillTimer.current);
          pillTimer.current = setTimeout(applyRegion, 140);
        };
        const restorePill = () => {
          clearTimeout(pillTimer.current);
          if (!pillAwayRef.current) return;
          pillAwayRef.current = false;
          setPillAway(false);
          applyRegion();
          pillTimer.current = setTimeout(applyRegion, 350); // once it has settled
        };

        const open = async () => {
          clearTimeout(hideTimer.current);
          showTimer.current = null;
          if (modeRef.current !== 'mini' || busy.current) return;
          busy.current = true;
          setPassThrough(false);
          try {
          // Switch out of pill mode *first*: bringing the pill back under
          // the cursor must not count as "hovering the pill" and hide it.
          setMode('expanding'); // pill fades out
          // rebuild the bar now, while it's still tucked away above the
          // screen, so it visibly slides down instead of just appearing
          setOpens(o => o + 1);
          clearTimeout(pillTimer.current);
          clearTimeout(settleTimer.current);
          settling.current = false;
          pillAwayRef.current = false;
          setPillAway(false);
          // a card was showing: it goes, and the window back to bar height
          // (the whole window catches the mouse while the bar is out)
          dropStages();
          if (tall.current) await setTall(false);
          applyRegion(); // whole window
          await wait(120);
          if (shrunk)
            try {
              await growToFull();
            } catch (err) {
              log('grow failed: ' + (err?.message || err));
            }
          // let the resized window paint the hidden bar first
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          setMode('full'); // bar slides down
          setTopMost();
          } catch (err) {
            log('open failed: ' + (err?.message || err));
            setMode('full');
          } finally {
            busy.current = false;
          }
        };

        const close = async () => {
          if (modeRef.current !== 'full' || busy.current) return;
          busy.current = true;
          try {
          setMenu(null);
          setMode('collapsing'); // bar slides up
          setPassThrough(true); // …and stops catching clicks right away
          await wait(340);
          try {
            // back to bar height if a menu had made it taller
            if (fullGeo) await placeWindow(fullGeo.x, fullGeo.y, fullGeo.w, fullGeo.h);
            if (!helperPort) await shrinkToPill(); // no helper to clip with
            // the pill animates in over the whole (clear) window, then the
            // window is clipped to it, so nothing ever cuts into it
            settling.current = true;
            setMode('mini'); // pill fades in
            clearTimeout(settleTimer.current);
            settleTimer.current = setTimeout(() => {
              settling.current = false;
              applyRegion();
              // room under the pill for its cards (the window is see-through
              // and only the pill catches the mouse, so the extra height is
              // invisible); back to bar height when the bar comes out
              setTall(true).then(() => {
                if (stageQueue.current.length && modeRef.current === 'mini') nextStage();
              });
              // clipped to the pill now: the pill catches the mouse again
              if (modeRef.current === 'mini') setTimeout(() => modeRef.current === 'mini' && setPassThrough(false), 60);
            }, 600);
          } catch (err) {
            log('shrink failed, staying full: ' + (err?.message || err));
            setCanShrink(false);
            setMode('full');
            setPassThrough(false);
          }
          } finally {
            busy.current = false;
          }
        };

        // settings changed (here or in another widget): redraw, and follow
        // "tuck the top bar away", trigger width and notification mute right away
        const [, setSettingsVer] = useState(0);
        useEffect(
          () =>
            onSettings((n, b) => {
              setSettingsVer(v => v + 1);
              if (n.barAutoHide !== b.barAutoHide) {
                if (!n.barAutoHide && modeRef.current === 'mini') open();
                else if (n.barAutoHide && modeRef.current === 'full' && !hovering.current && !menuRef.current) scheduleClose(SETTINGS.hideDelay + 300);
              }
              if (n.barTriggerWidth !== b.barTriggerWidth && helperPort) {
                spanKey.current = '';
                reportSpan(lastPillArgs.current);
              }
              if (n.notifsMuted && !b.notifsMuted) {
                stageQueue.current = stageQueue.current.filter(x => x.kind !== 'notif');
                if (stageRef.current?.kind === 'notif') endStage();
              }
            }),
          [],
        );

        const canHide = () => SETTINGS.autoHide && canShrink;
        const canHideRef = useRef(canHide);
        canHideRef.current = canHide;

        const scheduleClose = delay => {
          clearTimeout(hideTimer.current);
          delay = Math.max(delay, introEnds.current - Date.now());
          hideTimer.current = setTimeout(() => {
            if (!canHideRef.current()) return;
            if (hovering.current || isDragging() || menuRef.current || centerHover.current)
              return scheduleClose(delay);
            // mid-animation: try again shortly rather than never
            if (busy.current) return scheduleClose(200);
            close();
          }, delay);
        };

        // Show the full bar briefly on start, then tuck it away. Without
        // the cursor watcher we can't detect the top edge, but hovering the
        // pill still opens it, so tucking away is still safe.
        useEffect(() => {
          if (canShrink) scheduleClose(SETTINGS.introDuration);
        }, [canShrink]);

        // Cursor resting on the top edge opens it; wandering off closes it.
        useEffect(() => {
          clearTimeout(showTimer.current);
          clearInterval(retryTimer.current);
          if (zone === 'out' && pillAwayRef.current) restorePill();
          // (in a game the top edge brings nothing out: the helper doesn't
          // even report it then, this is just to be sure)
          if (zone === 'top' && mode === 'mini' && !gameRef.current) {
            showTimer.current = setTimeout(open, SETTINGS.revealDelay);
            // Keep trying while the cursor stays on the edge, in case an
            // attempt was skipped (e.g. something else was mid-animation).
            retryTimer.current = setInterval(() => {
              if (modeRef.current === 'mini' && !showTimer.current && !gameRef.current) open();
              else clearInterval(retryTimer.current);
            }, 300);
          } else if (zone === 'out' && mode === 'full') {
            hovering.current = false;
            scheduleClose(SETTINGS.hideDelay + 300);
          }
        }, [zone, mode]);

        // a game came to the front while the bar was out: tuck it away
        // (scheduleClose still waits while you're on it or a menu is open)
        useEffect(() => {
          if (!game) return;
          clearTimeout(showTimer.current);
          showTimer.current = null;
          clearInterval(retryTimer.current);
          if (modeRef.current === 'full') scheduleClose(SETTINGS.hideDelay);
        }, [game]);

        // Hovering the bar keeps it open. Hovering the pill makes it step
        // aside: it fades out and lets clicks through until the cursor
        // moves away (only the top edge opens the full bar).
        useEffect(() => {
          const root = document.documentElement;
          const enter = e => {
            if (modeRef.current === 'mini') {
              // (a card on show stays put: it's there to be clicked)
              if (stageRef.current) return;
              // Only the pill itself hides the pill. Right after the bar
              // collapses the whole strip still catches the mouse for a
              // moment, and touching it anywhere used to hide the pill.
              const pill = document.querySelector('.mini');
              const r = pill && pill.getBoundingClientRect();
              const m = 2;
              if (r && e && Number.isFinite(e.clientX) && e.clientX >= r.left - m && e.clientX <= r.right + m && e.clientY >= r.top - m && e.clientY <= r.bottom + m)
                hidePill();
              return;
            }
            hovering.current = true;
            clearTimeout(hideTimer.current);
            clearTimeout(menuLeaveTimer.current);
          };
          const leave = () => {
            hovering.current = false;
            // (Don't touch the top-edge open timer here: the pill hiding
            // itself also counts as "leaving" and used to cancel it.)
            // Moving off an open menu closes it after a moment.
            clearTimeout(menuLeaveTimer.current);
            if (menuRef.current)
              menuLeaveTimer.current = setTimeout(() => {
                if (!hovering.current && !isDragging()) setMenu(null);
              }, 700);
            if (modeRef.current === 'full') scheduleClose(SETTINGS.hideDelay);
          };
          root.addEventListener('mouseenter', enter);
          root.addEventListener('mousemove', enter);
          root.addEventListener('mouseleave', leave);
          return () => {
            root.removeEventListener('mouseenter', enter);
            root.removeEventListener('mousemove', enter);
            root.removeEventListener('mouseleave', leave);
          };
        }, []);

        // Hidden pill (by hand or in a game): fade it out, then clip the
        // window so it can't be hit.
        useEffect(() => {
          if (mode !== 'mini') return;
          const t = setTimeout(applyRegion, pillHidden ? 280 : 0);
          return () => clearTimeout(t);
        }, [pillHidden, mode]);

        // Keep the pill window hugging the pill when its content changes
        // (a new song title, the clock, the battery, a notification card).
        // Every size change is animated: the pill's content takes its new
        // place at once, centred where it will end up, and the pill's edges
        // glide out (or in) around it, so nothing jumps.
        useEffect(() => {
          if (mode !== 'mini') return;
          const pill = document.querySelector('.mini');
          let t;
          let lastW = pill.offsetWidth;
          let lastH = pill.offsetHeight;
          const refit = () => {
            if (modeRef.current !== 'mini' || busy.current) return;
            if (shrunk) shrinkToPill().catch(() => {});
            else applyRegion();
          };
          let morph = null;
          const st = pill.style;
          // where each part (song, battery, clock…) sits, from the pill's
          // centre, so they can slide from there to their new places
          const where = new WeakMap();
          const parts = () => [...pill.querySelectorAll(':scope > .mini-content > .mini-part')];
          const note = () => parts().forEach(el => where.set(el, el.offsetLeft - pill.offsetWidth / 2));
          const unslide = () => parts().forEach(el => (el.style.translate = el.style.transition = ''));
          note();
          const clear = () => {
            pill.classList.remove('morphing');
            st.width = st.height = st.transition = '';
          };
          const stopMorph = () => {
            clearTimeout(morph);
            morph = null;
            pillFitW.current = pillFitH.current = 0;
            clear();
            unslide();
          };
          const ease = '300ms cubic-bezier(0.2, 0.8, 0.2, 1)';
          const glide = (fw, fh, tw, th) => {
            clearTimeout(morph);
            pillFitW.current = Math.max(fw, tw);
            pillFitH.current = Math.max(fh, th);
            // growing: the visible area takes the new size first (measured
            // now, before anything is drawn), so the edges are never cut;
            // shrinking: it follows once the pill has shrunk
            if (tw > fw || th > fh) refit();
            pill.classList.add('morphing');
            st.transition = 'none';
            st.width = fw + 'px';
            st.height = fh + 'px';
            // the parts start where they were and slide to their new places
            const moved = [];
            for (const el of parts()) {
              const was = where.get(el);
              const dx = was == null ? 0 : was - (el.offsetLeft - pill.offsetWidth / 2);
              el.style.transition = 'none';
              el.style.translate = Math.abs(dx) > 0.5 ? dx + 'px 0' : '';
              if (Math.abs(dx) > 0.5) moved.push(el);
            }
            void pill.offsetWidth;
            for (const el of moved) {
              el.style.transition = 'translate ' + ease;
              el.style.translate = '';
            }
            st.transition =
              'opacity var(--med) var(--ease), transform var(--slow) var(--spring), filter var(--med) var(--ease), border-radius ' + ease + ', width ' + ease + ', height ' + ease;
            st.width = tw + 'px';
            st.height = th + 'px';
            morph = setTimeout(() => {
              // where it really should be now (its content may have changed
              // again meanwhile): glide on to that instead of jumping
              unslide();
              note(); // (where the parts are on screen right now)
              clear();
              const nw = pill.offsetWidth;
              const nh = pill.offsetHeight;
              lastW = nw;
              lastH = nh;
              if (Math.abs(nw - tw) > 1 || Math.abs(nh - th) > 1) return glide(tw, th, nw, nh);
              unslide();
              note();
              morph = null;
              pillFitW.current = pillFitH.current = 0;
              refit();
            }, 330);
          };
          const ro = new ResizeObserver(() => {
            if (morph) return; // our own animation
            const w = pill.offsetWidth;
            const h = pill.offsetHeight;
            const fw = lastW;
            const fh = lastH;
            lastW = w;
            lastH = h;
            clearTimeout(t);
            if ((Math.abs(w - fw) < 2 && Math.abs(h - fh) < 2) || shrunk || pillHiddenRef.current || pillAwayRef.current) {
              note();
              t = setTimeout(refit, w > fw || h > fh ? 0 : 150);
              return;
            }
            glide(fw, fh, w, h);
          });
          ro.observe(pill);
          return () => {
            ro.disconnect();
            clearTimeout(t);
            stopMorph();
          };
        }, [mode]);

        /* ---- the pill's bigger cards: notifications and the new song ----
           The notifications widget offers each new notification here first;
           while the pill is showing, it becomes a card for a few seconds
           (click it to open, hover to keep it) instead of a pop-up. A new
           song gets one too. The window grows taller for the card first
           (it's see-through and lets clicks through outside the pill), and
           goes back once the pill is small again. */
        const [stage, setStage] = useState(null);
        const stageRef = useRef(null);
        const stageQueue = useRef([]);
        const stageTimer = useRef(null);
        const stageHover = useRef(false);
        const tall = useRef(false);
        const TALL_CSS = 150;
        const canTakeOver = () =>
          modeRef.current === 'mini' && !pillHiddenRef.current && !shrunk && !busy.current && !!fullGeo && !!helperPort;
        const tallPx = () => (fullGeo ? Math.max(fullGeo.h, Math.ceil(TALL_CSS * PZ * fullGeo.scale)) : 0);
        const setTall = async (on, force) => {
          if (!fullGeo || (on === tall.current && !force)) return;
          if (on && (shrunk || !helperPort || modeRef.current !== 'mini')) return;
          tall.current = on;
          try {
            if (force) winBox = null; // (re-send even if it looks the same)
            await placeWindow(fullGeo.x, fullGeo.y, fullGeo.w, on ? tallPx() : fullGeo.h);
          } catch (err) {
            log('pill card: resize failed: ' + (err?.message || err));
          }
        };
        const putStage = st => {
          stageRef.current = st;
          setStage(st);
        };
        const armStage = st => {
          clearTimeout(stageTimer.current);
          // (a finished timer's card stays a good while: it's ringing)
          const ms =
            st.kind === 'timer' ? 45000
            : st.kind === 'opening' ? 20000
            : st.kind === 'updating' ? 15 * 60000
            : st.kind === 'notif' ? num(getSettings().popupSeconds, 2, 30, 6) * 1000
            : num(getSettings().pillCardSeconds, 1.5, 15, 4.5) * 1000;
          const tick = left => {
            stageTimer.current = setTimeout(() => {
              if (stageRef.current !== st) return;
              if (stageHover.current) return tick(600); // kept while hovered
              endStage();
            }, left);
          };
          tick(ms);
        };
        const nextStage = () => {
          if (stageRef.current) return;
          if (!stageQueue.current.length) return;
          // Still settling into pill mode (e.g. startup intro / bar collapsing):
          // keep waiting instead of throwing away queued pill notifications.
          if (modeRef.current === 'mini' && (settling.current || !tall.current) && !pillHiddenRef.current && !shrunk) {
            setTimeout(nextStage, 250);
            return;
          }
          if (!canTakeOver() || !tall.current) {
            // Keep queued notifications while the bar is still finishing its
            // startup intro or collapsing into the pill.
            const willCollapse =
              SETTINGS.autoHide &&
              !pillHiddenRef.current &&
              (modeRef.current === 'collapsing' || (modeRef.current === 'full' && Date.now() < introEnds.current + 1200));
            if (willCollapse) return;
            stageQueue.current = [];
            return;
          }
          const st = stageQueue.current.shift();
          if (!st) return;
          if (pillAwayRef.current) restorePill();
          stageHover.current = false;
          putStage(st);
          armStage(st);
        };
        const endStage = () => {
          clearTimeout(stageTimer.current);
          if (!stageRef.current) return;
          const was = stageRef.current;
          putStage(null);
          // a timer's card was seen (it stays in the timers menu until dismissed)
          if (was.kind === 'timer') markSeen(was.t.id);
          stageHover.current = false;
          // the next card waits for this one to fold away
          setTimeout(nextStage, stageQueue.current.length ? 420 : 0);
        };
        const dropStages = () => {
          clearTimeout(stageTimer.current);
          stageQueue.current = [];
          stageHover.current = false;
          if (stageRef.current) putStage(null);
        };
        // The window should be tall in pill mode, but Windows or Zebar can
        // resize it behind our back (screens changing, waking up), which cut
        // the card in half: check the real size, and fix it, whenever a card
        // is about to show (and whenever the window is resized).
        const checkTall = async () => {
          if (!tall.current || modeRef.current !== 'mini' || shrunk) return;
          try {
            const sz = await tauriWin()?.outerSize();
            if (sz && sz.height < tallPx() - 1) {
              log('pill card: the window was only ' + sz.height + 'px tall; making room again');
              await setTall(true, true);
            }
          } catch {}
        };
        useEffect(() => {
          let off = null;
          let t = null;
          try {
            Promise.resolve(tauriWin()?.onResized?.(() => {
              clearTimeout(t);
              t = setTimeout(checkTall, 150);
            }))
              .then(u => (off = u))
              .catch(() => {});
          } catch {}
          return () => {
            clearTimeout(t);
            try {
              off?.();
            } catch {}
          };
        }, []);
        // The bar's or the pill's scale changed (Settings): zoom, then the
        // window's height, then what the helper knows of it, all again.
        useEffect(
          () =>
            onSettings((n, b) => {
              if (n.barScale === b.barScale && n.pillScale === b.pillScale) return;
              BZ = scaleOf(n, 'barScale');
              PZ = scaleOf(n, 'pillScale');
              applyZoomVars();
              log('scale: bar ' + Math.round(BZ * 100) + '%, pill ' + Math.round(PZ * 100) + '%');
              if (n.barScale !== b.barScale) closeMenu();
              if (fullGeo) fullGeo = { ...fullGeo, h: Math.round(barCssH() * fullGeo.scale) };
              winBox = null;
              spanKey.current = '';
              regionKey.current = '';
              (async () => {
                try {
                  if (!fullGeo) return;
                  if (shrunk) await shrinkToPill();
                  else if (modeRef.current === 'mini') await setTall(tall.current, true);
                  else await placeWindow(fullGeo.x, fullGeo.y, fullGeo.w, fullGeo.h);
                } catch (err) {
                  log('scale: could not resize the window: ' + (err?.message || err));
                }
                // (after the zoomed pill has been laid out)
                setTimeout(() => {
                  regionKey.current = '';
                  applyRegion();
                }, 120);
              })();
            }),
          [],
        );
        // The screen changed (resolution, scaling, plugged in or out, the
        // bar now on another screen): work out the bar's full size from the
        // screen itself, then put the window back where it belongs for what
        // it's doing (Zebar may have moved or resized it on its own).
        const lastMon = useRef('');
        useEffect(() => {
          if (!monitor) return;
          const key = [monitor.x, monitor.y, monitor.w, monitor.h, monitor.dpi].join(',');
          if (key === lastMon.current) return;
          const first = !lastMon.current;
          lastMon.current = key;
          const scale = monitor.dpi / 96;
          const geo = { x: monitor.x, y: monitor.y, w: monitor.w, h: Math.round(barCssH() * scale), scale };
          const same = fullGeo && fullGeo.x === geo.x && fullGeo.y === geo.y && fullGeo.w === geo.w && fullGeo.h === geo.h;
          if (first && same) return;
          log('screen: ' + monitor.w + 'x' + monitor.h + ' at ' + monitor.x + ',' + monitor.y + ', ' + Math.round(scale * 100) + '%' + (monitor.primary ? ' (main)' : ''));
          fullGeo = geo;
          winBox = null;
          winX.current = null;
          spanKey.current = '';
          let gone = false;
          (async () => {
            await wait(first ? 0 : 500); // (let Zebar finish its own re-layout)
            if (gone) return;
            try {
              if (shrunk) await shrinkToPill();
              else if (modeRef.current === 'mini') await setTall(true, true);
              else await placeWindow(geo.x, geo.y, geo.w, Math.max(geo.h, winBox?.h || 0));
            } catch (err) {
              log('screen change: could not place the window: ' + (err?.message || err));
            }
            regionKey.current = '';
            applyRegion();
            reportSpan(lastPillArgs.current);
          })();
          return () => {
            gone = true;
          };
        }, [monitor]);
        const offerStage = st => {
          const cfg = getSettings();
          if (st.kind === 'notif' && cfg.notifsMuted) return false;
          if (st.kind === 'opening' || st.kind === 'updating' ? false : st.kind === 'media' ? cfg.pillSongCards === false : st.kind === 'timer' ? cfg.pillTimers === false : st.kind === 'dl' ? cfg.pillDownloads === false : cfg.pillNotifCards === false) return false;
          checkTall();
          // During startup intro or while the bar is collapsing back into the
          // pill, queue notifications for the pill instead of rejecting them
          // to a corner banner.
          const pillSoon =
            st.kind === 'notif' &&
            SETTINGS.autoHide &&
            !pillHiddenRef.current &&
            !shrunk &&
            !!helperPort &&
            (modeRef.current === 'collapsing' || (modeRef.current === 'full' && Date.now() < introEnds.current + 1200));
          if (!canTakeOver() && !(modeRef.current === 'mini' && settling.current) && !pillSoon) {
            log('pill card: not now (' + st.kind + '; bar ' + modeRef.current + (pillHiddenRef.current ? ', pill hidden' : '') + (busy.current ? ', busy' : '') + ')');
            return false;
          }
          const cur = stageRef.current;
          if (st.kind === 'media') {
            // a newer song replaces the one on show (or waiting)
            stageQueue.current = stageQueue.current.filter(x => x.kind !== 'media');
            if (cur?.kind === 'media') {
              putStage(st);
              armStage(st);
              return true;
            }
            stageQueue.current.push(st);
            if (cur) return true;
          } else if (st.kind === 'timer') {
            // a finished timer goes first, and cuts a song card short
            if (cur?.key === st.key || stageQueue.current.some(x => x.key === st.key)) return true;
            stageQueue.current.unshift(st);
            if (cur?.kind === 'media') {
              endStage();
              return true;
            }
          } else {
            const firstNotif = stageQueue.current.findIndex(x => x.kind === 'notif');
            if (stageQueue.current.filter(x => x.kind === 'notif').length >= 4) stageQueue.current.splice(firstNotif, 1);
            stageQueue.current.push(st);
            // a notification cuts a song card short
            if (cur?.kind === 'media') {
              endStage();
              return true;
            }
          }
          if (!cur) {
            if (settling.current || !tall.current) setTimeout(nextStage, 700);
            else nextStage();
          }
          return true;
        };
        const onStageClick = st => {
          if (st.kind === 'notif') channel?.postMessage({ type: 'pill-notif-open', id: st.n.id });
          if (st.kind === 'timer') {
            cancelTimer(st.t.id); // dismissed
            quiet(helper('chime', { stop: true }));
          }
          if (st.kind === 'dl') quiet(helper('fdm', { op: 'reveal', id: st.d.id, name: st.d.name, src: st.d.src || 'fdm', path: st.d.path || '' }));
          endStage();
        };
        // one of Pane Killer's windows (the tour, the settings) is starting:
        // a card on the pill until it's there (see shared/open-window.js)
        useEffect(() => {
          if (!channel) return;
          const on = e => {
            const m = e.data || {};
            if (m.type !== 'pk-opening' || !isMainRef.current()) return;
            const key = 'opening:' + m.name;
            if (m.on) offerStage({ kind: 'opening', key, what: m.what || 'it' });
            else {
              stageQueue.current = stageQueue.current.filter(x => x.key !== key);
              if (stageRef.current?.key === key) endStage();
            }
          };
          channel.addEventListener('message', on);
          return () => channel.removeEventListener('message', on);
        }, []);
        // a download finished: a card on the pill (the main screen's bar)
        useEffect(
          () =>
            onFdmEvent(ev => {
              if (ev.kind !== 'done' || !isMainRef.current()) return;
              if (offerStage({ kind: 'dl', key: 'dl:' + ev.d.id, d: ev.d })) ev.carded = true;
            }),
          [],
        );
        /* Timers: the main screen's bar notices when one runs out, rings,
           and shows it on the pill (now, or as soon as the pill is back:
           the bar was open, or a game was in front). */
        const hadDone = useRef(false);
        useEffect(() => {
          const look = () => {
            if (!isMainRef.current()) return;
            const fresh = settleTimers();
            for (const t of fresh) log('timer done: ' + timerName(t));
            if (fresh.length && helperPort) quiet(helper('chime', { times: 10 }));
            if (canTakeOver())
              for (const t of getTimers())
                if (isDone(t) && !t.seen) offerStage({ kind: 'timer', key: 'timer:' + t.id, t });
          };
          const iv = setInterval(look, 500);
          const off = onTimers(list => {
            const done = list.filter(isDone);
            // dismissed somewhere else (search, the timers menu): stop ringing
            if (hadDone.current && !done.length && isMainRef.current() && helperPort) quiet(helper('chime', { stop: true }));
            hadDone.current = done.length > 0;
            const cur = stageRef.current;
            if (cur?.kind === 'timer' && !done.some(t => t.id === cur.t.id)) endStage();
            stageQueue.current = stageQueue.current.filter(x => x.kind !== 'timer' || done.some(t => t.id === x.t.id));
          });
          hadDone.current = getTimers().some(isDone);
          return () => {
            clearInterval(iv);
            off();
          };
        }, []);
        /* Scheduled power action (shut down / sleep / hibernate): only the
           main bar watches the clock and runs it. Warns 1 min before with a
           Cancel button; expires silently if the PC was asleep past the time. */
        const { sched: activePowerSched } = usePowerSched();
        const powerWarnedAt = useRef(0);
        useEffect(() => {
          if (!activePowerSched) {
            powerWarnedAt.current = 0;
            return;
          }
          const check = () => {
            if (!isMainRef.current()) return;
            const s = getPowerSched();
            if (!s) return;
            const left = s.at - Date.now();
            if (left < -60000) {
              log('scheduled power expired while PC was away: ' + s.action);
              setPowerSched(null);
              return;
            }
            if (left <= 0) {
              setPowerSched(null);
              log('running scheduled power: ' + s.action);
              helper('power', { action: s.action }).catch(() => {});
              return;
            }
            if (left <= 60000 && powerWarnedAt.current !== s.at) {
              powerWarnedAt.current = s.at;
              const info = POWER_SCHED[s.action];
              reportProblem(
                {
                  title: info.verb + ' in ' + Math.max(1, Math.ceil(left / 1000)) + ' seconds',
                  detail: 'Scheduled from the power menu.',
                  key: 'power-sched-' + s.at,
                  kind: 'info',
                  actions: [{ id: 'cancel', label: 'Cancel' }],
                },
                a => {
                  if (a === 'cancel') {
                    setPowerSched(null);
                    log('scheduled power cancelled from warning');
                  }
                },
              );
            }
          };
          check();
          const iv = setInterval(check, 1000);
          return () => clearInterval(iv);
        }, [activePowerSched?.at]);
        const onStageHover = on => {
          stageHover.current = on && !!stageRef.current;
        };
        // the bar coming out (or the pill hiding for a game) ends the cards
        // (keep notifications queued during the startup intro / collapse)
        useEffect(() => {
          if (pillHidden) dropStages();
          else if (mode === 'full' && Date.now() >= introEnds.current + 1200) dropStages();
        }, [mode, pillHidden]);
        useEffect(() => () => clearTimeout(stageTimer.current), []);
        // a new song: show it bigger for a moment
        const song = output.media?.currentSession;
        const songKey = song?.title ? [song.title, song.artist].join('|') : '';
        const lastSong = useRef(null);
        // (decided while drawing, so the new title never shows in the small
        // pill, not even for a frame, before the card takes over)
        if (songKey !== lastSong.current) {
          const was = lastSong.current;
          lastSong.current = songKey;
          if (songKey && was !== null && Date.now() > introEnds.current + 1500)
            offerStage({ kind: 'media', key: 'media:' + songKey + ':' + Date.now(), title: song.title, artist: song.artist || '', playing: !!song.isPlaying });
        }
        // the notifications widget offering a notification
        isMainRef.current = isMain;
        // The tour: the welcome tour on a new install, what's new after an
        // update, or the tour carrying on after Pane Killer restarted in the
        // middle of it (see shared/open-tour.js). Once the intro is over.
        useEffect(() => {
          const t = setTimeout(() => {
            if (!isMainRef.current()) return;
            const st = readTour();
            const resume = st.resume && Date.now() - (st.resume.at || 0) < 10 * 60000 ? st.resume : null;
            if (resume) return openTour(zebar, resume.mode, { since: resume.since || '', page: resume.page || 0 }, log);
            if (!st.welcomed) return openTour(zebar, 'welcome', {}, log);
            if (st.seen && compareVersions(VERSION, st.seen) > 0 && releasesBetween(st.seen, VERSION, compareVersions).length)
              return openTour(zebar, 'whatsnew', { since: st.seen }, log);
            if (st.seen !== VERSION) writeTour({ seen: VERSION });
          }, Math.max(0, introEnds.current - Date.now()) + 900);
          return () => clearTimeout(t);
        }, []);
        // Updates (the main screen's bar): a look at GitHub 90 s after
        // starting and every 6 hours (Settings › System can turn this off),
        // a card when there's a newer release, and installing it when asked
        // from anywhere ({type:'pk-update-go'}, see shared/updates.js).
        // Blackout asked for elsewhere (the search): the main bar does it
        useEffect(() => {
          const on = e => {
            if (e.data?.type === 'pk-blackout' && isMainRef.current()) quiet(helper('blackout', { awake: !!e.data.awake }));
          };
          channel?.addEventListener('message', on);
          return () => channel?.removeEventListener('message', on);
        }, []);
        // Idle screen dimmer (Settings › Screen dimmer): only the main bar
        // drives the helper's Dimmer config.
        useEffect(() => {
          if (!ready) return;
          let last = '';
          const sync = st => {
            if (!isMainRef.current()) return;
            const cfg = {
              on: !!st.dimEnabled,
              after: Math.round(num(st.dimAfter, 5, 3600, 120)),
              amount: Math.round(num(st.dimAmount, 10, 95, 60)),
              blur: !!st.dimBlur,
              blurAmount: Math.round(num(st.dimBlurAmount, 10, 100, 70)),
              skipFs: st.dimSkipFullscreen !== false,
            };
            const k = JSON.stringify(cfg);
            if (k === last) return;
            last = k;
            quiet(helper('dimmer', cfg));
          };
          sync(getSettings());
          return onSettings(sync);
        }, [ready, monitor?.primary]);
        const announced = useRef('');
        const updating = useRef(false);
        const runUpdate = async () => {
          if (updating.current || !isMainRef.current()) return;
          updating.current = true;
          const say = m => channel?.postMessage({ type: 'pk-update-progress', ...m });
          const card = m => {
            const st = { kind: 'updating', key: 'updating', ...m };
            if (stageRef.current?.key === 'updating') return putStage(st);
            // (still waiting its turn: the newest numbers)
            const i = stageQueue.current.findIndex(x => x.key === 'updating');
            if (i >= 0) stageQueue.current[i] = st;
            else offerStage(st);
          };
          try {
            let v = newer();
            if (!v) v = newer(await checkForUpdate());
            if (!v) throw new Error('There’s no newer version to install.');
            say({ stage: 'downloading', pct: 0, version: v.version });
            card({ version: v.version, stage: 'downloading', pct: 0 });
            log('update: downloading ' + v.version);
            const r = await helper('updinstall', { url: v.url, version: v.version, size: v.size, digest: v.digest });
            if (r?.error) throw new Error(r.error);
            for (;;) {
              await new Promise(res => setTimeout(res, 500));
              const st = await helper('updstatus');
              if (st.state === 'error') throw new Error(st.error || 'The download failed.');
              say({ stage: 'downloading', pct: st.pct, version: v.version });
              card({ version: v.version, stage: 'downloading', pct: st.pct });
              if (st.state === 'ready') break;
            }
            const a = await helper('updapply');
            if (!a?.ok) throw new Error(a?.error || 'The update couldn’t be unpacked.');
            log('update: installing ' + a.from + ' -> ' + a.to);
            say({ stage: 'restarting', pct: 1, version: v.version });
            card({ version: v.version, stage: 'restarting', pct: 1 });
          } catch (err) {
            const msg = err?.message || String(err);
            log('update: ' + msg);
            say({ stage: 'error', error: msg });
            if (stageRef.current?.key === 'updating') endStage();
            stageQueue.current = stageQueue.current.filter(x => x.key !== 'updating');
            reportProblem(
              { title: 'Couldn’t update Pane Killer', detail: msg, key: 'update-failed', actions: [{ id: 'retry', label: 'Try again' }] },
              () => setTimeout(runUpdate, 300),
            );
            updating.current = false;
          }
        };
        const announce = v =>
          reportProblem(
            {
              title: 'Pane Killer ' + v.version + ' is ready',
              detail: 'Installing takes a few seconds. Pane Killer closes, updates and opens again by itself, then shows what’s new.',
              key: 'update:' + v.version,
              kind: 'update',
              actions: [
                { id: 'go', label: 'Update now' },
                { id: 'notes', label: 'Release page' },
                { id: 'later', label: 'Later' },
              ],
            },
            a => {
              if (a === 'go') runUpdate();
              else if (a === 'notes') openUri(v.page);
              else if (a === 'later') snooze(v.version);
            },
          );
        useEffect(() => {
          const look = async () => {
            if (!isMainRef.current() || getSettings().checkUpdates === false || updating.current) return;
            const st = await checkForUpdate();
            const v = newer(st);
            log('update check: ' + (st.error ? 'failed (' + st.error + ')' : v ? v.version + ' is out' : 'newest is ' + (st.latest?.version || 'none') + ', this is ' + VERSION) + (st.seen ? '; GitHub has ' + st.seen.join(', ') : ''));
            if (v && !snoozed(v.version) && announced.current !== v.version) {
              announced.current = v.version;
              log('update: ' + v.version + ' is out');
              announce(v);
            }
          };
          const first = setTimeout(look, 90000);
          const every = setInterval(look, 6 * 3600 * 1000);
          const on = e => {
            if (e.data?.type === 'pk-update-go' && isMainRef.current()) runUpdate();
          };
          channel?.addEventListener('message', on);
          return () => {
            clearTimeout(first);
            clearInterval(every);
            channel?.removeEventListener('message', on);
          };
        }, []);
        takeNotifs.current = m => {
          if (!isMain()) return; // (the main screen's bar shows them)
          const items = Array.isArray(m.items) ? m.items : [];
          let ok = items.length > 0;
          for (const n of items) ok = offerStage({ kind: 'notif', key: 'notif:' + n.id, n }) && ok;
          channel?.postMessage({ type: 'pill-notif-ack', req: m.req, ok });
        };

        return (
          <div
            className={'shell is-' + mode + (pillAway ? ' pill-away' : '') + (pillHidden ? ' pill-hidden' : '') + (booting ? ' booting' : '')}
            onPointerDown={e => {
              // Clicking anywhere outside an open menu closes it.
              if (menuRef.current && !e.target.closest('.menu, .menu-trigger')) closeMenu();
            }}
          >
            <Mini output={output} ready={ready} stage={mode === 'mini' ? stage : null} onStageClick={onStageClick} onStageHover={onStageHover} />
            {booting && <Boot />}
            <Bar
              key={opens}
              output={trayOutput}
              app={app}
              status={status}
              onMenu={toggleMenu}
              menu={menu?.id}
              lang={lang}
              ready={ready}
              bright={bright}
              hideMini={hideMini}
              onHideMini={toggleHideMini}
              onOpenCenter={closeMenu}
            />
            <MenuHost
              main={isMain}
              menu={mode === 'full' ? menu : null}
              close={closeMenu}
              onHeight={menuHeight}
              audio={output.audio}
              ready={ready}
              onStatus={pollStatus}
              lang={lang}
              ip={output.ip}
              bright={bright}
              output={output}
              status={status}
            />
          </div>
        );
      }

      /* ───────────────────────── start ───────────────────────── */
      // The bar's log (see makeLog): through the helper into
      // %LOCALAPPDATA%\RetroBar\logs\bar.log. (A function so it can be used
      // from anywhere in this file, even code that runs before this line.)
      var barLog;
      function log(msg) {
        (barLog = barLog || makeLog({ zebar, mode: 'bar', tag: '[retro]' }))(msg);
      }
      log.connect = (port, token) => {
        barLog = barLog || makeLog({ zebar, mode: 'bar', tag: '[retro]' });
        barLog.connect(port, token);
      };
      log.disconnect = () => barLog?.disconnect();
      // (a ResizeObserver whose callback changed a size gets a browser notice
      // the next frame: harmless, so not logged as an error)
      window.addEventListener('error', e => !/ResizeObserver loop/.test(e.message) && log('ERROR ' + e.message + ' line ' + e.lineno));
      window.addEventListener('unhandledrejection', e =>
        log('ERROR (promise) ' + (e.reason?.message || e.reason)),
      );

      class Boundary extends React.Component {
        state = { err: null };
        static getDerivedStateFromError(err) {
          return { err };
        }
        componentDidCatch(err, info) {
          log('CRASH ' + err.message + ' ' + (info.componentStack || '').split('\n').slice(0, 4).join(' <'));
        }
        render() {
          if (this.state.err)
            return (
              <div className="crash">retro bar crashed: {String(this.state.err.message)}</div>
            );
          return this.props.children;
        }
      }

      log('script loaded');
      createRoot(document.getElementById('root')).render(
        <Boundary>
          <App />
        </Boundary>,
      );
    
