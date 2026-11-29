#!/usr/bin/env node
// A small static server for the built page and its data, with the HTTP range support the
// reference sequence needs. No dependencies.
//
//   npm run build && npm start
//
// PORT (default 8080) and HOST (default 127.0.0.1; set 0.0.0.0 to serve your network).
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dist = join(root, 'dist');
const dataLink = join(root, 'public', 'data');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/ is missing: run "npm run build" first.');
  process.exit(1);
}
if (!existsSync(dataLink)) {
  console.error('public/data is missing: run "npm run setup" first.');
  process.exit(1);
}
const data = realpathSync(dataLink);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.bin': 'application/octet-stream', '.2bit': 'application/octet-stream',
};

function locate(urlPath) {
  let path;
  try {
    path = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const inData = path === '/data' || path.startsWith('/data/');
  const base = inData ? data : dist;
  const file = resolve(base, '.' + (inData ? path.slice(5) || '/' : path));
  // Stay inside the directory being served.
  if (file !== base && !file.startsWith(base + sep)) return null;
  return file;
}

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  let file = locate(new URL(req.url, 'http://x').pathname);
  let stat;
  try {
    stat = file && statSync(file);
    if (stat?.isDirectory()) {
      file = join(file, 'index.html');
      stat = statSync(file);
    }
  } catch {
    stat = null;
  }
  if (!file || !stat?.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  // Everything is revalidated, so a rebuilt page or refreshed data shows at the next load
  // instead of an hour later; an unchanged file costs one small 304.
  const modified = new Date(Math.floor(stat.mtimeMs / 1000) * 1000);
  const headers = {
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'Last-Modified': modified.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
  };
  const since = Date.parse(req.headers['if-modified-since'] ?? '');
  if (!req.headers.range && since >= modified.getTime()) {
    res.writeHead(304, headers).end();
    return;
  }
  let start = 0;
  let end = stat.size - 1;
  let status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else {
      start = Math.max(0, stat.size - Number(range[2]));
    }
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || stat.size === 0) {
    res.end();
    return;
  }
  createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
});

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '127.0.0.1';
server.listen(port, host, () => console.log(`Helix on http://${host}:${port}`));
