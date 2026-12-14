// Pane Killer's feedback window. Built into ../app.js.
//
// A message, who it's from, pictures and videos (dropped in, pasted, or
// chosen), and optionally Pane Killer's log files and some details about
// this PC: sent to the developer's Discord channel by the main top bar's
// helper (see Feedback in RetroBar.cs). Like the tour, it has no helper of
// its own: the top bar runs the few commands it needs (shared/window-kit.js).
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import * as zebar from 'https://esm.sh/zebar@3.0';
import { lockDownPage } from '../../shared/life.js';
import { useGlassPiece } from '../../shared/glass.js';
import { makeWindowKit } from '../../shared/window-kit.js';
import { getSettings, onSettings } from '../../shared/settings.js';
import { VERSION } from '../../shared/version.js';
import { FEEDBACK_ASK } from '../../shared/open-feedback.js';
lockDownPage();

const { channel, barHelper, winDo, glass, openUri, bringForward, closeWindow, dragWindow } = makeWindowKit({ zebar, title: 'Pane Killer feedback', from: 'feedback' });

const LIMIT = 9.5 * 1024 * 1024; // what Discord takes in one go (see Feedback)
const MAX_FILES = 10;
const NAME_KEY = 'pk-feedback-name';

const KINDS = [
  { id: 'bug', label: 'Something’s wrong', hint: 'What happened, and what were you doing just before? If it happens again, how can it be made to happen?' },
  { id: 'idea', label: 'Idea', hint: 'What would you like Pane Killer to do, and what would you use it for?' },
  { id: 'other', label: 'Other', hint: 'Anything you’d like to say about Pane Killer.' },
];

const fmtBytes = n => (n >= 1024 * 1024 * 1024 ? (n / 1024 ** 3).toFixed(1) + ' GB' : n >= 1024 * 1024 ? (n / 1024 ** 2).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const kindOf = f => (f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') || /\.(mp4|mov|mkv|webm|avi|wmv|m4v)$/i.test(f.name) ? 'video' : 'other');

function readAsk() {
  try {
    const a = JSON.parse(localStorage.getItem(FEEDBACK_ASK) || 'null');
    localStorage.removeItem(FEEDBACK_ASK);
    return a && Date.now() - (a.at || 0) < 60000 ? a : null;
  } catch {
    return null;
  }
}

// details about Pane Killer for the "details.txt" that goes with it (the
// helper adds Windows' version and the screens)
function details() {
  const s = { ...getSettings() };
  for (const k of Object.keys(s)) if (/key|token|secret|password/i.test(k)) s[k] = s[k] ? '(set)' : '';
  return [
    'Pane Killer: ' + VERSION,
    'Web view: ' + navigator.userAgent,
    'Language: ' + navigator.language,
    'Scale: ' + (window.devicePixelRatio || 1),
    '',
    'Settings:',
    JSON.stringify(s, null, 2),
  ].join('\n');
}

const Dots = () => (
  <span className="dots">
    <i />
    <i />
    <i />
  </span>
);
const Check = ({ on, onChange, children }) => (
  <label className={'check' + (on ? ' on' : '')}>
    <button className="box" role="checkbox" aria-checked={on} onClick={() => onChange(!on)}>
      <svg viewBox="0 0 16 16">
        <path d="M3 8.5l3.2 3L13 4.5" />
      </svg>
    </button>
    <span className="check-text">{children}</span>
  </label>
);

// what went wrong, in words, for the codes Feedback gives
function errorText(st) {
  const f = st.error ? '“' + st.error + '”' : 'a video';
  switch (st.code) {
    case 'not-set-up':
      return 'Feedback isn’t set up in this copy of Pane Killer.';
    case 'no-ffmpeg':
      return f + ' is larger than 10 MB. Pane Killer can shrink it, but needs ffmpeg for that: install it below, or remove the video.';
    case 'too-long':
      return f + ' is too long to shrink to 10 MB and still be watchable. Send a shorter clip (about 3 minutes at most).';
    case 'too-big':
      return f + ' is larger than 10 MB and can’t be made smaller. Remove it, or send a smaller file.';
    case 'shrink-failed':
    case 'unreadable':
      return 'Couldn’t shrink ' + f + '. It may be a format ffmpeg can’t read. Try a different file.';
    default:
      return st.error || 'Something went wrong while sending.';
  }
}

function App() {
  const [s, setS] = useState(getSettings);
  const [shown, setShown] = useState(false);
  const [live, setLive] = useState(true);
  const panelRef = useRef(null);
  const [kind, setKind] = useState('bug');
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) || '');
  const [message, setMessage] = useState('');
  const [files, setFiles] = useState([]);
  const [logs, setLogs] = useState(true);
  const [withDetails, setWithDetails] = useState(true);
  const [info, setInfo] = useState(null); // {ready, ffmpeg, logs, os}
  const [phase, setPhase] = useState('edit'); // edit | sending | sent
  const [status, setStatus] = useState(null);
  const [problem, setProblem] = useState('');
  const [dragging, setDragging] = useState(false);
  const [installing, setInstalling] = useState(false);
  const pickRef = useRef(null);
  const textRef = useRef(null);

  useEffect(() => onSettings(n => setS(n)), []);
  useEffect(() => {
    if (!s.seeThrough) glass.off();
  }, [s.seeThrough]);
  useGlassPiece(glass, 'panel', panelRef, { show: shown, active: !!s.seeThrough, grow: 'down', ms: 320, hideMs: 180 });

  const refreshInfo = useCallback(() => {
    barHelper('fbinfo', {}, 20000)
      .then(r => r && setInfo(r))
      .catch(() => {});
  }, []);
  // what it starts with (from a problem card: that problem)
  const take = useCallback(ask => {
    if (!ask) return;
    if (ask.kind && KINDS.some(k => k.id === ask.kind)) setKind(ask.kind);
    if (ask.text) setMessage(m => (m.trim() ? m : ask.text + '\n\n'));
  }, []);
  useEffect(() => {
    take(readAsk());
    requestAnimationFrame(() => setShown(true));
    bringForward();
    refreshInfo();
    setTimeout(() => textRef.current?.focus(), 400);
  }, []);

  // ───── pictures and videos: uploaded to the helper as soon as they're added
  const filesRef = useRef(files);
  filesRef.current = files;
  const add = useCallback(list => {
    const incoming = [...list].filter(f => f && f.size > 0);
    if (!incoming.length) return;
    const room = MAX_FILES - filesRef.current.length;
    if (room <= 0) return setProblem('That’s the most files one message can take (' + MAX_FILES + ').');
    if (incoming.length > room) setProblem('Only the first ' + room + ' were added: one message takes ' + MAX_FILES + ' files at most.');
    const added = incoming.slice(0, room).map(f => {
      const k = kindOf(f);
      return { id: Math.random().toString(36).slice(2), file: f, name: f.name || 'file', size: f.size, kind: k, url: k !== 'other' ? URL.createObjectURL(f) : '', state: 'uploading', path: '' };
    });
    filesRef.current = [...filesRef.current, ...added];
    setFiles(filesRef.current);
    for (const item of added)
      barHelper('fbupload', { blob: item.file, name: item.name }, 15 * 60000)
        .then(r => {
          if (!r?.path) throw new Error(r?.error || 'didn’t arrive');
          setFiles(l => l.map(x => (x.id === item.id ? { ...x, state: 'ready', path: r.path } : x)));
        })
        .catch(err => setFiles(l => l.map(x => (x.id === item.id ? { ...x, state: 'failed', why: String(err.message || err) } : x))));
  }, []);
  const remove = id =>
    setFiles(l => {
      const f = l.find(x => x.id === id);
      if (f?.url) URL.revokeObjectURL(f.url);
      return l.filter(x => x.id !== id);
    });
  // pasted screenshots
  useEffect(() => {
    const onPaste = e => {
      const list = [...(e.clipboardData?.files || [])];
      if (!list.length) return;
      e.preventDefault();
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
      add(list.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], 'screenshot-' + stamp + (i ? '-' + i : '') + '.png', { type: f.type || 'image/png' }))));
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [add]);
  // dropped files (anywhere on the window)
  useEffect(() => {
    let depth = 0;
    const has = e => [...(e.dataTransfer?.types || [])].includes('Files');
    const enter = e => {
      if (!has(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const over = e => has(e) && e.preventDefault();
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const drop = e => {
      if (!has(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      add(e.dataTransfer.files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [add]);

  // ───── sending
  const poll = useRef(null);
  const send = async () => {
    setProblem('');
    if (!message.trim() && !files.length) return setProblem('Write a message or add a picture first.');
    if (files.some(f => f.state === 'uploading')) return setProblem('Wait for the files to finish adding.');
    if (files.some(f => f.state === 'failed')) return setProblem('Remove the files that couldn’t be added first.');
    try {
      localStorage.setItem(NAME_KEY, name.trim());
    } catch {}
    setPhase('sending');
    setStatus({ state: 'working', step: 'Getting ready…', pct: -1 });
    const r = await barHelper(
      'feedback',
      { kind, name: name.trim(), message, files: files.map(f => f.path), logs, info: withDetails ? details() : 'Pane Killer: ' + VERSION + '\n(details not included)' },
      30000,
    ).catch(err => ({ state: 'error', error: err.message }));
    if (r?.error && !r.state) {
      setPhase('edit');
      return setProblem(r.error === 'too-soon' ? 'Feedback was just sent. Wait half a minute before sending more.' : r.error === 'busy' ? 'Still sending the last one.' : r.error);
    }
    const settle = st => {
      setStatus(st);
      if (st.state === 'done') {
        clearInterval(poll.current);
        setPhase('sent');
      } else if (st.state === 'error') {
        clearInterval(poll.current);
        setPhase('edit');
        setProblem(errorText(st));
      }
    };
    settle(r);
    clearInterval(poll.current);
    if (r.state === 'working')
      poll.current = setInterval(() => {
        barHelper('fbstatus', {}, 8000)
          .then(st => st && settle(st))
          .catch(() => {});
      }, 500);
  };
  useEffect(() => () => clearInterval(poll.current), []);

  const reset = () => {
    files.forEach(f => f.url && URL.revokeObjectURL(f.url));
    setFiles([]);
    setMessage('');
    setProblem('');
    setStatus(null);
    setPhase('edit');
    setKind('bug');
  };

  const installFfmpeg = async () => {
    setInstalling(true);
    await barHelper('ytinstall', { what: 'ffmpeg' }, 15 * 60000).catch(() => {});
    setInstalling(false);
    refreshInfo();
  };

  // ───── the window: closing hides it (see the tour)
  const closing = useRef(null);
  const close = useCallback(() => {
    if (closing.current || phase === 'sending') return;
    setShown(false);
    closing.current = setTimeout(async () => {
      if (!(await winDo('hide'))) {
        glass.off();
        setTimeout(closeWindow, 60);
        return;
      }
      setLive(false);
      closing.current = null;
      if (phase === 'sent') reset();
    }, 220);
  }, [phase]);
  useEffect(() => {
    if (!channel) return;
    const on = e => {
      const m = e.data || {};
      if (m.type === 'feedback-ping') channel.postMessage({ type: 'feedback-here' });
      else if (m.type === 'feedback-show') {
        try {
          localStorage.removeItem(FEEDBACK_ASK);
        } catch {}
        clearTimeout(closing.current);
        closing.current = null;
        if (phase === 'sent') reset();
        take(m);
        setLive(true);
        requestAnimationFrame(() => setShown(true));
        bringForward();
        refreshInfo();
      }
    };
    channel.addEventListener('message', on);
    channel.postMessage({ type: 'feedback-here' });
    return () => channel.removeEventListener('message', on);
  }, [phase, take]);
  useEffect(() => {
    const key = e => {
      if (e.key === 'Escape') close();
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && phase === 'edit') {
        e.preventDefault();
        send();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const hint = KINDS.find(k => k.id === kind)?.hint;
  const bigVideos = files.filter(f => f.kind === 'video' && f.size > LIMIT);
  const needFfmpeg = bigVideos.length > 0 && info && !info.ffmpeg;
  const busyFiles = files.some(f => f.state === 'uploading');
  return (
    <div ref={panelRef} className={'panel' + (shown ? ' shown' : '') + (dragging ? ' dropping' : '')}>
      <div className="title" onPointerDown={dragWindow}>
        <span className="title-name">Pane Killer</span>
        <span className="title-sep">/</span>
        <span className="title-page">Feedback</span>
        <button className="close" title="Close (Esc)" onClick={close}>
          ×
        </button>
      </div>
      {live && phase === 'sent' ? (
        <div className="sent">
          <span className="sent-mark">
            <svg viewBox="0 0 16 16">
              <path d="M3 8.5l3.2 3L13 4.5" />
            </svg>
          </span>
          <h1>Thanks! It’s been sent.</h1>
          <p className="lead">Your feedback went straight to the developer.</p>
          <div className="sent-btns">
            <button className="btn" onClick={reset}>
              Send more
            </button>
            <button className="btn primary" onClick={close}>
              Close
            </button>
          </div>
        </div>
      ) : live ? (
        <>
          <div className="body">
            <h1>Send feedback</h1>
            <p className="lead">Tell the developer what went wrong, what you’d like Pane Killer to do, or anything else. Pictures and videos help a lot.</p>
            {info && !info.ready && <div className="note warn">Feedback isn’t set up in this copy of Pane Killer, so it can’t be sent yet.</div>}

            <div className="kinds" role="radiogroup">
              {KINDS.map(k => (
                <button key={k.id} role="radio" aria-checked={kind === k.id} className={'kind' + (kind === k.id ? ' on' : '')} onClick={() => setKind(k.id)}>
                  {k.label}
                </button>
              ))}
            </div>

            <label className="field">
              <span className="field-label">Your name</span>
              <input className="input" value={name} maxLength={60} placeholder="So the developer knows who it’s from" onChange={e => setName(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Message</span>
              <textarea ref={textRef} className="input area" value={message} placeholder={hint} maxLength={8000} onChange={e => setMessage(e.target.value)} />
            </label>

            <div className="field">
              <span className="field-label">
                Pictures and videos <span className="field-dim">{files.length ? files.length + ' of ' + MAX_FILES : 'optional'}</span>
              </span>
              <div className="drop" onClick={() => pickRef.current?.click()}>
                <span>
                  Drop them here, paste a screenshot with <kbd className="key">Ctrl</kbd> <kbd className="key">V</kbd>, or <u>choose files</u>
                </span>
                <span className="drop-sub">Videos over 10 MB are shrunk to fit.</span>
                <input
                  ref={pickRef}
                  type="file"
                  multiple
                  accept="image/*,video/*"
                  hidden
                  onChange={e => {
                    add(e.target.files);
                    e.target.value = '';
                  }}
                />
              </div>
              {files.length > 0 && (
                <div className="tiles">
                  {files.map(f => (
                    <div key={f.id} className={'tile ' + f.state} title={f.name}>
                      <span className="thumb">
                        {f.kind === 'image' ? <img src={f.url} alt="" /> : f.kind === 'video' ? <video src={f.url} muted preload="metadata" /> : <span className="thumb-ext">{(f.name.split('.').pop() || 'file').slice(0, 4)}</span>}
                        {f.kind === 'video' && <span className="thumb-play">▶</span>}
                        {f.state === 'uploading' && (
                          <span className="thumb-busy">
                            <Dots />
                          </span>
                        )}
                      </span>
                      <span className="tile-name">{f.name}</span>
                      <span className="tile-sub">{f.state === 'failed' ? 'Couldn’t add it' : fmtBytes(f.size) + (f.kind === 'video' && f.size > LIMIT ? ' · will be shrunk' : f.kind === 'image' && f.size > LIMIT ? ' · will be made smaller' : '')}</span>
                      <button className="tile-x" title="Remove" aria-label={'Remove ' + f.name} onClick={() => remove(f.id)}>
                        <svg viewBox="0 0 10 10">
                          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {needFfmpeg && (
                <div className="note">
                  <span>Shrinking a video needs ffmpeg, a free video tool (the Downloader uses it too). It isn’t installed yet.</span>
                  <button className="btn" disabled={installing} onClick={installFfmpeg}>
                    {installing ? (
                      <>
                        Installing <Dots />
                      </>
                    ) : (
                      'Install ffmpeg'
                    )}
                  </button>
                </div>
              )}
            </div>

            <div className="checks">
              <Check on={logs} onChange={setLogs}>
                <span className="check-label">
                  Include log files{info?.logs ? <span className="field-dim"> ({fmtBytes(info.logs)})</span> : null}
                </span>
                <span className="check-sub">
                  Pane Killer’s own record of what it did and any errors. It mentions the apps and files it worked with.{' '}
                  <a
                    href="#"
                    onClick={e => {
                      e.preventDefault();
                      openUri('logs');
                    }}
                  >
                    Open the folder
                  </a>
                </span>
              </Check>
              <Check on={withDetails} onChange={setWithDetails}>
                <span className="check-label">Include system details</span>
                <span className="check-sub">Your Windows version, screen sizes, Pane Killer’s version and your Pane Killer settings.</span>
              </Check>
            </div>
          </div>
          <div className="foot">
            {phase === 'sending' ? (
              <div className="progress">
                <span className="progress-step">{status?.step || 'Sending…'}</span>
                <span className={'progress-bar' + (status?.pct >= 0 ? '' : ' unknown')}>
                  <i style={{ width: status?.pct >= 0 ? Math.max(3, status.pct * 100) + '%' : undefined }} />
                </span>
              </div>
            ) : (
              <span className={'foot-note' + (problem ? ' bad' : '')}>{problem || (busyFiles ? 'Adding files…' : 'Ctrl + Enter sends it.')}</span>
            )}
            <button className="btn primary send" disabled={phase !== 'edit' || (info && !info.ready)} onClick={send}>
              {phase === 'sending' ? (
                <>
                  Sending <Dots />
                </>
              ) : (
                'Send'
              )}
            </button>
          </div>
          {dragging && (
            <div className="dropping-cover">
              <span>Drop to add</span>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
