// Runs the player on this computer: node dev.mjs, then open http://localhost:3490
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
const root = import.meta.dirname, port = process.env.PORT || 3490;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg', '.ttf': 'font/ttf' };
createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname), file = normalize(join(root, path === '/' ? 'Index.html' : path));
  let size;
  try { if (!file.startsWith(root) || /[\\/]\./.test(file.slice(root.length))) throw 0; const s = statSync(file); if (!s.isFile()) throw 0; size = s.size; } catch { res.writeHead(404).end('Not found'); return; }
  const head = { 'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-cache' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); // browsers ask for part of a song when you skip around in it
  if (!m || (!m[1] && !m[2])) { res.writeHead(200, { ...head, 'content-length': size }); createReadStream(file).pipe(res); return; }
  const from = m[1] ? +m[1] : Math.max(0, size - m[2]), to = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  if (from > to) { res.writeHead(416, { 'content-range': `bytes */${size}` }).end(); return; }
  res.writeHead(206, { ...head, 'content-length': to - from + 1, 'content-range': `bytes ${from}-${to}/${size}` }); createReadStream(file, { start: from, end: to }).pipe(res);
}).listen(port, () => console.log(`Phantom is on http://localhost:${port}`));
