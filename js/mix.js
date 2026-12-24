// The mixing desk. The page's <audio> plays a song straight away; once the song has been analysed the desk takes over
// without a gap and can run it into another song on the beat. If anything here fails, <audio> simply carries on.
const Mix = (() => {
  const RATE = 44100, FADE = 512 / RATE, CHUNK = 4, LONGEST = 12 * 60;
  let ctx = null, out = null, loud = 1, on = false, tape = null, plan = null, beat = null, used = [], visits = {}, want = 0;
  const ui = {}, decks = new Map(), tempos = JSON.parse(localStorage.getItem('phantom-tempos') || '{}');

  /* one job at a time, urgent ones first. ask() is called when its turn comes, so it can use the time as it is then. */
  function desk() {
    let w = null, line = [], busy = null;
    const next = () => {
      if (busy || !line.length) return;
      busy = line.shift(); const q = busy.ask();
      if (!q) { const b = busy; busy = null; b.no(new Error('late')); next(); return; }
      w ??= Object.assign(new Worker('js/mixer-worker.js'), { onmessage: ({ data }) => { const b = busy; busy = null; data.error ? b.no(new Error(data.error)) : b.ok(data.out); next(); }, onerror: () => { const b = busy; busy = null; b?.no(new Error('worker')); next(); } });
      w.postMessage(q, q.L ? [q.L.buffer, q.R.buffer] : []);
    };
    return { run: (ask, urgent) => new Promise((ok, no) => { line[urgent ? 'unshift' : 'push']({ ask, ok, no }); next(); }), clear: () => { line = []; } };
  }
  const main = desk(), side = desk();

  function open() {
    if (ctx) return;
    ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'playback' });
    const top = ctx.createDynamicsCompressor(); Object.assign(top.threshold, { value: -2 }); top.knee.value = 0; top.ratio.value = 20; top.attack.value = .002; top.release.value = .12;
    out = ctx.createGain(); out.gain.value = loud; out.connect(top).connect(ctx.destination);
  }
  const now = () => ctx.currentTime, exact = (t) => Math.round(t * RATE) / RATE;
  const decode = async (song) => {
    if (song.length > LONGEST) throw new Error('long');
    return ctx.decodeAudioData(await (await fetch(song.src)).arrayBuffer());
  };
  const halves = (buf) => ({ L: buf.getChannelData(0).slice(), R: buf.getChannelData(buf.numberOfChannels > 1 ? 1 : 0).slice() });
  function remember(song, info) { tempos[song.id] = { bpm: info.bpm, home: info.key.home }; localStorage.setItem('phantom-tempos', JSON.stringify(tempos)); ui.tempo?.(song); }
  function load(song) {
    let d = decks.get(song.id);
    if (!d) {
      d = decode(song).then(async (buffer) => { const info = await main.run(() => ({ job: 'load', keep: true, id: song.id, title: song.title, lines: ui.lines?.(song), ...halves(buffer) }), !tape); remember(song, info); return { song, buffer, info }; });
      decks.set(song.id, d); d.catch(() => {}); // a failed one stays, so we don't try it over and over
    }
    return d;
  }
  function tidy(...keep) { for (const id of decks.keys()) if (!keep.some((s) => s?.id === id)) { const d = decks.get(id); decks.delete(id); d.then(() => main.run(() => ({ job: 'drop', id }))).catch(() => {}); } }

  function source(buffer, gain = 1) { const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = buffer; g.gain.value = gain; s.connect(g).connect(out); return { s, g: g.gain }; }
  const asBuffer = ({ L, R }) => { const b = ctx.createBuffer(2, L.length, RATE); b.copyToChannel(L, 0); b.copyToChannel(R, 1); return b; };
  const silence = (n) => { try { n.s.onended = null; n.s.stop(); } catch { /* it never started */ } n.s.disconnect(); };

  function run(deck, offset, when) {
    const n = source(deck.buffer, deck.info.level); n.s.start(when, offset);
    const t = { ...n, deck, song: deck.song, t0: when, o0: offset }; n.s.onended = () => { if (tape === t && !plan) { stop(); ui.ended?.(); } }; return t;
  }
  const place = () => tape.o0 + now() - tape.t0;               // seconds into the song
  const timeAt = (sample) => exact(tape.t0 + sample / RATE - tape.o0); // when the song gets there
  const barAfter = (t) => Math.ceil(((tape.o0 + t - tape.t0) * RATE - tape.deck.info.one) / tape.deck.info.bar);

  /** Take over from <audio> as soon as the song is ready. */
  async function take(song, at, handOver) {
    const id = ++want; open();
    try {
      const deck = await load(song); if (!on || id !== want || !at.playing()) return;
      if (ctx.state !== 'running') await ctx.resume(); if (id !== want || !at.playing()) return;
      const when = exact(now() + .03); tape = run(deck, Math.max(0, at.time() + .03), when); tape.g.setValueAtTime(0, when); tape.g.linearRampToValueAtTime(deck.info.level, when + .05);
      handOver(); ahead(); if (beat) more();
    } catch (e) { if (id === want) ui.cannot?.(song, e.message); }
  }

  /* ---- into the next song ---- */
  async function ahead() {
    const from = tape, to = ui.next?.(); if (!to || to === from.song || plan) return;
    try { await load(to); } catch { return; }
    if (tape !== from || plan) return; tidy(from.song, to, beat?.song);
    await into(to, false);
  }
  async function into(to, quick, tries = 0) {
    const from = tape, mark = from.mark = {}, t0 = performance.now(), slack = quick ? .5 + tries * .8 : 9 + tries * 6;
    const fresh = () => tape === from && from.mark === mark && !plan;
    let m; try { m = await main.run(() => fresh() && { job: 'mix', a: from.song.id, b: to.id, min: barAfter(now() + slack), quick, avoid: used, since: from.since || 0, visit: visits[to.id] || 0 }, quick); } catch { return false; }
    if (!fresh() || !m) return false;
    const at = timeAt(m.start); if (at < now() + .02) return tries < 3 ? into(to, quick, tries + 1) : false;
    const deck = await load(to); if (!fresh()) return false;
    const len = m.sound.L.length / RATE, node = source(asBuffer(m.sound)); node.s.start(at);
    const b = run(deck, m.next / RATE, exact(at + len));
    plan = { ...m, sound: null, from: from.song, to, node, tape: b, at, meetAt: at + m.meet / RATE, end: b.t0, stage: 0, now: now(), made: performance.now() - t0, bar: m.from };
    if (beat) trim(at);
    from.g.setValueAtTime(from.deck.info.level, at - 1 / RATE); from.g.setValueAtTime(0, at);
    b.since = m.enter; used = [m.kind, ...used].slice(0, 6); ui.planned?.(plan); return true;
  }
  function unplan() {
    if (!plan) return; const p = plan; plan = null; silence(p.node); silence(p.tape);
    if (p.stage === 0 && tape) { tape.g.cancelScheduledValues(now()); tape.g.setValueAtTime(tape.deck.info.level, now()); }
    ui.unplanned?.(p);
  }
  function tick() {
    if (!plan || !ctx) return; const t = now();
    if (plan.stage === 0 && t >= plan.at) { plan.stage = 1; if (beat) { beat = null; ui.beat?.(null); } ui.begin?.(plan); }
    if (plan.stage === 1 && t >= plan.meetAt) { plan.stage = 2; ui.meet?.(plan); }
    if (plan.stage === 2 && t >= plan.end) { const p = plan; silence(tape); plan = null; tape = p.tape; visits[p.to.id] = (visits[p.to.id] || 0) + 1; ui.land?.(p); ahead(); }
  }
  /** Seconds into either song while two are playing. */
  function during(side) { const x = (now() - plan.at) * RATE, t = plan.beats; let i = 0; while (i < t.length - 2 && t[i + 1] < x) i++; const b = i + (x - t[i]) / (t[i + 1] - t[i]), s = plan[side]; return Math.max(0, (s.at + b * s.beat) / RATE); }

  /* ---- one song's voice over another's beat ---- */
  async function more(tries = 0) {
    const mine = beat, from = tape; if (!mine || !from || mine.busy) return;
    mine.busy = true;
    try {
      await load(mine.song); if (beat !== mine || tape !== from) return;
      let bar = 0; const m = await main.run(() => {
        if (beat !== mine || tape !== from) return null;
        const soon = barAfter(now() + mine.lead); bar = mine.next !== null && mine.next >= barAfter(now() + .5) ? mine.next : soon; if (bar !== mine.next) mine.part = 0;
        return bar >= 0 && bar + CHUNK < from.deck.info.bars && !(plan && bar + CHUNK > plan.bar) && { job: 'blend', a: from.song.id, b: mine.song.id, from: bar, bars: CHUNK, part: mine.part };
      }, true);
      if (beat !== mine || tape !== from) return;
      const { one, bar: size, level } = from.deck.info, at = timeAt(one + bar * size), end = timeAt(one + (bar + CHUNK) * size);
      if (at < now() + .02) { mine.lead *= 1.5; mine.next = null; mine.busy = false; if (tries < 4) more(tries + 1); return; }
      if (plan && end > plan.at + .01) return;
      const node = source(asBuffer(m.sound)); node.s.start(at); node.at = at; node.end = end; mine.nodes = mine.nodes.filter((n) => n.end > now()); mine.nodes.push(node);
      from.g.cancelScheduledValues(at - .001); // still quiet from the last piece, if there was one
      if (mine.next !== bar) from.g.setValueAtTime(level, at); from.g.linearRampToValueAtTime(0, at + FADE);
      from.g.setValueAtTime(0, end); from.g.linearRampToValueAtTime(level, end + FADE);
      if (plan) { from.g.setValueAtTime(level, plan.at - 1 / RATE); from.g.setValueAtTime(0, plan.at); }
      if (!mine.at) { mine.at = at; ui.beat?.(mine); }
      mine.next = bar + CHUNK; mine.part++;
      mine.wake = setTimeout(() => more(), Math.max(0, (at - now()) * 1000 - 500)); // always one piece ahead
    } catch (e) { if (beat === mine && e.message !== 'late') { endBeat(); ui.cannot?.(mine.song, e.message); } } finally { mine.busy = false; }
  }
  function trim(at) { for (const n of beat.nodes) if (n.at >= at - .01) silence(n); else if (n.end > at + .01) { n.g.setValueAtTime(1, at); n.g.linearRampToValueAtTime(0, at + FADE); } }
  function endBeat() {
    const b = beat; beat = null; if (!b) return; clearTimeout(b.wake);
    if (tape && b.nodes.length) {
      const { info } = tape.deck, at = Math.max(now() + .02, Math.min(...[barAfter(now() + .05)].map((x) => timeAt(info.one + x * info.bar))));
      beat = b; trim(at); beat = null;
      if (b.nodes.some((n) => n.at < at && n.end > at)) { tape.g.cancelScheduledValues(at); tape.g.setValueAtTime(0, at); tape.g.linearRampToValueAtTime(info.level, at + FADE); }
      else if (b.nodes.some((n) => n.at >= at)) { tape.g.cancelScheduledValues(now()); tape.g.setValueAtTime(info.level, now()); }
      if (plan?.stage === 0) { tape.g.setValueAtTime(info.level, plan.at - 1 / RATE); tape.g.setValueAtTime(0, plan.at); }
    }
    ui.beat?.(null);
  }

  function stop() { want++; const t = tape, p = plan; tape = null; if (p) { plan = null; silence(p.node); silence(p.tape); ui.unplanned?.(p); } if (t) silence(t); if (beat) { beat.nodes.forEach(silence); beat.nodes = []; beat.next = null; beat.at = 0; clearTimeout(beat.wake); } }

  return {
    ui, take, tick, stop, tempos, load, during,
    get on() { return on; }, set on(v) { on = v; if (!v) { stop(); beat = null; main.clear(); side.clear(); } else open(); },
    get live() { return !!tape; }, get plan() { return plan; }, get beat() { return beat; }, get deck() { return tape?.deck; },
    get time() { return plan?.stage ? during(plan.stage === 2 ? 'b' : 'a') : place(); },
    get at() { return plan ? now() - plan.at : 0; },
    get length() { return (plan?.stage === 2 ? plan.tape : tape).deck.buffer.duration; },
    set volume(v) { loud = v; if (out) out.gain.setTargetAtTime(v, now(), .02); },
    pause() { want++; out.gain.setTargetAtTime(0, now(), .025); setTimeout(() => { if (want === this.held) ctx.suspend(); }, 110); this.held = want; },
    async resume() { want++; await ctx.resume(); out.gain.setTargetAtTime(loud, now(), .02); },
    get asleep() { return ctx?.state === 'suspended'; },
    /** Move within whichever song is in front. */
    seek(s) {
      const deck = (plan?.stage === 2 ? plan.tape : tape).deck, keep = beat; stop(); beat = keep;
      tape = run(deck, Math.max(0, Math.min(deck.buffer.duration - .1, s)), exact(now() + .02)); ahead(); if (beat) more();
    },
    /** Mix into this song at the next bar. False if it can't be done. */
    async go(to) {
      const from = tape; if (!from) return false;
      try { await load(to); } catch { return false; } if (tape !== from || plan?.stage) return false;
      if (plan?.to === to && plan.at - now() < 2) return true;
      unplan(); if (await into(to, true)) return true; if (tape === from && !plan) ahead(); return false;
    },
    /** Jump to the end of the transition that's playing. */
    skip() { if (!plan?.stage) return; const p = plan, at = p.tape.o0; if (p.stage === 1) ui.meet?.(p); silence(p.node); silence(p.tape); silence(tape); plan = null; tape = run(p.tape.deck, at, exact(now() + .02)); ui.land?.(p); ahead(); },
    replan() { if (tape && !plan?.stage) { unplan(); tape.mark = null; ahead(); } },
    use(song) { const same = beat?.song === song; endBeat(); if (same || !song) return; beat = { song, nodes: [], next: null, part: 0, lead: 4, at: 0, busy: false }; if (tape) more(); },
    lines(song, lines) { if (decks.has(song.id)) main.run(() => ({ job: 'lines', id: song.id, lines })).catch(() => {}); },
    forget(song) { tidy(...[...decks.keys()].filter((id) => id !== song.id).map((id) => ({ id }))); delete tempos[song.id]; },
    /** Work out tempos for the list, one song at a time, in the background. */
    async measure(songs) { open(); for (const s of songs) { if (!on) return; if (tempos[s.id] || decks.has(s.id)) continue; try { const buf = await decode(s); remember(s, await side.run(() => ({ job: 'load', id: s.id, title: s.title, ...halves(buf) }))); } catch { /* no steady beat in this one */ } } },
  };
})();
