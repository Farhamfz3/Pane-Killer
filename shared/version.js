// Pane Killer's version. tools/make-release.ps1 sets it (and version.json
// next to zpack.json, which the updater reads) for each release.
export const VERSION = '1.0.0';

// "1.2.0" vs "1.10.0": < 0, 0 or > 0
export function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}
