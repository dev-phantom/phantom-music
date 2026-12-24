// Does the listening and the rendering, away from the page so nothing stutters.
importScripts('dsp.js');
const deck = new Map();
const about = (s) => ({ bpm: s.bpm, beat: s.beat, one: s.one, bar: s.bar, bars: s.bars, steady: s.steady, key: s.key, level: levelOf(s) });
const jobs = {
  load({ id, title, L, R, lines, keep }) {
    const sound = { L, R }, song = Object.assign(analyse(sound), { title });
    if (!(song.bpm > 0) || !(song.bars >= 8)) throw new Error('no beat');
    song.heard = song.sung; shape(sound, song); if (lines) learn(song, lines);
    if (keep) deck.set(id, { sound, song });
    return [about(song)];
  },
  lines({ id, lines }) { const d = deck.get(id); if (d) learn(d.song, lines); return [true]; },
  drop({ id }) { deck.delete(id); return [true]; },
  mix({ a, b, min, ...how }) {
    const A = deck.get(a), B = deck.get(b), plan = choose(A.song, B.song, min, how);
    if (!plan) return [null];
    const m = transition(plan, A.sound, A.song, B.sound, B.song);
    return [{ ...m, from: plan.from, says: MOVES[plan.kind].says(A.song.title, B.song.title, plan) }, m.sound];
  },
  blend({ a, b, from, bars, part }) {
    const A = deck.get(a), B = deck.get(b), m = blend(A.sound, A.song, B.sound, B.song, from, bars, part), n = m.sound.L.length, t = m.tail;
    for (const c of ['L', 'R']) for (let i = 0; i < t; i++) { m.sound[c][i] *= i / t; m.sound[c][n - 1 - i] *= i / t; }
    return [m, m.sound];
  },
};
onmessage = ({ data }) => {
  try { const [out, sound] = jobs[data.job](data); postMessage({ out }, sound ? [sound.L.buffer, sound.R.buffer] : []); }
  catch (e) { postMessage({ error: String(e.message || e) }); }
};
