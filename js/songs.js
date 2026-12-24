// Where songs come from: the four that ship with the page, and the ones you add.
// Added songs stay in this browser (IndexedDB). They are never uploaded.
const SHIPPED = [
  { id: 'lie', title: 'Lie', artist: 'Kizz Daniel', src: 'music/Lie - kizz daniel.mp3', length: 157, bg: '#EDE6DA', shell: '#17616B' },
  { id: 'bloody-samaritan', title: 'Bloody Samaritan', artist: 'Ayra Starr', src: 'music/Ayra star - bloody Samaritan.mp3', length: 187, bg: '#0F5A4C', shell: '#F4B52E' },
  { id: 'love-nwantiti', title: 'Love Nwantiti', artist: 'CKay', src: 'music/CKay - love nwantiti.mp3', length: 145, bg: '#6A3BF0', shell: '#B6F36B' },
  { id: 'away', title: 'Away', artist: 'Ayra Starr', src: 'music/Ayra starr - away.mp3', length: 169, bg: '#8DBBEA', shell: '#FFD02F' },
].map((s) => ({ ...s, cover: `covers/${s.id}.jpg` }));

// Colours for songs that come without a cover: page, then cassette.
const PAIRS = [['#F2C6C0', '#C8372D'], ['#CFE3C4', '#2F6B3F'], ['#F6D77A', '#2C3E94'], ['#D9D3EE', '#5B3FA8'], ['#F3B78F', '#1F4E5F']];

const Store = {
  db: null,
  open() {
    return this.db ??= new Promise((ok, no) => {
      const r = indexedDB.open('phantom-music', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' });
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
    });
  },
  async run(mode, fn) {
    const tx = (await this.open()).transaction('songs', mode), req = fn(tx.objectStore('songs'));
    return new Promise((ok, no) => { tx.oncomplete = () => ok(req.result); tx.onerror = tx.onabort = () => no(tx.error); });
  },
  all() { return this.run('readonly', (s) => s.getAll()); },
  put(song) { return this.run('readwrite', (s) => s.put(song)); },
  remove(id) { return this.run('readwrite', (s) => s.delete(id)); },
};

// A stored song has blobs. The player wants addresses.
const ready = (s) => ({ ...s, own: true, src: URL.createObjectURL(s.file), cover: s.art ? URL.createObjectURL(s.art) : '' });

/* Title, artist and cover from an MP3's ID3 tag */
async function readTag(file) {
  const out = {}, head = new DataView(await file.slice(0, 10).arrayBuffer());
  if (head.byteLength < 10 || head.getUint32(0) >>> 8 !== 0x494433) return out;
  const v = head.getUint8(3), safe = (d, o) => (d.getUint8(o) << 21) | (d.getUint8(o + 1) << 14) | (d.getUint8(o + 2) << 7) | d.getUint8(o + 3);
  const buf = await file.slice(10, 10 + safe(head, 6)).arrayBuffer(), d = new DataView(buf), bytes = new Uint8Array(buf);
  const idLen = v === 2 ? 3 : 4, headLen = v === 2 ? 6 : 10;
  const text = (from, to) => {
    const enc = bytes[from], raw = bytes.subarray(from + 1, to);
    return new TextDecoder(['windows-1252', 'utf-16', 'utf-16be', 'utf-8'][enc] || 'utf-8').decode(raw).replace(/\0+$/, '').split('\0')[0].trim();
  };
  for (let p = 0; p + headLen < bytes.length;) {
    const id = String.fromCharCode(...bytes.subarray(p, p + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    const size = v === 2 ? (bytes[p + 3] << 16) | (bytes[p + 4] << 8) | bytes[p + 5] : v === 4 ? safe(d, p + 4) : d.getUint32(p + 4);
    const from = p + headLen, to = from + size;
    if (size <= 0 || to > bytes.length) break;
    if (id === 'TIT2' || id === 'TT2') out.title = text(from, to);
    if (id === 'TPE1' || id === 'TP1') out.artist = text(from, to);
    if ((id === 'USLT' || id === 'ULT') && !out.lyrics) { // skip the language and the description
      const wide = bytes[from] === 1 || bytes[from] === 2; let q = from + 4;
      if (wide) { while (q < to && (bytes[q] || bytes[q + 1])) q += 2; q += 2; } else { while (q < to && bytes[q]) q++; q++; }
      out.lyrics = new TextDecoder(['windows-1252', 'utf-16', 'utf-16be', 'utf-8'][bytes[from]] || 'utf-8').decode(bytes.subarray(q, to)).replace(/\0+$/, '').trim();
    }
    if ((id === 'APIC' || id === 'PIC') && !out.art) {
      const wide = bytes[from] === 1 || bytes[from] === 2;
      let q = from + 1, type = '';
      if (v === 2) q += 3; else { while (bytes[q]) type += String.fromCharCode(bytes[q++]); q++; }
      q++; // the kind of picture
      if (wide) { while (q < to && (bytes[q] || bytes[q + 1])) q += 2; q += 2; } else { while (q < to && bytes[q]) q++; q++; }
      out.art = new Blob([bytes.slice(q, to)], { type: type.includes('/') ? type : 'image/jpeg' });
    }
    p = to;
  }
  return out;
}

/* Two colours from a cover: the biggest area for the page, the strongest colour for the cassette */
async function coloursOf(art) {
  const pic = await createImageBitmap(art, { resizeWidth: 48, resizeHeight: 48 });
  const c = Object.assign(document.createElement('canvas'), { width: 48, height: 48 }).getContext('2d', { willReadFrequently: true });
  c.drawImage(pic, 0, 0, 48, 48);
  const { data } = c.getImageData(0, 0, 48, 48), bins = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const [h, s, l] = hsl(data[i], data[i + 1], data[i + 2]);
    const key = s < .14 || l < .1 || l > .93 ? `grey${Math.round(l * 3)}` : `${Math.round(h / 30) % 12}`;
    const b = bins.get(key) || { n: 0, h: 0, s: 0, l: 0, x: 0, y: 0 };
    b.n++; b.x += Math.cos(h * Math.PI / 180); b.y += Math.sin(h * Math.PI / 180); b.s += s; b.l += l; bins.set(key, b);
  }
  const all = [...bins.values()].map((b) => ({ n: b.n, h: (Math.atan2(b.y, b.x) * 180 / Math.PI + 360) % 360, s: b.s / b.n, l: b.l / b.n })).sort((a, b) => b.n - a.n);
  const page = all[0], apart = (b) => Math.min(Math.abs(b.h - page.h), 360 - Math.abs(b.h - page.h));
  const pop = all.filter((b) => b.n > 30 && b.s > .25 && (page.s < .14 || apart(b) > 35)).sort((a, b) => b.n * b.s ** 2 - a.n * a.s ** 2)[0];
  const light = page.l > .45, hsla = (h, s, l) => `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;
  return {
    bg: hsla(page.h, page.s < .14 ? .12 : Math.min(page.s, .75), light ? Math.max(page.l, .72) : Math.min(page.l, .28)),
    shell: pop ? hsla(pop.h, Math.max(pop.s, .6), light ? Math.min(pop.l, .4) : Math.max(pop.l, .6)) : hsla(page.h, .5, light ? .28 : .74),
  };
}
function hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo, l = (hi + lo) / 2;
  if (!d) return [0, 0, l];
  const h = hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

const lengthOf = (file) => new Promise((ok) => {
  const a = new Audio(), url = URL.createObjectURL(file), done = (n) => { URL.revokeObjectURL(url); ok(n); };
  a.preload = 'metadata'; a.onloadedmetadata = () => done(isFinite(a.duration) ? a.duration : 0); a.onerror = () => done(-1); a.src = url;
});

// Download sites like to sign the title. Take their name off again.
const tidy = (t) => t.replace(/\s*[|([-]*\s*(www\.)?[\w-]+\.(com|net|org|ng|com\.ng)\b.*$/i, '').replace(/_/g, ' ').trim();

/** Turns a file into a stored song. Returns null when the browser can't play it. */
async function makeSong(file) {
  const length = await lengthOf(file);
  if (length < 0) return null;
  const tag = await readTag(file).catch(() => ({}));
  const [left, ...right] = file.name.replace(/\.[^.]+$/, '').split(' - ');
  const id = `own-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const [bg, shell] = PAIRS[[...file.name].reduce((n, c) => n + c.charCodeAt(0), 0) % PAIRS.length];
  const look = tag.art ? await coloursOf(tag.art).catch(() => (delete tag.art, null)) : null;
  const artist = tidy(tag.artist || (right.length ? left : '')); let title = tidy(tag.title || right.join(' - ') || left);
  if (artist && title.toLowerCase().startsWith(`${artist.toLowerCase()} - `)) title = title.slice(artist.length + 3); // the artist has a line of their own
  title = title.replace(/\s*[([]?prod\.? by .*$/i, '').trim();
  return { id, title: title || 'Untitled', artist, length, file, art: tag.art, bg, shell, ...look, words: tag.lyrics || '' };
}
