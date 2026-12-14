// The Downloader: opens out of the search panel. Searches YouTube (with
// yt-dlp, through the helper), Pixabay (free videos and sound effects) and
// MyInstants (meme sounds) side by side, previews anything in a little
// Spotify-style player, and downloads a chosen part in the chosen format
// into your media folder, then can drop it into DaVinci Resolve.
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import * as zebar from 'https://esm.sh/zebar@3.0';
import { reportProblem } from '../../shared/life.js';
import { openSettingsWindow } from '../../shared/open-settings.js';
import { getSettings, onSettings, setSettings } from '../../shared/settings.js';

/* ───────────────────────── plumbing ───────────────────────── */
let H = null; // the search panel's helper() call
let ytLog = () => {};
let mediaBase = () => null; // where the helper streams previews from
export function initYouTube(helperFn, logFn, mediaBaseFn) {
  H = helperFn;
  if (logFn) ytLog = logFn;
  if (mediaBaseFn) mediaBase = mediaBaseFn;
}
// Streams a preview through the helper, with the headers yt-dlp says the
// address needs (YouTube refuses many of them otherwise).
async function viaHelper(url, headers) {
  const base = mediaBase();
  if (!base || !url) return url;
  const r = await H('ytproxy', { url, headers: JSON.stringify(headers || {}) }).catch(() => null);
  return r && r.key ? base + r.key : url;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const kept = {
  get(k, d) {
    try {
      const v = localStorage.getItem('yt-' + k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('yt-' + k, JSON.stringify(v));
    } catch {}
  },
};

// Starts a helper job and feeds its output lines until it ends.
async function runJob(cmd, args, onLine, owner) {
  const r = await H(cmd, args);
  if (!r || r.error) throw new Error(r?.error || 'could not start');
  if (!r.job) return { exit: 0, start: r }; // answered straight away (e.g. already there)
  if (owner) owner.jobId = r.job;
  let from = 0;
  let wait = 200;
  for (;;) {
    await sleep(wait);
    wait = Math.min(500, wait + 100);
    if (owner?.cancelled) {
      await H('jobkill', { id: r.job }).catch(() => {});
      throw new Error('cancelled');
    }
    const p = await H('jobpoll', { id: r.job, from });
    for (const l of p.lines || []) onLine?.(l);
    from = p.next ?? from;
    if (p.done) return { exit: p.exit, start: r };
  }
}

const ytError = lines => {
  const e = [...lines].reverse().find(l => /ERROR:/.test(l)) || [...lines].reverse().find(l => l.startsWith('ERR:')) || '';
  const m = e.replace(/^ERR:/, '').replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{11}:\s*)?/, '').trim();
  if (/sign in to confirm/i.test(m)) return 'YouTube wants a sign-in for this one (age or bot check)';
  if (/private video/i.test(m)) return 'This video is private';
  if (/not available/i.test(m) && /format/i.test(m)) return 'That quality isn’t available for this video';
  if (/unable to download|http error 403/i.test(m)) return 'YouTube refused the download — try updating yt-dlp';
  return m || 'Something went wrong';
};

/* ───────────────────────── formatting ───────────────────────── */
const fmtTime = s => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};
// "1:23.4" style for range edges
const fmtCut = s => {
  if (!Number.isFinite(s)) return '0:00.0';
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`;
};
const parseCut = t => {
  const parts = String(t).trim().split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n))) return null;
  return parts.reduce((a, n) => a * 60 + n, 0);
};
const fmtCount = n => {
  if (!Number.isFinite(n)) return '';
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
  return String(n);
};
const ago = d => {
  if (!d || !/^\d{8}$/.test(d)) return '';
  const t = new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));
  const days = (Date.now() - t) / 864e5;
  if (days < 1) return 'today';
  if (days < 30) return Math.floor(days) + 'd ago';
  if (days < 365) return Math.floor(days / 30) + 'mo ago';
  return Math.floor(days / 365) + 'y ago';
};
const qualityLabel = (h, fps) => {
  if (!h) return '';
  const base = h >= 4320 ? '8K' : h >= 2160 ? '4K' : h + 'p';
  return base + (fps > 30 && h < 2160 ? Math.round(fps) : '');
};
const heightLabel = h => (h >= 4320 ? '8K' : h >= 2160 ? '4K' : h + 'p');

/* Does the video say it's free to use? Returns { level, why } or null.
   level: 'cc' (YouTube's Creative Commons licence), 'free' (says so), 'credit'
   (free with credit), 'no' (says it's copyrighted). */
const FREE_RX = [
  [/\bno[\s-]*copyright(ed)?\b|\bnon[\s-]*copyright(ed)?\b|\bcopyright[\s-]*free\b|\bwithout copyright\b/i, 'says “no copyright”'],
  [/\broyalty[\s-]*free\b/i, 'says “royalty free”'],
  [/\bfree to use\b|\bfree for (commercial|personal) use\b|\bfree use\b/i, 'says “free to use”'],
  [/\bcreative commons\b|\bcc[\s-]?by\b|\bcc0\b/i, 'mentions Creative Commons'],
  [/\bpublic domain\b/i, 'says “public domain”'],
  [/\bncs\b|nocopyrightsounds/i, 'NCS release'],
  [/\bcopyright[\s-]*safe\b|\bsafe for (youtube|streaming|twitch)\b|\bstream[\s-]*safe\b/i, 'says “copyright safe”'],
];
const NOT_FREE_RX = /\bnot (copyright|royalty)[\s-]*free\b|\ball rights reserved\b|\bdo not (re)?upload\b|\bno re-?uploads?\b/i;
const CREDIT_RX = /\b(credit|attribution)\b[^.\n]{0,40}\b(required|appreciated|me|please|in (the )?description)|\bplease credit\b|\bgive credit\b/i;
function freeInfo(v, info) {
  if (info?.license && /creative commons/i.test(info.license)) return { level: 'cc', why: 'YouTube Creative Commons licence (reuse allowed)' };
  const text = [v.title, v.desc, info?.description?.slice(0, 3000), (info?.tags || []).join(' ')].filter(Boolean).join('\n');
  if (NOT_FREE_RX.test(text)) return { level: 'no', why: 'says it’s copyrighted' };
  for (const [rx, why] of FREE_RX)
    if (rx.test(text)) return CREDIT_RX.test(text) ? { level: 'credit', why: why + ', credit asked' } : { level: 'free', why };
  return null;
}

/* ───────────────────────── folder guessing ───────────────────────── */
const KINDS = [
  { test: /sound|sfx|audio/, words: ['sound effect', 'sound effects', 'sfx', 'sound fx', 'foley', 'whoosh', 'swoosh', 'boom', 'impact', 'ding', 'notification sound', 'click sound', 'sound clip', 'soundboard', 'vine boom', 'bruh sound', 'meme sound', 'audio effect', 'riser', 'hit sound'] },
  { test: /music|song|beat/, words: ['music', 'song', 'instrumental', 'beat', 'lofi', 'lo-fi', 'ncs', 'nocopyrightsounds', 'background music', 'bgm', 'soundtrack', 'ost', 'remix', 'phonk', 'edm', 'synthwave', 'piano', 'ambient', 'chill', 'dubstep', 'trap', 'hip hop', 'audio library', 'epic music', 'cinematic music', 'vlog music', 'gaming music', 'playlist', 'mix'] },
  { test: /green|chroma/, words: ['green screen', 'greenscreen', 'green-screen', 'chroma key', 'chromakey', 'chroma', 'green background', 'blue screen'] },
  { test: /meme/, words: ['meme', 'memes', 'funny', 'vine', 'bruh', 'reaction', 'tiktok', 'troll', 'cringe', 'sigma', 'skibidi', 'fail', 'moment', 'emote', 'dank', 'shitpost', 'lol'] },
  { test: /smoke|effect|vfx|\bfx/, words: ['smoke', 'explosion', 'fire', 'flames', 'vfx', 'particles', 'particle', 'dust', 'sparks', 'fog', 'mist', 'flash', 'glitch', 'lightning', 'overlay', 'light leak', 'lens flare', 'shockwave', 'muzzle flash', 'magic', 'energy', 'effect', 'effects', 'elements', 'black background'] },
  { test: /stock|footage|b-?roll/, words: ['stock footage', 'stock video', 'b-roll', 'broll', 'footage', 'drone', 'timelapse', 'time lapse', 'aerial', 'cinematic', 'nature', 'city', 'free footage', 'pexels', 'pixabay', 'landscape', 'ocean', 'sky', 'clouds', 'driving', '4k video'] },
  { test: /template/, words: ['template', 'templates', 'intro', 'outro', 'end screen', 'endscreen', 'lower third', 'lower thirds', 'subscribe button', 'subscribe animation', 'like button', 'mogrt', 'preset', 'after effects', 'davinci resolve', 'premiere pro', 'text animation', 'logo reveal', 'title animation'] },
  { test: /transition/, words: ['transition', 'transitions', 'swipe', 'zoom transition', 'glitch transition', 'wipe', 'whip pan', 'seamless transition', 'shape transition'] },
];
const has = (text, w) => new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])').test(text);
const words = s => (s || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [];

function guessFolder(v, info, folders, audio) {
  if (!folders.length) return { folder: '', why: '' };
  const title = (v.title || '').toLowerCase();
  const tags = (info?.tags || []).join(' ').toLowerCase();
  const desc = ((info?.description || v.desc || '').slice(0, 800) + ' ' + (v.channel || '')).toLowerCase();
  const learned = kept.get('learn', { ch: {}, w: {} });
  let best = { folder: '', score: 0, why: '' };
  // a sound kind (sfx) owns "sound effects"; the visual effects kind must
  // not grab it too
  for (const f of folders) {
    const fl = f.toLowerCase();
    let score = 0;
    let why = '';
    const note = (w, pts) => {
      score += pts;
      if (!why) why = w;
    };
    const kinds = KINDS.filter(k => k.test.test(fl));
    const kind = kinds.find(k => k.test.source.includes('sound')) && /sound|sfx|audio/.test(fl) ? [kinds.find(k => k.test.source.includes('sound'))] : kinds;
    const list = [...new Set([...kind.flatMap(k => k.words), ...words(fl).map(w => w.replace(/s$/, ''))])];
    for (const w of list) {
      const weight = 1 + 0.6 * (w.split(' ').length - 1);
      if (has(title, w)) note(w, 3 * weight);
      else if (has(tags, w)) note(w, 2 * weight);
      else if (has(desc, w)) note(w, 0.8 * weight);
    }
    const isSound = /music|song|sound|sfx|audio/.test(fl);
    if (audio && isSound) score += 1.5;
    if (!audio && isSound) score -= 0.5;
    if (v.channelId && learned.ch[v.channelId] === f) note('you saved this channel here before', 6);
    for (const w of words(v.title)) {
      const n = learned.w[w]?.[f];
      if (n) score += Math.min(2, 0.5 * n);
    }
    if (score > best.score) best = { folder: f, score, why };
  }
  if (best.score < 1) return { folder: kept.get('lastFolder', '') || '', why: '' };
  return best;
}
function learnFolder(v, folder) {
  const l = kept.get('learn', { ch: {}, w: {} });
  if (v.channelId) l.ch[v.channelId] = folder;
  for (const w of new Set(words(v.title))) {
    l.w[w] = l.w[w] || {};
    l.w[w][folder] = (l.w[w][folder] || 0) + 1;
  }
  // keep it small
  const keys = Object.keys(l.w);
  if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete l.w[k];
  kept.set('learn', l);
  kept.set('lastFolder', folder);
}

/* ───────────────────────── downloads (live outside the panel) ───────────────────────── */
const dl = { list: [], subs: new Set() };
const emit = () => {
  dl.list = [...dl.list];
  dl.subs.forEach(f => f(dl.list));
};
function useDownloads() {
  const [l, setL] = useState(dl.list);
  useEffect(() => {
    dl.subs.add(setL);
    return () => dl.subs.delete(setL);
  }, []);
  return l;
}
const patch = (d, p) => {
  Object.assign(d, p);
  emit();
};

function startDownload(opts) {
  const d = { key: Date.now() + '-' + Math.random(), stage: 'download', pct: 0, label: 'Starting…', ...opts };
  dl.list = [d, ...dl.list].slice(0, 30);
  emit();
  pipeline(d).catch(e => {
    if (d.cancelled) patch(d, { stage: 'cancelled', label: 'Cancelled' });
    else patch(d, { stage: 'error', label: e.message || 'Failed' });
    if (d.dir) H('ytclean', { dir: d.dir }).catch(() => {});
  });
}

async function pipeline(d) {
  let lines = [];
  let done = null;
  const span = d.end != null && d.start != null ? d.end - d.start : d.duration || 0;
  // a Pixabay video doesn't always have every size on its server; if the one
  // picked isn't there, the next size down is fetched instead
  const urls = [d.url, ...(d.fallbacks || [])];
  let res = null;
  for (let i = 0; i < urls.length; i++) {
    lines = [];
    done = null;
    res = await fetchOnce(d, urls[i], span, lines, v => (done = v));
    if (res.exit === 0 && done?.path) break;
    const missing = lines.some(l => /HTTP Error 404|HTTP Error 403|Unable to download webpage/i.test(l));
    if (!missing || i === urls.length - 1) break;
    H('ytclean', { dir: res.start.dir }).catch(() => {});
    patch(d, { pct: 0, label: 'That size isn’t there — trying a smaller one…' });
  }
  d.dir = res.start.dir;
  if (res.exit !== 0 || !done?.path) {
    const why = ytError(lines);
    reportProblem({ title: 'Couldn’t download “' + (d.name || 'that') + '”', detail: why, key: 'dl:' + d.key });
    throw new Error(why);
  }
  return finish(d, done, span);
}

// one yt-dlp run, reporting its progress onto the download's row
function fetchOnce(d, url, span, lines, setDone) {
  let part = 0;
  let last = 0;
  return runJob(
    'ytdownload',
    { url, name: d.name, start: d.start, end: d.end, height: d.height, audio: d.audio, afmt: d.afmt },
    l => {
      lines.push(l);
      if (lines.length > 400) lines.shift();
      if (l.startsWith('PROG\t')) {
        const [, pctS, speed, eta] = l.split('\t');
        const pct = parseFloat(pctS);
        if (!Number.isFinite(pct)) return;
        if (pct + 20 < last) part++;
        last = pct;
        const parts = d.audio ? 1 : 2;
        const overall = Math.min(99, ((Math.min(part, parts - 1) + pct / 100) / parts) * 100);
        patch(d, { pct: overall, label: `Downloading ${Math.round(overall)}%` + (speed && !/N\/?A|Unknown/i.test(speed) ? ' · ' + speed.trim() : '') + (eta && !/N\/?A|Unknown/i.test(eta) ? ' · ' + eta.trim() + ' left' : '') });
      } else if (l.startsWith('PP\t')) {
        const [, pp, st] = l.split('\t');
        if (st === 'started')
          patch(d, { label: /Merger/.test(pp) ? 'Joining video and audio…' : /ExtractAudio/.test(pp) ? 'Making the ' + (d.afmt || 'mp3').toUpperCase() + '…' : /Convertor|Remux/.test(pp) ? 'Converting…' : 'Finishing…' });
      } else if (l.startsWith('DONE\t')) {
        const [, path, vcodec, acodec] = l.split('\t');
        setDone({ path, vcodec, acodec });
      } else if (span > 0) {
        // a cut is fetched by ffmpeg, which only reports a time
        const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(l);
        if (m) {
          const t = +m[1] * 3600 + +m[2] * 60 + +m[3];
          const pct = Math.min(99, (t / span) * 100);
          patch(d, { pct, label: `Downloading section ${Math.round(pct)}%` });
        }
      }
    },
    d,
  );
}

async function finish(d, done, span) {
  let file = done.path;

  // DaVinci wants H.264 + AAC; YouTube's top sizes are often VP9/AV1/Opus
  // (Pixabay's videos already are H.264, and sounds stay sounds)
  if (d.src === 'yt' && !d.audio && (!/^(avc|h264)/i.test(done.vcodec || '') || /opus|vorbis/i.test(done.acodec || ''))) {
    let durS = span || d.duration || 0;
    const convert = async cpu => {
      patch(d, { stage: 'convert', pct: 0, label: 'Converting for DaVinci (H.264)…' });
      const out = [];
      let outPath = null;
      const r = await runJob(
        'ytconvert',
        { path: file, cpu },
        l => {
          out.push(l);
          const m = /^out_time_(?:us|ms)=(\d+)/.exec(l);
          if (m && durS > 0) {
            const pct = Math.min(99, (+m[1] / 1e6 / durS) * 100);
            patch(d, { pct, label: `Converting for DaVinci ${Math.round(pct)}%` + (cpu ? ' (CPU)' : '') });
          }
        },
        d,
      );
      outPath = r.start.out;
      return { ok: r.exit === 0, outPath, gpu: r.start.gpu };
    };
    let c = await convert(false);
    if (!c.ok && c.gpu) c = await convert(true);
    if (!c.ok) throw new Error('Couldn’t convert the video for DaVinci');
    file = c.outPath;
  }

  patch(d, { stage: 'move', pct: 100, label: 'Moving to ' + (d.folder || 'Videos') + '…' });
  const mv = await runJob('ytmove', { path: file, folder: d.folder, name: d.name, root: getSettings().mediaFolder || '' }, null, d);
  if (mv.exit !== 0) {
    reportProblem({ title: 'Couldn’t save “' + (d.name || 'the download') + '”', detail: 'Moving it into ' + (d.folder || 'your media folder') + ' failed. Is the folder (or Google Drive) there?', key: 'dlmove:' + d.key });
    throw new Error('Couldn’t move the file into ' + (d.folder || 'the folder'));
  }
  d.final = mv.start.dest;

  if (d.importResolve) {
    patch(d, { stage: 'import', label: 'Adding to DaVinci…' });
    const out = [];
    try {
      const r = await runJob('ytimport', { path: d.final }, l => out.push(l), d);
      const okLine = out.find(l => l.startsWith('OK'));
      if (okLine) d.note = 'Added to DaVinci · ' + okLine.slice(3);
      else if (out.some(l => /not-running/.test(l))) d.note = 'DaVinci isn’t open — saved only';
      else if (out.some(l => /no-project/.test(l))) d.note = 'No project open in DaVinci — saved only';
      else d.note = 'Couldn’t add to DaVinci' + (r.exit ? '' : '') + ' — saved only';
    } catch (e) {
      if (d.cancelled) throw e;
      d.note = /not-running/.test(e.message) ? 'DaVinci isn’t open — saved only' : 'Couldn’t add to DaVinci — saved only';
    }
  }
  // (the folder it really landed in: Videos\YouTube Downloads if Google
  // Drive wasn't there)
  const where = String(d.final || '').split('\\').slice(-2, -1)[0] || d.folder || 'Videos';
  patch(d, { stage: 'done', pct: 100, label: 'Saved to ' + where });
  if (d.dir) H('ytclean', { dir: d.dir }).catch(() => {});
}

/* ───────────────────────── Pixabay + MyInstants ─────────────────────────
   Which sources a search goes to: YouTube and Pixabay always (both have
   videos and sounds); MyInstants only has sounds, so a search that's
   plainly after a video ("explosion green screen", "falling meme video")
   skips it (a button still searches it anyway). */
const VIDEO_WORDS = ['video', 'videos', 'footage', 'clip', 'clips', 'green screen', 'greenscreen', 'green-screen', 'chroma', 'chroma key', 'overlay', 'overlays', 'b-roll', 'broll', 'stock footage', '4k', '1080p', '60fps', 'transition', 'transitions', 'animation', 'animated', 'background video', 'vfx', 'timelapse', 'time lapse', 'drone', 'template', 'scene', 'cinematic', 'gif', 'loop video'];
const SOUND_WORDS = ['sound', 'sounds', 'sfx', 'sound effect', 'sound effects', 'audio', 'noise', 'soundboard', 'meme sound', 'ringtone', 'earrape', 'mp3', 'wav', 'jingle', 'voice line', 'voiceline', 'music', 'song', 'beat', 'instrumental', 'bgm', 'boom', 'bruh', 'scream', 'laugh', 'ding', 'whoosh', 'fart'];
function intentOf(q) {
  const t = ' ' + q.toLowerCase() + ' ';
  const video = VIDEO_WORDS.some(w => has(t, w));
  const sound = SOUND_WORDS.some(w => has(t, w));
  return { video, sound };
}
// words that only say what kind of thing you want: left out when asking the
// stock sites, whose tags don't contain them
const KIND_WORDS = /\b(videos?|footage|clips?|sounds?|sfx|sound ?effects?|audio|mp3|mp4|wav|download|meme ?sound)\b/gi;
const cleanQuery = q => {
  const c = q.replace(KIND_WORDS, ' ').replace(/\s+/g, ' ').trim();
  return c || q.trim();
};

// a page or API answer fetched by the helper (see WebPages in RetroBar.cs)
async function webJob(url, mode) {
  const r = await H('webget', { url, mode });
  if (!r || r.error) throw new Error(r?.error || 'couldn’t ask');
  for (let wait = 250; ; wait = Math.min(600, wait + 100)) {
    await sleep(wait);
    const p = await H('webpoll', { id: r.job });
    if (p && p.done) {
      if (p.error) {
        const e = new Error(p.error);
        e.status = p.status;
        throw e;
      }
      return p.data;
    }
  }
}
const titleCase = t => String(t || '').split(',')[0].trim().replace(/\b\w/g, c => c.toUpperCase());
function pixabayFromApi(data) {
  return (data?.hits || []).map(h => {
    const v = h.videos || {};
    const sizes = ['large', 'medium', 'small', 'tiny'].filter(k => v[k]?.url).map(k => ({ k, url: v[k].url, w: v[k].width, h: v[k].height, size: v[k].size }));
    return {
      src: 'px',
      kind: 'video',
      id: 'px:v' + h.id,
      title: titleCase(h.tags) || 'Pixabay video',
      desc: h.tags || '',
      channel: h.user || 'Pixabay',
      duration: h.duration || 0,
      thumb: v.tiny?.thumbnail || v.small?.thumbnail || null,
      poster: v.medium?.thumbnail || v.large?.thumbnail || v.small?.thumbnail || null,
      preview: v.tiny?.url || v.small?.url || sizes[0]?.url,
      sizes,
      w: sizes[0]?.w,
      h: sizes[0]?.h,
      page: h.pageURL || '',
    };
  });
}
// Pixabay asks API users to keep answers for a day
const pxCache = {
  get(q) {
    const all = kept.get('pxcache', {});
    const hit = all[q];
    return hit && Date.now() - hit.at < 864e5 ? hit.data : null;
  },
  set(q, data) {
    const all = kept.get('pxcache', {});
    all[q] = { at: Date.now(), data };
    const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
    for (const k of keys.slice(40)) delete all[k];
    kept.set('pxcache', all);
  },
};
/* Sound effects: Freesound's sounds, found through Openverse (openverse.org,
   WordPress' search engine for openly licensed media), which anyone may use
   without an account or key. Pixabay doesn't let programs search its sound
   effects (no API for them, and its terms forbid robots reading its pages),
   and many of Pixabay's sound effects are Freesound's anyway. Only sounds
   anyone may use: CC0 (no credit needed) and CC BY (free, but credit the
   maker). What you get is Freesound's high-quality MP3 copy of the sound. */
const OV_AUDIO = 'https://api.openverse.org/v1/audio/';
function ovLicence(l, ver) {
  if (l === 'cc0' || l === 'pdm') return { name: 'CC0 (public domain)', credit: false };
  if (l === 'by') return { name: 'CC BY ' + (ver || '') + ' (Attribution)', credit: true };
  return null;
}
function openverseFrom(data) {
  const out = [];
  for (const h of data?.results || []) {
    const lic = ovLicence(h.license, h.license_version);
    // its MP3 (Openverse lists Freesound's preview copy, sometimes as an extra file)
    const files = [{ url: h.url, filetype: h.filetype }, ...(h.alt_files || [])];
    const mp3 = (files.find(f => /mp3/i.test(f.filetype || '') || /\.mp3(\?|$)/i.test(f.url || '')) || files[0])?.url;
    if (!lic || !mp3 || !/^https:\/\//.test(mp3)) continue;
    out.push({
      src: 'fs',
      kind: 'sound',
      id: 'fs:' + h.id,
      title: h.title ? h.title.replace(/\.(wav|mp3|ogg|flac|aiff?|m4a)$/i, '').replace(/_+/g, ' ') : 'Sound',
      desc: [].concat(h.tags || []).map(t => t?.name || t).filter(Boolean).slice(0, 12).join(', '),
      channel: h.creator || 'Freesound',
      duration: h.duration ? h.duration / 1000 : 0,
      thumb: h.thumbnail || null,
      preview: mp3,
      file: mp3,
      page: h.foreign_landing_url || '',
      licence: lic.name,
      credit: lic.credit,
      attribution: h.attribution || '',
    });
  }
  return out;
}
// where an item comes from, and what you may do with it
const SRC_NAME = { yt: 'YouTube', px: 'Pixabay', fs: 'Freesound', mi: 'MyInstants' };
function rightsOf(v) {
  if (v.src === 'px') return { licence: 'Pixabay Content License', copy: 'free to use, no credit needed', ok: true };
  if (v.src === 'fs')
    return v.credit
      ? { licence: v.licence, copy: 'free to use; credit “' + v.channel + '” (Freesound)', ok: true }
      : { licence: v.licence, copy: 'free to use, no credit needed', ok: true };
  return { licence: 'Uploaded by users', copy: 'may be copyrighted', ok: false };
}

let pxProblemShown = false;
function pixabayProblem(err, kind) {
  if (pxProblemShown) return;
  pxProblemShown = true;
  const key = getSettings().pixabayKey;
  reportProblem({
    title: kind === 'sound' ? 'No sound effects from Pixabay' : 'Pixabay didn’t answer the video search',
    detail:
      kind === 'sound'
        ? 'Pixabay doesn’t let programs search its sound effects; they come from Freesound instead.'
        : (err?.status ? 'It said ' + err.status + '. ' : '') +
          (!key ? 'With your own free Pixabay API key (Pane Killer settings › Downloader), videos come straight from Pixabay’s API.' : 'Try again in a moment.'),
    key: 'pixabay-' + kind,
    actions: kind === 'sound' || !key ? [{ id: 'settings', label: 'Open settings' }] : [],
  }, () => openSettingsWindow(zebar, 'downloader'));
}
let fsProblemShown = false;
function freesoundProblem(err) {
  if (fsProblemShown) return;
  fsProblemShown = true;
  reportProblem({
    title: 'The sound effects search didn’t answer',
    detail: (err?.status === 429 ? 'Openverse says too many searches for now. ' : err?.status ? 'Openverse said ' + err.status + '. ' : '') + 'Try again in a moment.',
    key: 'freesound',
  });
}
const pxErrText = (e, kind) =>
  e?.status === 403 || e?.status === 429
    ? 'Pixabay turned the search away' + (kind === 'video' && !getSettings().pixabayKey ? ' — add a Pixabay API key in settings' : '')
    : e?.message === 'unreadable'
      ? 'Pixabay’s page changed; couldn’t read it'
      : 'Couldn’t reach Pixabay';
function myInstantsFrom(list) {
  return [].concat(list || []).map(x => {
    const slug = (/instant\/([^/]+)\/?$/.exec(x.page || '') || [])[1] || x.mp3;
    return { src: 'mi', kind: 'sound', id: 'mi:' + slug, title: x.name || 'Sound', desc: '', channel: 'MyInstants', duration: 0, color: x.color || '', preview: x.mp3, file: x.mp3, page: x.page || '' };
  });
}

/* ───────────────────────── search entries ───────────────────────── */
const isVideoEntry = e => e && e.id && /^[\w-]{11}$/.test(e.id) && !/\/(channel|playlist)|\/@/.test(e.url || '');
const isPlaylistEntry = e => e && e.id && (/[?&]list=/.test(e.url || '') || (e.ie_key === 'YoutubeTab' && /^(PL|OL|UU|FL|RD|LL|OLAK)/.test(e.id)));
const toVideo = e => ({
  kind: 'video',
  id: e.id,
  title: e.title || '',
  channel: e.channel || e.uploader || '',
  channelId: e.channel_id || '',
  duration: e.duration || 0,
  views: e.view_count,
  desc: e.description || '',
  live: e.live_status === 'is_live' || e.live_status === 'is_upcoming',
  short: /\/shorts\//.test(e.url || ''),
  thumb: `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg`,
  verified: !!e.channel_is_verified,
});
const bestThumb = e => {
  const t = [].concat(e.thumbnails || []).filter(x => x && x.url);
  return t.length ? t[t.length - 1].url : null;
};
const toPlaylist = e => ({
  kind: 'playlist',
  id: 'pl:' + e.id,
  listId: e.id,
  title: e.title || 'Playlist',
  channel: e.channel || e.uploader || '',
  count: Number.isFinite(e.playlist_count) ? e.playlist_count : null,
  thumb: bestThumb(e),
  children: [],
  expanded: false,
  loading: false,
  more: true,
  error: null,
});
const TEN_MIN = 600;
// (live videos and ones with no known length stay)
const underTen = v => !(v.duration > TEN_MIN);

/* What yt-dlp picked for the preview: one file with sound, a video stream
   plus a separate audio stream, or audio alone. */
function parseStream(lines) {
  const json = lines.find(l => l.startsWith('{'));
  if (!json) {
    const url = lines.find(l => /^https?:\/\//.test(l));
    return url ? { url } : null;
  }
  let d;
  try {
    d = JSON.parse(json);
  } catch {
    return null;
  }
  const playable = f => f && f.url && !/m3u8|manifest/i.test((f.protocol || '') + ' ' + f.url);
  const fmts = (d.requested_formats && d.requested_formats.length ? d.requested_formats : [d]).filter(playable);
  const has = (f, k) => f[k] && f[k] !== 'none';
  const hd = f => f.http_headers || d.http_headers || {};
  const both = fmts.find(f => has(f, 'vcodec') && has(f, 'acodec'));
  if (both) return { url: both.url, headers: hd(both) };
  const v = fmts.find(f => has(f, 'vcodec'));
  const a = fmts.find(f => has(f, 'acodec'));
  if (v && a) return { url: v.url, headers: hd(v), audioUrl: a.url, audioHeaders: hd(a) };
  if (a) return { url: a.url, headers: hd(a), audioOnly: true };
  if (v) return { url: v.url, headers: hd(v) };
  return null;
}

/* ───────────────────────── panel memory between opens ───────────────────────── */
const mem = { q: '', results: [], info: {}, cur: null, px: null, mi: null };
const streams = {}; // id -> { url, at }

/* ───────────────────────── pieces ───────────────────────── */
function Icon({ d, size = 14, fill = false }) {
  return (
    <svg className={'yt-ico' + (fill ? ' fill' : '')} viewBox="0 0 16 16" width={size} height={size}>
      <path d={d} />
    </svg>
  );
}
const I = {
  play: 'M5 3.2v9.6L12.6 8z',
  pause: 'M4.5 3h2.6v10H4.5zM8.9 3h2.6v10H8.9z',
  prev: 'M4 3h1.6v10H4zM12.5 3v10L6.3 8z',
  next: 'M10.4 3H12v10h-1.6zM3.5 3v10L9.7 8z',
  down: 'M8 2v8.5M4.5 7.3 8 10.8l3.5-3.5M3 13.5h10',
  back: 'M10 3 5 8l5 5',
  vol: 'M2.5 6h2.5L8.5 3v10L5 10H2.5zM11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4',
  mute: 'M2.5 6h2.5L8.5 3v10L5 10H2.5zM11 6l3.5 4M14.5 6 11 10',
  folder: 'M2 4h4l1.5 1.5H14v7.5H2z',
  check: 'M3 8.5 6.5 12 13 4.5',
  x: 'M4 4l8 8M12 4l-8 8',
  scissors: 'M5 5.5a1.8 1.8 0 1 1 0-.1zM5 13.6a1.8 1.8 0 1 1 0-.1zM6.4 6.3 13 12M6.4 12.7 13 4',
  search: 'M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.3 10.3 14 14',
  resolve: 'M8 2.2a5.8 5.8 0 1 1 0 11.6A5.8 5.8 0 0 1 8 2.2zM8 5v6M5 8h6',
  list: 'M2.5 4h8M2.5 7.5h8M2.5 11h5M11.5 10v4.5l3-2.25z',
};

function Scrub({ time, dur, onSeek, range, buffered }) {
  const ref = useRef(null);
  const [drag, setDrag] = useState(null);
  const at = e => {
    const r = ref.current.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (dur || 0);
  };
  const shown = drag ?? time;
  const pct = dur ? (shown / dur) * 100 : 0;
  return (
    <div
      className={'scrub' + (drag != null ? ' dragging' : '')}
      ref={ref}
      onPointerDown={e => {
        if (!dur) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(at(e));
      }}
      onPointerMove={e => drag != null && setDrag(at(e))}
      onPointerUp={e => {
        if (drag == null) return;
        onSeek(at(e));
        setDrag(null);
      }}
    >
      <div className="scrub-track">
        {buffered > 0 && <div className="scrub-buf" style={{ width: Math.min(100, (buffered / (dur || 1)) * 100) + '%' }} />}
        {range && dur > 0 && <div className="scrub-range" style={{ left: (range[0] / dur) * 100 + '%', width: ((range[1] - range[0]) / dur) * 100 + '%' }} />}
        <div className="scrub-fill" style={{ width: pct + '%' }} />
      </div>
      <div className="scrub-knob" style={{ left: pct + '%' }} />
    </div>
  );
}

// The range picker: two handles over the timeline; dragging one shows that
// frame in the preview.
function RangeBar({ dur, start, end, time, onChange, onPeek }) {
  const ref = useRef(null);
  const drag = useRef(null);
  const at = e => {
    const r = ref.current.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * dur;
  };
  const down = which => e => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = which;
  };
  const move = e => {
    if (!drag.current) return;
    const t = at(e);
    if (drag.current === 'a') {
      const a = Math.min(t, end - 0.2);
      onChange(Math.max(0, a), end);
      onPeek(Math.max(0, a));
    } else {
      const b = Math.max(t, start + 0.2);
      onChange(start, Math.min(dur, b));
      onPeek(Math.min(dur, b));
    }
  };
  const up = () => (drag.current = null);
  const p = t => (dur ? (t / dur) * 100 : 0) + '%';
  return (
    <div className="range" ref={ref} onPointerMove={move} onPointerUp={up} onPointerDown={e => dur && onPeek(at(e))}>
      <div className="range-track">
        <div className="range-sel" style={{ left: p(start), width: dur ? ((end - start) / dur) * 100 + '%' : 0 }} />
        <div className="range-head" style={{ left: p(time) }} />
      </div>
      <div className="range-h a" style={{ left: p(start) }} onPointerDown={down('a')} onPointerMove={move} onPointerUp={up}>
        <span>{fmtCut(start)}</span>
      </div>
      <div className="range-h b" style={{ left: p(end) }} onPointerDown={down('b')} onPointerMove={move} onPointerUp={up}>
        <span>{fmtCut(end)}</span>
      </div>
    </div>
  );
}

function CutField({ value, onCommit }) {
  const [t, setT] = useState(fmtCut(value));
  useEffect(() => setT(fmtCut(value)), [value]);
  const commit = () => {
    const v = parseCut(t);
    if (v == null) setT(fmtCut(value));
    else onCommit(v);
  };
  return <input className="cut-field" value={t} onChange={e => setT(e.target.value)} onBlur={commit} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} spellCheck={false} />;
}

function FolderPick({ folders, value, guess, onPick, error }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const off = e => !ref.current?.contains(e.target) && setOpen(false);
    window.addEventListener('pointerdown', off, true);
    return () => window.removeEventListener('pointerdown', off, true);
  }, [open]);
  return (
    <div className={'fpick' + (open ? ' open' : '')} ref={ref}>
      <button className="fpick-btn" onClick={() => setOpen(o => !o)}>
        <Icon d={I.folder} />
        <span className="fpick-name">{value || (error ? 'MEDIA folder not found' : 'Choose a folder')}</span>
        {value && value === guess && <span className="guess-tag">guess</span>}
        <span className="caret">▾&#xFE0E;</span>
      </button>
      {open && (
        <div className="fpick-list">
          {folders.map((f, k) => (
            <button
              key={f}
              className={'fpick-row' + (f === value ? ' on' : '')}
              style={{ '--k': k }}
              onClick={() => {
                onPick(f);
                setOpen(false);
              }}
            >
              <span className="fpick-check">{f === value ? '✓︎' : ''}</span>
              <span>{f}</span>
              {f === guess && <span className="guess-tag">guess</span>}
            </button>
          ))}
          {!folders.length && <div className="yt-note">No folders in MEDIA</div>}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── first-run setup ───────────────────────── */
function Setup({ tools, onDone }) {
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState('');
  const missing = [!tools.ytdlp && 'yt-dlp', !tools.ffmpeg && 'ffmpeg', !tools.deno && 'deno'].filter(Boolean);
  const install = async () => {
    setBusy(true);
    try {
      const r = await runJob('ytinstall', { what: missing }, l => {
        const t = l.replace(/^ERR:/, '').trim();
        if (t && !/^[-\\|/ ]+$/.test(t) && !/^\s*[█▒]+/.test(t)) setLine(t.slice(0, 90));
      });
      setLine(r.exit === 0 ? 'Done' : 'winget finished with code ' + r.exit);
    } catch (e) {
      setLine(e.message);
    }
    setBusy(false);
    onDone();
  };
  const Row = ({ ok, name, sub }) => (
    <div className={'setup-row' + (ok ? ' ok' : '')}>
      <span className="setup-mark">{ok ? '✓︎' : '·'}</span>
      <span className="setup-name">{name}</span>
      <span className="setup-sub">{ok ? 'found' : sub}</span>
    </div>
  );
  return (
    <div className="setup">
      <div className="setup-title">A couple of tools first</div>
      <div className="setup-text">The downloader runs on yt-dlp. ffmpeg joins and converts files, and Deno lets yt-dlp read YouTube’s player.</div>
      <Row ok={!!tools.ytdlp} name="yt-dlp" sub="needed" />
      <Row ok={!!tools.ffmpeg} name="ffmpeg" sub="needed" />
      <Row ok={!!tools.deno} name="Deno" sub="recommended" />
      <Row ok={!!tools.python} name="Python" sub="only for adding to DaVinci" />
      <div className="setup-actions">
        {missing.length > 0 && (
          <button className="yt-btn strong" disabled={busy} onClick={install}>
            {busy ? 'Installing…' : 'Install ' + missing.join(', ') + ' with winget'}
          </button>
        )}
        <button className="yt-btn" disabled={busy} onClick={onDone}>
          Check again
        </button>
      </div>
      {line && <div className="setup-line">{line}</div>}
    </div>
  );
}

/* ───────────────────────── download sheet ───────────────────────── */
// Pixabay video sizes: from its API, or its standard file names
function pxSizes(v) {
  if (v.sizes?.length) return v.sizes.map(z => ({ key: z.k, url: z.url, h: z.h || 0, label: z.h ? heightLabel(z.h) : z.k }));
  const top = v.h || 1080;
  // 'large' is only made for 4K uploads; 'medium' is the 1080p file
  return [
    top > 1080 && { key: 'large', url: v.base + '_large.mp4', h: top },
    { key: 'medium', url: v.base + '_medium.mp4', h: Math.min(top, 1080) },
    { key: 'small', url: v.base + '_small.mp4', h: Math.min(top, 720) },
    { key: 'tiny', url: v.base + '_tiny.mp4', h: Math.min(top, 540) },
  ]
    .filter(Boolean)
    .map(z => ({ ...z, label: heightLabel(z.h) }))
    .filter((z, i, all) => all.findIndex(o => o.label === z.label) === i);
}

function Sheet({ v, info, dur, time, video, folders, folderErr, onClose, onStarted }) {
  const yt = v.src === 'yt' || !v.src;
  const sound = v.kind === 'sound';
  const sizes = useMemo(() => (v.src === 'px' && v.kind === 'video' ? pxSizes(v) : []), [v]);
  // the same quality you last picked for YouTube (1080p at first), or the nearest below it
  const [size, setSize] = useState(() => {
    const want = kept.get('height', 1080);
    return (sizes.find(z => z.h && z.h <= want) || sizes[sizes.length - 1])?.key || null;
  });
  const [name, setName] = useState(v.title || 'video');
  const [audioPick, setAudio] = useState(() => kept.get('audio', false));
  const audio = sound || audioPick;
  const [afmt, setAfmt] = useState(() => kept.get('afmt', 'mp3'));
  const heights = useMemo(() => {
    const hs = [...new Set((info?.heights || []).filter(h => Number.isFinite(h) && h >= 144))].sort((a, b) => b - a);
    return hs.length ? hs : info?.height ? [info.height] : [1080, 720, 480, 360];
  }, [info]);
  const [height, setHeight] = useState(() => {
    const want = kept.get('height', 1080);
    return heights.find(h => h <= want) || heights[heights.length - 1];
  });
  useEffect(() => {
    if (!heights.includes(height)) setHeight(heights.find(h => h <= kept.get('height', 1080)) || heights[heights.length - 1]);
  }, [heights]);
  const total = dur || v.duration || 0;
  const [cut, setCut] = useState([0, total]);
  useEffect(() => {
    if (total && cut[1] === 0) setCut([0, total]);
  }, [total]);
  const guess = useMemo(() => guessFolder(v, info, folders, audio), [v, info, folders, audio]);
  const [folder, setFolder] = useState(null);
  const chosen = folder ?? guess.folder;
  const [toResolve, setToResolve] = useState(() => kept.get('resolve', true));
  const whole = cut[0] <= 0.05 && cut[1] >= total - 0.05;
  const peek = t => {
    if (video.current) {
      video.current.pause();
      video.current.currentTime = t;
    }
  };
  const go = () => {
    if (!sound) kept.set('audio', audio);
    kept.set('afmt', afmt);
    if (!audio && yt) kept.set('height', height);
    kept.set('resolve', toResolve);
    if (chosen) learnFolder(v, chosen);
    const at = Math.max(0, sizes.findIndex(z => z.key === size));
    const url = yt ? 'https://www.youtube.com/watch?v=' + v.id : sound ? v.file : sizes[at]?.url;
    startDownload({
      src: v.src || 'yt',
      url,
      fallbacks: sizes.slice(at + 1).map(z => z.url),
      id: v.id,
      title: v.title,
      thumb: v.thumb,
      name: name.trim() || v.title,
      start: whole ? null : cut[0],
      end: whole ? null : cut[1],
      duration: total,
      audio,
      afmt,
      height: yt ? height : 4320,
      color: v.color,
      folder: chosen,
      importResolve: toResolve,
    });
    onStarted();
  };
  return (
    <div className="sheet">
      <div className="sheet-head">
        <span className="yt-label">Download</span>
        <button className="icon-btn" title="Close" onClick={onClose}>
          <Icon d={I.x} />
        </button>
      </div>

      <label className="field">
        <span className="field-label">Name</span>
        <input className="name-input" value={name} onChange={e => setName(e.target.value)} spellCheck={false} />
        <span className="field-ext">.{audio ? afmt : 'mp4'}</span>
      </label>
      {!yt && <div className="sheet-src">{'From ' + SRC_NAME[v.src] + ' · ' + rightsOf(v).copy}</div>}

      <div className="field col">
        <div className="field-row">
          <span className="field-label">Part</span>
          <span className="cut-len">{whole ? (sound ? 'whole sound · ' : 'whole video · ') + fmtTime(total) : fmtTime(cut[1] - cut[0]) + ' of ' + fmtTime(total)}</span>
          {!whole && (
            <button className="link-btn" onClick={() => setCut([0, total])}>
              {sound ? 'whole sound' : 'whole video'}
            </button>
          )}
        </div>
        <RangeBar dur={total} start={cut[0]} end={cut[1]} time={time} onChange={(a, b) => setCut([a, b])} onPeek={peek} />
        <div className="field-row cut-row">
          <CutField value={cut[0]} onCommit={a => setCut([Math.max(0, Math.min(a, cut[1] - 0.2)), cut[1]])} />
          <button className="yt-btn small" onClick={() => setCut([Math.min(time, cut[1] - 0.2), cut[1]])} title="Start at the playhead">
            [ start here
          </button>
          <span className="cut-gap" />
          <button className="yt-btn small" onClick={() => setCut([cut[0], Math.max(time, cut[0] + 0.2)])} title="End at the playhead">
            end here ]
          </button>
          <CutField value={cut[1]} onCommit={b => setCut([cut[0], Math.min(total, Math.max(b, cut[0] + 0.2))])} />
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">{sound ? 'Format' : 'Audio only'}</span>
        {!sound && (
          <button className={'switch' + (audio ? ' on' : '')} onClick={() => setAudio(a => !a)} role="switch" aria-checked={audio}>
            <span />
          </button>
        )}
        {audio && (
          <div className="chips">
            {['mp3', 'wav'].map(f => (
              <button key={f} className={'chip' + (afmt === f ? ' on' : '')} onClick={() => setAfmt(f)}>
                {f.toUpperCase()}
              </button>
            ))}
          </div>
        )}
      </div>

      {!audio && yt && (
        <div className="field-row">
          <span className="field-label">Quality</span>
          <div className="chips">
            {heights.map(h => (
              <button key={h} className={'chip' + (height === h ? ' on' : '')} onClick={() => setHeight(h)}>
                {heightLabel(h)}
              </button>
            ))}
          </div>
        </div>
      )}
      {!audio && sizes.length > 0 && (
        <div className="field-row">
          <span className="field-label">Quality</span>
          <div className="chips">
            {sizes.map(z => (
              <button key={z.key} className={'chip' + (size === z.key ? ' on' : '')} onClick={() => setSize(z.key)}>
                {z.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="field-row">
        <span className="field-label">Folder</span>
        <FolderPick folders={folders} value={chosen} guess={guess.folder} onPick={setFolder} error={folderErr} />
      </div>
      {guess.why && chosen === guess.folder && <div className="guess-why">guessed from “{guess.why}”</div>}

      <div className="field-row">
        <span className="field-label">DaVinci</span>
        <button className={'switch' + (toResolve ? ' on' : '')} onClick={() => setToResolve(t => !t)} role="switch" aria-checked={toResolve}>
          <span />
        </button>
        <span className="field-sub">{toResolve ? 'add to the Master bin of the open project' : 'just save the file'}</span>
      </div>

      <div className="sheet-go">
        <span className="sheet-sum">
          {audio ? afmt.toUpperCase() : 'MP4 · ' + (yt ? heightLabel(height) : (sizes.find(z => z.key === size) || sizes[0])?.label || '') + ' · H.264'}
          {whole ? '' : ' · ' + fmtCut(cut[0]) + '–' + fmtCut(cut[1])}
        </span>
        <button className="yt-btn strong big" onClick={go} disabled={!name.trim()}>
          <Icon d={I.down} /> Download
        </button>
      </div>
    </div>
  );
}

/* ───────────────────────── downloads list ───────────────────────── */
function Downloads({ list, onClose }) {
  return (
    <div className="dls">
      <div className="sheet-head">
        <span className="yt-label">Downloads</span>
        <button className="icon-btn" onClick={onClose}>
          <Icon d={I.x} />
        </button>
      </div>
      {!list.length && <div className="yt-note">Nothing downloaded yet</div>}
      <div className="dls-list">
        {list.map(d => (
          <div key={d.key} className={'dl-row ' + d.stage}>
            {d.thumb ? <img className="dl-thumb" src={d.thumb} alt="" /> : <span className="dl-thumb sound-thumb" style={{ '--c': d.color || undefined }} />}
            <div className="dl-main">
              <div className="dl-name">{d.name}</div>
              <div className="dl-label">{d.label}</div>
              {d.note && <div className="dl-note">{d.note}</div>}
              {!['done', 'error', 'cancelled'].includes(d.stage) && (
                <div className="dl-bar">
                  <div className={'dl-fill' + (d.pct ? '' : ' busy')} style={{ width: (d.pct || 30) + '%' }} />
                </div>
              )}
            </div>
            {d.stage === 'done' && d.final ? (
              <button className="yt-btn small" onClick={() => H('ytreveal', { path: d.final }).catch(() => {})}>
                Show
              </button>
            ) : !['error', 'cancelled'].includes(d.stage) ? (
              <button
                className="icon-btn"
                title="Cancel"
                onClick={() => {
                  d.cancelled = true;
                  if (d.jobId) H('jobkill', { id: d.jobId }).catch(() => {});
                }}
              >
                <Icon d={I.x} />
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ───────────────────────── the panel ───────────────────────── */
export function YouTubeTool({ open, onBack, ready, seed }) {
  const [tools, setTools] = useState(null);
  const [q, setQ] = useState(seed || mem.q);
  const [sugs, setSugs] = useState([]);
  const [sugSel, setSugSel] = useState(-1);
  const [showSugs, setShowSugs] = useState(false);
  const [results, setResults] = useState(mem.results); // videos and playlists
  const [short10, setShort10] = useState(() => kept.get('under10', false));
  useEffect(() => kept.set('under10', short10), [short10]);
  const [info, setInfo] = useState(mem.info);
  const [searching, setSearching] = useState(false);
  const [err, setErr] = useState(null);
  const [curId, setCurId] = useState(mem.cur);
  const [stream, setStream] = useState({ id: null, url: null, state: 'idle' });
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [vol, setVol] = useState(() => kept.get('vol', 0.7));
  const [muted, setMuted] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [showDls, setShowDls] = useState(false);
  const [folders, setFolders] = useState({ list: [], error: null });
  // the other two columns
  const [px, setPx] = useState(mem.px || { state: 'idle', videos: [], sounds: [], note: '' });
  const [mi, setMi] = useState(mem.mi || { state: 'idle', items: [], q: '', page: 1, more: false, note: '' });
  const downloads = useDownloads();
  const video = useRef(null);
  const inputRef = useRef(null);
  const searchSeq = useRef(0);
  const sheetFor = useRef(null); // open the download sheet once this video is up
  // double-click: play it (straight away, or as soon as its preview is ready)
  const playWhenReady = useRef(null);
  const playNow = id => {
    if (id === curId && stream.id === id && stream.state === 'ready') {
      const el = video.current;
      if (el && el.paused) el.play().catch(() => {});
      return;
    }
    playWhenReady.current = id;
    if (id !== curId) setCurId(id);
  };
  const openSheet = id => {
    if (id === curId) return setSheet(true);
    sheetFor.current = id;
    setCurId(id);
  };

  // everything loaded so far, from all three columns (YouTube: top level
  // and inside playlists)
  const byId = useMemo(() => {
    const m = new Map();
    for (const r of results) {
      if (r.kind === 'playlist') for (const c of r.children) m.set(c.id, { ...c, src: 'yt' });
      else m.set(r.id, { ...r, src: 'yt' });
    }
    for (const x of [...px.videos, ...px.sounds, ...mi.items]) m.set(x.id, x);
    return m;
  }, [results, px, mi]);
  const pxList = useMemo(() => [...px.videos, ...px.sounds], [px]);
  // what the list shows, in order (filter applied, open playlists unfolded)
  const shown = useMemo(() => {
    const out = [];
    for (const r of results) {
      if (r.kind === 'playlist') {
        out.push({ type: 'playlist', p: r });
        if (!r.expanded) continue;
        const kids = short10 ? r.children.filter(underTen) : r.children;
        for (const c of kids) out.push({ type: 'video', v: c, child: true, p: r });
        const hidden = r.children.length - kids.length;
        out.push({ type: 'plfoot', p: r, hidden });
      } else if (!short10 || underTen(r)) out.push({ type: 'video', v: r });
    }
    return out;
  }, [results, short10]);
  const visibleVideos = useMemo(() => shown.filter(x => x.type === 'video').map(x => x.v), [shown]);
  const cur = byId.get(curId) || null;
  const curInfo = cur ? info[cur.id] : null;
  mem.q = q;
  mem.results = results;
  mem.info = info;
  mem.cur = curId;
  mem.px = px;
  mem.mi = mi;

  /* tools + folders */
  const check = useCallback(async force => {
    const root = getSettings().mediaFolder || '';
    H('ytcheck', { force, root })
      .then(t => setTools(t))
      .catch(() => setTools({ error: true }));
    H('ytfolders', { root })
      .then(f => setFolders({ list: [].concat(f?.folders || []), error: f?.error || null }))
      .catch(() => {});
  }, []);
  // a new folder chosen in settings
  useEffect(() => onSettings((n, b) => n.mediaFolder !== b.mediaFolder && check(false)), []);
  const seeded = useRef(false);
  useEffect(() => {
    if (!ready) return;
    check(false);
    // opened as "yt something": search right away
    if (seed && !seeded.current) {
      seeded.current = true;
      search(seed);
    }
  }, [ready]);
  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 60);
  }, []);
  // the panel was hidden: stop the music
  useEffect(() => {
    if (!open) video.current?.pause();
  }, [open]);

  /* suggestions, like YouTube's own box */
  useEffect(() => {
    const t = q.trim();
    if (!t || !showSugs || /^https?:\/\//.test(t)) return setSugs([]);
    const id = setTimeout(() => {
      H('ytsuggest', { q: t })
        .then(r => {
          if (Array.isArray(r) && Array.isArray(r[1])) setSugs(r[1].slice(0, 8));
        })
        .catch(() => {});
    }, 160);
    return () => clearTimeout(id);
  }, [q, showSugs]);

  /* details (quality, licence, description) in small batches */
  const fetchInfo = async list => {
    const ids = list.map(r => r.id).filter(id => !info[id]);
    const chunks = [];
    for (let i = 0; i < ids.length; i += 5) chunks.push(ids.slice(i, i + 5));
    const seq = searchSeq.current;
    let at = 0;
    const worker = async () => {
      while (at < chunks.length && seq === searchSeq.current) {
        const c = chunks[at++];
        await runJob('ytinfo', { ids: c }, l => {
          const [id, kind, json] = l.split('\t');
          if (!json || !id) return;
          let val;
          try {
            val = JSON.parse(json);
          } catch {
            return;
          }
          setInfo(m => {
            const prev = m[id] || {};
            const next = kind === 'F' ? { ...prev, heights: [].concat(val || []) } : { ...prev, ...val, done: true };
            return { ...m, [id]: next };
          });
        }).catch(() => {});
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  };

  /* the middle column: Pixabay videos and Freesound sound effects */
  const pxSeq = useRef(0);
  const searchFreesound = async term => {
    const cacheKey = 'ov:' + term.toLowerCase();
    const hit = pxCache.get(cacheKey);
    if (hit) return openverseFrom(hit);
    const d = await webJob(OV_AUDIO + '?q=' + encodeURIComponent(term) + '&source=freesound&license=cc0,by&page_size=20', 'json');
    pxCache.set(cacheKey, d);
    return openverseFrom(d);
  };
  // Pixabay only lets programs in through its API (its terms forbid robots
  // reading its pages), and the API has videos but no sounds. So: Pixabay
  // videos with your key, sound effects from Freesound (through Openverse,
  // no key needed), and a link to look through Pixabay's sounds yourself.
  const searchPixabay = async (term, want) => {
    const seq = ++pxSeq.current;
    const doVideos = !(want.sound && !want.video);
    const doSounds = !(want.video && !want.sound);
    const base = { term, want: { videos: doVideos, sounds: doSounds } };
    setPx({ ...base, state: 'loading', videos: [], sounds: [], note: '' });
    const key = getSettings().pixabayKey;
    const notes = [];
    const videos = !doVideos
      ? Promise.resolve([])
      : !key
        ? (notes.push('Add a free Pixabay API key in settings for Pixabay videos'), Promise.resolve([]))
        : (async () => {
            const cacheKey = 'v:' + term.toLowerCase();
            const hit = pxCache.get(cacheKey);
            if (hit) return pixabayFromApi(hit);
            const d = await webJob('https://pixabay.com/api/videos/?key=' + encodeURIComponent(key) + '&q=' + encodeURIComponent(term) + '&per_page=24&safesearch=true', 'json');
            pxCache.set(cacheKey, d);
            return pixabayFromApi(d);
          })().catch(e => {
            notes.push(pxErrText(e, 'video'));
            pixabayProblem(e, 'video');
            return [];
          });
    const sounds = !doSounds
      ? Promise.resolve([])
      : searchFreesound(term).catch(e => {
            notes.push(e?.status === 429 ? 'Too many sound searches for now; try again soon' : e?.status ? 'The sound search said ' + e.status : 'Couldn’t reach the sound search');
            freesoundProblem(e);
            return [];
          });
    const [v, so] = await Promise.all([videos, sounds]);
    if (seq !== pxSeq.current) return;
    setPx({ ...base, state: 'done', videos: v, sounds: so, note: [...new Set(notes)].join(' · ') });
  };
  const openPixabaySounds = () => {
    if (px.term) H('run', { path: 'https://pixabay.com/sound-effects/search/' + encodeURIComponent(px.term.toLowerCase()) + '/' }).catch(() => {});
  };

  /* MyInstants: meme sound buttons (sounds only) */
  const miSeq = useRef(0);
  const searchMyInstants = async (term, page = 1) => {
    const seq = ++miSeq.current;
    setMi(m => ({ ...m, state: 'loading', q: term, page, note: '', items: page > 1 ? m.items : [] }));
    try {
      const d = await webJob('https://www.myinstants.com/en/search/?name=' + encodeURIComponent(term) + (page > 1 ? '&page=' + page : ''), 'myinstants');
      if (seq !== miSeq.current) return;
      const got = myInstantsFrom(d);
      setMi(m => {
        const have = new Set(page > 1 ? m.items.map(x => x.id) : []);
        const items = [...(page > 1 ? m.items : []), ...got.filter(x => !have.has(x.id))];
        return { state: 'done', items, q: term, page, more: got.length >= 30, note: '' };
      });
    } catch (e) {
      if (seq !== miSeq.current) return;
      setMi(m => ({ ...m, state: 'done', note: e?.status ? 'MyInstants said ' + e.status : e?.message === 'unreadable' ? 'MyInstants’ page changed; couldn’t read it' : 'Couldn’t reach MyInstants' }));
    }
  };

  const search = async (text, more = false) => {
    const t = (text ?? q).trim();
    if (!t) return;
    setShowSugs(false);
    setSugs([]);
    setErr(null);
    setSearching(true);
    if (!more) {
      if (/^https?:\/\//i.test(t)) {
        // a link: that's YouTube's
        setPx({ state: 'idle', videos: [], sounds: [], note: 'Links are opened in the YouTube column' });
        setMi({ state: 'idle', items: [], q: '', page: 1, more: false, note: '' });
      } else {
        const want = intentOf(t);
        const term = cleanQuery(t);
        searchPixabay(term, want);
        if (want.video && !want.sound) setMi({ state: 'skipped', items: [], q: term, page: 1, more: false, note: '' });
        else searchMyInstants(term, 1);
      }
    }
    const seq = ++searchSeq.current;
    const n = more ? Math.min(120, results.length + 24) : 24;
    const lines = [];
    try {
      const r = await runJob('ytsearch', { q: t, n }, l => lines.push(l));
      if (seq !== searchSeq.current) return;
      const json = lines.find(l => l.startsWith('{'));
      if (!json) throw new Error(ytError(lines));
      const data = JSON.parse(json);
      let list;
      if (data._type === 'playlist' && /[?&]list=/.test(data.webpage_url || data.original_url || t)) {
        // a pasted playlist link: show it opened
        const p = toPlaylist({ ...data, url: data.webpage_url || t });
        p.children = [].concat(data.entries || []).filter(isVideoEntry).map(toVideo);
        p.expanded = true;
        p.more = p.count != null ? p.children.length < p.count : false;
        if (!p.thumb && p.children[0]) p.thumb = p.children[0].thumb;
        list = [p];
      } else {
        const entries = data.entries ? data.entries : [data];
        list = [];
        for (const e of entries) {
          if (isVideoEntry(e)) list.push(toVideo(e));
          else if (isPlaylistEntry(e)) list.push(toPlaylist(e));
        }
      }
      // keep playlists that were already opened (for "More results")
      if (more) {
        const open = new Map(results.filter(r => r.kind === 'playlist').map(r => [r.id, r]));
        list = list.map(r => open.get(r.id) || r);
      }
      if (!list.length && r.exit !== 0) throw new Error(ytError(lines));
      setResults(list);
      const firstVideo = list.find(x => x.kind === 'video') || list.find(x => x.kind === 'playlist')?.children[0];
      if (!more || !curId) setCurId(firstVideo?.id || null);
      fetchInfo(list.flatMap(x => (x.kind === 'playlist' ? x.children : [x])));
    } catch (e) {
      if (seq === searchSeq.current) setErr(e.message === 'no-ytdlp' ? 'yt-dlp isn’t installed' : e.message);
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  };

  /* playlists: open shows the first few videos, "load more" fetches more */
  const patchPlaylist = (id, fn) => setResults(rs => rs.map(r => (r.id === id ? { ...r, ...fn(r) } : r)));
  const loadPlaylist = async (p, count) => {
    patchPlaylist(p.id, () => ({ loading: true, error: null }));
    const from = p.children.length + 1;
    const to = from + count - 1;
    const lines = [];
    try {
      await runJob('ytplaylist', { id: p.listId, from, to }, l => lines.push(l));
      const json = lines.find(l => l.startsWith('{'));
      if (!json) throw new Error(ytError(lines));
      const data = JSON.parse(json);
      const got = [].concat(data.entries || []).filter(isVideoEntry).map(toVideo);
      const total = Number.isFinite(data.playlist_count) ? data.playlist_count : p.count;
      patchPlaylist(p.id, r => {
        const have = new Set(r.children.map(c => c.id));
        const children = [...r.children, ...got.filter(c => !have.has(c.id))];
        return {
          children,
          count: total,
          loading: false,
          thumb: r.thumb || children[0]?.thumb || null,
          channel: r.channel || data.channel || data.uploader || '',
          more: total != null ? children.length < total : got.length >= count,
        };
      });
      fetchInfo(got);
    } catch (e) {
      patchPlaylist(p.id, () => ({ loading: false, error: e.message || 'Couldn’t load it' }));
    }
  };
  const togglePlaylist = p => {
    if (p.expanded) return patchPlaylist(p.id, () => ({ expanded: false }));
    patchPlaylist(p.id, () => ({ expanded: true }));
    if (!p.children.length && !p.loading) loadPlaylist(p, 5);
  };

  /* the player */
  useEffect(() => {
    if (!cur) return;
    video.current?.pause();
    setSheet(sheetFor.current === cur.id);
    sheetFor.current = null;
    setTime(0);
    setBuffered(0);
    setDur(cur.duration || 0);
    setPlaying(false);
    if (cur.src !== 'yt') {
      setStream({ id: cur.id, url: cur.preview || null, state: cur.preview ? 'ready' : 'error', audioOnly: cur.kind === 'sound', mode: 'direct', attempt: 0 });
      return;
    }
    const hit = streams[cur.id];
    if (hit && Date.now() - hit.at < 3600e3) return setStream({ ...hit.s, id: cur.id, state: 'ready', attempt: 0 });
    loadStream(cur.id, 0);
  }, [curId]);

  // Fetching a preview address sometimes fails the first time (or hands
  // back one that won't play) and works on the next try, so try up to
  // three times before giving up.
  const curIdRef = useRef(curId);
  curIdRef.current = curId;
  const loadStream = (id, attempt) => {
    setStream({ id, url: null, state: 'loading', attempt });
    const lines = [];
    runJob('ytstream', { id }, l => lines.push(l))
      .then(async () => {
        if (curIdRef.current !== id) return;
        const got = parseStream(lines);
        if (!got) return retryStream(id, attempt, ytError(lines));
        const s = { url: await viaHelper(got.url, got.headers), audioOnly: !!got.audioOnly, mode: 'direct' };
        if (got.audioUrl) s.audioUrl = await viaHelper(got.audioUrl, got.audioHeaders);
        if (curIdRef.current !== id) return;
        streams[id] = { s, at: Date.now() };
        setStream({ ...s, id, state: 'ready', attempt });
      })
      .catch(e => retryStream(id, attempt, e.message));
  };
  // Streaming refused (YouTube answers many music videos with 403): fall
  // back to a small copy that yt-dlp downloads, which always works.
  const retryStream = (id, attempt, why, mode = 'direct') => {
    delete streams[id];
    // Pixabay / MyInstants: their file either plays or it doesn't
    if (String(id).includes(':')) {
      ytLog('preview failed for ' + id + ': ' + why);
      if (curIdRef.current === id) setStream({ id, url: null, state: 'error', attempt, mode });
      return;
    }
    H('ytproxystatus')
      .then(r => ytLog('preview (' + mode + ') try ' + (attempt + 1) + ' failed for ' + id + ': ' + why + (mode === 'direct' && r?.status ? ' · YouTube said ' + r.status : '')))
      .catch(() => ytLog('preview (' + mode + ') failed for ' + id + ': ' + why));
    if (curIdRef.current !== id) return;
    if (mode === 'direct') return loadPreviewFile(id, 0);
    if (attempt < 1) setTimeout(() => curIdRef.current === id && loadPreviewFile(id, attempt + 1), 600);
    else setStream({ id, url: null, state: 'error', attempt, mode });
  };
  const loadPreviewFile = async (id, attempt) => {
    setStream({ id, url: null, state: 'loading', mode: 'file', attempt, pct: 0 });
    const lines = [];
    let path = null;
    try {
      const r = await runJob('ytpreview', { id }, l => {
        lines.push(l);
        if (lines.length > 300) lines.shift();
        if (l.startsWith('PROG\t')) {
          const pct = parseFloat(l.split('\t')[1]);
          if (Number.isFinite(pct)) setStream(st => (st.id === id && st.state === 'loading' ? { ...st, pct } : st));
        } else if (l.startsWith('FILE\t')) path = l.slice(5).trim();
      });
      path = path || r.start.file || null;
      if (!path) throw new Error(ytError(lines));
      const k = await H('ytfile', { path });
      const base = mediaBase();
      if (!k?.key || !base) throw new Error('helper couldn’t serve the preview');
      if (curIdRef.current !== id) return;
      const st = { url: base + k.key, mode: 'file' };
      streams[id] = { s: st, at: Date.now() };
      setStream({ ...st, id, state: 'ready', attempt });
    } catch (e) {
      const warn = lines.filter(l => /WARNING|ERROR/.test(l)).slice(-2).join(' | ');
      retryStream(id, attempt, (e.message || 'failed') + (warn ? ' — ' + warn.slice(0, 300) : ''), 'file');
    }
  };
  // an address that loads but never starts counts as a failure too
  const metaFor = useRef(null);
  useEffect(() => {
    if (stream.state !== 'ready' || !stream.url) return;
    metaFor.current = null;
    const t = setTimeout(() => {
      if (metaFor.current !== stream.id && curIdRef.current === stream.id) retryStream(stream.id, stream.attempt || 0, 'preview never started', stream.mode || 'direct');
    }, 12000);
    return () => clearTimeout(t);
  }, [stream]);
  const audio = useRef(null); // the separate audio stream, when there is one
  useEffect(() => {
    const sep = !!stream.audioUrl;
    if (video.current) {
      video.current.volume = vol;
      video.current.muted = sep || muted;
    }
    if (audio.current) {
      audio.current.volume = vol;
      audio.current.muted = muted;
    }
    kept.set('vol', vol);
  }, [vol, muted, stream.url, stream.audioUrl]);
  // keep the audio stream glued to the video
  const follow = (what, el) => {
    const a = audio.current;
    if (!a || !stream.audioUrl) return;
    if (what === 'play') {
      a.currentTime = el.currentTime;
      a.play().catch(() => {});
    } else if (what === 'pause') a.pause();
    else if (what === 'seek') a.currentTime = el.currentTime;
    else if (what === 'tick' && !el.paused && Math.abs(a.currentTime - el.currentTime) > 0.3) a.currentTime = el.currentTime;
  };

  const toggle = () => {
    const el = video.current;
    // (only the preview of the video that's picked, not the last one's)
    if (!el || stream.state !== 'ready' || stream.id !== curId) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  };
  const seek = t => {
    if (video.current) video.current.currentTime = t;
    setTime(t);
  };
  const step = d => {
    const col = String(curId).startsWith('px:') ? pxList : String(curId).startsWith('mi:') ? mi.items : visibleVideos;
    const i = col.findIndex(r => r.id === curId);
    const n = col[i + d];
    if (n) setCurId(n.id);
  };

  // the preview is ready (or already was): honour a pending double-click
  useEffect(() => {
    if (stream.state !== 'ready' || playWhenReady.current !== stream.id) return;
    const el = video.current;
    if (el && el.readyState >= 1) {
      playWhenReady.current = null;
      el.play().catch(() => {});
    }
  }, [stream]);

  /* keys: space plays, esc goes back. Listened for on the whole window:
     clicking a row leaves the keyboard focus on the page itself. */
  const onKeyRef = useRef(null);
  useEffect(() => {
    const h = e => onKeyRef.current?.(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const onKey = e => {
    const typing = /INPUT|TEXTAREA/.test(e.target.tagName);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (showSugs && sugs.length) return setShowSugs(false);
      if (sheet) return setSheet(false);
      if (showDls) return setShowDls(false);
      return onBack();
    }
    if (typing || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === ' ') {
      e.preventDefault();
      toggle();
    } else if (e.key === 'ArrowRight') seek(Math.min(dur, time + 5));
    else if (e.key === 'ArrowLeft') seek(Math.max(0, time - 5));
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      step(-1);
    }
  };

  onKeyRef.current = onKey;
  const active = downloads.filter(d => !['done', 'error', 'cancelled'].includes(d.stage));
  const activePct = active.length ? active.reduce((a, d) => a + (d.pct || 0), 0) / active.length : 0;
  const needSetup = tools && !tools.error && (!tools.ytdlp || !tools.ffmpeg);

  return (
    <div className="yt">
      {/* top: back + search */}
      <div className="yt-top">
        <button className="icon-btn back" title="Back to search (Esc)" onClick={onBack}>
          <Icon d={I.back} />
        </button>
        <span className="yt-brand">
          <span className="yt-logo">
            <Icon d={I.down} size={10} />
          </span>
          Downloader
        </span>
        <div className="yt-search">
          <Icon d={I.search} />
          <input
            ref={inputRef}
            value={q}
            placeholder="Search YouTube, Pixabay and MyInstants, or paste a YouTube link"
            spellCheck={false}
            onChange={e => {
              setQ(e.target.value);
              setShowSugs(true);
              setSugSel(-1);
            }}
            onBlur={() => setTimeout(() => setShowSugs(false), 120)}
            onKeyDown={e => {
              if (e.key === 'ArrowDown' && sugs.length && showSugs) {
                e.preventDefault();
                e.stopPropagation();
                setSugSel(s => Math.min(sugs.length - 1, s + 1));
              } else if (e.key === 'ArrowUp' && sugs.length && showSugs) {
                e.preventDefault();
                e.stopPropagation();
                setSugSel(s => Math.max(-1, s - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const t = sugSel >= 0 && showSugs ? sugs[sugSel] : q;
                setQ(t);
                search(t);
              }
            }}
          />
          {searching && <span className="spin" />}
          {showSugs && sugs.length > 0 && (
            <div className="sugs">
              {sugs.map((s, k) => (
                <button
                  key={s}
                  className={'sug' + (k === sugSel ? ' on' : '')}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => {
                    setQ(s);
                    search(s);
                  }}
                >
                  <Icon d={I.search} size={11} />
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>
        <button className={'yt-check' + (short10 ? ' on' : '')} role="checkbox" aria-checked={short10} title="Hide YouTube videos longer than 10 minutes" onClick={() => setShort10(v => !v)}>
          <span className="yt-box">{short10 ? '✓\uFE0E' : ''}</span>
          Under 10 min
        </button>
        <button className={'dl-tray' + (active.length ? ' busy' : '') + (showDls ? ' on' : '')} title="Downloads" onClick={() => setShowDls(s => !s)} style={{ '--p': activePct }}>
          <Icon d={I.down} />
          {active.length > 0 && <span className="dl-count">{active.length}</span>}
        </button>
      </div>

      {/* middle: a column per source + now playing */}
      <div className="yt-body">
        <div className="dl-cols">
        <section className="dl-col">
          <header className="dl-head">
            <span className="src-mark yt">▶&#xFE0E;</span>
            <span className="dl-src">YouTube</span>
            {results.length > 0 && <span className="dl-n">{shown.filter(x => x.type === 'video').length}</span>}
            {searching && <span className="spin" />}
          </header>
        <div className="yt-results">
          {needSetup ? (
            <Setup tools={tools} onDone={() => check(true)} />
          ) : err ? (
            <div className="yt-empty">
              <div className="yt-empty-big">Couldn’t search</div>
              <div className="yt-note">{err}</div>
            </div>
          ) : results.length > 0 && !shown.length ? (
            <div className="yt-empty">
              <div className="yt-empty-big">Everything here is over 10 minutes</div>
              <div className="yt-note">Untick “Under 10 min” to see them, or load more results.</div>
              <button className="yt-btn small" disabled={searching} onClick={() => search(q, true)}>
                More results
              </button>
            </div>
          ) : !results.length ? (
            <div className="yt-empty">
              <div className="yt-empty-big">{searching ? 'Searching…' : 'Search for a video'}</div>
              <div className="yt-note">Results show length, best quality and whether the video says it’s free to use.</div>
            </div>
          ) : (
            <div className="yt-list" key={results[0]?.id}>
              {shown.map((x, k) => {
                if (x.type === 'playlist') {
                  const pl = x.p;
                  return (
                    <div
                      key={pl.id}
                      className={'yt-row pl-row' + (pl.expanded ? ' open' : '')}
                      style={{ '--k': Math.min(k, 14) }}
                      onClick={() => togglePlaylist(pl)}
                    >
                      <div className="yt-thumb pl-thumb">
                        <span className="pl-stack" />
                        {pl.thumb ? <img src={pl.thumb} alt="" loading="lazy" /> : <span className="pl-blank" />}
                        <span className="pl-side">
                          <Icon d={I.list} size={16} />
                          <span>{pl.count != null ? pl.count : '··'}</span>
                        </span>
                      </div>
                      <div className="yt-meta">
                        <div className="yt-title">{pl.title}</div>
                        <div className="yt-sub">
                          {pl.channel ? pl.channel + ' · ' : ''}
                          {pl.count != null ? pl.count + ' videos' : 'Playlist'}
                        </div>
                        <div className="yt-badges">
                          <span className="badge pl-badge">Playlist</span>
                          {pl.loading && <span className="badge loading">loading</span>}
                        </div>
                      </div>
                      <span className={'pl-chev' + (pl.expanded ? ' open' : '')}>›</span>
                    </div>
                  );
                }
                if (x.type === 'plfoot') {
                  const pl = x.p;
                  return (
                    <div key={pl.id + ':foot'} className="pl-foot">
                      {pl.error && <span className="yt-note">{pl.error}</span>}
                      {x.hidden > 0 && <span className="yt-note">{x.hidden} over 10 min hidden</span>}
                      {!pl.children.length && pl.loading && <span className="yt-note">Loading the playlist…</span>}
                      {pl.more && pl.children.length > 0 && (
                        <button className="yt-btn small" disabled={pl.loading} onClick={() => loadPlaylist(pl, 10)}>
                          {pl.loading ? 'Loading…' : 'Load more from playlist' + (pl.count != null ? ` (${pl.count - pl.children.length} left)` : '')}
                        </button>
                      )}
                    </div>
                  );
                }
                const r = x.v;
                const inf = info[r.id];
                const free = freeInfo(r, inf);
                const isCur = r.id === curId;
                return (
                  <div
                    key={(x.child ? x.p.id + ':' : '') + r.id}
                    className={'yt-row' + (isCur ? ' cur' : '') + (x.child ? ' child' : '')}
                    style={{ '--k': Math.min(k, 14) }}
                    onClick={() => (isCur ? toggle() : setCurId(r.id))}
                    onDoubleClick={() => playNow(r.id)}
                  >
                    <div className="yt-thumb">
                      <img src={r.thumb} alt="" loading="lazy" />
                      <span className="yt-dur">{r.live ? 'LIVE' : fmtTime(r.duration)}</span>
                      {isCur && (
                        <span className="yt-thumb-play">
                          <Icon d={playing ? I.pause : I.play} size={18} fill />
                        </span>
                      )}
                    </div>
                    <div className="yt-meta">
                      <div className="yt-title">{r.title}</div>
                      <div className="yt-sub">
                        {r.channel}
                        {r.verified ? ' ✓︎' : ''}
                        {r.views != null ? ' · ' + fmtCount(r.views) + ' views' : ''}
                        {inf?.upload_date ? ' · ' + ago(inf.upload_date) : ''}
                      </div>
                      <div className="yt-badges">
                        {inf?.height ? (
                          <span className="badge">{qualityLabel(inf.height, inf.fps)}</span>
                        ) : inf?.done ? null : (
                          <span className="badge loading">····</span>
                        )}
                        {inf?.dynamic_range && inf.dynamic_range !== 'SDR' && <span className="badge">HDR</span>}
                        {r.short && <span className="badge">Short</span>}
                        {free && (
                          <span className={'badge free ' + free.level} title={free.why}>
                            {free.level === 'cc' ? 'CC · reuse ok' : free.level === 'credit' ? '© free · credit' : free.level === 'no' ? '© claimed' : '© free'}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      className="row-dl"
                      title="Download"
                      onClick={e => {
                        e.stopPropagation();
                        openSheet(r.id);
                      }}
                    >
                      <Icon d={I.down} />
                    </button>
                  </div>
                );
              })}
              <button className="yt-more" disabled={searching} onClick={() => search(q, true)}>
                {searching ? 'Loading…' : 'More results'}
              </button>
            </div>
          )}
        </div>
        </section>

        <section className="dl-col">
          <header className="dl-head">
            <span className="src-mark px">P</span>
            <span className="dl-src">Pixabay · Freesound</span>
            {px.state === 'done' && <span className="dl-n">{pxList.length}</span>}
            {px.state === 'loading' && <span className="spin" />}
            <span className="dl-tag">free</span>
          </header>
          <div className="yt-results">
            {px.state === 'idle' ? (
              <div className="yt-empty small">
                <div className="yt-note">{px.note || 'Free videos (Pixabay) and sound effects (Freesound)'}</div>
              </div>
            ) : px.state === 'loading' && !pxList.length ? (
              <div className="yt-empty small">
                <div className="yt-note">Searching…</div>
              </div>
            ) : !pxList.length ? (
              <div className="yt-empty small">
                <div className="yt-empty-big">Nothing here</div>
                <div className="yt-note">{px.note || 'No free results for that'}</div>
                {px.want?.sounds && px.term && (
                  <button className="dl-browse" onClick={openPixabaySounds}>
                    Pixabay sound effects for “{px.term}” in your browser ↗&#xFE0E;
                  </button>
                )}
              </div>
            ) : (
              <div className="yt-list" key={pxList[0]?.id}>
                {px.note && <div className="dl-colnote">{px.note}</div>}
                {px.want?.sounds && !px.sounds.length && px.term && (
                  <button className="dl-browse" onClick={openPixabaySounds}>
                    Pixabay sound effects for “{px.term}” in your browser ↗&#xFE0E;
                  </button>
                )}
                {[
                  ['videos', 'Videos', px.videos],
                  ['sounds', px.sounds[0]?.src === 'fs' ? 'Sound effects · Freesound' : 'Sound effects', px.sounds],
                ].map(([k, label, list]) =>
                  list.length ? (
                    <React.Fragment key={k}>
                      <div className="dl-sub">
                        {label} <span>{list.length}</span>
                        {k === 'sounds' && px.term && (
                          <button className="dl-sublink" title="Look through Pixabay’s sound effects in your browser" onClick={openPixabaySounds}>
                            Pixabay’s ↗&#xFE0E;
                          </button>
                        )}
                      </div>
                      {list.map((r, i) => (
                        <StockRow key={r.id} r={r} k={i} cur={r.id === curId} playing={playing && r.id === curId} onPick={() => (r.id === curId ? toggle() : setCurId(r.id))} onPlay={() => playNow(r.id)} onDownload={() => openSheet(r.id)} />
                      ))}
                    </React.Fragment>
                  ) : null,
                )}
              </div>
            )}
          </div>
        </section>

        <section className="dl-col narrow">
          <header className="dl-head">
            <span className="src-mark mi">●&#xFE0E;</span>
            <span className="dl-src">MyInstants</span>
            {mi.state === 'done' && <span className="dl-n">{mi.items.length}</span>}
            {mi.state === 'loading' && <span className="spin" />}
            <span className="dl-tag">sounds</span>
          </header>
          <div className="yt-results">
            {mi.state === 'skipped' ? (
              <div className="yt-empty small">
                <div className="yt-empty-big">Skipped</div>
                <div className="yt-note">That looks like a video search, and MyInstants only has sounds.</div>
                <button className="yt-btn small" onClick={() => searchMyInstants(mi.q, 1)}>
                  Search MyInstants anyway
                </button>
              </div>
            ) : mi.state === 'idle' ? (
              <div className="yt-empty small">
                <div className="yt-note">{mi.note || 'Meme sounds and soundboard clips'}</div>
              </div>
            ) : mi.state === 'loading' && !mi.items.length ? (
              <div className="yt-empty small">
                <div className="yt-note">Searching MyInstants…</div>
              </div>
            ) : !mi.items.length ? (
              <div className="yt-empty small">
                <div className="yt-empty-big">Nothing here</div>
                <div className="yt-note">{mi.note || 'No MyInstants sounds for that'}</div>
              </div>
            ) : (
              <div className="yt-list mi-list" key={mi.q}>
                {mi.items.map((r, i) => (
                  <div
                    key={r.id}
                    className={'mi-row' + (r.id === curId ? ' cur' : '')}
                    style={{ '--k': Math.min(i, 14), '--c': r.color || '#ff3b30' }}
                    onClick={() => setCurId(r.id)}
                    onDoubleClick={() => playNow(r.id)}
                  >
                    <button
                      className={'mi-btn' + (playing && r.id === curId ? ' on' : '')}
                      title="Play"
                      onClick={e => {
                        e.stopPropagation();
                        if (r.id === curId && stream.state === 'ready') toggle();
                        else playNow(r.id);
                      }}
                    />
                    <span className="mi-name">{r.title}</span>
                    <button
                      className="row-dl"
                      title="Download"
                      onClick={e => {
                        e.stopPropagation();
                        openSheet(r.id);
                      }}
                    >
                      <Icon d={I.down} />
                    </button>
                  </div>
                ))}
                {mi.note && <div className="dl-colnote">{mi.note}</div>}
                {mi.more && (
                  <button className="yt-more" disabled={mi.state === 'loading'} onClick={() => searchMyInstants(mi.q, mi.page + 1)}>
                    {mi.state === 'loading' ? 'Loading…' : 'More sounds'}
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
        </div>

        <div className="yt-side">
          {cur ? (
            <>
              <div className={'yt-video' + (stream.state === 'ready' && !stream.audioOnly ? '' : ' waiting') + (stream.audioOnly ? ' audio-only' : '')} onClick={toggle}>
                {cur.src === 'yt' ? (
                  <img className="yt-poster" src={`https://i.ytimg.com/vi/${cur.id}/hqdefault.jpg`} alt="" />
                ) : cur.kind === 'sound' ? (
                  <span className={'sound-art' + (playing ? ' on' : '')} style={{ '--c': cur.color || (cur.src === 'px' ? '#2ec66b' : cur.src === 'fs' ? '#ff8a00' : '#ff3b30') }}>
                    {cur.thumb && <img src={cur.thumb} alt="" />}
                    <span className="sound-bars">
                      {Array.from({ length: 9 }, (_, i) => (
                        <i key={i} style={{ '--i': i, '--h': 18 + ((i * 37) % 9) * 9 + '%' }} />
                      ))}
                    </span>
                  </span>
                ) : (
                  <img className="yt-poster" src={cur.poster || cur.thumb} alt="" />
                )}
                {stream.url && (
                  <video
                    ref={video}
                    src={stream.url}
                    preload="metadata"
                    playsInline
                    onPlay={e => {
                      setPlaying(true);
                      follow('play', e.currentTarget);
                    }}
                    onPause={e => {
                      setPlaying(false);
                      follow('pause', e.currentTarget);
                    }}
                    onEnded={e => {
                      setPlaying(false);
                      follow('pause', e.currentTarget);
                    }}
                    onWaiting={e => follow('pause', e.currentTarget)}
                    onPlaying={e => follow('play', e.currentTarget)}
                    onSeeking={e => follow('seek', e.currentTarget)}
                    onTimeUpdate={e => {
                      setTime(e.currentTarget.currentTime);
                      follow('tick', e.currentTarget);
                    }}
                    onSeeked={e => {
                      setTime(e.currentTarget.currentTime);
                      follow('seek', e.currentTarget);
                    }}
                    onLoadedMetadata={e => {
                      const el = e.currentTarget;
                      metaFor.current = stream.id;
                      if (Number.isFinite(el.duration)) setDur(el.duration);
                      if (playWhenReady.current === stream.id) {
                        playWhenReady.current = null;
                        el.play().catch(() => {});
                      }
                    }}
                    onProgress={e => {
                      const b = e.currentTarget.buffered;
                      if (b.length) setBuffered(b.end(b.length - 1));
                    }}
                    onError={e => retryStream(stream.id, stream.attempt || 0, 'player error ' + (e.currentTarget.error?.code ?? '?'), stream.mode || 'direct')}
                  />
                )}
                {stream.url && stream.audioUrl && (
                  <audio
                    ref={audio}
                    src={stream.audioUrl}
                    preload="auto"
                    onError={e => retryStream(stream.id, stream.attempt || 0, 'audio error ' + (e.currentTarget.error?.code ?? '?'), stream.mode || 'direct')}
                  />
                )}
                {stream.state === 'ready' && stream.audioOnly && cur.src === 'yt' && <span className="yt-video-note">Audio preview</span>}
                {stream.state === 'loading' && (
                  <span className="yt-video-note">
                    {stream.mode === 'file' ? 'Preparing preview' + (stream.pct ? ' ' + Math.round(stream.pct) + '%' : '…') : stream.attempt ? 'Trying again…' : 'Loading preview…'}
                  </span>
                )}
                {stream.state === 'error' && <span className="yt-video-note">No preview for this one — you can still download it</span>}
                {cur.src !== 'yt' && cur.page && (
                  <button
                    className="src-open"
                    title={'Open on ' + SRC_NAME[cur.src]}
                    onClick={e => {
                      e.stopPropagation();
                      H('run', { path: cur.page }).catch(() => {});
                    }}
                  >
                    ↗&#xFE0E;
                  </button>
                )}
                {stream.state === 'ready' && !playing && (
                  <span className="yt-big-play">
                    <Icon d={I.play} size={26} fill />
                  </span>
                )}
              </div>
              {sheet ? (
                <Sheet
                  v={cur}
                  info={curInfo}
                  dur={dur}
                  time={time}
                  video={video}
                  folders={folders.list}
                  folderErr={folders.error}
                  onClose={() => setSheet(false)}
                  onStarted={() => {
                    setSheet(false);
                    setShowDls(true);
                  }}
                />
              ) : cur.src !== 'yt' ? (
                <div className="yt-about">
                  <div className="yt-about-title">{cur.title}</div>
                  <div className="yt-sub">{cur.src === 'mi' ? 'MyInstants' : SRC_NAME[cur.src] + ' · ' + cur.channel}</div>
                  <div className="yt-facts">
                    <Fact k="Type" v={cur.kind === 'video' ? 'Video' : 'Sound'} />
                    <Fact k="Length" v={cur.duration || dur ? fmtTime(cur.duration || dur) : '…'} />
                    {cur.kind === 'video' && cur.w && <Fact k="Size" v={cur.w + '×' + cur.h + (cur.h >= 2160 ? ' (4K)' : '')} />}
                    <Fact k="Licence" v={rightsOf(cur).licence} hot={rightsOf(cur).ok} />
                    <Fact k="Copyright" v={rightsOf(cur).copy} hot={rightsOf(cur).ok} />
                  </div>
                  {cur.desc && <div className="yt-desc">{cur.desc}</div>}
                  <button className="yt-btn strong big full" onClick={() => setSheet(true)}>
                    <Icon d={I.down} /> Download…
                  </button>
                </div>
              ) : (
                <div className="yt-about">
                  <div className="yt-about-title">{cur.title}</div>
                  <div className="yt-sub">
                    {cur.channel}
                    {curInfo?.channel_follower_count ? ' · ' + fmtCount(curInfo.channel_follower_count) + ' subscribers' : ''}
                  </div>
                  <div className="yt-facts">
                    {curInfo?.height ? <Fact k="Best quality" v={qualityLabel(curInfo.height, curInfo.fps) + (curInfo.fps ? ` · ${Math.round(curInfo.fps)} fps` : '')} /> : <Fact k="Best quality" v="checking…" />}
                    <Fact k="Length" v={fmtTime(cur.duration || dur)} />
                    {cur.views != null && <Fact k="Views" v={fmtCount(cur.views)} />}
                    {curInfo?.like_count != null && <Fact k="Likes" v={fmtCount(curInfo.like_count)} />}
                    {curInfo?.upload_date && <Fact k="Uploaded" v={`${curInfo.upload_date.slice(0, 4)}-${curInfo.upload_date.slice(4, 6)}-${curInfo.upload_date.slice(6)}`} />}
                    {curInfo?.license && <Fact k="Licence" v={curInfo.license.replace(/ license.*$/i, '')} />}
                    {(() => {
                      const f = freeInfo(cur, curInfo);
                      return <Fact k="Copyright" v={f ? f.why : curInfo?.done ? 'doesn’t say it’s free' : 'checking…'} hot={f && f.level !== 'no'} />;
                    })()}
                  </div>
                  {(curInfo?.description || cur.desc) && <div className="yt-desc">{(curInfo?.description || cur.desc).slice(0, 1200)}</div>}
                  <button className="yt-btn strong big full" onClick={() => setSheet(true)}>
                    <Icon d={I.down} /> Download…
                  </button>
                </div>
              )}
              {showDls && (
                <div className="dls-wrap">
                  <Downloads list={downloads} onClose={() => setShowDls(false)} />
                </div>
              )}
            </>
          ) : (
            <div className="yt-empty side">
              <div className="yt-note">Pick something to preview it here</div>
              {showDls && (
                <div className="dls-wrap">
                  <Downloads list={downloads} onClose={() => setShowDls(false)} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* bottom: the player bar */}
      <div className={'yt-player' + (cur ? '' : ' empty')}>
        <div className="pl-now">
          {cur && (cur.thumb ? <img src={cur.thumb} alt="" /> : <span className="pl-sound" style={{ '--c': cur.color || '#ff3b30' }} />)}
          <div className="pl-text">
            <div className="pl-title">{cur?.title || 'Nothing playing'}</div>
            <div className="pl-sub">{cur ? (cur.src === 'px' || cur.src === 'fs' ? SRC_NAME[cur.src] + ' · ' : '') + (cur.channel || '') : ''}</div>
          </div>
        </div>
        <div className="pl-mid">
          <div className="pl-buttons">
            <button className="icon-btn" title="Previous (↑)" onClick={() => step(-1)} disabled={!cur}>
              <Icon d={I.prev} fill />
            </button>
            <button className={'pl-play' + (stream.state === 'loading' ? ' loading' : '')} title="Play / pause (Space)" onClick={toggle} disabled={stream.state !== 'ready'}>
              <Icon d={playing ? I.pause : I.play} size={16} fill />
            </button>
            <button className="icon-btn" title="Next (↓)" onClick={() => step(1)} disabled={!cur}>
              <Icon d={I.next} fill />
            </button>
          </div>
          <div className="pl-scrub">
            <span className="pl-time">{fmtTime(time)}</span>
            <Scrub time={time} dur={dur} onSeek={seek} buffered={buffered} />
            <span className="pl-time">{fmtTime(dur)}</span>
          </div>
        </div>
        <div className="pl-right">
          <button className="icon-btn" title={muted ? 'Unmute' : 'Mute'} onClick={() => setMuted(m => !m)}>
            <Icon d={muted || vol === 0 ? I.mute : I.vol} />
          </button>
          <input className="pl-vol" type="range" min="0" max="1" step="0.01" value={muted ? 0 : vol} onChange={e => (setMuted(false), setVol(+e.target.value))} style={{ '--v': (muted ? 0 : vol) * 100 + '%' }} />
          <button className="yt-btn strong" disabled={!cur} onClick={() => setSheet(true)}>
            <Icon d={I.down} /> Download
          </button>
        </div>
      </div>
    </div>
  );
}

// a Pixabay result: video (picture + length) or sound effect
function StockRow({ r, k, cur, playing, onPick, onPlay, onDownload }) {
  return (
    <div className={'yt-row stock-row' + (cur ? ' cur' : '') + (r.kind === 'sound' ? ' is-sound' : '')} style={{ '--k': Math.min(k, 14) }} onClick={onPick} onDoubleClick={onPlay}>
      <div className="yt-thumb">
        {r.thumb ? <img src={r.thumb} alt="" loading="lazy" /> : <span className="sound-mini" />}
        <span className="yt-dur">{r.duration ? fmtTime(r.duration) : r.kind === 'sound' ? 'SFX' : ''}</span>
        {cur && (
          <span className="yt-thumb-play">
            <Icon d={playing ? I.pause : I.play} size={16} fill />
          </span>
        )}
      </div>
      <div className="yt-meta">
        <div className="yt-title">{r.title}</div>
        <div className="yt-sub">{r.channel}</div>
        <div className="yt-badges">
          <span className="badge">{r.kind === 'video' ? (r.h >= 2160 ? '4K' : r.h ? r.h + 'p' : 'Video') : 'Sound'}</span>
          <span className={'badge free' + (r.credit ? '' : ' cc')} title={rightsOf(r).licence + ': ' + rightsOf(r).copy}>
            {r.credit ? 'credit' : 'free'}
          </span>
        </div>
      </div>
      <button
        className="row-dl"
        title="Download"
        onClick={e => {
          e.stopPropagation();
          onDownload();
        }}
      >
        <Icon d={I.down} />
      </button>
    </div>
  );
}

function Fact({ k, v, hot }) {
  return (
    <div className={'fact' + (hot ? ' hot' : '')}>
      <span className="fact-k">{k}</span>
      <span className="fact-v">{v}</span>
    </div>
  );
}
