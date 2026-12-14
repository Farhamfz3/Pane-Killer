// Extra tools that open inside the search panel: the emoji picker and the
// spell checker. Their data is downloaded once, then kept offline.
import React, { useState, useEffect, useRef, useMemo, useLayoutEffect } from 'react';
import { createSpeller } from './spell.js';

/* ───────────────────────── data (downloaded once, kept) ───────────────────────── */
const SOURCES = {
  // emojibase: every emoji with its name, keywords and category.
  // Emoji 15 first: newer ones can show as empty boxes on Windows.
  emoji: [
    'https://cdn.jsdelivr.net/npm/emojibase-data@15.3.2/en/compact.json',
    'https://cdn.jsdelivr.net/npm/emojibase-data@16.0.3/en/compact.json',
  ],
  // the 50,000 most used English words, most common first ("word count")
  words: [
    'https://cdn.jsdelivr.net/gh/hermitdave/FrequencyWords@master/content/2018/en/en_50k.txt',
    'https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/en/en_50k.txt',
  ],
};

async function fetchKept(urls, kind) {
  let box = null;
  try {
    box = await caches.open('retro-search-data');
    for (const u of urls) {
      const hit = await box.match(u);
      if (hit) return kind === 'json' ? hit.json() : hit.text();
    }
  } catch {}
  let lastErr = null;
  for (const u of urls) {
    try {
      const res = await fetch(u);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      try {
        await box?.put(u, res.clone());
      } catch {}
      return kind === 'json' ? res.json() : res.text();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('download failed');
}

/* emoji list: [{ e, n (name), k (keywords), g (group) }] */
const GROUPS = [
  { id: 'recent', glyph: '🕘', name: 'Recent' },
  { id: 0, glyph: '😀', name: 'Smileys' },
  { id: 1, glyph: '🧑', name: 'People' },
  { id: 3, glyph: '🐶', name: 'Animals & nature' },
  { id: 4, glyph: '🍔', name: 'Food & drink' },
  { id: 5, glyph: '✈️', name: 'Travel & places' },
  { id: 6, glyph: '⚽', name: 'Activities' },
  { id: 7, glyph: '💡', name: 'Objects' },
  { id: 8, glyph: '🔣', name: 'Symbols' },
  { id: 9, glyph: '🏁', name: 'Flags' },
];
let emojiPromise = null;
function loadEmoji() {
  if (!emojiPromise)
    emojiPromise = fetchKept(SOURCES.emoji, 'json')
      .then(list =>
        list
          .filter(x => x.group !== 2 && x.group != null) // 2 = skin-tone pieces
          .sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9))
          .map(x => {
            const n = (x.label || x.annotation || '').toLowerCase();
            return { e: x.emoji || x.unicode, n, k: (x.tags || []).join(' ').toLowerCase(), g: x.group };
          })
          .filter(x => x.e && x.n),
      )
      .catch(e => {
        emojiPromise = null; // try again next time
        throw e;
      });
  return emojiPromise;
}

let speller = null;
let spellPromise = null;
export function loadSpeller() {
  if (speller) return Promise.resolve(speller);
  if (!spellPromise)
    spellPromise = fetchKept(SOURCES.words, 'text')
      .then(text => {
        const s = createSpeller();
        s.load(text);
        speller = s;
        return s;
      })
      .catch(e => {
        spellPromise = null;
        throw e;
      });
  return spellPromise;
}
export const spellerReady = () => speller;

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

function useEscBack(onBack) {
  useEffect(() => {
    const key = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onBack();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onBack]);
}

function Loading({ what, error, retry }) {
  return error ? (
    <div className="tool-note">
      Couldn't download the {what} (needs internet the first time).
      <button className="btn small" onClick={retry}>
        Try again
      </button>
    </div>
  ) : (
    <div className="tool-note">
      Getting the {what} ready <span className="spin" />
    </div>
  );
}

/* ───────────────────────── emoji picker ───────────────────────── */
const COLS = 10;
function emojiScore(x, q, words) {
  if (x.n === q) return 100;
  if (x.n.startsWith(q)) return 80;
  const names = x.n.split(/[\s:,-]+/);
  if (names.some(w => w.startsWith(q))) return 60;
  const tags = x.k.split(' ');
  if (tags.includes(q)) return 55;
  if (words.every(w => names.some(n => n.startsWith(w)) || tags.some(t => t.startsWith(w)))) return 45;
  if (tags.some(t => t.startsWith(q))) return 35;
  if (x.n.includes(q) || x.k.includes(q)) return 15;
  return 0;
}

export function EmojiPicker({ initial = '', copy, onBack }) {
  const [all, setAll] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState(initial);
  // search a moment after typing stops, not on every keystroke
  const [query, setQuery] = useState(initial);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q), q.trim() ? 90 : 0);
    return () => clearTimeout(t);
  }, [q]);
  // draw big lists in chunks so typing never stalls
  const [limit, setLimit] = useState(80);
  const [recent, setRecent] = useState(() => store.get('emojiRecent', []));
  const [group, setGroup] = useState(() => (store.get('emojiRecent', []).length ? 'recent' : 0));
  const [sel, setSel] = useState(0);
  const [hover, setHover] = useState(null);
  const [flash, setFlash] = useState(null);
  const inputRef = useRef(null);
  const gridRef = useRef(null);
  useEscBack(onBack);

  const load = () => {
    setError(null);
    loadEmoji().then(setAll, e => setError(String(e?.message || e)));
  };
  useEffect(load, []);
  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 40);
  }, []);

  const shown = useMemo(() => {
    if (!all) return [];
    const qq = query.trim().toLowerCase();
    if (qq) {
      const words = qq.split(/\s+/);
      const hits = [];
      for (const x of all) {
        const sc = emojiScore(x, qq, words);
        if (sc > 0) hits.push([x, sc]);
      }
      return hits
        .sort((a, b) => b[1] - a[1])
        .slice(0, 240)
        .map(([x]) => x);
    }
    if (group === 'recent') return recent.map(e => all.find(x => x.e === e) || { e, n: '' });
    return all.filter(x => x.g === group);
  }, [all, query, group, recent]);
  useEffect(() => {
    setSel(0);
    setLimit(80);
  }, [query, group]);
  useEffect(() => {
    if (limit >= shown.length) return;
    const t = setTimeout(() => setLimit(l => l + 120), 16);
    return () => clearTimeout(t);
  }, [limit, shown]);

  const pick = x => {
    if (!x) return;
    copy(x.e);
    const next = [x.e, ...recent.filter(e => e !== x.e)].slice(0, 30);
    setRecent(next);
    store.set('emojiRecent', next);
    setFlash(x.e);
    clearTimeout(pick.t);
    pick.t = setTimeout(() => setFlash(null), 1100);
  };

  // keep the selected emoji in view
  useLayoutEffect(() => {
    gridRef.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const onKey = e => {
    const n = shown.length;
    if (!n) return;
    const move = d => {
      e.preventDefault();
      setSel(s => Math.max(0, Math.min(n - 1, s + d)));
    };
    if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'ArrowLeft') move(-1);
    else if (e.key === 'ArrowDown') move(COLS);
    else if (e.key === 'ArrowUp') move(-COLS);
    else if (e.key === 'Enter') {
      e.preventDefault();
      pick(shown[sel]);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const i = GROUPS.findIndex(g => g.id === group);
      setQ('');
      setGroup(GROUPS[(i + (e.shiftKey ? GROUPS.length - 1 : 1)) % GROUPS.length].id);
    }
  };

  const focus = hover ?? shown[sel];
  return (
    <div className="tool emoji-tool" onKeyDown={onKey}>
      <div className="tool-head">
        <button className="tool-back" onClick={onBack} title="Back (Esc)">
          ‹
        </button>
        <input
          ref={inputRef}
          className="tool-input"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="Search emoji…"
          spellCheck={false}
        />
      </div>
      {!query.trim() && (
        <div className="emoji-tabs">
          {GROUPS.map(g => (
            <button
              key={g.id}
              className={'emoji-tab' + (group === g.id ? ' on' : '')}
              title={g.name}
              onMouseDown={e => e.preventDefault()}
              onClick={() => setGroup(g.id)}
            >
              {g.glyph}
            </button>
          ))}
        </div>
      )}
      {!all ? (
        <Loading what="emoji list" error={error} retry={load} />
      ) : (
        <div
          className={'emoji-grid' + (query.trim() ? ' searching' : '')}
          ref={gridRef}
          key={String(group) + '|' + (query.trim() ? 'q' : '')}
          onMouseLeave={() => setHover(null)}
        >
          {!shown.length && (
            <div className="tool-note">{group === 'recent' && !query.trim() ? 'Emoji you copy will show up here.' : 'No emoji found.'}</div>
          )}
          {shown.slice(0, limit).map((x, i) => (
            <button
              key={x.e + i}
              data-i={i}
              className={'emoji-cell' + (i === sel ? ' sel' : '') + (flash === x.e ? ' flash' : '')}
              style={{ '--d': Math.min(i, 40) * 6 + 'ms' }}
              onMouseEnter={() => setHover(x)}
              onClick={() => setSel(i)}
              onDoubleClick={() => pick(x)}
            >
              <span className="emoji-glyph">{x.e}</span>
            </button>
          ))}
        </div>
      )}
      <div className="emoji-foot">
        {flash ? (
          <span className="emoji-copied">
            <span className="emoji-big">{flash}</span> copied to clipboard
          </span>
        ) : focus ? (
          <>
            <span className="emoji-big">{focus.e}</span>
            <span className="emoji-name">{focus.n || ' '}</span>
          </>
        ) : (
          <span className="emoji-name dim">double-click to copy</span>
        )}
        <span className="emoji-hint">double-click or ↵ to copy</span>
      </div>
    </div>
  );
}

/* ───────────────────────── spell checker ───────────────────────── */
export function SpellChecker({ initial = '', copy, onBack }) {
  const [sp, setSp] = useState(() => speller);
  const [error, setError] = useState(null);
  const [text, setText] = useState(initial);
  const [shownText, setShownText] = useState(initial);
  const [sel, setSel] = useState(0);
  const [flash, setFlash] = useState(null);
  const inputRef = useRef(null);
  useEscBack(onBack);

  const load = () => {
    setError(null);
    loadSpeller().then(setSp, e => setError(String(e?.message || e)));
  };
  useEffect(() => {
    if (!sp) load();
    setTimeout(() => inputRef.current?.focus(), 40);
  }, []);
  // a short pause after typing before checking
  useEffect(() => {
    const t = setTimeout(() => setShownText(text), 70);
    return () => clearTimeout(t);
  }, [text]);

  const result = useMemo(() => {
    if (!sp) return null;
    const t = shownText.trim();
    if (!t) return null;
    const words = t.split(/\s+/);
    if (words.length > 1) {
      const fixed = sp.correctPhrase(t);
      return { phrase: true, ok: !fixed, best: fixed || t, list: fixed ? [fixed] : [] };
    }
    const list = sp.suggest(t, 8);
    const ok = list[0]?.exact;
    return { phrase: false, ok, best: list[0]?.word, list };
  }, [sp, shownText]);
  useEffect(() => setSel(0), [shownText]);

  const items = result ? (result.phrase ? [result.best] : result.list.map(x => x.word)) : [];
  const take = w => {
    if (!w) return;
    copy(w);
    setFlash(w);
    clearTimeout(take.t);
    take.t = setTimeout(() => setFlash(null), 1100);
  };
  const onKey = e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel(s => Math.min(items.length - 1, s + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel(s => Math.max(0, s - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      take(items[sel]);
    }
  };
  const top = result?.list?.[0];
  const conf = (s, i) => {
    // rough confidence bar relative to the best guess
    const best = top?.score ?? s;
    return Math.max(0.12, Math.min(1, 1 - (best - s) / 4)) * (i === 0 ? 1 : 0.85);
  };

  return (
    <div className="tool spell-tool" onKeyDown={onKey}>
      <div className="tool-head">
        <button className="tool-back" onClick={onBack} title="Back (Esc)">
          ‹
        </button>
        <input
          ref={inputRef}
          className="tool-input"
          value={text}
          onChange={e => setText(e.target.value)}
          placeholder="Type a word the way you think it's spelled…"
          spellCheck={false}
        />
      </div>
      {!sp ? (
        <Loading what="dictionary" error={error} retry={load} />
      ) : !result ? (
        <div className="tool-note">Type any word (or a whole sentence) and I'll work out what you meant.</div>
      ) : (
        <div className="spell-list" key={shownText}>
          {result.ok ? (
            <>
              <div className="spell-ok">
                <span className="spell-check">✓</span> “{shownText.trim()}” is spelled right
              </div>
              {items.length > 1 && <div className="spell-label small">Similar words</div>}
            </>
          ) : (
            <div className="spell-label">{result.phrase ? 'Corrected' : 'Did you mean'}</div>
          )}
          {items
            .filter((w, i) => !(result.ok && i === 0 && !result.phrase))
            .map((w, i0) => {
              const i = result.ok && !result.phrase ? i0 + 1 : i0;
              const s = result.list?.[i]?.score;
              return (
                <button
                  key={w + i}
                  className={'spell-row' + (i === sel ? ' sel' : '') + (i === 0 && !result.ok ? ' best' : '') + (flash === w ? ' flash' : '')}
                  style={{ '--n': i0 }}
                  onMouseEnter={() => setSel(i)}
                  onClick={() => take(w)}
                >
                  <span className="spell-word">{flash === w ? 'copied ✓' : w}</span>
                  {!result.phrase && s != null && (
                    <span className="spell-conf">
                      <i style={{ width: conf(s, i) * 100 + '%' }} />
                    </span>
                  )}
                  <span className="spell-hint">{i === sel ? 'copy ↵' : ''}</span>
                </button>
              );
            })}
        </div>
      )}
    </div>
  );
}
