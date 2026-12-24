// Lyrics come from the song file, from a lyrics file you add, or from lrclib.net when you press "Find lyrics".
const Lyrics = {
  parse(text) { // [01:23.45] a line
    const shift = Number(text.match(/\[offset:\s*([+-]?\d+)/i)?.[1] || 0) / 1000, lines = [];
    for (const row of text.split(/\r?\n/)) {
      const marks = [...row.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)], words = row.replace(/\[[^\]]*\]|<\d+:[\d.]+>/g, '').trim();
      for (const m of marks) lines.push({ at: Math.max(0, +m[1] * 60 + +m[2].replace(':', '.') - shift), text: words });
    }
    if (lines.length) return lines.sort((a, b) => a.at - b.at);
    return text.split(/\r?\n/).map((t) => ({ text: t.trim() })).filter((l, i, a) => l.text || a[i - 1]?.text);
  },
  get(song) { try { return JSON.parse(localStorage.getItem(`lyrics:${song.id}`)); } catch { return null; } },
  set(song, lines) { try { lines ? localStorage.setItem(`lyrics:${song.id}`, JSON.stringify(lines)) : localStorage.removeItem(`lyrics:${song.id}`); } catch { /* full: they last until the page closes */ } song.lyrics = lines; },
  of(song) { return song.lyrics ??= this.get(song); },
  timed(song) { const l = this.of(song); return l?.length && l[0].at !== undefined ? l : null; },
  async find(song) {
    const ask = async (q) => { const r = await fetch(`https://lrclib.net/api/search?${new URLSearchParams(q)}`); if (!r.ok) throw new Error('lrclib'); return r.json(); };
    const near = (list, max) => list.filter((x) => Math.abs(x.duration - song.length) <= max).sort((a, b) => Math.abs(a.duration - song.length) - Math.abs(b.duration - song.length));
    let list = await ask(song.artist ? { track_name: song.title, artist_name: song.artist } : { q: song.title });
    if (!list.length && song.artist) list = await ask({ q: `${song.title} ${song.artist}` });
    const hit = near(list.filter((x) => x.syncedLyrics), 3)[0]?.syncedLyrics || near(list.filter((x) => x.plainLyrics), 12)[0]?.plainLyrics;
    return hit ? this.parse(hit) : null;
  },
};
