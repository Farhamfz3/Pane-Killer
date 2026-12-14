/* Pane Killer confetti: a see-through, click-through window over the whole
   screen that throws pixel confetti from both bottom corners. The dock starts
   it the first time you right-click its search button; after that it just
   waits (drawing nothing, costing nothing) for the next "confetti" message.
   Drawn on the graphics card by the browser engine, so spamming it is fine. */
import * as zebar from 'https://esm.sh/zebar@3.0';

const widget = (() => {
  try {
    return zebar.currentWidget();
  } catch {
    return null;
  }
})();
const win = widget?.tauriWindow || widget?.window?.tauri || null;
// clicks go straight through to whatever is underneath
try {
  win?.setIgnoreCursorEvents(true);
} catch {}
// a name the dock's helper knows it by (it keeps this window out of Alt+Tab)
try {
  Promise.resolve(win?.setTitle('Pane Killer confetti')).catch(() => {});
} catch {}

const PALETTE = ['#ff453a', '#ff9f0a', '#ffd60a', '#32d74b', '#64d2ff', '#0a84ff', '#bf5af2', '#ff375f', '#f5f5f5'];
const MAX = 2400; // pieces on screen at most (older ones make room)
const PER_SIDE = 90;

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
let W = 0;
let H = 0;
let dpr = 1;
const size = () => {
  dpr = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
};
size();
window.addEventListener('resize', size);

// pieces in flat typed arrays (no garbage while it runs)
const N = MAX;
const X = new Float32Array(N), Y = new Float32Array(N), VX = new Float32Array(N), VY = new Float32Array(N);
const PW = new Float32Array(N), PH = new Float32Array(N), ROT = new Float32Array(N), VROT = new Float32Array(N);
const FLIP = new Float32Array(N), VFLIP = new Float32Array(N), SWAY = new Float32Array(N), AGE = new Float32Array(N);
const COL = new Uint8Array(N);
let count = 0;

const R = (a, b) => a + Math.random() * (b - a);

function burst() {
  const unit = Math.max(1, Math.min(3, H / 1080)) * 1.0;
  for (let side = 0; side < 2; side++) {
    const left = side === 0;
    for (let i = 0; i < PER_SIDE; i++) {
      let k;
      if (count < N) k = count++;
      else k = (Math.random() * N) | 0; // full: reuse a random older piece
      X[k] = left ? R(0, 30 * unit) : W - R(0, 30 * unit);
      Y[k] = H + R(0, 20 * unit);
      const ang = (R(52, 82) * Math.PI) / 180;
      const speed = H * R(1.15, 1.75);
      VX[k] = Math.cos(ang) * speed * (left ? 1 : -1) * R(0.6, 1.25);
      VY[k] = -Math.sin(ang) * speed;
      PW[k] = R(5, 9) * unit;
      PH[k] = Math.random() < 0.2 ? PW[k] : R(9, 15) * unit;
      ROT[k] = R(0, 6.28);
      VROT[k] = R(-7, 7);
      FLIP[k] = R(0, 6.28);
      VFLIP[k] = R(5, 13);
      SWAY[k] = R(0, 6.28);
      AGE[k] = 0;
      COL[k] = (Math.random() * PALETTE.length) | 0;
    }
  }
  if (!running) {
    running = true;
    last = performance.now();
    requestAnimationFrame(frame);
  }
}

let running = false;
let last = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const g = H * 1.55;
  const drag = Math.pow(0.26, dt);
  const fall = H * 0.16;
  const sway = H * 0.035;
  // move, dropping pieces that have left (swap-remove keeps the arrays packed)
  for (let i = count - 1; i >= 0; i--) {
    AGE[i] += dt;
    let vy = VY[i] + g * dt;
    VX[i] *= drag;
    if (vy > 0) vy = Math.min(vy, fall + (vy - fall) * drag);
    VY[i] = vy;
    SWAY[i] += dt * 3.2;
    X[i] += (VX[i] + Math.sin(SWAY[i]) * sway * Math.min(1, AGE[i])) * dt;
    Y[i] += vy * dt;
    ROT[i] += VROT[i] * dt;
    FLIP[i] += VFLIP[i] * dt;
    if (Y[i] - PH[i] > H + 10 || AGE[i] > 9) {
      const j = --count;
      X[i] = X[j]; Y[i] = Y[j]; VX[i] = VX[j]; VY[i] = VY[j]; PW[i] = PW[j]; PH[i] = PH[j];
      ROT[i] = ROT[j]; VROT[i] = VROT[j]; FLIP[i] = FLIP[j]; VFLIP[i] = VFLIP[j]; SWAY[i] = SWAY[j];
      AGE[i] = AGE[j]; COL[i] = COL[j];
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  // one colour at a time, so the brush changes 9 times a frame, not 2000
  for (let c = 0; c < PALETTE.length; c++) {
    ctx.fillStyle = PALETTE[c];
    for (let i = 0; i < count; i++) {
      if (COL[i] !== c) continue;
      const cos = Math.cos(ROT[i]) * dpr;
      const sin = Math.sin(ROT[i]) * dpr;
      // the flip squashes it like a spinning paper strip
      const h = Math.max(0.6, PH[i] * Math.abs(Math.cos(FLIP[i])));
      ctx.setTransform(cos, sin, -sin, cos, X[i] * dpr, Y[i] * dpr);
      ctx.fillRect(-PW[i] / 2, -h / 2, PW[i], h);
    }
  }
  if (count > 0) requestAnimationFrame(frame);
  else {
    running = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    idleSoon();
  }
}

// A full-screen window (even an empty, see-through one) still costs memory
// in Windows and in the web view, so after a couple of quiet minutes this
// closes itself; the dock starts it again for the next throw.
let idleTimer = null;
function idleSoon() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (running) return;
    try {
      channel?.postMessage({ type: 'confetti-gone' });
    } catch {}
    try {
      Promise.resolve(widget?.close?.()).catch(() => {});
    } catch {}
  }, 120000);
}

// messages from the dock
let channel = null;
try {
  channel = new BroadcastChannel('retro-bar');
  channel.onmessage = e => {
    const m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'confetti') {
      clearTimeout(idleTimer);
      burst();
    }
    else if (m.type === 'confetti-ping') channel.postMessage({ type: 'confetti-here' });
  };
  channel.postMessage({ type: 'confetti-here' });
} catch {}

// the click that started this window
try {
  const asked = Number(localStorage.getItem('pk-confetti-asked') || 0);
  localStorage.removeItem('pk-confetti-asked');
  if (Date.now() - asked < 5000) burst();
} catch {}

// (opened but nothing thrown: still close after a while)
if (!running) idleSoon();
