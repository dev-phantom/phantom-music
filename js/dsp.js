// Listening and mixing, as plain maths on samples. Runs in a worker (js/mixer-worker.js) and in Node for tests.
// Songs are { L, R } Float32Arrays at 44.1 kHz.
const SR = 44100;

/* ---- FFT ---- */
const FFTS = {};
function fft(n) {
  if (FFTS[n]) return FFTS[n];
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), rev = new Uint32Array(n), bits = Math.log2(n);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  const hann = new Float64Array(n); for (let i = 0; i < n; i++) hann[i] = .5 - .5 * Math.cos(2 * Math.PI * i / n);
  return FFTS[n] = { hann, run(re, im) { // in place, forwards. Swap re and im to go backwards (then divide by n).
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half, c = cos[k], s = sin[k], x = re[b] * c + im[b] * s, y = im[b] * c - re[b] * s;
        re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
      }
    }
  } };
}
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const median = (a) => { const b = Float64Array.from(a).sort(); return b.length ? b[b.length >> 1] : 0; };

/* ---- listening to a song ---- */
const HOP = 512, WIN = 2048, BANDS = 40, FPS = SR / HOP;
const EDGES = Array.from({ length: BANDS + 1 }, (_, i) => Math.round(40 * (14000 / 40) ** (i / BANDS) * WIN / SR)).map((v, i, a) => { while (i && v <= a[i - 1]) v++; return a[i] = v; });

function analyse({ L, R }) {
  const { run, hann } = fft(WIN), frames = Math.floor((L.length - WIN) / HOP);
  const all = new Float32Array(frames * BANDS), centre = new Float32Array(frames * BANDS), onset = new Float32Array(frames), low = new Float32Array(frames), level = new Float32Array(frames);
  const re = new Float64Array(WIN), im = new Float64Array(WIN);
  for (let f = 0; f < frames; f++) {
    const at = f * HOP; let e = 0;
    for (let i = 0; i < WIN; i++) { re[i] = L[at + i] * hann[i]; im[i] = R[at + i] * hann[i]; e += re[i] ** 2 + im[i] ** 2; }
    level[f] = Math.sqrt(e / WIN); run(re, im);
    for (let b = 0; b < BANDS; b++) {
      let sum = 0, mid = 0;
      for (let k = EDGES[b]; k < EDGES[b + 1]; k++) { // the two channels were packed into one transform
        const j = WIN - k, lr = (re[k] + re[j]) / 2, li = (im[k] - im[j]) / 2, rr = (im[k] + im[j]) / 2, ri = (re[j] - re[k]) / 2;
        const m = Math.hypot(lr + rr, li + ri), s = Math.hypot(lr - rr, li - ri); sum += m + s; mid += Math.max(0, m - s);
      }
      all[f * BANDS + b] = Math.log1p(sum); centre[f * BANDS + b] = mid;
    }
    if (f) for (let b = 0; b < BANDS; b++) { const d = Math.max(0, all[f * BANDS + b] - all[(f - 1) * BANDS + b]); onset[f] += d; if (b < 9) low[f] += d; }
  }
  const beat = findBeat(onset), bar = findBars(beat, low, all, L, R);
  const song = { ...beat, ...bar, key: findKey(L, R), length: L.length };
  Object.assign(song, describeBars(song, all, centre, level));
  return song;
}

/** One steady pulse for the whole song: produced music sits on a grid. */
function findBeat(onset) {
  const n = onset.length, o = new Float32Array(n);
  for (let i = 0; i < n; i++) { let m = 0, c = 0; for (let j = Math.max(0, i - 20); j < Math.min(n, i + 21); j++) { m += onset[j]; c++; } o[i] = Math.max(0, onset[i] - m / c); }
  const pull = (bpm, from, to) => { // how strongly the hits line up with this pulse
    const w = 2 * Math.PI * bpm / 60 / FPS, c = Math.cos(w), s = Math.sin(w); let x = 0, y = 0, cs = 1, sn = 0;
    for (let i = from; i < to; i++) { x += o[i] * cs; y += o[i] * sn; const t = cs * c - sn * s; sn = cs * s + sn * c; cs = t; }
    return Math.hypot(x, y);
  };
  // rough tempo from 30 second pieces, so a song that drifts still counts
  const piece = Math.min(n, Math.round(30 * FPS)), pieces = Math.max(1, Math.floor(n / piece)), table = {};
  const rough = (bpm) => table[bpm.toFixed(1)] ??= Array.from({ length: pieces }, (_, q) => pull(bpm, q * piece, (q + 1) * piece)).reduce((a, b) => a + b);
  let best = { v: -1 };
  for (let b = 700; b < 1750; b += 5) { const bpm = b / 10, v = (rough(bpm) + rough(bpm * 2) + rough(bpm * 4)) * Math.exp(-.5 * (Math.log2(bpm / 108) / .45) ** 2); if (v > best.v) best = { bpm, v }; }
  let top = { v: -1 };
  for (let bpm = best.bpm - 1; bpm <= best.bpm + 1; bpm += .01) { const v = pull(bpm, 0, n) + pull(bpm * 2, 0, n) + pull(bpm * 4, 0, n); if (v > top.v) top = { bpm, v }; }
  // the sixteenth notes: slide a comb along the hits, for the whole song and then for 12 pieces of it
  const step = 15 / top.bpm * FPS;
  const comb = (from, to, near, reach) => { let at = near, m = -1; for (let d = -reach; d < reach; d += .05) { let s = 0; for (let t = near + d + Math.ceil((from - near) / step) * step; t < to - 1; t += step) if (t >= 0) { const a = Math.floor(t), f = t - a; s += o[a] * (1 - f) + o[a + 1] * f; } if (s > m) { m = s; at = near + d; } } return at; };
  const at = comb(0, n, 0, step / 2), drift = Array.from({ length: 12 }, (_, q) => (comb(q * n / 12, (q + 1) * n / 12, at, step / 2) - at) / FPS * 1000), middle = median(drift);
  return { bpm: top.bpm, beat: 60 / top.bpm * SR, grid: at * HOP + WIN / 2, drift, steady: median(drift.map((d) => Math.abs(d - middle))) < 25 };
}

/** Which sixteenth starts the bar: bass hits, chord changes and new sections all like to land there. */
function findBars({ beat, grid }, low, all, L, R) {
  const step = beat / 4, start = ((grid % step) + step) % step, steps = Math.floor((L.length - start) / step) - 1, frame = (i) => Math.round((start + i * step - WIN / 2) / HOP);
  const bass = new Float64Array(16), chord = new Float64Array(16), part = new Float64Array(16), look = new Float64Array(steps * BANDS), notes = [];
  for (let i = 0; i < steps; i++) {
    const f = Math.max(1, frame(i)); let hit = 0; for (let k = f - 2; k <= f + 2; k++) hit = Math.max(hit, low[k] || 0); bass[i % 16] += hit;
    for (let b = 0; b < BANDS; b++) look[i * BANDS + b] = all[Math.min(all.length / BANDS - 1, f + 2) * BANDS + b];
    notes.push(chromaOf(L, R, start + i * step, step));
  }
  for (let i = 4; i < steps - 4; i++) { const a = new Float64Array(12), b = new Float64Array(12); for (let k = 0; k < 4; k++) for (let c = 0; c < 12; c++) { a[c] += notes[i - 1 - k][c]; b[c] += notes[i + k][c]; } let dot = 0; for (let c = 0; c < 12; c++) dot += a[c] * b[c]; const len = Math.hypot(...a) * Math.hypot(...b); if (len) chord[i % 16] += 1 - dot / len; }
  const jumps = [];
  for (let i = 16; i < steps - 16; i++) { let d = 0; for (let b = 0; b < BANDS; b++) { let x = 0; for (let k = 0; k < 16; k++) x += look[(i + k) * BANDS + b] - look[(i - 1 - k) * BANDS + b]; d += Math.abs(x) / 16; } jumps.push(d); }
  for (let i = 4; i < jumps.length - 4; i++) { let peak = true; for (let k = i - 4; k <= i + 4; k++) if (jumps[k] > jumps[i]) peak = false; if (peak) part[(i + 16) % 16] += jumps[i] ** 2; }
  const z = (a) => { const m = a.reduce((s, v) => s + v) / 16, d = Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / 16) || 1; return Array.from(a, (v) => (v - m) / d); };
  const zb = z(bass), zc = z(chord), zp = z(part), score = zb.map((v, i) => v + zc[i] + zp[i] + .5 * zb[(i + 8) % 16]), one = score.indexOf(Math.max(...score));
  const first = start + one * step;
  return { one: first, bar: beat * 4, bars: Math.floor((L.length - first) / (beat * 4)), clues: { zb, zc, zp, score, one } };
}
function chromaOf(L, R, at, len) {
  const N = 8192, { run, hann } = fft(N), re = new Float64Array(N), im = new Float64Array(N), c = new Float64Array(12), a = Math.round(at + len / 2 - N / 2);
  for (let i = 0; i < N; i++) re[i] = ((L[a + i] || 0) + (R[a + i] || 0)) * hann[i];
  run(re, im);
  for (let k = Math.ceil(80 * N / SR); k < 1800 * N / SR; k++) c[((Math.round(12 * Math.log2(k * SR / N / 440)) % 12) + 21) % 12] += Math.hypot(re[k], im[k]);
  const len2 = Math.hypot(...c) || 1; return c.map((v) => v / len2); // 0 is C
}
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function findKey(L, R) {
  const c = new Float64Array(12); for (let t = 0; t < L.length - SR; t += SR / 2) chromaOf(L, R, t, SR / 2).forEach((v, i) => { c[i] += v; });
  const fit = (p, r) => { const mc = c.reduce((s, v) => s + v) / 12, mp = p.reduce((s, v) => s + v) / 12; let a = 0, b = 0, d = 0; for (let i = 0; i < 12; i++) { const x = c[(i + r) % 12] - mc, y = p[i] - mp; a += x * y; b += x * x; d += y * y; } return a / Math.sqrt(b * d); };
  let best = { v: -2 }; for (let r = 0; r < 12; r++) for (const minor of [false, true]) { const v = fit(minor ? MINOR : MAJOR, r); if (v > best.v) best = { v, root: r, minor }; }
  return { root: best.root, minor: best.minor, home: (best.root + (best.minor ? 3 : 0)) % 12 }; // home: the matching major key, so A minor and C major agree
}

/** For every bar: how loud, how much voice, and which other bars have the same backing. */
const SLOTS = 32; // steps in a bar
function describeBars({ one, bar, bars }, all, centre, level) {
  const at = (b, s) => Math.max(0, Math.round((one + (b + s / SLOTS) * bar - WIN / 2) / HOP)), frames = level.length;
  const grid = new Float32Array(bars * SLOTS * BANDS), mid = new Float32Array(bars * SLOTS * BANDS), loud = new Float32Array(bars);
  for (let b = 0; b < bars; b++) for (let s = 0; s < SLOTS; s++) {
    const f = Math.min(frames - 2, at(b, s)); loud[b] += (level[f] + level[f + 1]) ** 2 / SLOTS / 4;
    for (let k = 0; k < BANDS; k++) { const i = (b * SLOTS + s) * BANDS + k; grid[i] = (all[f * BANDS + k] + all[(f + 1) * BANDS + k]) / 2; mid[i] = (centre[f * BANDS + k] + centre[(f + 1) * BANDS + k]) / 2; }
  }
  const size = SLOTS * BANDS, twins = [];
  for (let b = 0; b < bars; b++) { // the backing is the part that repeats, so compare the lows and the highs, where there is little voice
    const list = [];
    for (let c = 0; c < bars; c++) { if (c === b) continue; let d = 0; for (let s = 0; s < SLOTS; s++) for (let k = 0; k < BANDS; k++) if (k < 11 || k > 33) d += Math.abs(grid[(b * SLOTS + s) * BANDS + k] - grid[(c * SLOTS + s) * BANDS + k]); list.push([d, c]); }
    twins.push(list.sort((x, y) => x[0] - y[0]).slice(0, 9).map((v) => v[1]));
  }
  const voice = new Float32Array(bars * SLOTS), pile = new Float64Array(9);
  for (let b = 0; b < bars; b++) for (let s = 0; s < SLOTS; s++) { let v = 0, t = 0; for (let k = 12; k < 33; k++) { const x = mid[(b * SLOTS + s) * BANDS + k]; twins[b].forEach((c, i) => { pile[i] = mid[(c * SLOTS + s) * BANDS + k]; }); v += Math.max(0, x - median(pile)); t += x; } voice[b * SLOTS + s] = v; }
  const top = Float32Array.from(voice).sort()[Math.floor(voice.length * .9)] || 1; for (let i = 0; i < voice.length; i++) voice[i] /= top;
  return { loud: loud.map(Math.sqrt), twins, voice, sung: Float32Array.from({ length: bars }, (_, b) => { let v = 0; for (let s = 0; s < SLOTS; s++) v += Math.min(1, voice[b * SLOTS + s]); return v / SLOTS; }) };
}

/* ---- tools ---- */
const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
const ramp = (x, a, b, from = 0, to = 1) => from + (to - from) * smooth((x - a) / (b - a));
const stereo = (n) => ({ L: new Float32Array(n), R: new Float32Array(n) });

/** Plays src with its speed following place(t), without changing the pitch. Beats stay where place puts them, within a few ms. */
function stretch(src, place, len, semis = 0) {
  if (semis) { // change pitch and speed together first, then put the speed back
    const r = 2 ** (semis / 12), a = Math.max(0, Math.floor(place(0) - 4096)), b = Math.min(src.L.length - 4, place(len) + 8192), n = Math.floor((b - a) / r), s = stereo(n);
    for (const c of ['L', 'R']) for (let i = 0; i < n; i++) { const p = a + i * r, q = Math.floor(p), f = p - q, y0 = src[c][q - 1] || 0, y1 = src[c][q] || 0, y2 = src[c][q + 1] || 0, y3 = src[c][q + 2] || 0; s[c][i] = y1 + .5 * f * (y2 - y0 + f * (2 * y0 - 5 * y1 + 4 * y2 - y3 + f * (3 * (y1 - y2) + y3 - y0))); }
    return stretch(s, (t) => (place(t) - a) / r, len);
  }
  const N = 2048, H = N / 2, { hann } = fft(N), out = stereo(len), { L, R } = src, reach = 480;
  let at = Math.round(place(0));
  for (let o = 0; o < len; o += H) {
    if (o) {
      const natural = at + H, want = Math.round(place(o)); at = natural;
      if (Math.abs(want - natural) > 180) { // time for a splice: find the spot that looks most like what would have come next
        let best = -Infinity;
        const like = (p, step) => { let s = 0, e = 1e-9; for (let i = 0; i < H; i += step) { const x = (L[p + i] || 0) + (R[p + i] || 0), y = (L[natural + i] || 0) + (R[natural + i] || 0); s += x * y; e += x * x; } return s / Math.sqrt(e); };
        let near = want;
        for (let d = -reach; d <= reach; d += 6) { const v = like(want + d, 6); if (v > best) { best = v; near = want + d; } }
        best = -Infinity; const mid = near;
        for (let d = -6; d <= 6; d++) { const v = like(mid + d, 2); if (v > best) { best = v; at = mid + d; } }
      }
    }
    for (let i = 0; i < N && o + i < len; i++) { const w = !o && i < H ? 1 : hann[i], p = at + i; out.L[o + i] += (L[p] || 0) * w; out.R[o + i] += (R[p] || 0) * w; }
    out.end = at + (len - o);
  }
  return out;
}

/** A filter whose cutoff moves. type: 'high' lets highs through, 'low' lets lows through. */
function sweep(buf, type, cutoff) {
  for (const c of ['L', 'R']) for (let pass = 0; pass < 2; pass++) {
    const x = buf[c]; let x1 = 0, x2 = 0, y1 = 0, y2 = 0, b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    for (let i = 0; i < x.length; i++) {
      if (i % 64 === 0) {
        const w = 2 * Math.PI * clamp(cutoff(i), 10, 20000) / SR, cs = Math.cos(w), al = Math.sin(w) / 1.6, a0 = 1 + al;
        if (type === 'high') { b0 = b2 = (1 + cs) / 2 / a0; b1 = -(1 + cs) / a0; } else { b0 = b2 = (1 - cs) / 2 / a0; b1 = (1 - cs) / a0; }
        a1 = -2 * cs / a0; a2 = (1 - al) / a0;
      }
      const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y;
    }
  }
  return buf;
}
/** Catches whatever is playing while send() is open and repeats it, bouncing left and right. */
function echo(buf, send, delay, feedback = .62) {
  const n = buf.L.length, d = Math.round(delay), out = stereo(n); let l1 = 0, r1 = 0, l2 = 0, r2 = 0;
  for (let i = 0; i < n; i++) {
    const s = send(i), bl = i >= d ? out.L[i - d] : 0, br = i >= d ? out.R[i - d] : 0;
    let l = s * buf.L[i] + feedback * br, r = s * buf.R[i] + feedback * bl;
    l1 += .035 * (l - l1); r1 += .035 * (r - r1); l -= l1; r -= r1; l2 += .55 * (l - l2); r2 += .55 * (r - r2); // each repeat is thinner than the last
    out.L[i] = l2; out.R[i] = r2;
  }
  const mix = stereo(n); for (let i = d; i < n; i++) { mix.L[i] = out.L[i - d]; mix.R[i] = out.R[i - d]; } return mix;
}
function add(out, buf, gain = () => 1, from = 0) {
  const n = Math.min(buf.L.length, out.L.length - from); let g = gain(0), next = g;
  for (let i = 0; i < n; i++) { if (i % 32 === 0) { g = next; next = gain(i + 32); } const v = g + (next - g) * (i % 32) / 32; out.L[from + i] += buf.L[i] * v; out.R[from + i] += buf.R[i] * v; }
  return out;
}

/* ---- voice and beat apart ----
   The backing of a produced song comes round again every few bars and the singing over it changes. So for each
   moment, look at the same moment in the bars with the same backing: what they share is the beat, the rest is voice.
   Lead vocals also sit in the middle of the stereo picture, which gives a second opinion. */
const SPLIT = 4096;
function split(sound, song, from, bars, { drums = false } = {}) {
  const N = SPLIT, half = N / 2, { run, hann } = fft(N), perBar = Math.round(song.bar / 1024), hop = song.bar / perBar, len = Math.round(bars * song.bar), start = song.one + from * song.bar;
  const voice = stereo(len + N), beat = stereo(len + N), weight = new Float32Array(len + N), seen = new Map(), re = new Float64Array(N), im = new Float64Array(N);
  const load = (p) => { const a = Math.round(p) - half; for (let i = 0; i < N; i++) { re[i] = (sound.L[a + i] || 0) * hann[i]; im[i] = (sound.R[a + i] || 0) * hann[i]; } run(re, im); };
  const size = (b, k) => { // loudness of every pitch at step k of bar b
    const id = b * 1000 + k; let m = seen.get(id);
    if (!m) { load(song.one + (b + k / perBar) * song.bar); m = new Float32Array(half); for (let i = 1; i < half; i++) { const j = N - i; m[i] = Math.hypot(re[i] + re[j], im[i] - im[j]) + Math.hypot(im[i] + im[j], re[j] - re[i]); } if (seen.size > 5000) seen.clear(); seen.set(id, m); }
    return m;
  };
  const frames = bars * perBar, vr = new Float64Array(N), vi = new Float64Array(N), mask = new Float32Array(half), held = new Float32Array(half), hits = new Float32Array(half), hz = SR / N;
  for (let f = -1; f <= frames + 1; f++) {
    const whole = from * perBar + f, b = clamp(Math.floor(whole / perBar), 0, song.bars - 1), k = clamp(whole - b * perBar, 0, perBar), twins = song.twins[b].slice(0, 7).map((t) => size(t, k)), now = size(b, k);
    const before = size(b, Math.max(0, k - 2)), after = size(b, Math.min(perBar, k + 2));
    load(start + f * hop);
    for (let i = 1; i < half; i++) {
      const j = N - i, lr = re[i] + re[j], li = im[i] - im[j], rr = im[i] + im[j], ri = re[j] - re[i], x = now[i] + 1e-9;
      let a = Infinity, c = Infinity, d = Infinity; for (const t of twins) { const v = t[i]; if (v < a) { d = c; c = a; a = v; } else if (v < c) { d = c; c = v; } else if (v < d) d = v; } // third smallest
      const fresh = clamp((x - 1.15 * d) / x * 1.5), middle = clamp((2 * (lr * rr + li * ri) / (lr * lr + li * li + rr * rr + ri * ri + 1e-12) - .35) / .5), lasting = clamp(2 * Math.min(before[i], after[i]) / x + (i * hz > 3500 ? .5 : 0));
      const band = clamp((i * hz - 130) / 90) * clamp((13000 - i * hz) / 3000), v = fresh * middle * (.25 + .75 * lasting) * band;
      mask[i] = held[i] = Math.max(v, held[i] * .55);
    }
    if (drums) for (let i = 1; i < half; i++) { // keep hits, drop notes: a hit is wide across pitches and short
      let wide = 0; for (let q = Math.max(1, i - 6); q <= Math.min(half - 1, i + 6); q++) wide += now[q]; wide /= 13; const long = (before[i] + after[i]) / 2; const hit = wide * wide / (wide * wide + long * long * 1.6 + 1e-12); hits[i] = clamp(i * hz < 110 ? .9 : hit * 1.5);
    }
    // back to sound, both channels in one transform
    const put = (gain, out) => {
      vr.fill(0); vi.fill(0);
      for (let i = 1; i < half; i++) { const g = gain(i), j = N - i; vr[i] = re[i] * g; vi[i] = im[i] * g; vr[j] = re[j] * g; vi[j] = im[j] * g; }
      run(vi, vr); const at = Math.round(f * hop) - half; for (let i = 0; i < N; i++) { const p = at + i; if (p >= 0 && p < len + N) { out.L[p] += vr[i] / N * hann[i]; out.R[p] += vi[i] / N * hann[i]; } }
    };
    const m = Float32Array.from(mask, (_, i) => (mask[i - 1] || 0) * .25 + mask[i] * .5 + (mask[i + 1] || 0) * .25);
    put((i) => m[i], voice); put((i) => (1 - m[i]) * (drums ? hits[i] : 1), beat);
    const at = Math.round(f * hop) - half; for (let i = 0; i < N; i++) { const p = at + i; if (p >= 0 && p < len + N) weight[p] += hann[i] * hann[i]; }
  }
  for (const s of [voice, beat]) for (const c of ['L', 'R']) for (let i = 0; i < len + N; i++) s[c][i] /= Math.max(.5, weight[i]);
  return { voice, beat, len };
}

/** The bars where a song's beat is easiest to hear on its own. */
function cleanBars(song, n) {
  const typical = median(song.loud); let best = { v: Infinity, at: 0 };
  for (let b = 0; b + n <= song.bars; b++) { let sung = 0, loud = 0, turn = 0; for (let k = b; k < b + n; k++) { sung += song.sung[k] / n; loud += song.loud[k] / n; turn += Math.abs(song.loud[k] - song.loud[b]) / n; } const v = sung + 1.6 * Math.max(0, .95 - loud / typical) + turn / typical; if (v < best.v) best = { v, at: b }; }
  return best.at;
}
/** n bars of beat, repeated to fill as many as needed. */
function loopOf(sound, song, need, options) {
  const n = song.bar / SR > 2.6 ? 2 : 4, at = cleanBars(song, n), { beat } = split(sound, song, at, n, options), size = Math.round(n * song.bar), total = Math.ceil((need + 1) * song.bar), out = stereo(total), fade = 400;
  for (const c of ['L', 'R']) for (let i = 0; i < total; i++) { const p = i % size; out[c][i] = beat[c][p]; if (i >= size && p < fade) out[c][i] = beat[c][p] * p / fade + beat[c][size + p] * (1 - p / fade); }
  return { ...out, at, n };
}

/* ---- mixing two songs ---- */
/** Beats against time while the tempo moves from one song's to the other's. */
function clock(pa, pb, beats, g0, g1) {
  const step = 64, list = [0]; let b = 0;
  while (b < beats) { const p = Math.exp(ramp(b, g0, g1, Math.log(pa), Math.log(pb))); b += step / p; list.push(b); }
  const beat = (t) => { const i = Math.min(list.length - 2, Math.max(0, Math.floor(t / step))); return list[i] + (list[i + 1] - list[i]) * (t / step - i); };
  const time = (x) => { let lo = 0, hi = list.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (list[m] < x) lo = m; else hi = m; } return Math.round((lo + (x - list[lo]) / (list[hi] - list[lo])) * step); };
  return { beat, time, len: time(beats) };
}
/** Beat length of b, doubled or halved if that brings it closer to a. */
function pace(a, b) { let p = b.beat, k = 1; while (p / a.beat > 1.42) { p /= 2; k /= 2; } while (p / a.beat < .7) { p *= 2; k *= 2; } return { beat: p, k, gap: Math.abs(Math.log2(p / a.beat)) }; }
/** Semitones to move b so it agrees with a's key. */
const shiftTo = (a, b) => { const d = ((a.key.home - b.key.home) % 12 + 12) % 12; return d > 6 ? d - 12 : d; };
const levelOf = (song) => .2 / (Float32Array.from(song.loud).sort()[Math.floor(song.bars * .7)] || .2);

/** Where the new song should come in: the bar where it takes off. */
function entry(song, sungFor = 0) {
  const last = Math.floor(song.bars * .45), typical = median(song.loud); let best = { v: -Infinity, at: 0 };
  const mean = (a, x, y) => { let s = 0, n = 0; for (let i = Math.max(0, x); i < Math.min(a.length, y); i++) { s += a[i]; n++; } return n ? s / n : 0; };
  for (let b = 0; b <= last; b++) {
    const lift = (mean(song.loud, b, b + 4) - mean(song.loud, b - 2, b)) / typical, body = Math.min(1, mean(song.loud, b, b + 8) / typical);
    const v = sungFor ? mean(song.sung, b, b + sungFor) * 2.4 + Math.min(.5, song.sung[b]) + body - b / song.bars * 1.5 : lift * 1.2 + body - b / song.bars * 1.2;
    if (v > best.v) best = { v, at: b };
  }
  return best.at;
}

const MIXES = {
  voice: { bars: 9, says: (a, b) => `${a.title}, sung over the beat of ${b.title}` },
  beat: { bars: 9, says: (a, b) => `${b.title}, sung over the beat of ${a.title}` },
  roll: { bars: 5, says: (a, b) => `Loop roll into ${b.title}` },
  echo: { bars: 4, says: (a, b) => `Echo out, ${b.title} in` },
  rewind: { bars: 2, says: (a, b) => `Rewind into ${b.title}` },
};
/** How much singing each bar has, from timed lyrics (seconds). More reliable than listening for it. */
function sungFrom(lines, song) {
  const out = new Float32Array(song.bars), t = lines.filter((l) => l.text).map((l) => l.at), end = (i) => Math.min(t[i] + 4, t[i + 1] ?? Infinity);
  for (let b = 0; b < song.bars; b++) { const a = (song.one + b * song.bar) / SR, z = a + song.bar / SR; let s = 0; for (let i = 0; i < t.length; i++) s += Math.max(0, Math.min(z, end(i)) - Math.max(a, t[i])); out[b] = s / (z - a) * .75; }
  return out;
}
/** Where to leave a and how to get into b. min: the first bar we can still make. quick: leave on that bar. */
function choose(a, b, min, { quick = false, avoid = [] } = {}) {
  const { gap } = pace(a, b), lock = gap < .3 && a.steady && b.steady, sung = (song, x, n) => { let s = 0; for (let i = x; i < x + n; i++) s += song.sung[i] || 0; return s / n; };
  const over = lock ? sung(b, entry(b, 8), 8) : 0; let best = null;
  const first = Math.max(0, min), last = quick ? first + 1 : a.bars - 2;
  for (let from = first; from <= last && from <= a.bars - 2; from++) {
    const left = a.bars - from, where = from / a.bars, place = quick ? 0 : -Math.abs(where - .76) * 1.6 + (from % 4 ? 0 : .12) + (from % 8 ? 0 : .08), kinds = [];
    if (!quick && lock && left >= 9) kinds.push(['voice', sung(a, from, 8) * 2.2 - gap], ['beat', over * 2.1 - gap]);
    if (left >= 3) kinds.push(['roll', .62], ['echo', .5 + gap * .6 + .5 * ((a.sung[from + 1] || 0) - (a.sung[from + 2] || 0))]);
    kinds.push(['rewind', .42 + gap * .5]);
    for (const [kind, v] of kinds) { const score = v + place - (avoid[0] === kind ? .5 : 0) - (avoid[1] === kind ? .2 : 0); if (!best || score > best.score) best = { kind, from, score }; }
  }
  return best;
}

/** Renders a transition. It starts on bar `from` of a and ends inside b: play `sound`, then carry on b from sample `next`. */
function transition(kind, A, a, B, b, from) {
  const P = pace(a, b), pa = a.beat, pb = P.beat, ga = levelOf(a), gb = levelOf(b), startA = a.one + from * a.bar, semis = shiftTo(a, b), near = semis === 0; // in another key, use only the drums so the notes can't clash
  // a bar of the mix is four beats of a, which is 4 * k beats of b
  const onA = (x) => startA + x * pa, enter = entry(b, kind === 'beat' ? 8 : 0), startB = b.one + enter * b.bar;
  let beats, c, out, meet, next;
  const lay = (src, place, gain, { shift = 0, fx, from: f0 = 0, to } = {}) => { const t0 = c.time(f0), n = (to === undefined ? c.len : c.time(to)) - t0, s = stretch(src, (t) => place(c.beat(t0 + t)), n, shift); if (fx) fx(s, (i) => c.beat(t0 + i)); add(out, s, (i) => gain(c.beat(t0 + i)), t0); return s; };
  const cut = (x, at, w = .03) => clamp((at - x) / w), open = (x, at, w = .02) => clamp((x - at) / w);
  const finish = (x0, x1, fx) => { const s = lay(B, (x) => startB + (x - x0) * pb, (x) => gb * open(x, x0 - .02), { from: x0, fx }); next = s.end; meet = c.time(x0); return s; };

  if (kind === 'voice') { // a's singing carries on, the beat under it becomes b's, then b takes over
    beats = 36; c = clock(pa, pb, beats, 3, 28); out = stereo(c.len);
    const { voice } = split(A, a, from, 8), loop = loopOf(B, b, 9 * P.k + 1, { drums: !near }), lp = (x) => ramp(x, 0, 7, 180, 18000);
    lay(A, onA, (x) => ga * ramp(x, 5, 8, 1, 0), { to: 8.2, fx: (s, q) => sweep(s, 'high', (i) => ramp(q(i), 0, 8, 20, 420)) });
    lay(voice, (x) => x * pa, (x) => ga * 1.25 * ramp(x, 5, 8) * cut(x, 32), { to: 32.1 });
    lay(loop, (x) => x * pb, (x) => gb * .95 * ramp(x, 0, 4, .25, 1) * cut(x, 31), { to: 31.1, fx: (s, q) => sweep(s, 'low', (i) => (q(i) < 8 ? lp(q(i)) : 19000)) });
    const v = stretch(voice, (t) => c.beat(t) * pa, c.len); add(out, echo(v, (i) => { const x = c.beat(i); return x > 30 && x < 32 ? 1 : 0; }, pb * .75), (i) => ga * .8 * ramp(c.beat(i), 32, 36, 1, 0));
    finish(32, beats);
  } else if (kind === 'beat') { // b's singing arrives early, over a's beat, and the beat switches underneath it
    beats = 34; c = clock(pa, pb, beats, 6, 30); out = stereo(c.len);
    const { voice } = split(B, b, enter, Math.ceil(8 * P.k) || 1), loop = loopOf(A, a, 9, { drums: !near });
    lay(A, onA, (x) => ga * ramp(x, 1, 4, 1, 0), { to: 4.2 });
    lay(loop, (x) => x * pa, (x) => ga * ramp(x, 1, 4) * cut(x, 31), { to: 31.1, shift: 0, fx: (s, q) => sweep(s, 'high', (i) => ramp(q(i), 24, 31, 20, 500)) });
    lay(voice, (x) => x * pb, (x) => gb * 1.25 * ramp(x, 0, 2) * cut(x, 32), { to: 32.1 });
    const at = c.time(32), s = stretch(B, (t) => startB + c.beat(at + t) * pb, c.len - at); // b itself picks up where its voice had got to
    add(out, s, (i) => gb * Math.min(1, i / 200), at); next = s.end; meet = c.time(8);
  } else if (kind === 'roll') { // a gets caught in a loop that keeps halving, then b drops
    beats = 20; c = clock(pa, pb, beats, 8, 15); out = stereo(c.len);
    lay(A, onA, (x) => ga * cut(x, 8), { to: 8.1, fx: (s, q) => sweep(s, 'high', (i) => ramp(q(i), 2, 8, 20, 260)) });
    const roll = stereo(c.len), hits = [[8, 2], [10, 2], [12, 1], [13, 1], [14, .5], [14.5, .5], [15, .25], [15.25, .25], [15.5, .125], [15.625, .125]];
    for (const [x, d] of hits) { const t = c.time(x), n = c.time(x + d) - t, p = Math.round(onA(6)); for (let i = 0; i < n; i++) { const e = Math.min(1, i / 60, (n - i) / 200); roll.L[t + i] += (A.L[p + i] || 0) * e; roll.R[t + i] += (A.R[p + i] || 0) * e; } }
    sweep(roll, 'high', (i) => ramp(c.beat(i), 8, 15.7, 260, 1800)); add(out, roll, (i) => ga * ramp(c.beat(i), 8, 15, 1, 1.35));
    add(out, echo(roll, (i) => (c.beat(i) > 15.4 && c.beat(i) < 15.75 ? .9 : 0), pb / 2, .5), (i) => ga * ramp(c.beat(i), 16, 19, 1, 0));
    finish(16, beats);
  } else if (kind === 'echo') { // the last word hangs in the air while b opens up under it
    beats = 16; c = clock(pa, pb, beats, 7.9, 8); out = stereo(c.len);
    const s = lay(A, onA, (x) => ga * cut(x, 8), { to: 8.1, fx: (z, q) => sweep(z, 'high', (i) => ramp(q(i), 2, 8, 20, 700)) }), whole = stereo(c.len); add(whole, s);
    add(out, echo(whole, (i) => (c.beat(i) > 6.5 && c.beat(i) < 8 ? 1 : 0), pa * .75, .7), (i) => ga * 1.1 * ramp(c.beat(i), 9, 16, 1, 0));
    finish(8, beats, (z, q) => sweep(z, 'low', (i) => (q(i) < 12 ? ramp(q(i), 8, 12, 350, 19000) : 20000)));
  } else { // the tape slows to a stop, spins back, and b slams in
    beats = 8; c = clock(pa, pb, beats, 3.9, 4); out = stereo(c.len);
    const stop = c.time(1.25), back = c.time(3.5), end = c.time(4); let p = onA(0), y = { L: 0, R: 0 };
    for (let i = 0; i < end; i++) {
      const speed = i < stop ? (1 - i / stop) ** .7 : i < back ? -(1 + 13 * Math.sin(Math.PI * (i - stop) / (back - stop)) ** .8) : 0; p += speed;
      const q = Math.floor(p), f = p - q, soft = Math.min(1, 1.6 / Math.max(1, Math.abs(speed))), g = ga * (i < stop ? 1 : i < back ? .5 * Math.min(1, (back - i) / 800, (i - stop) / 800) : 0);
      for (const ch of ['L', 'R']) { y[ch] += soft * ((A[ch][q] || 0) * (1 - f) + (A[ch][q + 1] || 0) * f - y[ch]); out[ch][i] += y[ch] * g; }
    }
    finish(4, beats);
  }
  limit(out);
  return { sound: out, next: Math.round(next), meet, kind, enter, gains: [ga, gb], beats: Array.from({ length: Math.floor(beats) + 1 }, (_, i) => c.time(i)), start: startA, a: { at: startA, beat: pa }, b: { at: startB - (kind === 'beat' ? 0 : { voice: 32, roll: 16, echo: 8, rewind: 4 }[kind]) * pb, beat: pb } };
}
/** Catches peaks before they clip. */
function limit({ L, R }, top = .97) {
  const n = L.length, look = 220, need = new Float32Array(n + look).fill(1); let hot = false;
  for (let i = 0; i < n; i++) { const m = Math.max(Math.abs(L[i]), Math.abs(R[i])); if (m > top) { need[i] = top / m; hot = true; } }
  if (!hot) return; let g = 1; for (let i = n - 1; i >= 0; i--) { g = Math.min(need[i], g + (1 - g) / look * 3); need[i] = g; } g = 1;
  for (let i = 0; i < n; i++) { g = Math.min(need[i], g + .00012); L[i] *= g; R[i] *= g; }
}

/** a's singing over b's beat for `bars` bars from bar `from`, at a's own speed. `part` counts the pieces already played. */
function blend(A, a, B, b, from, bars, part = 0) {
  const P = pace(a, b), semis = shiftTo(a, b), near = Math.abs(semis) <= 3, tail = 512, len = Math.round(bars * a.bar) + tail, out = stereo(len), ga = levelOf(a), gb = levelOf(b), id = `${near} ${P.k}`;
  if (b.loop?.id !== id) b.loop = { id, sound: loopOf(B, b, 4 + 9 * P.k, { drums: !near }) };
  const { voice } = split(A, a, from, bars), loop = b.loop.sound, cycle = loop.n * 4 / P.k; // beats of a before the loop comes round
  const x0 = (part * bars * 4) % cycle, s = stretch(loop, (t) => (x0 + t / a.beat) * P.beat, len, near ? semis : 0);
  add(out, s, () => gb * .95); add(out, voice, () => ga * 1.25); limit(out);
  return { sound: out, tail, gains: [ga, gb] };
}
