const $ = (id) => document.getElementById(id);
const audio = $('audio'), cassette = $('cassette');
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
    const words = document.createElement('span'), t = document.createElement('b'), a = document.createElement('small'), n = document.createElement('time');
    t.textContent = s.title; a.textContent = s.artist; n.textContent = clock(s.length); words.append(t, a); b.append(words, n); li.append(b);
    if (s.own) {
      const x = Object.assign(document.createElement('button'), { className: 'remove', textContent: 'Remove' });
      x.dataset.remove = s.id; x.setAttribute('aria-label', `Remove ${s.title}`); li.append(x);
    }
    return li;
  }));
}
$('list').addEventListener('click', async (e) => {
  const tape = e.target.closest('.tape'), x = e.target.closest('.remove');
  if (tape) { const s = songs.find((v) => v.id === tape.dataset.id); s === current ? toggle() : insert(s, true); }
  if (x) {
    const s = songs.find((v) => v.id === x.dataset.remove), i = songs.indexOf(s);
    await Store.remove(s.id); songs.splice(i, 1); queue = [];
    if (s === current) insert(songs[Math.min(i, songs.length - 1)], playing); else drawList();
    URL.revokeObjectURL(s.src);
  }
});

/* ---- putting a tape in ---- */
function insert(song, thenPlay = false, dir = 1) {
  const swap = current && current !== song && !still;
  clearTimeout(slowing); audio.pause(); current = song;
  const put = () => {
    paint(song);
    $('cover').src = song.cover || ''; $('cover').hidden = !song.cover;
    cassette.classList.toggle('bare', !song.cover);
    $('title').value = song.title; $('title').readOnly = !song.own; $('artist').textContent = song.artist;
    fitTitle(); drawList();
  };
  if (swap) {
    cassette.animate([{ transform: 'none' }, { transform: `translateX(${-dir * 70}vw) rotate(${-dir * 7}deg)` }], { duration: 210, easing: 'ease-in' }).onfinish = () => {
      put();
      cassette.animate([{ transform: `translateX(${dir * 70}vw) rotate(${dir * 7}deg)` }, { transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.2, 1.15, .4, 1)' });
    };
    setTimeout(() => current === song && $('title').value !== song.title && put(), 400); // in case the tab was hidden mid-swap
  } else put();
  audio.src = song.src; last = 0; seekTo = null;
  $('total').textContent = clock(song.length);
  document.title = `${song.title} by ${song.artist || 'unknown'}`;
  save({ id: song.id });
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: song.artist, artwork: song.cover ? [{ src: new URL(song.cover, location.href).href }] : [] });
  if (thenPlay) play(); else setPlaying(false);
}
const fitTitle = () => { const t = $('title'); t.style.fontSize = ''; const k = t.clientWidth / t.scrollWidth; if (k < 1) t.style.fontSize = `calc(var(--title) * ${Math.max(.55, k * .97)})`; };
$('title').addEventListener('change', () => {
  if (!current.own) return;
  current.title = $('title').value.trim() || 'Untitled';
  const { src, cover, own, ...plain } = current; Store.put(plain); drawList(); fitTitle();
});
$('title').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

/* ---- playing. A tape needs a moment to get up to speed, and to stop. ---- */
let slowing = 0;
function ramp(from, to, ms, then) {
  clearTimeout(slowing);
  if (still) { audio.playbackRate = 1; then?.(); return; }
  audio.preservesPitch = false;
  const t0 = performance.now();
  (function tick() {
    const p = Math.min(1, (performance.now() - t0) / ms);
    audio.playbackRate = Math.max(.1, from + (to - from) * p);
    if (p < 1) slowing = setTimeout(tick, 16); else { audio.playbackRate = 1; then?.(); }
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
  let to = songs[(i + dir + songs.length) % songs.length];
  if (shuffled && dir > 0 && songs.length > 1) {
    if (!queue.length) queue = songs.filter((s) => s !== current).sort(() => Math.random() - .5);
    to = queue.shift();
  }
  if (to === current) { audio.currentTime = 0; if (playing) play(); return; }
  insert(to, playing, dir);
}
audio.addEventListener('ended', () => { playing = true; step(1); });
audio.addEventListener('error', () => { if (playing && audio.src) { setPlaying(false); say("That song won't play. The file may be missing or damaged."); } });
$('play').onclick = toggle; $('prev').onclick = () => step(-1); $('next').onclick = () => step(1);
function setShuffle(on) { shuffled = on; queue = []; $('shuffle').setAttribute('aria-pressed', String(on)); save({ shuffled }); }
$('shuffle').onclick = () => setShuffle(!shuffled);

/* ---- the reels ---- */
const HUB = 66, FULL = 190, SPEED = 250, WIND = 9; // sizes in the drawing's units, tape speed in units a second
let last = 0, seekTo = null, turn = { L: 0, R: 0 }, held = null;
const length = () => (isFinite(audio.duration) && audio.duration) || current.length || 1;
const radius = (share) => Math.sqrt(HUB ** 2 + (FULL ** 2 - HUB ** 2) * share);
function frame() {
  const at = seekTo ?? audio.currentTime, p = Math.min(1, at / length()), L = radius(1 - p), R = radius(p);
  const moved = (at - last) / (held ? WIND : 1); last = at;
  const go = Math.max(-1.2, Math.min(1.2, moved * SPEED / 110)); // a long jump shouldn't blur
  turn.L -= go * 110 / L; turn.R -= go * 110 / R;
  $('packL').setAttribute('r', L); $('packR').setAttribute('r', R);
  $('hubL').setAttribute('transform', `translate(290 330) rotate(${turn.L * 57.3})`);
  $('hubR').setAttribute('transform', `translate(710 330) rotate(${turn.R * 57.3})`);
  $('now').textContent = clock(at);
  if (document.activeElement !== $('seek') || !$('seek').matches(':active')) $('seek').value = p * 1000;
  $('seek').style.setProperty('--p', `${p * 100}%`); $('seek').setAttribute('aria-valuetext', `${clock(at)} of ${clock(length())}`);
  requestAnimationFrame(frame);
}
$('seek').addEventListener('input', (e) => { audio.currentTime = e.target.value / 1000 * length(); });

// Take hold of a reel and turn it. It winds the way it plays: anticlockwise is forward.
{
  const box = $('reels');
  const angle = (e) => { const r = cassette.getBoundingClientRect(), k = r.width / 1000; return Math.atan2(e.clientY - r.top - 330 * k, e.clientX - r.left - held.x * k); };
  box.addEventListener('pointerdown', (e) => {
    const r = cassette.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 1000;
    held = { x: x < 500 ? 290 : 710, was: playing }; held.a = angle(e); seekTo = audio.currentTime;
    clearTimeout(slowing); audio.pause(); box.setPointerCapture(e.pointerId); box.classList.add('held');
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
  if (named) { named[0] === current ? play() : insert(named[0], true); return `Playing ${named[0].title}.`; }
  if (/\bunmute\b/.test(t)) { if (!volume) volumeKnob.to(80); return 'Sound on.'; }
  if (/\bmute\b/.test(t)) { volumeKnob.to(0); return 'Sound off.'; }
  if (/\b(louder|volume up|turn it up)\b/.test(t)) { volumeKnob.to(volume * 100 + 20); return 'Louder.'; }
  if (/\b(quieter|softer|volume down|turn it down)\b/.test(t)) { volumeKnob.to(volume * 100 - 20); return 'Quieter.'; }
  if (/\b(next|skip)\b/.test(t)) { step(1); return `Next: ${current.title}.`; }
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

/* ---- adding your own ---- */
async function add(files) {
  const list = [...files].filter((f) => f.type.startsWith('audio/') || /\.(mp3|m4a|flac|ogg|wav|aac|opus)$/i.test(f.name));
  if (!list.length) { say('Those aren’t audio files.'); return; }
  say(list.length === 1 ? 'Adding your song.' : `Adding ${list.length} songs.`, 0);
  const bad = []; let first = null, full = false;
  for (const f of list) {
    const s = await makeSong(f).catch(() => null);
    if (!s) { bad.push(f.name); continue; }
    try { await Store.put(s); } catch { full = true; }
    const r = ready(s); songs.push(r); first ??= r; queue = []; drawList();
  }
  if (first && !playing) insert(first);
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
  audio.volume = volume; setShuffle(shuffled);
  insert(songs.find((s) => s.id === lastId) || songs[0]);
  requestAnimationFrame(frame);
  document.fonts?.ready.then(fitTitle);
  const own = await Store.all().catch(() => []);
  songs.push(...own.map(ready)); drawList();
  const was = songs.find((s) => s.id === lastId && s.own); if (was && !playing) insert(was);
})();
