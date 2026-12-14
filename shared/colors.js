import { useState, useEffect } from 'react';

/* Two colours from a picture (a song's cover, an app's icon), for the glows
   behind the song card and notifications: the picture is shrunk to a few
   pixels, its colours grouped, and the most colourful well-represented one
   picked, plus a second one that's clearly different (or a deeper shade of
   the first). Both are kept dark enough for white text to stay readable. */
const colorCache = new Map();
export function imageColors(url) {
  if (colorCache.has(url)) return colorCache.get(url);
  const job = new Promise(done => {
    const img = new Image();
    img.onload = () => {
      try {
        const N = 24;
        const c = document.createElement('canvas');
        c.width = c.height = N;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, N, N);
        const px = g.getImageData(0, 0, N, N).data;
        const buckets = new Map();
        for (let i = 0; i < px.length; i += 4) {
          // (see-through parts of an app icon don't count)
          if (px[i + 3] < 128) continue;
          const [r, gg, b] = [px[i], px[i + 1], px[i + 2]];
          const [h, sat, l] = rgbToHsl(r, gg, b);
          // colourful and not near-black/white counts most
          const w = (0.15 + sat) * (l > 0.08 && l < 0.92 ? 1 : 0.2);
          const k = (r >> 4) * 256 + (gg >> 4) * 16 + (b >> 4);
          const e = buckets.get(k) || { n: 0, r: 0, g: 0, b: 0, w: 0 };
          e.n++;
          e.r += r;
          e.g += gg;
          e.b += b;
          e.w += w;
          buckets.set(k, e);
        }
        const list = [...buckets.values()]
          .map(e => {
            const rgb = [e.r / e.n, e.g / e.n, e.b / e.n];
            return { rgb, hsl: rgbToHsl(...rgb), score: e.w };
          })
          .sort((a, b) => b.score - a.score);
        if (!list.length) return done(null);
        const first = list[0];
        const hueGap = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
        const second = list.find(x => x.score > first.score * 0.12 && (hueGap(x.hsl[0], first.hsl[0]) > 35 || Math.abs(x.hsl[2] - first.hsl[2]) > 0.25)) || {
          hsl: [first.hsl[0] + 25, first.hsl[1], first.hsl[2] * 0.6],
        };
        const tone = ([h, sat, l], lo, hi) => 'hsl(' + Math.round(((h % 360) + 360) % 360) + ' ' + Math.round(Math.min(sat, 0.85) * 100) + '% ' + Math.round(Math.max(lo, Math.min(hi, l)) * 100) + '%)';
        done([tone(first.hsl, 0.3, 0.48), tone(second.hsl, 0.2, 0.4)]);
      } catch {
        done(null);
      }
    };
    img.onerror = () => done(null);
    img.src = url;
  });
  colorCache.set(url, job);
  // (only recent covers are worth remembering)
  if (colorCache.size > 40) colorCache.delete(colorCache.keys().next().value);
  return job;
}
export function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, sat, l];
}
export function useImageColors(url) {
  const [colors, setColors] = useState(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    imageColors(url).then(c => live && c && setColors(c));
    return () => {
      live = false;
    };
  }, [url]);
  return colors;
}
