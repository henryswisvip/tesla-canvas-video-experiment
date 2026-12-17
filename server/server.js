'use strict';
/*
 * YouTube -> canvas backend.
 *
 *   GET  /api/search?q=...     yt-dlp ytsearch, JSON results
 *   WS   /stream?url=<youtube> yt-dlp resolves a <=480p combined stream,
 *                              ffmpeg transcodes to MPEG1-TS (mpeg1video+mp2)
 *                              and pipes it to the JSMpeg canvas player.
 *
 * No <video> element is involved on the client: JSMpeg decodes in JS and
 * paints canvas, which is the whole point of the experiment.
 *
 * Run:  npm install && node server.js   (PORT env, default 8080)
 * Needs: ffmpeg and yt-dlp on PATH (YT_DLP env to override yt-dlp path).
 */
const http = require('http');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const YT_DLP = process.env.YT_DLP || 'yt-dlp';

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
}

function search(q, cb) {
  const args = [`ytsearch10:${q}`, '--dump-json', '--flat-playlist', '--no-warnings'];
  const p = spawn(YT_DLP, args);
  let out = '', err = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  p.on('close', () => {
    try {
      const results = out.trim().split('\n').filter(Boolean).map((line) => {
        const v = JSON.parse(line);
        return {
          id: v.id,
          title: v.title,
          channel: v.channel || v.uploader || '',
          duration: v.duration || null,
          thumbnail: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
          url: `https://www.youtube.com/watch?v=${v.id}`,
        };
      });
      cb(null, results);
    } catch (e) { cb(new Error(err || e.message)); }
  });
}

function resolveStream(url, cb) {
  // yt-dlp resolves YouTube and generic direct/HLS URLs alike.
  // Prefer a combined audio+video format <=480p so one ffmpeg input suffices.
  const args = ['-g', '-f', 'bv*[height<=480][vcodec^=avc1]+ba/bv*[height<=480]+ba/b[height<=480]/b',
    '--no-warnings', url];
  const p = spawn(YT_DLP, args);
  let out = '', err = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  p.on('close', (code) => {
    const urls = out.trim().split('\n').filter(Boolean);
    if (code !== 0 || !urls.length) return cb(new Error(err || 'yt-dlp failed'));
    cb(null, urls); // [video] or [video, audio]
  });
}

const server = http.createServer((req, res) => {
  cors(res);
  const u = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (u.pathname === '/api/search') {
    const q = u.searchParams.get('q') || '';
    if (!q) { res.writeHead(400); return res.end('missing q'); }
    return search(q, (err, results) => {
      if (err) { res.writeHead(500); return res.end(String(err.message)); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results }));
    });
  }
  if (u.pathname === '/health') { res.writeHead(200); return res.end('ok'); }
  // Serve the static frontend too, so the whole thing can run same-origin
  // over plain HTTP from a public IP (no mixed-content, no tunnel needed).
  const fs = require('fs');
  const path = require('path');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.mp4': 'video/mp4', '.ts': 'video/mp2t', '.mp3': 'audio/mpeg', '.md': 'text/markdown' };
  let name = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  let base = path.join(__dirname, '..');
  if (name.startsWith('cabin/')) { base = path.join(__dirname, '..', '..', 'cabin-screen', 'public'); name = name.slice(6) || 'index.html'; }
  if (/^[a-zA-Z0-9._/-]+$/.test(name) && !name.includes('..') && types[path.extname(name)]) {
    const file = path.join(base, name);
    if (fs.existsSync(file)) {
      res.writeHead(200, { 'Content-Type': types[path.extname(name)] });
      return fs.createReadStream(file).pipe(res);
    }
  }
  res.writeHead(404); res.end('not found');
});

const wss = new WebSocketServer({ server, path: '/stream' });
wss.on('connection', (ws, req) => {
  const u = new URL(req.url, 'http://localhost');
  const url = u.searchParams.get('url');
  if (!url) return ws.close(1008, 'missing url');
  console.log('stream request:', url);
  resolveStream(url, (err, urls) => {
    if (err) { console.error(err.message); return ws.close(1011, 'resolve failed'); }
    const inputs = [];
    for (const s of urls.slice(0, 2)) inputs.push('-i', s);
    const ff = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', ...inputs,
      '-map', '0:v:0', '-map', urls.length > 1 ? '1:a:0' : '0:a:0?',
      '-vf', 'scale=854:480:force_original_aspect_ratio=decrease,pad=854:480:(ow-iw)/2:(oh-ih)/2,fps=30',
      '-c:v', 'mpeg1video', '-b:v', '1500k', '-bf', '0',
      '-c:a', 'mp2', '-b:a', '128k', '-ar', '44100', '-ac', '2',
      '-flush_packets', '1', '-f', 'mpegts', 'pipe:1',
    ]);
    console.log('resolved, ffmpeg starting, inputs:', urls.length);
    let sent = 0;
    ff.stdout.on('data', (chunk) => {
      if (!sent) console.log('first chunk', chunk.length, 'bytes');
      sent += chunk.length;
      if (ws.readyState === ws.OPEN) ws.send(chunk);
    });
    ff.stderr.on('data', (d) => console.error('ffmpeg:', String(d).trim()));
    const kill = () => { try { ff.kill('SIGKILL'); } catch {} };
    ws.on('close', kill);
    ws.on('error', kill);
    ff.on('close', () => { try { ws.close(); } catch {} });
  });
});

server.listen(PORT, () => console.log(`listening on :${PORT}`));
