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
      if (Math.abs(want - natural) > 180 && o < len - N) { // (never right at the end, so the song itself can carry on from there)
        // time for a splice: find the spot that looks most like what would have come next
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
    const x = buf[c]; let x1 = 0, x2 = 0, y1 = 0, y2 = 0, off = 1, still = true, b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    for (let i = 0; i < x.length; i++) {
      if (i % 64 === 0) {
        const f = cutoff(i); still = type === 'high' ? f <= 20 : f >= 19000; const w = 2 * Math.PI * clamp(f, 10, 20000) / SR, cs = Math.cos(w), al = Math.sin(w) / 1.6, a0 = 1 + al;
        if (type === 'high') { b0 = b2 = (1 + cs) / 2 / a0; b1 = -(1 + cs) / a0; } else { b0 = b2 = (1 - cs) / 2 / a0; b1 = (1 - cs) / a0; }
        a1 = -2 * cs / a0; a2 = (1 - al) / a0;
      }
      const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; off = clamp(off + (still ? 1 / 1500 : -1 / 300)); x[i] = y + (v - y) * off; // fully open means untouched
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

/** How much singing each bar has, from timed lyrics (seconds). More reliable than listening for it. */
function sungFrom(lines, song) {
  const out = new Float32Array(song.bars), t = lines.filter((l) => l.text).map((l) => l.at), end = (i) => Math.min(t[i] + 4, t[i + 1] ?? Infinity);
  for (let b = 0; b < song.bars; b++) { const a = (song.one + b * song.bar) / SR, z = a + song.bar / SR; let s = 0; for (let i = 0; i < t.length; i++) s += Math.max(0, Math.min(z, end(i)) - Math.max(a, t[i])); out[b] = s / (z - a) * .75; }
  return out;
}
/* ---- the shape of a song: its phrases, its hooks, and the good places to leave ---- */
const mean = (a, x, y) => { let s = 0, n = 0; for (let i = Math.max(0, x); i < Math.min(a.length, y); i++) { s += a[i]; n++; } return n ? s / n : 0; };
function shape({ L, R }, song) {
  const { bars, bar, one, voice } = song, low = new Float32Array(bars), k = 1 - Math.exp(-2 * Math.PI * 130 / SR); let y1 = 0, y2 = 0;
  for (let i = 0, end = Math.min(L.length, one + bars * bar); i < end; i++) { y1 += k * ((L[i] + R[i]) / 2 - y1); y2 += k * (y1 - y2); const b = Math.floor((i - one) / bar); if (b >= 0 && b < bars) low[b] += y2 * y2; }
  for (let b = 0; b < bars; b++) low[b] = Math.sqrt(low[b] / bar);
  const loudest = median(song.loud) || 1, lowest = median(low) || 1, change = (a, b, unit) => Math.abs(mean(a, b, b + 4) - mean(a, b - 4, b)) / unit;
  // phrases are eight bars long. The song changes at their edges, which tells us where they start.
  const fresh = Array.from({ length: bars }, (_, b) => (b < 2 || b > bars - 2 ? 0 : change(song.loud, b, loudest) + change(low, b, lowest) + change(song.sung, b, .5))), pile = Array(8).fill(0);
  fresh.forEach((v, b) => { pile[b % 8] += v; pile[(b + 4) % 8] += v * .5; }); const start = pile.indexOf(Math.max(...pile));
  const edge = Array.from({ length: bars }, (_, b) => ((b - start + 80) % 8 === 0 ? 1 : (b - start + 80) % 4 === 0 ? .5 : 0));
  // a chorus comes back with the same singing: compare the rhythm of the voice over four bars with everywhere else
  const n = SLOTS * 4, again = Array.from({ length: bars }, (_, b) => { let best = 0; if (b + 4 > bars) return 0; for (let c = 0; c + 4 <= bars; c++) { if (Math.abs(c - b) < 8) continue; let xy = 0, xx = 1e-6, yy = 1e-6; for (let i = 0; i < n; i++) { const x = voice[b * SLOTS + i], y = voice[c * SLOTS + i]; xy += x * y; xx += x * x; yy += y * y; } best = Math.max(best, xy / Math.sqrt(xx * yy)); } return best; });
  Object.assign(song, { low, edge, again }); hooks(song); return song;
}
/** The bars where the song is at its best, best first. chorus: 1 for bars whose words come back, when we have the lyrics. */
function hooks(song, chorus) {
  const { bars, loud, low, sung, edge, again } = song, ml = median(loud) || 1, mk = median(low) || 1;
  song.heat = Array.from({ length: bars }, (_, b) => Math.min(1.4, mean(loud, b, b + 8) / ml) + .7 * Math.min(1.4, mean(low, b, b + 8) / mk) + .8 * mean(sung, b, b + 8) + (chorus ? 1.1 * mean(chorus, b, b + 4) : .8 * again[b]));
  const list = []; for (let b = 0; b <= bars * .66 && b + 12 <= bars; b++) if (edge[b]) list.push([song.heat[b] + edge[b] * .25 + .3 * clamp((mean(low, b, b + 2) - mean(low, b - 2, b)) / mk) - .5 * b / bars, b]);
  list.sort((x, y) => y[0] - x[0]); song.hooks = []; for (const [, b] of list) if (song.hooks.every((h) => Math.abs(h - b) >= 8) && song.hooks.length < 3) song.hooks.push(b);
  if (!song.hooks.length) song.hooks.push(0);
}
const words = (t) => t.toLowerCase().normalize('NFD').replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(Boolean);
/** What the lyrics add: where the singing is, which lines come back, and when. */
function learn(song, lines) {
  song.lines = null; if (!lines) { song.sung = song.heard; hooks(song); return; }
  const said = lines.filter((l) => l.text).map((l, i, all) => ({ at: l.at, w: words(l.text), end: Math.min(all[i + 1]?.at ?? Infinity, l.at + .5 + .3 * words(l.text).length) })), count = new Map();
  for (const l of said) count.set(l.w.join(' '), (count.get(l.w.join(' ')) || 0) + 1);
  song.lines = said; song.sung = sungFrom(lines, song);
  const chorus = new Float32Array(song.bars); for (const l of said) if (count.get(l.w.join(' ')) > 1) { const b = Math.floor((l.at * SR - song.one) / song.bar); if (b >= 0 && b < song.bars) chorus[b] = 1; }
  hooks(song, chorus);
}
const COMMON = new Set("the a an and i you me my your it its it's im i'm to of in on is am be we so no na oh ooh ah yeah ye eh ay hey la da for with that this dey go say uh she he her him all up down like just do don't dont get got can will what when if but not now".split(' '));
/** A line in a that ends on a word b's line starts with. The oldest trick there is, and still the best one. */
function wordplay(a, b, min) {
  if (!a.lines || !b.lines) return null; let best = null;
  for (const x of a.lines) {
    const w = x.w.at(-1), end = (x.end * SR - a.one) / a.beat; if (!w || w.length < 3 || COMMON.has(w) || end < (min + 1) * 4 || end > a.bars * 4 - 4) continue;
    for (const y of b.lines) {
      const i = y.w.slice(0, 4).indexOf(w); if (i < 0 || y.at * SR < b.one || y.at > b.length / SR * .7) continue;
      const to = Math.floor((y.at * SR - b.one) / b.beat + .15); let from = Math.ceil(end - .3); while ((from - to) % 4) from++;
      const score = Math.min(8, w.length) * .05 - i * .1 - (from - end) * .12; if (from - end < 2.6 && (!best || score > best.score)) best = { from, to, score, word: w };
    }
  }
  return best;
}

/* ---- the moves ----
   Good DJs don't keep a beat running through a change. They take the bass away, let people hang on the voice, and
   give it all back at once on the first beat of a phrase. lead: how many bars of the old song a move uses. */
const MOVES = {
  drop:   { lead: 2, base: .8,  says: (a, b) => `Bass out, then ${b} drops` },
  tease:  { lead: 2, base: .95, says: (a, b) => `${b} without the bass, wait for it` },
  build:  { lead: 4, base: .85, says: (a, b) => `Looping ${a} up into ${b}` },
  juggle: { lead: 6, base: .8,  says: (a, b) => `${a} and ${b}, back and forth` },
  fake:   { lead: 2, base: .7,  says: (a, b) => `Fake drop, then ${b}` },
  spin:   { lead: 1, base: .6,  says: (a, b) => `Backspin into ${b}` },
  cut:    { lead: 1, base: .55, says: (a, b) => `Straight cut to ${b}` },
  blend:  { lead: 8, base: .8,  says: (a, b) => `${b} under ${a}, then the bass swaps` },
  voice:  { lead: 8, base: .6,  says: (a, b) => `${a}, sung over the beat of ${b}` },
  word:   { lead: 0, base: 2.4, says: (a, b, m) => `“${m.word}” takes us into ${b}` },
};
const KIN = new Set([0, 5, 7]); // keys that sit well together
/** Which move, and when. min: the first bar we can still make. since: the bar a came in on. quick: as soon as possible. */
function choose(a, b, min, { quick = false, avoid = [], since = 0, visit = 0 } = {}) {
  const { gap } = pace(a, b), steady = a.steady && b.steady, turn = ((b.key.home - a.key.home) % 12 + 12) % 12, hook = b.hooks[visit % b.hooks.length], stay = since ? 28 : 40;
  const tired = (kind) => { const i = avoid.indexOf(kind); return i < 0 ? 0 : [1, .8, .6, .45, .3, .2][i] || 0; }, list = [];
  for (const [kind, { lead, base }] of Object.entries(MOVES)) {
    if (kind === 'word') continue;
    if (kind === 'blend' && (quick || !steady || gap > .1 || !KIN.has(turn) || hook < lead)) continue;
    if (kind === 'voice' && (quick || !steady || gap > .13 || turn)) continue;
    if (kind === 'juggle' && (!steady || gap > .15)) continue;
    const first = quick ? min + lead : Math.max(min + lead, since + 16), last = quick ? first + 1 : a.bars - 1;
    for (let out = first; out <= last && out <= a.bars; out++) { // out: the bar where the new song has taken over
      const from = out - lead; if (!quick && !a.edge[out] && out < a.bars - 4) continue;
      let v = base - tired(kind) + (a.edge[out] || 0) * .5 + .15 * (a.heat[Math.max(0, out - 8)] || 0);
      if (!quick) v -= Math.abs(out - since - stay) / stay * .9;
      if (kind === 'build' || kind === 'drop' || kind === 'voice') v += .5 * (mean(a.sung, from, out) - .4);
      if (kind === 'tease') v += .4 * (mean(b.sung, hook, hook + 4) - .3);
      if (kind === 'blend' && turn === 0) v += .2;
      list.push({ kind, from, enter: hook, score: v });
    }
  }
  const w = !quick && wordplay(a, b, Math.max(min, since + 8)); if (w) list.push({ kind: 'word', from: Math.floor(w.from / 4) - 2, exit: w.from, beatB: w.to, word: w.word, enter: Math.floor(w.to / 4), score: MOVES.word.base + w.score - tired('word') - Math.abs(w.from / 4 - since - stay) / stay * .5 });
  return list.filter((x) => x.from >= min).sort((x, y) => y.score - x.score)[0] || null;
}

/** The sound of a room, for tails that hang in the air after a cut. */
function room(buf, send, seconds = 1.6) {
  const n = buf.L.length, size = [2473, 2767, 3217, 3557], line = size.map((m) => new Float32Array(m)), fade = size.map((m) => 10 ** (-3 * m / (seconds * SR))), damp = [0, 0, 0, 0], out = stereo(n), at = [0, 0, 0, 0]; let hl = 0, hr = 0;
  for (let i = 0; i < n; i++) {
    const g = send(i), l0 = buf.L[i] * g, r0 = buf.R[i] * g; hl += .05 * (l0 - hl); hr += .05 * (r0 - hr); const l = l0 - hl, r = r0 - hr; // no bass in the tail
    const o = [0, 1, 2, 3].map((q) => { const v = line[q][at[q]]; damp[q] += .45 * (v - damp[q]); return damp[q]; }), sum = (o[0] + o[1] + o[2] + o[3]) / 2;
    for (let q = 0; q < 4; q++) { line[q][at[q]] = (q % 2 ? r : l) * .5 + (o[q] - sum) * fade[q]; if (++at[q] === size[q]) at[q] = 0; }
    out.L[i] = o[0] + o[2]; out.R[i] = o[1] + o[3];
  }
  return out;
}

/** Renders a move. It starts on bar `from` of a and ends inside b: play `sound`, then carry on b from sample `next`. */
function transition(plan, A, a, B, b) {
  const { kind, from, enter } = plan, P = pace(a, b), pa = a.beat, own = b.beat, ga = levelOf(a), gb = levelOf(b), startA = a.one + from * a.bar, hook = b.one + enter * b.bar;
  let c, out, x0, startB = hook, pb = own, next = 0, meetAt; // x0: the beat where b starts playing
  const begin = (beats, p, g0, g1) => { pb = p; c = clock(pa, pb, beats, g0, g1); out = stereo(c.len); }, X = (i) => c.beat(i);
  const onA = (x) => startA + x * pa, shut = (x, at, w = .02) => clamp((at - x) / w), open = (x, at, w = .01) => clamp((x - at) / w);
  const lay = (src, place, gain, { f = 0, to, fx } = {}) => { const t0 = c.time(f), n = (to === undefined ? c.len : Math.min(c.len, c.time(to))) - t0, s = stretch(src, (t) => place(X(t0 + t)), n); if (fx) fx(s, (i) => X(t0 + i)); add(out, s, (i) => gain(X(t0 + i)), t0); return s; };
  const high = (f) => (s, q) => sweep(s, 'high', (i) => f(q(i)));
  const newSong = (f, gain = () => 1, fx) => { x0 = f; const s = lay(B, (x) => startB + (x - f) * pb, (x) => gb * open(x, f - .008, .008) * gain(x), { f, fx }); next = s.end; };
  // pieces of a song, each looped from a set place: [beat it lands on, length, sample it comes from, song, beat length there]
  const pieces = (list, gain = () => 1) => { const buf = stereo(c.len); for (const [x, d, p, S, beat, g] of list) { const t = c.time(x), n = Math.min(c.len, c.time(x + d)) - t, s = stretch(S, (i) => p + (X(t + i) - x) * beat, n); for (let i = 0; i < n; i++) { const e = g * (x === 0 && Math.abs(p - startA) < 2 ? Math.min(1, (n - i) / 160) : Math.min(1, i / 90, (n - i) / 160)); buf.L[t + i] += s.L[i] * e; buf.R[t + i] += s.R[i] * e; } } add(out, buf, (i) => gain(X(i))); return buf; };
  const tail = (src, send, gain, seconds) => add(out, room(src, (i) => send(X(i)), seconds), (i) => gain(X(i)));
  const rise = (x1, x2, g = .05) => { const t0 = c.time(x1), n = c.time(x2) - t0, s = stereo(n); let r = 7; for (const ch of ['L', 'R']) for (let i = 0; i < n; i++) { r = r * 16807 % 2147483647; s[ch][i] = r / 1073741823 - 1; } sweep(s, 'high', (i) => 400 * 14 ** (i / n)); add(out, s, (i) => g * (i / n) ** 2.2 * Math.min(1, (n - i) / 300), t0); };
  const whole = (s, t0 = 0) => { const w = stereo(c.len); return add(w, s, undefined, t0); };

  if (kind === 'drop') {
    begin(12, own, 7.99, 8);
    const s = lay(A, onA, (x) => ga * shut(x, 7), { to: 7.1, fx: high((x) => (x < .1 ? 20 + 1900 * x : 210 * 5 ** (x / 7))) }), w = whole(s);
    add(out, echo(w, (i) => (X(i) > 6 && X(i) < 7 ? .9 : 0), pa / 2, .6), (i) => ga * ramp(X(i), 7.6, 8.6, 1, 0));
    tail(w, (x) => (x < 7 ? ramp(x, 2, 7, 0, .8) : 0), (x) => ga * ramp(x, 7.8, 10, 1, 0)); newSong(8);
  } else if (kind === 'tease') {
    begin(28, own, 7.99, 8);
    const s = lay(A, onA, (x) => ga * ramp(x, 4, 7.9, 1, 0), { to: 8, fx: high((x) => (x < .1 ? 20 + 2000 * x : 220 * 4 ** (x / 8))) });
    tail(whole(s), (x) => (x < 7.9 ? ramp(x, 2, 7, 0, 1) : 0), (x) => ga * ramp(x, 9, 13, 1, 0), 2.4);
    const t = c.time(8); newSong(8, (x) => (x < 23 ? ramp(x, 8, 9, .7, 1) : x < 23.98 ? shut(x, 23.02) : 1), high((x) => (x < 23.98 ? 240 * 2.2 ** clamp((x - 16) / 7) : 20)));
    const heard = stereo(c.len); for (const ch of ['L', 'R']) heard[ch].set(out[ch].subarray(t, c.time(23)), t);
    tail(heard, (x) => ramp(x, 20, 23, 0, .7), (x) => ramp(x, 23.7, 25, 1, 0)); rise(16, 23.6);
  } else if (kind === 'build') {
    let bar = from, best = -1; for (let i = Math.max(0, from - 3); i <= from; i++) { const v = a.sung[i] + (i === from ? .15 : 0); if (v > best) { best = v; bar = i; } }
    begin(20, own, 15.99, 16); const p = a.one + bar * a.bar, L = [4, 4, 2, 2, 1, 1, .5, .5, .25, .25], list = []; let x = 0; for (const d of L) { list.push([x, d, p, A, pa, ga * (1 + x / 60)]); x += d; }
    const dry = stereo(c.len), keep = out; out = dry; if (bar !== from) lay(A, onA, (y) => ga * clamp(1 - y / .02), { to: .05 }); pieces(list); out = keep; sweep(dry, 'high', (i) => (X(i) < 4 ? 20 : 120 * 11 ** clamp((X(i) - 4) / 11.5))); add(out, dry);
    tail(dry, (y) => (y < 15.5 ? ramp(y, 6, 15, 0, .9) : 0), (y) => ramp(y, 15.8, 18, 1, 0), 2); rise(6, 15.5, .07); newSong(16);
  } else if (kind === 'juggle') {
    begin(28, P.beat, 8, 23); const q = (x) => onA(x % 4), h = hook, k = P.beat, A1 = (x, d) => [x, d, q(x), A, pa, ga], B1 = (x, d, o = 0) => [x, d, h + o * k, B, k, gb];
    pieces([A1(0, 4), B1(4, 4), A1(8, 4), B1(12, 4), A1(16, 2), B1(18, 2), A1(20, 1), B1(21, 1), B1(22, .5), B1(22.5, .5), B1(23, .25), B1(23.25, .25)]);
    tail(whole(out), (x) => (x > 22 && x < 23.5 ? .8 : 0), (x) => ramp(x, 23.8, 25.5, 1, 0)); newSong(24); meetAt = 12;
  } else if (kind === 'fake') {
    begin(12, own, 7.99, 8); const p = onA(0), keep = out, dry = out = stereo(c.len);
    pieces([[0, 1, p, A, pa, ga], [1, 1, p, A, pa, ga], [2, .5, p, A, pa, ga], [2.5, .5, p, A, pa, ga], [3, .25, p, A, pa, ga]]); out = keep; sweep(dry, 'high', (i) => 60 * 14 ** clamp(X(i) / 3.2)); add(out, dry);
    tail(dry, (x) => (x > 1.5 ? .8 : 0), (x) => ramp(x, 3.8, 5, 1, 0)); rise(.5, 3.2, .06);
    const s = lay(A, onA, (x) => ga * open(x, 3.99) * shut(x, 7.5), { f: 3.99, to: 7.6 }); tail(whole(s, c.time(3.99)), (x) => (x > 6.5 ? .8 : 0), (x) => ga * ramp(x, 7.8, 9.5, 1, 0)); newSong(8);
  } else if (kind === 'spin') {
    begin(8, own, 3.99, 4); lay(A, onA, (x) => ga * shut(x, 2.5, .004), { to: 2.51 });
    const t0 = c.time(2.5), n = c.time(3.8) - t0; let p = onA(2.5), l = 0, r = 0;
    for (let i = 0; i < n; i++) { const u = i / n, v = u < .06 ? 1 - u / .06 : -9 * Math.sin(Math.PI * Math.min(1, (u - .06) / .94) ** .6) - .4; p += v; const q = Math.max(0, Math.floor(p)), f = Math.min(1, 2.2 / Math.max(1, Math.abs(v))), g = ga * .8 * Math.min(1, (n - i) / (n * .35)); l += f * ((A.L[q] || 0) - l); r += f * ((A.R[q] || 0) - r); out.L[t0 + i] += l * g; out.R[t0 + i] += r * g; }
    newSong(4);
  } else if (kind === 'cut') {
    begin(8, own, 3.99, 4); const s = lay(A, onA, (x) => ga * shut(x, 3.5), { to: 3.55 }); tail(whole(s), (x) => (x > 2.9 && x < 3.5 ? .9 : 0), (x) => ga * ramp(x, 3.8, 5.5, 1, 0)); newSong(4);
  } else if (kind === 'blend') {
    begin(36, P.beat, 16, 32); startB = hook - 32 * P.beat; if (startB < 0) startB += Math.ceil(-startB / P.beat / 4) * 4 * P.beat;
    lay(A, onA, (x) => ga * ramp(x, 20, 31.5, 1, 0), { to: 32, fx: high((x) => (x < 15.9 ? 20 : x < 16 ? 20 + 2200 * (x - 15.9) : 240 * 5 ** clamp((x - 18) / 13))) });
    newSong(0, (x) => ramp(x, 0, 8, 0, .95), high((x) => (x < 15.9 ? 230 : 20))); meetAt = 16;
  } else if (kind === 'word') {
    const e = plan.exit - from * 4, lift = (4 - plan.beatB % 4) % 4 || 4; startB = b.one + plan.beatB * own; begin(e + lift + 4, own, e - .01, e);
    const s = lay(A, onA, (x) => ga * shut(x, e), { to: e + .1, fx: high((x) => ramp(x, e - 4, e - 1, 20, 380)) }); add(out, echo(whole(s), (i) => (X(i) > e - 1 && X(i) < e ? .7 : 0), pa / 2, .5), (i) => ga * ramp(X(i), e + 1, e + 3, .8, 0));
    newSong(e, undefined, high((x) => (x < e + lift - .02 ? 240 : 20)));
  } else { // voice: a's singing carries on while the beat under it becomes b's, then b takes over
    begin(36, P.beat, 3, 28); const { voice } = split(A, a, from, 8), loop = loopOf(B, b, 9 * P.k + 1), v = stretch(voice, (t) => X(t) * pa, c.len);
    lay(A, onA, (x) => ga * ramp(x, 5, 8, 1, 0), { to: 8.2, fx: high((x) => ramp(x, 0, 8, 20, 420)) });
    add(out, v, (i) => ga * 1.25 * ramp(X(i), 5, 8) * shut(X(i), 31)); lay(loop, (x) => x * pb, (x) => gb * .95 * ramp(x, 0, 4, .25, 1) * shut(x, 31), { to: 31.1, fx: (s, q) => sweep(s, 'low', (i) => (q(i) < 8 ? ramp(q(i), 0, 7, 180, 18000) : 19000)) });
    add(out, echo(v, (i) => (X(i) > 29.5 && X(i) < 31 ? 1 : 0), pb / 2), (i) => ga * .8 * ramp(X(i), 31.5, 34, 1, 0)); newSong(32);
  }
  limit(out);
  return { sound: out, next: Math.round(next), meet: c.time(meetAt ?? x0), kind, enter, word: plan.word, gains: [ga, gb], beats: Array.from({ length: Math.floor(X(c.len)) + 1 }, (_, i) => c.time(i)), start: startA, a: { at: startA, beat: pa }, b: { at: startB - x0 * pb, beat: pb } };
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
