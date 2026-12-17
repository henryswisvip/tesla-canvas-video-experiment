'use strict';
/*
 * Two canvas pipelines vs one native <video> control.
 *
 * A) JSMpeg: MPEG1-TS file -> pure-JS decoder -> WebGL/canvas renderer.
 *    No <video>, no WebCodecs. Works in old Chromium (Tesla browser).
 *    This is the classic pipeline category players use, with a server
 *    transcoding to MPEG1-TS in production; here the .ts is pre-made.
 * B) WebCodecs: MP4 -> MP4Box demux -> VideoDecoder -> canvas.
 *    Cleaner, but requires a recent Chromium.
 * Audio for both: separate <audio> element (not blocked in Drive),
 * which also serves as the sync clock for B.
 */
const $ = (id) => document.getElementById(id);
function log(msg) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
  $('log').textContent += line + '\n';
  $('log').scrollTop = $('log').scrollHeight;
}
$('wc').textContent = ('VideoDecoder' in window) ? 'available' : 'NOT available in this browser';

let jsmpegPlayer = null, decoder = null, frameQueue = [], rafId = null, running = false, painted = 0;

function stopAll() {
  running = false;
  if (jsmpegPlayer) { jsmpegPlayer.destroy(); jsmpegPlayer = null; }
  if (rafId) cancelAnimationFrame(rafId);
  for (const f of frameQueue) f.close();
  frameQueue = [];
  if (decoder && decoder.state !== 'closed') decoder.close();
  decoder = null;
  $('control').pause();
  $('audio').pause();
  $('mode').textContent = 'idle';
}

function playJsmpeg() {
  stopAll();
  $('mode').textContent = 'A: JSMpeg';
  log('Starting JSMpeg (sample.ts -> JS decode -> canvas) + separate audio');
  jsmpegPlayer = new JSMpeg.Player('sample.ts', {
    canvas: $('screen'),
    autoplay: true,
    audio: false,          // audio comes from the separate <audio> element
    loop: true,
    onPlay: () => log('JSMpeg playing'),
  });
  $('audio').currentTime = 0;
  $('audio').play().catch((e) => log('audio rejected: ' + e.message));
}

function avcDescription(mp4, trackId) {
  const trak = mp4.getTrackById(trackId);
  for (const entry of trak.mdia.minf.stbl.stsd.entries) {
    if (entry.avcC) {
      const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
      entry.avcC.write(stream);
      return new Uint8Array(stream.buffer, 8);
    }
  }
}

async function playWebCodecs() {
  stopAll();
  if (!('VideoDecoder' in window)) { log('WebCodecs unavailable here — use Experiment A.'); return; }
  $('mode').textContent = 'B: WebCodecs';
  running = true;
  const buf = await (await fetch('sample.mp4')).arrayBuffer();
  buf.fileStart = 0;
  const mp4 = MP4Box.createFile();
  decoder = new VideoDecoder({
    output: (f) => frameQueue.push(f),
    error: (e) => log('Decoder error: ' + e.message),
  });
  mp4.onReady = (info) => {
    const track = info.videoTracks[0];
    $('screen').width = track.video.width;
    $('screen').height = track.video.height;
    decoder.configure({ codec: track.codec, codedWidth: track.video.width,
      codedHeight: track.video.height, description: avcDescription(mp4, track.id) });
    mp4.setExtractionOptions(track.id, null, { nbSamples: 100 });
    mp4.start();
    $('audio').src = 'sample.mp4';
    $('audio').play().catch((e) => log('audio rejected: ' + e.message));
    const ctx = $('screen').getContext('2d');
    const step = () => {
      if (!running) return;
      const nowUs = $('audio').currentTime * 1e6;
      let due = null;
      while (frameQueue.length && frameQueue[0].timestamp <= nowUs) {
        if (due) due.close();
        due = frameQueue.shift();
      }
      if (due) { ctx.drawImage(due, 0, 0); due.close(); painted++; $('painted').textContent = painted; }
      $('clock').textContent = $('audio').currentTime.toFixed(1) + 's';
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  };
  mp4.onSamples = (id, _u, samples) => {
    for (const s of samples) decoder.decode(new EncodedVideoChunk({
      type: s.is_sync ? 'key' : 'delta',
      timestamp: (s.cts * 1e6) / s.timescale,
      duration: (s.duration * 1e6) / s.timescale,
      data: s.data,
    }));
  };
  mp4.appendBuffer(buf);
  mp4.flush();
}

$('play-jsmpeg').addEventListener('click', playJsmpeg);
$('play-webcodecs').addEventListener('click', () => playWebCodecs().catch((e) => log('Error: ' + e.message)));
$('play-control').addEventListener('click', () => {
  $('mode').textContent = 'control <video>';
  $('control').play().catch((e) => log('control rejected: ' + e.message));
});
$('stop').addEventListener('click', stopAll);
log('Ready. Test parked first, then compare in Drive (passenger observes).');

/* ---- YouTube integration ---- */
const backendInput = $('backend');
const DEFAULT_BACKEND = location.hostname.endsWith('github.io')
  ? 'https://interventions-suggesting-state-div.trycloudflare.com'
  : location.origin;
const savedBackend = localStorage.getItem('backend') || '';
// Drop stale tunnel URLs from earlier deploys so the current default wins.
backendInput.value = /lhr\.life|domains-rules-infants-healthy/.test(savedBackend)
  ? DEFAULT_BACKEND : (savedBackend || DEFAULT_BACKEND);
$('backend-save').addEventListener('click', () => {
  localStorage.setItem('backend', backendInput.value.trim().replace(/\/$/, ''));
  log('Backend saved: ' + backendInput.value);
});
function backend() {
  const b = (backendInput.value || DEFAULT_BACKEND).replace(/\/$/, '');
  if (!b) log('Set the backend URL first (server/ in the repo).');
  return b;
}
function playYouTube(url) {
  const b = backend(); if (!b) return;
  stopAll();
  $('mode').textContent = 'YouTube → JSMpeg canvas';
  const wsUrl = b.replace(/^http/, 'ws') + '/stream?url=' + encodeURIComponent(url);
  log('Streaming ' + url + ' via ' + wsUrl);
  jsmpegPlayer = new JSMpeg.Player(wsUrl, {
    canvas: $('screen'), autoplay: true, audio: true,
    onPlay: () => log('YouTube stream playing on canvas'),
  });
}
async function ytSearch() {
  const q = $('yt-query').value.trim();
  if (!q) return;
  if (/youtube\.com|youtu\.be/.test(q)) return playYouTube(q);
  const b = backend(); if (!b) return;
  log('Searching YouTube: ' + q);
  const r = await fetch(b + '/api/search?q=' + encodeURIComponent(q));
  const { results } = await r.json();
  const box = $('yt-results');
  box.innerHTML = '';
  for (const v of results) {
    const el = document.createElement('div');
    el.className = 'yt-item';
    el.innerHTML = `<img src="${v.thumbnail}" alt=""><div><strong></strong><br><span></span></div>`;
    el.querySelector('strong').textContent = v.title;
    el.querySelector('span').textContent = v.channel +
      (v.duration ? ' · ' + Math.floor(v.duration / 60) + ':' + String(v.duration % 60).padStart(2, '0') : '');
    el.addEventListener('click', () => playYouTube(v.url));
    box.appendChild(el);
  }
  log(results.length + ' results');
}
$('yt-search').addEventListener('click', () => ytSearch().catch((e) => log('Search error: ' + e.message)));
$('yt-query').addEventListener('keydown', (e) => { if (e.key === 'Enter') ytSearch().catch(() => {}); });
