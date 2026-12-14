// Clipboard history, inside the search panel: what you copied (text,
// pictures, files), newest first, pinned ones on top. Enter pastes it into
// the app you were in; Ctrl+Enter only copies it. The list itself is kept by
// the helper (ClipHistory in RetroBar.cs), so it's there from the moment you
// sign in, whether or not the search was ever opened.
import React, { useState, useEffect, useRef, useMemo, useLayoutEffect } from 'react';
import { getSettings, setSettings } from '../../shared/settings.js';

function ago(at) {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  const d = new Date(at);
  const y = new Date();
  y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'yesterday';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const base = p => p.split('\\').pop() || p;
const isUrl = t => /^https?:\/\/\S+$/i.test(t.trim());
const isColor = t => /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t.trim());

// what the row shows, and what typing in the box matches against
function describe(it) {
  if (it.kind === 'image') return { title: 'Picture', body: it.w + ' × ' + it.h, find: 'picture image screenshot ' + (it.app || '') };
  if (it.kind === 'files') {
    const files = it.text.split('\n').filter(Boolean);
    const title = files.length === 1 ? base(files[0]) : files.length + ' files: ' + files.slice(0, 3).map(base).join(', ') + (files.length > 3 ? '…' : '');
    return { title, body: files.length === 1 ? files[0] : files[0].replace(/\\[^\\]*$/, ''), find: 'file files ' + it.text + ' ' + (it.app || '') };
  }
  return { title: null, body: it.text, find: it.text + ' ' + (it.app || '') };
}

function useEscBack(onBack) {
  const cb = useRef(onBack);
  cb.current = onBack;
  useEffect(() => {
    const k = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cb.current?.();
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
}

export function ClipboardHistory({ initial = '', clip, events, log, openSettings, onBack, onPasted }) {
  const [data, setData] = useState(null); // { on, items }
  const [error, setError] = useState(null);
  const [q, setQ] = useState(initial);
  const [sel, setSel] = useState(0);
  const [flash, setFlash] = useState(null); // { id, what }
  const [armClear, setArmClear] = useState(false);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  useEscBack(onBack);

  const load = () =>
    clip('list').then(
      d => {
        setError(null);
        setData({ on: !!d.on, items: Array.isArray(d.items) ? d.items : [] });
      },
      e => setError(String(e?.message || e)),
    );
  useEffect(() => {
    load();
    const changed = () => load();
    events.addEventListener('changed', changed);
    setTimeout(() => inputRef.current?.focus(), 40);
    return () => events.removeEventListener('changed', changed);
  }, []);

  const shown = useMemo(() => {
    if (!data) return [];
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = data.items
      .map(it => ({ ...it, d: describe(it) }))
      .filter(it => {
        if (!words.length) return true;
        const f = it.d.find.toLowerCase();
        return words.every(w => f.includes(w));
      });
    // pinned first, each part newest first (the helper's order)
    return [...list.filter(x => x.pinned), ...list.filter(x => !x.pinned)];
  }, [data, q]);
  useEffect(() => setSel(0), [q]);
  // the selection stays on the same thing when the list reorders (pinning
  // moves it up), else stays in range
  const follow = useRef(null);
  useEffect(() => {
    if (follow.current != null) {
      const i = shown.findIndex(x => x.id === follow.current);
      follow.current = null;
      if (i >= 0) return setSel(i);
    }
    setSel(s => Math.min(s, Math.max(0, shown.length - 1)));
  }, [shown]);

  // keep the selected row in view
  useLayoutEffect(() => {
    const el = listRef.current?.querySelector('[data-i="' + sel + '"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const use = async (it, paste) => {
    if (!it) return;
    try {
      const r = await clip('use', { id: it.id, paste });
      if (!r?.ok) throw new Error("couldn't put it on the clipboard");
      if (paste) onPasted();
      else {
        setFlash({ id: it.id, what: 'copied' });
        clearTimeout(use.t);
        use.t = setTimeout(() => setFlash(null), 1100);
      }
    } catch (e) {
      log('clipboard history: ' + (e?.message || e));
      setFlash({ id: it.id, what: "couldn't copy" });
    }
  };
  const pin = async it => {
    if (!it) return;
    follow.current = it.id;
    await clip('pin', { id: it.id, pinned: !it.pinned }).catch(() => {});
    load();
  };
  const remove = async it => {
    if (!it) return;
    await clip('remove', { id: it.id }).catch(() => {});
    load();
  };
  const clearAll = async () => {
    if (!armClear) {
      setArmClear(true);
      clearTimeout(clearAll.t);
      clearAll.t = setTimeout(() => setArmClear(false), 3500);
      return;
    }
    setArmClear(false);
    await clip('clear').catch(() => {});
    load();
  };

  const onKey = e => {
    const it = shown[sel];
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel(s => Math.min(shown.length - 1, s + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel(s => Math.max(0, s - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      use(it, !e.ctrlKey);
    } else if ((e.key === 'p' || e.key === 'P') && e.ctrlKey) {
      e.preventDefault();
      pin(it);
    } else if (e.key === 'Delete' && (!q || e.ctrlKey)) {
      e.preventDefault();
      remove(it);
    }
  };

  const off = data && !data.on;
  const pinnedCount = shown.filter(x => x.pinned).length;
  return (
    <div className="tool clip-tool" onKeyDown={onKey}>
      <div className="tool-head">
        <button className="tool-back" onClick={onBack} title="Back (Esc)">
          ‹
        </button>
        <input ref={inputRef} className="tool-input" value={q} onChange={e => setQ(e.target.value)} placeholder="Search what you copied…" spellCheck={false} />
      </div>
      {error ? (
        <div className="tool-note">
          Couldn't read the clipboard history ({error}).
          <button className="btn small" onClick={load}>
            Try again
          </button>
        </div>
      ) : !data ? (
        <div className="tool-note">Loading…</div>
      ) : (
        <>
          {off && (
            <div className="clip-off">
              <span>Clipboard history is off, so new copies aren't kept.</span>
              <button className="btn small" onMouseDown={e => e.preventDefault()} onClick={() => setSettings({ clipHistory: true })}>
                Turn on
              </button>
            </div>
          )}
          <div className="clip-list" ref={listRef}>
            {!shown.length && (
              <div className="tool-note">{q.trim() ? 'Nothing you copied matches that.' : off ? 'Nothing kept yet.' : 'Copy something (Ctrl+C) and it shows up here.'}</div>
            )}
            {shown.map((it, i) => (
              <React.Fragment key={it.id}>
                {i === 0 && pinnedCount > 0 && <div className="clip-label">Pinned</div>}
                {i === pinnedCount && pinnedCount > 0 && <div className="clip-label">Recent</div>}
                <div
                  data-i={i}
                  className={'clip-row kind-' + it.kind + (i === sel ? ' sel' : '') + (it.pinned ? ' pinned' : '')}
                  style={{ '--n': Math.min(i, 12) }}
                  onMouseEnter={() => setSel(i)}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => use(it, true)}
                  title={it.kind === 'text' && it.len > 200 ? it.len.toLocaleString() + ' characters' : undefined}
                >
                  {it.kind === 'image' ? (
                    it.thumb ? (
                      <img className="clip-thumb" src={it.thumb} draggable="false" />
                    ) : (
                      <span className="clip-glyph">▣</span>
                    )
                  ) : it.kind === 'files' ? (
                    <span className="clip-glyph">▤</span>
                  ) : isColor(it.text) ? (
                    <span className="clip-glyph swatch" style={{ background: it.text.trim() }} />
                  ) : isUrl(it.text) ? (
                    <span className="clip-glyph">↗</span>
                  ) : (
                    <span className="clip-glyph text">¶</span>
                  )}
                  <span className="clip-main">
                    {flash?.id === it.id ? (
                      <span className="clip-flash">{flash.what === 'copied' ? 'copied ✓' : flash.what}</span>
                    ) : it.d.title ? (
                      <>
                        <span className="clip-title">{it.d.title}</span>
                        <span className="clip-sub">{it.d.body}</span>
                      </>
                    ) : (
                      <span className={'clip-text' + (isUrl(it.text) ? ' url' : '')}>{it.text.replace(/\t/g, '  ')}</span>
                    )}
                    <span className="clip-meta">
                      {it.pinned && '★ '}
                      {[it.app, ago(it.at)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="clip-actions">
                    <button
                      title="Copy only (Ctrl+Enter)"
                      onMouseDown={e => e.preventDefault()}
                      onClick={e => {
                        e.stopPropagation();
                        use(it, false);
                      }}
                    >
                      ⧉
                    </button>
                    <button
                      className={it.pinned ? 'on' : ''}
                      title={it.pinned ? 'Unpin (Ctrl+P)' : 'Pin: always keep it (Ctrl+P)'}
                      onMouseDown={e => e.preventDefault()}
                      onClick={e => {
                        e.stopPropagation();
                        pin(it);
                      }}
                    >
                      {it.pinned ? '★' : '☆'}
                    </button>
                    <button
                      title="Remove (Delete)"
                      onMouseDown={e => e.preventDefault()}
                      onClick={e => {
                        e.stopPropagation();
                        remove(it);
                      }}
                    >
                      ✕
                    </button>
                  </span>
                </div>
              </React.Fragment>
            ))}
          </div>
          <div className="clip-foot">
            <span className="clip-hint">↵ paste · ctrl+↵ copy · ctrl+P pin · del remove</span>
            <button className="foot-link" onMouseDown={e => e.preventDefault()} onClick={openSettings} title="Clipboard history settings">
              settings
            </button>
            {data.items.some(x => !x.pinned) && (
              <button className={'foot-link' + (armClear ? ' armed' : '')} onMouseDown={e => e.preventDefault()} onClick={clearAll} title="Remove everything that isn't pinned">
                {armClear ? 'sure? clear' : 'clear'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
