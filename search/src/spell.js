// Spell checker: figures out the word you were trying to type.
//
// Candidates are scored on:
//  - a typo distance that knows how people actually mistype: neighbouring
//    keys, swapped letters, doubled/dropped letters and vowel mix-ups cost
//    less than random errors
//  - how the word sounds (a phonetic key), so "fonetik" finds "phonetic"
//  - how common the word is, so likely words win ties
//
// load(text): "word count" lines, most common first.

const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const KEYPOS = {};
ROWS.forEach((r, y) => [...r].forEach((c, x) => (KEYPOS[c] = [x + y * 0.5, y])));
const VOWELS = new Set('aeiouy');
const SOUND_PAIRS = new Set(['ck', 'cs', 'sz', 'fv', 'gj', 'kq', 'mn', 'bp', 'dt', 'cq', 'xz', 'gk']);

// letters are coded 0..26 (26 = apostrophe); costs are looked up in tables
const code = ch => (ch === "'" ? 26 : ch.charCodeAt(0) - 97);
const IS_VOWEL = new Uint8Array(27);
for (const v of VOWELS) IS_VOWEL[code(v)] = 1;
const SUB = new Float32Array(27 * 27);
for (let i = 0; i < 27; i++)
  for (let j = 0; j < 27; j++) {
    if (i === j) continue;
    const a = i === 26 ? "'" : String.fromCharCode(97 + i),
      b = j === 26 ? "'" : String.fromCharCode(97 + j);
    const pa = KEYPOS[a],
      pb = KEYPOS[b];
    let c = 1;
    if (IS_VOWEL[i] && IS_VOWEL[j]) c = 0.45; // recieve / seperate
    else if (pa && pb && Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) <= 1.2) c = 0.5; // fat finger
    else if (SOUND_PAIRS.has(a < b ? a + b : b + a)) c = 0.5; // sound alike
    SUB[i * 27 + j] = c;
  }
const toCodes = w => {
  const a = new Uint8Array(w.length);
  for (let i = 0; i < w.length; i++) a[i] = code(w[i]);
  return a;
};

// Weighted Damerau-Levenshtein with a cut-off (returns > max when too far).
// Works on letter codes with three reusable rows, so checking 50k words per
// keystroke stays fast.
let R0 = new Float32Array(64), R1 = new Float32Array(64), R2 = new Float32Array(64);
function distance(a, b, max) {
  const la = a.length,
    lb = b.length;
  if (Math.abs(la - lb) * 0.35 > max) return max + 1;
  if (lb + 1 > R0.length) {
    R0 = new Float32Array(lb + 1);
    R1 = new Float32Array(lb + 1);
    R2 = new Float32Array(lb + 1);
  }
  let prev2 = R0,
    prev = R1,
    cur = R2;
  for (let j = 0; j <= lb; j++) prev[j] = j * 0.9;
  for (let i = 1; i <= la; i++) {
    cur[0] = i * 0.9;
    let rowMin = cur[0];
    const ca = a[i - 1];
    const delCost = i > 1 && a[i - 2] === ca ? 0.35 : IS_VOWEL[ca] ? 0.7 : 0.9;
    const subRow = ca * 27;
    for (let j = 1; j <= lb; j++) {
      const cb = b[j - 1];
      // dropping or adding a letter is cheap when it's a doubled letter
      let v = prev[j] + delCost;
      const ins = cur[j - 1] + (j > 1 && b[j - 2] === cb ? 0.35 : IS_VOWEL[cb] ? 0.7 : 0.9);
      if (ins < v) v = ins;
      const sub = prev[j - 1] + SUB[subRow + cb];
      if (sub < v) v = sub;
      if (i > 1 && j > 1 && ca === b[j - 2] && a[i - 2] === cb) {
        const sw = prev2[j - 2] + 0.45; // swapped letters
        if (sw < v) v = sw;
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    const t = prev2;
    prev2 = prev;
    prev = cur;
    cur = t;
  }
  return prev[lb];
}

// A simple phonetic key (in the spirit of Metaphone): words that sound
// alike get the same key.
export function soundKey(w) {
  let s = w.toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return '';
  s = s
    .replace(/^kn|^gn|^pn|^wr|^ps/, m => m[1])
    .replace(/^x/, 's')
    .replace(/^wh/, 'w')
    .replace(/mb$/, 'm')
    .replace(/ph/g, 'f')
    .replace(/gh(?=[^aeiou]|$)/g, '')
    .replace(/tch/g, 'ch')
    .replace(/sch/g, 'sk')
    .replace(/(c|s)h/g, 'x')
    .replace(/ti(?=[ao])/g, 'x')
    .replace(/c(?=[iey])/g, 's')
    .replace(/ck/g, 'k')
    .replace(/[cq]/g, 'k')
    .replace(/dg(?=[iey])/g, 'j')
    .replace(/d/g, 't')
    .replace(/g(?=[iey])/g, 'j')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's')
    .replace(/v/g, 'f')
    .replace(/(.)\1+/g, '$1');
  const first = s[0];
  const rest = s.slice(1).replace(/[aeiouyhw]/g, '');
  return (VOWELS.has(first) ? 'a' : first) + rest;
}

// A stricter sound key that keeps the vowel sounds: "rong" = "wrong",
// "nite" = "night", "skool" = "school", "kwik" = "quick", but "ring" differs.
export function strictKey(w) {
  let s = w.toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return '';
  s = s
    .replace(/^kn|^gn|^pn|^wr|^ps/, m => m[1])
    .replace(/^x/, 's')
    .replace(/^wh/, 'w')
    .replace(/mb$/, 'm')
    .replace(/qu/g, 'kw')
    .replace(/ph/g, 'f')
    .replace(/igh/g, 'i')
    .replace(/gh(?=[^aeiou]|$)/g, '')
    .replace(/tch/g, 'ch')
    .replace(/sch/g, 'sk')
    .replace(/(c|s)h/g, 'x')
    .replace(/ti(?=[ao])/g, 'x')
    .replace(/c(?=[iey])/g, 's')
    .replace(/ck/g, 'k')
    .replace(/[cq]/g, 'k')
    .replace(/dg(?=[iey])/g, 'j')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's')
    .replace(/(?!^)y/g, 'i')
    .replace(/ee|ea|ie|ei/g, 'i')
    .replace(/oo|ou/g, 'u')
    .replace(/ai|ay/g, 'a')
    .replace(/(.)\1+/g, '$1');
  if (s.length > 3 && /[^aeiou]e$/.test(s)) s = s.slice(0, -1); // silent e
  return s;
}

export function createSpeller() {
  let words = []; // most common first
  let freq = new Map(); // word -> log frequency
  let byKey = new Map(); // sound key -> [words]
  let byStrict = new Map(); // strict sound key -> [words]
  let maxLog = 1;
  let codes = []; // letter codes per word (same order as words)

  function load(text) {
    words = [];
    codes = [];
    freq = new Map();
    byKey = new Map();
    byStrict = new Map();
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const sp = line.indexOf(' ');
      const w = (sp > 0 ? line.slice(0, sp) : line).trim().toLowerCase();
      const n = sp > 0 ? Number(line.slice(sp + 1)) : 1;
      if (!w || !/^[a-z][a-z']*$/.test(w) || freq.has(w)) continue;
      // single letters other than a / i are mostly noise in subtitle lists
      if (w.length === 1 && w !== 'a' && w !== 'i') continue;
      const lf = Math.log10((n || 1) + 1);
      freq.set(w, lf);
      words.push(w);
      codes.push(toCodes(w));
      const k = soundKey(w);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(w);
      const sk = strictKey(w);
      if (!byStrict.has(sk)) byStrict.set(sk, []);
      byStrict.get(sk).push(w);
    }
    maxLog = words.length ? freq.get(words[0]) : 1;
    return words.length;
  }

  const known = w => freq.has(w);

  /** Best guesses for one word: [{ word, score, exact }] */
  function suggest(input, n = 8) {
    const raw = input.trim();
    const w = raw.toLowerCase().replace(/[^a-z']/g, '');
    if (!w) return [];
    const wc = toCodes(w);
    const maxD = w.length <= 3 ? 1.3 : w.length <= 5 ? 2.0 : w.length <= 8 ? 2.6 : 3.4;
    const sounds = new Set(byKey.get(soundKey(w)) || []);
    const soundsExact = new Set(byStrict.get(strictKey(w)) || []);
    const scored = new Map();
    const consider = (cand, d) => {
      // sounding exactly right outweighs silent letters ("nite" → "night")
      if (soundsExact.has(cand)) d = Math.min(d, 1.0);
      const f = freq.get(cand) / maxLog; // 0..1, common words near 1
      let score = -d * 1.3 + f * 2.4;
      if (soundsExact.has(cand)) score += 1.7; // sounds just the same
      else if (sounds.has(cand)) score += 0.6; // sounds similar
      if (cand[0] === w[0]) score += 0.3; // people rarely miss the first letter
      // typing an exact word counts for a lot, but only if it's a real,
      // reasonably common word (word lists contain common typos too)
      if (cand === w) score += f > 0.5 ? 3 : f > 0.4 ? 1.4 : 0.4;
      const old = scored.get(cand);
      if (old === undefined || score > old) scored.set(cand, score);
    };
    for (let i = 0; i < words.length; i++) {
      const cc = codes[i];
      if (Math.abs(cc.length - wc.length) * 0.35 > maxD) continue;
      const d = distance(wc, cc, maxD);
      if (d <= maxD) consider(words[i], d);
    }
    // sound-alikes further apart in spelling ("fonetik" → "phonetic")
    for (const cand of new Set([...soundsExact, ...sounds])) {
      if (scored.has(cand)) continue;
      const d = distance(wc, toCodes(cand), 9);
      consider(cand, Math.min(d, maxD + 0.6));
    }
    const out = [...scored.entries()].sort((a, b) => b[1] - a[1]);
    return out.slice(0, n).map(([word, score]) => ({ word: matchCase(raw, word), score, exact: word === w }));
  }

  // keep the user's capitalisation style
  function matchCase(src, w) {
    if (src.length > 1 && src === src.toUpperCase()) return w.toUpperCase();
    if (src[0] && src[0] === src[0].toUpperCase() && src[0] !== src[0].toLowerCase()) return w[0].toUpperCase() + w.slice(1);
    return w;
  }

  /** Whole phrase: fix each word that isn't a known word. */
  function correctPhrase(text) {
    const parts = text.split(/(\s+)/);
    let changed = false;
    const fixed = parts.map(p => {
      if (!p.trim()) return p;
      const m = /^([^a-zA-Z']*)([a-zA-Z']+)([^a-zA-Z']*)$/.exec(p);
      if (!m) return p;
      const lw = m[2].toLowerCase();
      if (lw.length < 2 || known(lw)) return p;
      const best = suggest(m[2], 1)[0];
      if (!best) return p;
      changed = true;
      return m[1] + best.word + m[3];
    });
    return changed ? fixed.join('') : null;
  }

  return { load, suggest, known, correctPhrase, get size() { return words.length; } };
}
