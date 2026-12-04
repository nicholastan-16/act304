// ACT 304 sound and motion. All sounds are synthesised with Web Audio (no audio files),
// all motion lives in a fixed overlay so re-rendering the page never cuts an effect short.

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
export const reduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- audio
let ctx = null, master = null, noiseBuf = null;
let volume = Number(LS.get('act304.vol', '0.7'));
let muted = LS.get('act304.mute', '0') === '1';

export const sound = {
  get muted() { return muted; },
  get volume() { return volume; },
  setMuted(m) { muted = !!m; LS.set('act304.mute', muted ? '1' : '0'); if (master) master.gain.value = muted ? 0 : volume; },
  setVolume(v) { volume = Math.max(0, Math.min(1, v)); LS.set('act304.vol', String(volume)); if (master && !muted) master.gain.value = volume; },
  // Browsers only allow audio after a user gesture: call from any click.
  unlock() {
    try {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = muted ? 0 : volume;
        const comp = ctx.createDynamicsCompressor();
        master.connect(comp).connect(ctx.destination);
        noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const d = noiseBuf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      if (ctx.state === 'suspended') ctx.resume();
    } catch { /* no audio */ }
  },
};
const ready = () => ctx && !muted && ctx.state === 'running';

function tone(freq, dur, { type = 'sine', vol = 0.25, at = 0, attack = 0.005, slide = null, filter = null } = {}) {
  const t0 = ctx.currentTime + at;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(slide, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node = o.connect(g);
  if (filter) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = filter; node = node.connect(f); }
  node.connect(master);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}
function noise(dur, { at = 0, vol = 0.2, type = 'bandpass', freq = 2000, q = 1, sweep = null, attack = 0.003 } = {}) {
  const t0 = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.setValueAtTime(freq, t0); f.Q.value = q;
  if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, t0 + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t0, Math.random() * 0.5);
  src.stop(t0 + dur + 0.05);
}
// A soft bell: a sine plus a quieter inharmonic partial.
const bell = (f, at = 0, vol = 0.18, dur = 0.9) => { tone(f, dur, { at, vol }); tone(f * 2.76, dur * 0.5, { at, vol: vol * 0.25 }); };
const N = (semi) => 440 * 2 ** ((semi - 9) / 12); // semitones from C4 (0 = C4)

const SFX = {
  click() { tone(1400, 0.035, { type: 'triangle', vol: 0.06 }); },
  hover() { tone(2200, 0.02, { vol: 0.025 }); },
  dice() {
    // a cup of rattles, then the die settling on the table
    for (let i = 0; i < 9; i++) noise(0.04, { at: i * 0.055 + Math.random() * 0.02, vol: 0.22, freq: 2500 + Math.random() * 2500, q: 4 });
    tone(190, 0.09, { at: 0.55, type: 'triangle', vol: 0.3 });
    noise(0.06, { at: 0.55, vol: 0.25, freq: 900, q: 2 });
    tone(150, 0.07, { at: 0.68, type: 'triangle', vol: 0.15 });
  },
  step(i = 0) { tone(N(7 + (i % 8)), 0.07, { type: 'triangle', vol: 0.11 }); noise(0.03, { vol: 0.05, freq: 3000, q: 3 }); },
  land() { tone(N(0), 0.18, { type: 'triangle', vol: 0.18 }); tone(N(7), 0.18, { type: 'triangle', vol: 0.12, at: 0.05 }); },
  card() { noise(0.2, { vol: 0.16, freq: 900, sweep: 5000, q: 0.8 }); },
  flip() { noise(0.09, { vol: 0.18, freq: 3000, sweep: 1200, q: 1.5 }); tone(700, 0.06, { type: 'triangle', vol: 0.06, at: 0.05 }); },
  stamp() { tone(110, 0.22, { slide: 45, vol: 0.45 }); noise(0.08, { vol: 0.3, type: 'lowpass', freq: 600 }); tone(1800, 0.03, { type: 'square', vol: 0.04, at: 0.01 }); },
  correct() { [0, 4, 7, 12].forEach((s, i) => tone(N(12 + s), 0.28, { type: 'triangle', vol: 0.16, at: i * 0.07 })); },
  wrong() { tone(N(-3), 0.22, { type: 'square', vol: 0.07, filter: 1200 }); tone(N(-8), 0.35, { type: 'square', vol: 0.07, at: 0.16, filter: 1000 }); },
  trustUp() { tone(N(12), 0.25, { slide: N(19), vol: 0.12 }); bell(N(24), 0.12, 0.08, 0.5); },
  trustDown() { tone(N(7), 0.35, { type: 'sawtooth', slide: N(-5), vol: 0.07, filter: 900 }); },
  warn() { for (let i = 0; i < 3; i++) tone(N(-1), 0.16, { type: 'square', vol: 0.08, at: i * 0.22, filter: 1400 }); },
  scan() {
    for (let i = 0; i < 4; i++) tone(N(24 + (i % 2) * 5), 0.06, { vol: 0.08, at: i * 0.11 });
    noise(0.5, { vol: 0.05, freq: 600, sweep: 4000, q: 6 });
  },
  siren() {
    for (let i = 0; i < 4; i++) tone(i % 2 ? 620 : 830, 0.3, { type: 'sawtooth', vol: 0.07, at: i * 0.3, slide: i % 2 ? 830 : 620, filter: 2200 });
  },
  vote() { tone(N(19), 0.05, { type: 'square', vol: 0.05 }); noise(0.05, { vol: 0.12, freq: 1500, q: 2 }); },
  drumroll() { for (let i = 0; i < 18; i++) noise(0.05, { at: i * 0.045, vol: 0.06 + i * 0.008, type: 'lowpass', freq: 500 }); noise(0.6, { at: 0.82, vol: 0.12, type: 'highpass', freq: 5000 }); },
  caught() { [[0, 4, 7], [5, 9, 12], [7, 11, 14], [12, 16, 19]].forEach((ch, i) => ch.forEach((s) => tone(N(s), i === 3 ? 0.8 : 0.22, { type: 'sawtooth', vol: 0.05, at: i * 0.17, filter: 2600 }))); },
  sad() { [7, 6, 5, 4].forEach((s, i) => tone(N(s - 5), i === 3 ? 0.7 : 0.3, { type: 'sawtooth', vol: 0.07, at: i * 0.32, filter: 900, slide: i === 3 ? N(s - 7) : null })); },
  yourTurn() { bell(N(16), 0, 0.16); bell(N(23), 0.14, 0.14); },
  notify() { tone(N(19), 0.08, { vol: 0.12 }); tone(N(24), 0.12, { vol: 0.12, at: 0.09 }); },
  pop() { tone(500, 0.08, { slide: 900, vol: 0.12 }); },
  tick() { tone(1250, 0.025, { type: 'square', vol: 0.05, filter: 3000 }); },
  swap() { noise(0.25, { vol: 0.14, freq: 4000, sweep: 700, q: 0.8 }); noise(0.25, { at: 0.12, vol: 0.14, freq: 700, sweep: 4000, q: 0.8 }); },
  shuffle() { for (let i = 0; i < 12; i++) noise(0.03, { at: i * 0.035, vol: 0.12, freq: 3500, q: 1.2 }); },
  round() { bell(N(12), 0, 0.12, 1.2); bell(N(19), 0.08, 0.08, 1.2); },
  win() { [[0, 4, 7], [4, 7, 11], [5, 9, 12], [7, 12, 16, 19]].forEach((ch, i) => ch.forEach((s) => tone(N(s), i === 3 ? 1.4 : 0.26, { type: i === 3 ? 'triangle' : 'sawtooth', vol: 0.06, at: i * 0.2, filter: 3000 }))); },
  lose() { [[0, 3, 7], [-2, 2, 5], [-4, 0, 3], [-5, -1, 2]].forEach((ch, i) => ch.forEach((s) => tone(N(s), i === 3 ? 1.3 : 0.4, { type: 'triangle', vol: 0.07, at: i * 0.34 }))); },
};
export function play(name, ...args) {
  if (!ready() || !SFX[name]) return;
  try { SFX[name](...args); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- overlay helpers
let layer = null;
function overlay() {
  if (!layer || !layer.isConnected) {
    layer = document.createElement('div');
    layer.id = 'fx';
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);
  }
  return layer;
}
const rectOf = (el) => (el && el.getBoundingClientRect ? el.getBoundingClientRect() : null);
const visible = (r) => r && r.width > 0 && r.bottom > 0 && r.top < innerHeight;

// Big centred banner, e.g. "YOUR TURN", "EMERGENCY MEETING".
export function banner(text, { tone: kind = '', sub = '', ms = 1400 } = {}) {
  const el = document.createElement('div');
  el.className = `fxbanner ${kind}`;
  el.innerHTML = `<div><b></b>${sub ? '<small></small>' : ''}</div>`;
  el.querySelector('b').textContent = text;
  if (sub) el.querySelector('small').textContent = sub;
  el.style.setProperty('--ms', `${ms}ms`);
  overlay().appendChild(el);
  setTimeout(() => el.remove(), ms + 100);
}

// A number that rises and fades from an element ("+3%").
export function floatText(target, text, kind = '') {
  const r = rectOf(target);
  if (!visible(r)) return;
  const el = document.createElement('div');
  el.className = `fxfloat ${kind}`;
  el.textContent = text;
  el.style.left = `${r.left + r.width / 2}px`;
  el.style.top = `${Math.max(8, r.top - 34)}px`;
  overlay().appendChild(el);
  setTimeout(() => el.remove(), 1600);
}

// A card (or card back) flying from one rect to another element.
export function flyCard(fromRect, toEl, { html = '', back = false, delay = 0, ms = 620, hideTarget = true } = {}) {
  const to = rectOf(toEl);
  if (!fromRect || !to || reduced()) { if (toEl) toEl.style.visibility = ''; return 0; }
  const el = document.createElement('div');
  el.className = `fxcard ${back ? 'back' : ''}`;
  el.innerHTML = html;
  const w = Math.max(40, Math.min(fromRect.width || 120, 180));
  const h = w * 1.3;
  Object.assign(el.style, { width: `${w}px`, height: `${h}px`, left: '0px', top: '0px' });
  overlay().appendChild(el);
  const sx = fromRect.left + fromRect.width / 2 - w / 2, sy = fromRect.top + fromRect.height / 2 - h / 2;
  const tx = to.left + to.width / 2 - w / 2, ty = to.top + to.height / 2 - h / 2;
  const scale = Math.max(0.25, Math.min(1.2, to.width / w));
  if (hideTarget && toEl) { toEl.style.visibility = 'hidden'; }
  const anim = el.animate([
    { transform: `translate(${sx}px,${sy}px) rotate(-8deg) scale(${fromRect.width ? Math.min(1, fromRect.width / w) : 0.6})`, opacity: 0.2 },
    { transform: `translate(${(sx + tx) / 2}px,${Math.min(sy, ty) - 60}px) rotate(6deg) scale(1.05)`, opacity: 1, offset: 0.45 },
    { transform: `translate(${tx}px,${ty}px) rotate(0deg) scale(${scale})`, opacity: 1 },
  ], { duration: ms, delay, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'both' });
  anim.onfinish = () => { el.remove(); if (hideTarget && toEl) toEl.style.visibility = ''; };
  return delay + ms;
}

// Brief ring/pulse class on an element.
export function pulse(el, cls = 'fxpulse', ms = 1200) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), ms);
}

// Counting number (e.g. the trust dial).
export function countTo(el, from, to, ms = 700, suffix = '%') {
  if (!el || from === to || reduced()) return;
  const t0 = performance.now();
  const step = (t) => {
    if (!el.isConnected) return;
    const k = Math.min(1, (t - t0) / ms);
    const e = 1 - (1 - k) ** 3;
    el.textContent = `${Math.round(from + (to - from) * e)}${suffix}`;
    if (k < 1) requestAnimationFrame(step);
  };
  el.textContent = `${from}${suffix}`;
  requestAnimationFrame(step);
}

// Speech bubble above an element (claims).
export function bubble(target, text) {
  const r = rectOf(target);
  if (!visible(r)) return;
  const el = document.createElement('div');
  el.className = 'fxbubble';
  el.textContent = text;
  el.style.left = `${Math.min(innerWidth - 150, Math.max(150, r.left + r.width / 2))}px`;
  el.style.top = `${r.top}px`;
  overlay().appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

// Full-screen tint flash (meeting siren, inspection).
export function flash(kind = 'red', ms = 1300) {
  if (reduced()) return;
  const el = document.createElement('div');
  el.className = `fxflash ${kind}`;
  el.style.setProperty('--ms', `${ms}ms`);
  overlay().appendChild(el);
  setTimeout(() => el.remove(), ms + 50);
}

// Confetti burst on a canvas; colours from the game palette.
export function confetti({ colors = ['#c7f05a', '#f3a64a', '#4c6ef5', '#e64980', '#37b24d', '#f4eee2'], count = 160, ms = 3200 } = {}) {
  if (reduced()) return;
  const c = document.createElement('canvas');
  c.className = 'fxconfetti';
  const dpr = Math.min(2, devicePixelRatio || 1);
  c.width = innerWidth * dpr; c.height = innerHeight * dpr;
  overlay().appendChild(c);
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  const parts = Array.from({ length: count }, (_, i) => ({
    x: innerWidth * (i % 2 ? 0.15 : 0.85) + (Math.random() - 0.5) * 80,
    y: innerHeight * 0.75,
    vx: (i % 2 ? 1 : -1) * (2 + Math.random() * 7),
    vy: -(9 + Math.random() * 9),
    r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
    w: 6 + Math.random() * 6, h: 8 + Math.random() * 10,
    col: colors[i % colors.length],
  }));
  const t0 = performance.now();
  const frame = (t) => {
    const k = (t - t0) / ms;
    g.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of parts) {
      p.vy += 0.32; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      g.save(); g.translate(p.x, p.y); g.rotate(p.r);
      g.globalAlpha = Math.max(0, 1 - Math.max(0, k - 0.7) / 0.3);
      g.fillStyle = p.col; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
      g.restore();
    }
    if (k < 1) requestAnimationFrame(frame); else c.remove();
  };
  requestAnimationFrame(frame);
}
