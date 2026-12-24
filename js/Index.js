const $ = (id) => document.getElementById(id);
const el = $('audio'), cassette = $('cassette'), bay = $('bay');
// Whatever is making the sound: the plain player, or the mixing desk once it has taken over.
const audio = {
  get currentTime() { return Mix.live ? Mix.time : el.currentTime; },
  set currentTime(s) { if (Mix.live) Mix.seek(s); else el.currentTime = s; },
  get duration() { return Mix.live ? Mix.length : el.duration; },
  set volume(v) { el.volume = v; Mix.volume = v; },
  pause() { if (Mix.live) Mix.pause(); else el.pause(); },
  async play() { if (Mix.live) await Mix.resume(); else { await el.play(); desk(); } },
};
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const saved = JSON.parse(localStorage.getItem('phantom') || '{}');
const save = (more) => localStorage.setItem('phantom', JSON.stringify(Object.assign(saved, more)));

let songs = [...SHIPPED], current = null, playing = false, shuffled = !!saved.shuffled, queue = [];
let volume = saved.volume ?? .8, sleepAt = 0;

/* ---- colours ---- */
function dark(colour) { // is white text the better choice on this colour?
  const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
  c.fillStyle = colour; c.fillRect(0, 0, 1, 1);
  const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data].map((v) => ((v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4));
  return .2126 * r + .7152 * g + .0722 * b < .2;
}
function paint(song) {
  const s = document.documentElement.style;
  s.setProperty('--bg', song.bg); s.setProperty('--shell', song.shell);
  s.setProperty('--ink', dark(song.bg) ? '#fff' : '#17151A'); s.setProperty('--on', dark(song.shell) ? '#fff' : '#17151A');
  document.querySelector('meta[name=theme-color]').content = song.bg;
}

/* ---- the list ---- */
function drawList() {
  $('list').replaceChildren(...songs.map((s) => {
    const li = document.createElement('li'), b = document.createElement('button');
    li.style.setProperty('--c', s.shell); li.style.setProperty('--t', dark(s.shell) ? '#fff' : '#17151A');
    b.className = 'tape'; b.dataset.id = s.id;
    if (s === current) b.setAttribute('aria-current', 'true');
    if (s.cover) b.append(Object.assign(new Image(), { src: s.cover, alt: '' }));
    if (s === over) li.className = 'under';
    const words = document.createElement('span'), t = document.createElement('b'), a = document.createElement('small'), n = document.createElement('time');
    t.textContent = s.title; a.textContent = [Mix.on && Mix.tempos[s.id] && `${Math.round(Mix.tempos[s.id].bpm)} BPM`, s.artist].filter(Boolean).join(', '); n.textContent = clock(s.length); n.hidden = Mix.on && s !== current; words.append(t, a); b.append(words, n); li.append(b);
    if (Mix.on && s !== current) {
      const u = Object.assign(document.createElement('button'), { className: 'use', textContent: s === over ? 'Stop' : 'Use beat' });
      u.dataset.use = s.id; u.setAttribute('aria-label', s === over ? `Stop using the beat of ${s.title}` : `Play ${current?.title} over the beat of ${s.title}`); li.append(u);
    } else if (s.own && !Mix.on) {
      const x = Object.assign(document.createElement('button'), { className: 'remove', textContent: 'Remove' });
      x.dataset.remove = s.id; x.setAttribute('aria-label', `Remove ${s.title}`); li.append(x);
    }
    return li;
  }));
}
$('list').addEventListener('click', async (e) => {
  const tape = e.target.closest('.tape'), x = e.target.closest('.remove'), use = e.target.closest('.use');
  if (tape) { const s = songs.find((v) => v.id === tape.dataset.id); s === current ? toggle() : change(s, true); }
  if (use) useBeat(songs.find((v) => v.id === use.dataset.use));
  if (x) {
    const s = songs.find((v) => v.id === x.dataset.remove), i = songs.indexOf(s);
    await Store.remove(s.id); Lyrics.set(s, null); Mix.forget(s); songs.splice(i, 1); queue = [];
    if (s === current) insert(songs[Math.min(i, songs.length - 1)], playing); else drawList();
    URL.revokeObjectURL(s.src);
  }
});

/* ---- putting a tape in ---- */
function insert(song, thenPlay = false, dir = 1) {
  const swap = current && current !== song && !still;
  clearTimeout(slowing); Mix.stop(); el.pause(); current = song; over = null;
  const put = () => { paint(song); label(song); drawList(); drawWords(); };
  if (swap) {
    cassette.animate([{ transform: 'none' }, { transform: `translateX(${-dir * 70}vw) rotate(${-dir * 7}deg)` }], { duration: 210, easing: 'ease-in' }).onfinish = () => {
      put();
      cassette.animate([{ transform: `translateX(${dir * 70}vw) rotate(${dir * 7}deg)` }, { transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.2, 1.15, .4, 1)' });
    };
    setTimeout(() => current === song && $('title').value !== song.title && put(), 400); // in case the tab was hidden mid-swap
  } else put();
  el.src = song.src; last = 0; seekTo = null;
  announce(song);
  if (thenPlay) play(); else setPlaying(false);
}
function label(song) {
  $('cover').src = song.cover || ''; $('cover').hidden = !song.cover;
  cassette.classList.toggle('bare', !song.cover);
  $('title').value = song.title; $('title').readOnly = !song.own; $('artist').textContent = song.artist;
  fitTitle();
}
function announce(song) {
  $('total').textContent = clock(song.length);
  document.title = `${song.title} by ${song.artist || 'unknown'}`;
  save({ id: song.id });
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: song.artist, artwork: song.cover ? [{ src: new URL(song.cover, location.href).href }] : [] });
}
const fitTitle = () => { const t = $('title'); t.style.removeProperty('--fit'); const k = t.clientWidth / t.scrollWidth; if (k < 1) t.style.setProperty('--fit', Math.max(.55, k * .97)); };
$('title').addEventListener('change', () => {
  if (!current.own) return;
  current.title = $('title').value.trim() || 'Untitled';
  const { src, cover, own, lyrics, ...plain } = current; Store.put(plain); drawList(); fitTitle();
});
$('title').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

/* ---- playing. A tape needs a moment to get up to speed, and to stop. ---- */
let slowing = 0;
function ramp(from, to, ms, then) {
  clearTimeout(slowing);
  if (Mix.live) { then?.(); return; }
  if (still) { el.playbackRate = 1; then?.(); return; }
  el.preservesPitch = false;
  const t0 = performance.now();
  (function tick() {
    const p = Math.min(1, (performance.now() - t0) / ms);
    el.playbackRate = Math.max(.1, from + (to - from) * p);
    if (p < 1) slowing = setTimeout(tick, 16); else { el.playbackRate = 1; then?.(); }
  })();
}
function setPlaying(on) {
  playing = on;
  $('play').setAttribute('aria-pressed', String(on));
  $('play').querySelector('path').setAttribute('d', on ? 'M7 5h3.6v14H7zM13.4 5H17v14h-3.6z' : 'M7 5l12 7-12 7z');
  $('play').querySelector('span').textContent = on ? 'Pause' : 'Play';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
}
async function play() {
  setPlaying(true); clearTimeout(slowing);
  const song = current;
  try { await audio.play(); if (playing && song === current) ramp(.35, 1, 260); }
  catch (err) { if (song === current && err.name !== 'AbortError') { setPlaying(false); if (err.name !== 'NotAllowedError') say("That song won't play. The file may be missing or damaged."); } }
}
function pause() { setPlaying(false); ramp(1, .25, 340, () => { if (!playing) audio.pause(); }); }
const toggle = () => (playing ? pause() : play());

function step(dir) {
  const i = songs.indexOf(current);
  if (dir < 0 && audio.currentTime > 4) { audio.currentTime = 0; return; }
  const to = dir > 0 ? upNext() : songs[(i + dir + songs.length) % songs.length];
  if (shuffled && dir > 0) queue = queue.filter((s) => s !== to);
  if (to === current) { audio.currentTime = 0; if (playing) play(); return; }
  change(to, playing, dir);
}
/** The song after this one. Shuffle with Mix on picks whichever goes best with it. */
function upNext() {
  if (!shuffled || songs.length < 2) return songs[(songs.indexOf(current) + 1) % songs.length];
  queue = queue.filter((s) => s !== current && songs.includes(s));
  if (!queue.length) queue = songs.filter((s) => s !== current).sort(() => Math.random() - .5);
  const t = Mix.tempos, a = t[current.id]; if (!Mix.on || !a) return queue[0];
  const far = (s) => { const b = t[s.id]; if (!b) return 1; let g = Math.abs(Math.log2(b.bpm / a.bpm)); g = Math.min(g, Math.abs(g - 1)); const k = Math.min((b.home - a.home + 12) % 12, (a.home - b.home + 12) % 12); return g + (k ? .06 : 0); };
  return [...queue].sort((x, y) => far(x) - far(y))[0];
}
el.addEventListener('ended', () => { playing = true; step(1); });
el.addEventListener('error', () => { if (playing && !Mix.live && el.src) { setPlaying(false); say("That song won't play. The file may be missing or damaged."); } });
$('play').onclick = toggle; $('prev').onclick = () => step(-1); $('next').onclick = () => step(1);
function setShuffle(on) { shuffled = on; queue = []; $('shuffle').setAttribute('aria-pressed', String(on)); save({ shuffled }); Mix.replan(); }
$('shuffle').onclick = () => setShuffle(!shuffled);

/* ---- the reels ---- */
const HUB = 66, FULL = 190, SPEED = 250, WIND = 9; // sizes in the drawing's units, tape speed in units a second
let last = 0, seekTo = null, held = null;
const parts = (tape) => Object.assign(['packL', 'packR', 'hubL', 'hubR'].reduce((o, k) => ({ ...o, [k]: tape.querySelector(`.${k}`) }), {}), { L: 0, R: 0, last: 0 }), reels = parts(cassette);
const length = () => (isFinite(audio.duration) && audio.duration) || current.length || 1;
const radius = (share) => Math.sqrt(HUB ** 2 + (FULL ** 2 - HUB ** 2) * share);
function frame() {
  Mix.tick();
  const at = seekTo ?? audio.currentTime, p = Math.min(1, at / length()), m = Mix.plan?.stage ? Mix.plan : null;
  if (m) { wind(reels, Mix.during('a'), m.from.length); if (guest) wind(guest.reels, Mix.during('b'), m.to.length); nod(m); } else wind(reels, at, length());
  follow(at);
  $('now').textContent = clock(at);
  if (document.activeElement !== $('seek') || !$('seek').matches(':active')) $('seek').value = p * 1000;
  $('seek').style.setProperty('--p', `${p * 100}%`); $('seek').setAttribute('aria-valuetext', `${clock(at)} of ${clock(length())}`);
  requestAnimationFrame(frame);
}
function wind(tape, at, long) {
  const p = Math.min(1, at / long), L = radius(1 - p), R = radius(p), moved = (at - tape.last) / (held ? WIND : 1); tape.last = at;
  const go = Math.max(-1.2, Math.min(1.2, moved * SPEED / 110)); // a long jump shouldn't blur
  tape.L -= go * 110 / L; tape.R -= go * 110 / R;
  tape.packL.setAttribute('r', L); tape.packR.setAttribute('r', R);
  tape.hubL.setAttribute('transform', `translate(290 330) rotate(${tape.L * 57.3})`);
  tape.hubR.setAttribute('transform', `translate(710 330) rotate(${tape.R * 57.3})`);
}
$('seek').addEventListener('input', (e) => { audio.currentTime = e.target.value / 1000 * length(); });

// Take hold of a reel and turn it. It winds the way it plays: anticlockwise is forward.
{
  const box = $('reels');
  const angle = (e) => { const r = cassette.getBoundingClientRect(), k = r.width / 1000; return Math.atan2(e.clientY - r.top - 330 * k, e.clientX - r.left - held.x * k); };
  box.addEventListener('pointerdown', (e) => {
    if (Mix.plan?.stage) return; // both tapes are busy
    const r = cassette.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 1000;
    held = { x: x < 500 ? 290 : 710, was: playing }; held.a = angle(e); seekTo = audio.currentTime;
    clearTimeout(slowing); setPlaying(false); audio.pause(); box.setPointerCapture(e.pointerId); box.classList.add('held');
  });
  box.addEventListener('pointermove', (e) => {
    if (!held) return;
    const a = angle(e); let d = a - held.a; held.a = a;
    if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
    const p = seekTo / length(), r = radius(held.x === 290 ? 1 - p : p);
    seekTo = Math.max(0, Math.min(length() - .2, seekTo - d * r / SPEED * WIND));
  });
  const let_go = () => { if (!held) return; const { was } = held; audio.currentTime = seekTo; seekTo = null; held = null; box.classList.remove('held'); if (was) play(); };
  box.addEventListener('pointerup', let_go); box.addEventListener('pointercancel', let_go);
}

/* ---- knobs ---- */
function knob(id, { max, by, get, set, says }) {
  const el = $(id), out = el.parentElement.querySelector('span');
  const draw = () => {
    const v = get(); el.style.setProperty('--turn', `${-135 + v / max * 270}deg`);
    el.setAttribute('aria-valuenow', Math.round(v)); el.setAttribute('aria-valuetext', says(v)); if (out.textContent !== says(v)) out.textContent = says(v);
  };
  const to = (v) => { set(Math.max(0, Math.min(max, v))); draw(); };
  let from = null;
  el.addEventListener('pointerdown', (e) => { from = { x: e.clientX, y: e.clientY, v: get() }; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', (e) => { if (from) to(Math.round((from.v + (e.clientX - from.x + from.y - e.clientY) / 180 * max) / by) * by); });
  el.addEventListener('pointerup', () => { from = null; }); el.addEventListener('pointercancel', () => { from = null; });
  el.addEventListener('wheel', (e) => { e.preventDefault(); to(get() + (e.deltaY < 0 ? by : -by)); }, { passive: false });
  el.addEventListener('keydown', (e) => {
    const d = { ArrowUp: by, ArrowRight: by, ArrowDown: -by, ArrowLeft: -by }[e.key];
    if (d) { e.preventDefault(); e.stopPropagation(); to(Math.round((get() + d) / by) * by); }
    if (e.key === 'Home') to(0); if (e.key === 'End') to(max);
  });
  draw(); return { draw, to };
}
const volumeKnob = knob('volume', { max: 100, by: 5, get: () => volume * 100, set: (v) => { volume = v / 100; audio.volume = volume; save({ volume }); }, says: (v) => (v < 1 ? 'Off' : `${Math.round(v)}%`) });
const sleepKnob = knob('sleep', { max: 60, by: 5, get: () => (sleepAt ? Math.max(0, (sleepAt - Date.now()) / 60000) : 0), set: (v) => { sleepAt = v ? Date.now() + v * 60000 : 0; audio.volume = volume; }, says: (v) => (v ? `${Math.ceil(v - .01)} min` : 'Off') });
setInterval(() => {
  if (!sleepAt) return;
  const left = sleepAt - Date.now();
  if (left <= 0) { sleepAt = 0; if (playing) pause(); setTimeout(() => { audio.volume = volume; }, 600); say('Good night.'); }
  else if (left < 20000) audio.volume = volume * left / 20000; // fade out rather than cut off
  sleepKnob.draw();
}, 1000);

/* ---- speaking ---- */
let quiet = 0;
function say(text, stay = 5000) { $('say').textContent = text; clearTimeout(quiet); if (stay) quiet = setTimeout(() => { $('say').textContent = ''; }, stay); }
const plain = (t) => t.toLowerCase().normalize('NFD').replace(/[^a-z0-9 ]/g, '').trim();
/** Does what was said, and returns what to show. */
function obey(heard) {
  const t = plain(heard), mins = t.match(/(\d+)\s*min/);
  if (/\b(sleep|timer|stop in|off in)\b/.test(t)) {
    if (mins) { sleepKnob.to(Math.min(60, +mins[1])); return `Stopping in ${Math.min(60, +mins[1])} minutes.`; }
    if (/\b(off|cancel|no)\b/.test(t)) { sleepKnob.to(0); return 'Sleep timer off.'; }
  }
  const named = songs.map((s) => [s, plain(s.title)]).filter(([, n]) => n && ` ${t} `.includes(` ${n} `)).sort((a, b) => b[1].length - a[1].length)[0]
    || (/^(play|put on) /.test(t) && songs.map((s) => [s]).find(([s]) => s.artist && t.includes(plain(s.artist))));
  if (named) { named[0] === current ? play() : change(named[0], true); return `Playing ${named[0].title}.`; }
  if (/\bunmute\b/.test(t)) { if (!volume) volumeKnob.to(80); return 'Sound on.'; }
  if (/\bmute\b/.test(t)) { volumeKnob.to(0); return 'Sound off.'; }
  if (/\b(louder|volume up|turn it up)\b/.test(t)) { volumeKnob.to(volume * 100 + 20); return 'Louder.'; }
  if (/\b(quieter|softer|volume down|turn it down)\b/.test(t)) { volumeKnob.to(volume * 100 - 20); return 'Quieter.'; }
  if (/\bmix\b/.test(t)) { const want = !/\b(off|stop|no)\b/.test(t); setMix(want); return want ? 'Mix on.' : 'Mix off.'; }
  if (/\blyrics\b/.test(t)) { showTab('words'); return 'Here are the lyrics.'; }
  if (/\b(next|skip)\b/.test(t)) { step(1); return Mix.live ? 'Next song coming in.' : `Next: ${current.title}.`; }
  if (/\b(back|previous|last)\b/.test(t)) { step(-1); return `Back to ${current.title}.`; }
  if (/\bshuffle\b/.test(t)) { setShuffle(!/\b(off|stop)\b/.test(t)); return shuffled ? 'Shuffle on.' : 'Shuffle off.'; }
  if (/\b(pause|stop)\b/.test(t)) { if (playing) pause(); return 'Paused.'; }
  if (/\b(play|resume|start)\b/.test(t)) { if (!playing) play(); return `Playing ${current.title}.`; }
  return `Heard “${heard}”. Try “next”, “play ${songs[songs.length - 1].title}” or “sleep in 20 minutes”.`;
}
{
  const Listen = window.SpeechRecognition || window.webkitSpeechRecognition, key = $('speak');
  if (!Listen) key.hidden = true;
  else {
    let ear = null;
    key.onclick = () => {
      if (ear) { ear.stop(); return; }
      ear = new Listen(); ear.lang = navigator.language.startsWith('en') ? navigator.language : 'en-GB';
      let answered = false;
      ear.onstart = () => { key.setAttribute('aria-pressed', 'true'); audio.volume = volume * .2; say('Listening. Say a song, or “next”.', 0); };
      ear.onresult = (e) => { answered = true; audio.volume = volume; say(obey(e.results[0][0].transcript), 7000); };
      ear.onerror = (e) => { answered = true; say({ 'not-allowed': 'Your microphone is blocked. Allow it from the icon at the left end of the address bar.', 'audio-capture': 'No microphone found.', network: 'Voice control needs the internet.' }[e.error] || "Didn't catch that.", 7000); };
      ear.onend = () => { ear = null; audio.volume = volume; key.setAttribute('aria-pressed', 'false'); if (!answered) say("Didn't catch that."); };
      ear.start();
    };
  }
}

/* ---- mixing ---- */
let guest = null, over = null;
/** From <audio> to the desk, once the desk knows the song. */
function desk() { if (Mix.on && !Mix.live && playing) Mix.take(current, { playing: () => playing && !Mix.live, time: () => el.currentTime }, () => el.pause()); }
/** Another song: mixed in when Mix is on, a plain swap of tapes when it isn't. */
async function change(song, thenPlay, dir = 1) {
  if (!Mix.live || !playing || dir < 0) { insert(song, thenPlay, dir); return; }
  if (Mix.plan?.stage) { if (Mix.plan.to === song || dir === 1 && song === upNext()) Mix.skip(); else insert(song, true, dir); return; }
  say(`Getting ${song.title} ready.`, 0); const from = current;
  if (!await Mix.go(song) && current === from && playing) insert(song, true, dir);
}
function setMix(on) {
  const at = audio.currentTime, was = Mix.live; save({ mix: on }); $('mix').setAttribute('aria-pressed', String(on));
  if (!on) { over = null; if (was) { const song = Mix.plan?.stage ? Mix.plan.to : null; Mix.on = false; if (song && song !== current) { insert(song, playing); return drawList(); } dropGuest(); label(current); el.currentTime = at; if (playing) el.play().catch(() => {}); } else Mix.on = false; say(''); drawList(); return; }
  Mix.on = true; drawList(); if (playing) { say('Finding the beat.', 0); desk(); } else say('Mix is on. Press play.');
  Mix.measure(songs.slice(0, 20));
}
$('mix').onclick = () => setMix(!Mix.on);
function useBeat(song) { const same = over === song; over = same ? null : song; Mix.use(song); drawList(); if (!same) { say(`Getting the beat of ${song.title} ready.`, 0); if (!playing) play(); } }
function dropGuest() { bay.classList.remove('both'); guest?.node.remove(); guest = null; for (const v of ['--shell', '--on']) cassette.style.removeProperty(v); }
let nodded = -1;
function nod(m) { // the tapes move on the beat, one then the other
  const i = m.beats.findLastIndex((b) => b / 44100 <= Mix.at); if (i === nodded || i < 0) return; nodded = i; if (still || !guest) return;
  (i % 2 ? guest.node : cassette).querySelector('svg').animate([{ transform: 'none' }, { transform: 'translateY(-2.2%) rotate(-.8deg)' }, { transform: 'none' }], { duration: 260, easing: 'ease-out' });
}
Object.assign(Mix.ui, {
  next: () => { const n = upNext(); return n === current ? null : n; },
  lines: (song) => {
    if (saved.words && !song.looked && !Lyrics.of(song)) { song.looked = true; Lyrics.find(song).then((l) => l && gotWords(song, l)).catch(() => {}); }
    return Lyrics.timed(song);
  },
  tempo: () => { if (Mix.on) drawList(); },
  planned: (p) => { const at = p.a.at / 44100, soon = p.at - p.now < 8; $('seek').style.setProperty('--mark', `${at / length() * 100}%`); if (!over || soon) say(soon ? `${p.to.title} is coming in.` : `${p.to.title} comes in at ${clock(at)}.`, soon ? 0 : 6000); },
  unplanned: () => { $('seek').style.removeProperty('--mark'); if (guest) { dropGuest(); label(current); } },
  begin: (p) => {
    $('seek').style.removeProperty('--mark'); over = null; const s = getComputedStyle(document.documentElement);
    for (const v of ['--shell', '--on']) cassette.style.setProperty(v, s.getPropertyValue(v)); // this tape keeps its colour when the page changes
    const node = cassette.cloneNode(true); node.removeAttribute('id'); node.classList.add('guest'); node.setAttribute('aria-hidden', 'true'); node.inert = true;
    node.style.setProperty('--shell', p.to.shell); node.style.setProperty('--on', dark(p.to.shell) ? '#fff' : '#17151A');
    const img = node.querySelector('.cover'), t = node.querySelector('input'); img.src = p.to.cover || ''; img.hidden = !p.to.cover; node.classList.toggle('bare', !p.to.cover);
    t.value = p.to.title; node.querySelector('p').textContent = p.to.artist; node.querySelector('defs').remove(); node.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
    bay.append(node); t.style.removeProperty('--fit'); const k = t.clientWidth / t.scrollWidth; if (k < 1) t.style.setProperty('--fit', Math.max(.55, k * .97));
    guest = { node, reels: parts(node) }; nodded = -1; void node.offsetWidth; bay.classList.add('both'); say(`${p.says}.`, 0); drawList();
  },
  meet: (p) => { current = p.to; queue = queue.filter((s) => s !== current); last = 0; paint(current); announce(current); drawList(); drawWords(); },
  land: (p) => {
    el.pause(); el.src = p.to.src; label(p.to); const gone = guest;
    if (gone) { // the new tape is already on top: put the real one in its place, and let the old one leave
      const old = gone.node; Object.assign(reels, { L: gone.reels.L, R: gone.reels.R }); guest = null; old.remove(); bay.classList.remove('both');
      for (const v of ['--shell', '--on']) cassette.style.removeProperty(v);
      if (!still) cassette.animate([{ transform: 'translateX(23%) scale(.6) rotate(3deg)' }, { transform: 'none' }], { duration: 620, easing: 'cubic-bezier(.3, 1.2, .4, 1)' });
    }
    say('');
  },
  beat: (b) => { over = b ? b.song : null; say(b ? `${current.title}, sung over the beat of ${b.song.title}.` : '', 0); drawList(); },
  ended: () => { playing = true; insert(upNext(), true); },
  cannot: (song, why) => { if (over === song) over = null; drawList(); say(why === 'long' ? `${song.title} is too long to mix.` : location.protocol === 'file:' ? 'Mix needs the page to run from a web address, not a file.' : `Couldn’t find a steady beat in ${song.title}, so it plays as it is.`, 7000); },
});
setInterval(() => Mix.tick(), 250); // frames stop when the tab is hidden, the music doesn't

/* ---- lyrics ---- */
let tab = 'list', line = -1, touched = 0;
function showTab(name) {
  tab = name; for (const n of ['list', 'words']) { $(n).hidden = n !== name; $(`tab-${n}`).setAttribute('aria-selected', String(n === name)); $(`tab-${n}`).tabIndex = n === name ? 0 : -1; }
  document.querySelector('.add').hidden = name !== 'list'; if (name === 'words') drawWords();
}
for (const n of ['list', 'words']) { $(`tab-${n}`).onclick = () => showTab(n); $(`tab-${n}`).onkeydown = (e) => { if (/Arrow(Left|Right)/.test(e.key)) { e.stopPropagation(); showTab(tab === 'list' ? 'words' : 'list'); $(`tab-${tab}`).focus(); } }; }
function button(text, act, cls = 'solid') { return Object.assign(document.createElement('button'), { textContent: text, onclick: act, className: cls }); }
function drawWords(note = '') {
  line = -1; const song = current, lines = Lyrics.of(song), box = $('words'); if (tab !== 'words') return;
  if (!lines?.length) {
    const p = document.createElement('p'); p.textContent = note || `No lyrics for ${song.title} yet.`;
    const small = document.createElement('p'); small.className = 'how'; small.textContent = 'Find lyrics sends the title and artist to lrclib.net, a free lyrics library. After the first time, Mix looks up each song it plays, so it can match a word in one to a word in the next.';
    box.className = 'words empty'; box.replaceChildren(p, button('Find lyrics', findWords), button('Add a lyrics file', () => $('lrc').click(), 'line'), small); return;
  }
  const timed = lines[0].at !== undefined, card = document.createElement('div'); card.className = 'card';
  card.append(...lines.map((l, i) => { const b = document.createElement(timed ? 'button' : 'p'); b.textContent = l.text || '\u00a0'; if (timed) b.onclick = () => { touched = 0; audio.currentTime = l.at + .01; if (!playing) play(); }; if (timed && !l.text) { b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); } return b; }));
  box.className = `words${timed ? '' : ' untimed'}`; box.replaceChildren(card, button('Remove these lyrics', () => { Lyrics.set(song, null); Mix.lines(song, null); drawWords(); }, 'plain'));
  card.addEventListener('wheel', () => { touched = Date.now(); }, { passive: true }); card.addEventListener('touchmove', () => { touched = Date.now(); }, { passive: true });
}
function gotWords(song, lines) { Lyrics.set(song, lines); Mix.lines(song, Lyrics.timed(song)); if (song === current) drawWords(); if (Mix.live && (song === current || song === upNext())) Mix.replan(); }
async function findWords(e) {
  const song = current, b = e.target; b.disabled = true; b.textContent = 'Looking';
  try { const lines = await Lyrics.find(song); save({ words: true }); if (lines) gotWords(song, lines); else if (song === current) drawWords(`Couldn’t find ${song.title}. Check the title and artist, or add a lyrics file.`); }
  catch { if (song === current) drawWords('Couldn’t reach the lyrics library. Check your internet and try again.'); }
}
$('lrc').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) gotWords(current, Lyrics.parse(await f.text())); });
function follow(at) {
  if (tab !== 'words') return; const lines = Lyrics.timed(current), card = $('words').firstChild; if (!lines || !card?.children.length || card.className !== 'card') return;
  let i = -1; while (i + 1 < lines.length && lines[i + 1].at <= at + .1) i++;
  if (i === line) return; card.children[line]?.removeAttribute('aria-current'); line = i; const now = card.children[i]; now?.setAttribute('aria-current', 'true');
  if (Date.now() - touched > 4000) card.scrollTo({ top: now ? now.offsetTop - card.clientHeight * .38 : 0, behavior: still ? 'auto' : 'smooth' });
}

/* ---- adding your own ---- */
async function add(files) {
  const words = [...files].find((f) => /\.lrc$/i.test(f.name)); if (words) { gotWords(current, Lyrics.parse(await words.text())); showTab('words'); if (files.length === 1) return; }
  const list = [...files].filter((f) => f.type.startsWith('audio/') || /\.(mp3|m4a|flac|ogg|wav|aac|opus)$/i.test(f.name));
  if (!list.length) { say('Those aren’t audio files.'); return; }
  say(list.length === 1 ? 'Adding your song.' : `Adding ${list.length} songs.`, 0);
  const bad = []; let first = null, full = false;
  for (const f of list) {
    const s = await makeSong(f).catch(() => null);
    if (!s) { bad.push(f.name); continue; }
    try { await Store.put(s); } catch { full = true; }
    const r = ready(s); songs.push(r); if (s.words) Lyrics.set(r, Lyrics.parse(s.words)); first ??= r; queue = []; drawList();
  }
  if (first && !playing) insert(first); if (Mix.on) { Mix.measure(songs.slice(0, 20)); Mix.replan(); }
  say(bad.length ? `This browser can’t play ${bad.join(', ')}.` : full ? 'Added, but this browser has no room to keep it. It will be gone when you close the page.' : list.length === 1 ? `Added ${first.title}.` : `Added ${list.length} songs.`, 7000);
}
$('files').addEventListener('change', (e) => { add(e.target.files); e.target.value = ''; });
{
  let depth = 0;
  const over = (on) => { $('drop').hidden = !on; };
  addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { depth++; over(true); } });
  addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) over(false); });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => { e.preventDefault(); depth = 0; over(false); if (e.dataTransfer.files.length) add(e.dataTransfer.files); });
}

/* ---- keyboard, lock screen, start ---- */
addEventListener('keydown', (e) => {
  if (e.target.matches('input:not([type=range]):not([readonly])') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Space' && !e.target.matches('button, label')) { e.preventDefault(); toggle(); }
  if (e.target.matches('[type=range]')) return;
  if (e.key === 'ArrowRight') audio.currentTime = Math.min(length() - .2, audio.currentTime + 5);
  if (e.key === 'ArrowLeft') audio.currentTime = Math.max(0, audio.currentTime - 5);
});
if ('mediaSession' in navigator) for (const [k, f] of [['play', play], ['pause', pause], ['previoustrack', () => step(-1)], ['nexttrack', () => step(1)], ['seekto', (d) => { audio.currentTime = d.seekTime; }]]) try { navigator.mediaSession.setActionHandler(k, f); } catch { /* not supported here */ }

(async () => {
  const lastId = saved.id;
  audio.volume = volume; setShuffle(shuffled); showTab('list'); if (saved.mix) { $('mix').setAttribute('aria-pressed', 'true'); Mix.on = true; }
  insert(songs.find((s) => s.id === lastId) || songs[0]);
  requestAnimationFrame(frame);
  document.fonts?.ready.then(fitTitle);
  const own = await Store.all().catch(() => []);
  songs.push(...own.map(ready)); drawList(); if (Mix.on) Mix.measure(songs.slice(0, 20));
  const was = songs.find((s) => s.id === lastId && s.own); if (was && !playing) insert(was);
})();
