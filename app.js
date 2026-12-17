'use strict';
/*
 * Canvas video experiment.
 *
 * Pipeline (the "experiment" side):
 *   MP4 bytes -> MP4Box demux -> EncodedVideoChunk queue
 *             -> WebCodecs VideoDecoder -> VideoFrame
 *             -> canvas 2D drawImage() paced by a separate <audio> clock.
 *
 * At no point is a <video> element used for the experiment picture.
 * The control side is a plain <video> element playing the same file,
 * so the two can be compared when the car leaves Park.
 */

const $ = (id) => document.getElementById(id);
const logEl = $('log');
function log(msg) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
  logEl.textContent += line + '\n';
  logEl.scrollTop = logEl.scrollHeight;
  console.log(line);
}

$('wc').textContent = ('VideoDecoder' in window)
  ? 'VideoDecoder available'
  : 'VideoDecoder NOT available in this browser';

let decoder = null;
let frameQueue = [];        // decoded VideoFrames waiting for their timestamp
let decoded = 0, painted = 0, paintedThisSecond = 0;
let rafId = null, fpsTimer = null, running = false;

function avcDescription(mp4boxFile, trackId) {
  // Extract the avcC box bytes WebCodecs needs as `description`.
  const trak = mp4boxFile.getTrackById(trackId);
  for (const entry of trak.mdia.minf.stbl.stsd.entries) {
    if (entry.avcC) {
      const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
      entry.avcC.write(stream);
      return new Uint8Array(stream.buffer, 8); // strip box header
    }
  }
  return undefined;
}

async function start() {
  stop();
  const url = $('src').value.trim();
  if (!url) return;
  if (!('VideoDecoder' in window)) {
    log('WebCodecs unavailable — experiment side cannot run here.');
    return;
  }
  running = true;
  $('stop').disabled = false;

  // Control side: plain <video>.
  const control = $('control');
  control.src = url;
  control.play().catch((e) => log('control play() rejected: ' + e.message));

  // Audio side: separate <audio> element (Tesla does not block audio).
  const audio = $('audio');
  audio.src = url;

  log('Fetching ' + url);
  const buf = await (await fetch(url)).arrayBuffer();
  buf.fileStart = 0;
  log('Fetched ' + (buf.byteLength / 1e6).toFixed(1) + ' MB');

  const mp4 = MP4Box.createFile();
  let track = null;

  decoder = new VideoDecoder({
    output(frame) {
      decoded++;
      frameQueue.push(frame);
    },
    error(e) { log('Decoder error: ' + e.message); },
  });

  mp4.onError = (e) => log('MP4Box error: ' + e);
  mp4.onReady = (info) => {
    track = info.videoTracks[0];
    if (!track) { log('No video track found.'); return; }
    log(`Track: ${track.codec} ${track.video.width}x${track.video.height}, ` +
        `${track.nb_samples} samples`);
    const canvas = $('screen');
    canvas.width = track.video.width;
    canvas.height = track.video.height;
    decoder.configure({
      codec: track.codec,
      codedWidth: track.video.width,
      codedHeight: track.video.height,
      description: avcDescription(mp4, track.id),
    });
    mp4.setExtractionOptions(track.id, null, { nbSamples: 100 });
    mp4.start();
    audio.play().catch((e) => log('audio play() rejected: ' + e.message));
    paintLoop();
  };

  mp4.onSamples = (id, _user, samples) => {
    for (const s of samples) {
      decoder.decode(new EncodedVideoChunk({
        type: s.is_sync ? 'key' : 'delta',
        timestamp: (s.cts * 1e6) / s.timescale,       // microseconds
        duration: (s.duration * 1e6) / s.timescale,
        data: s.data,
      }));
    }
  };

  mp4.appendBuffer(buf);
  mp4.flush();

  fpsTimer = setInterval(() => {
    $('fps').textContent = paintedThisSecond;
    paintedThisSecond = 0;
    $('decoded').textContent = decoded;
    $('painted').textContent = painted;
    $('clock').textContent = audio.currentTime.toFixed(1) + 's';
  }, 1000);
}

function paintLoop() {
  const ctx = $('screen').getContext('2d');
  const audio = $('audio');
  const step = () => {
    if (!running) return;
    const nowUs = audio.currentTime * 1e6;
    // Drop frames that are already late; paint the newest due frame.
    let due = null;
    while (frameQueue.length && frameQueue[0].timestamp <= nowUs) {
      if (due) due.close();
      due = frameQueue.shift();
    }
    if (due) {
      ctx.drawImage(due, 0, 0, $('screen').width, $('screen').height);
      $('lastts').textContent = (due.timestamp / 1e6).toFixed(2) + 's';
      due.close();
      painted++;
      paintedThisSecond++;
    }
    rafId = requestAnimationFrame(step);
  };
  rafId = requestAnimationFrame(step);
}

function stop() {
  running = false;
  if (rafId) cancelAnimationFrame(rafId);
  if (fpsTimer) clearInterval(fpsTimer);
  for (const f of frameQueue) f.close();
  frameQueue = [];
  if (decoder && decoder.state !== 'closed') decoder.close();
  decoder = null;
  decoded = painted = paintedThisSecond = 0;
  $('control').pause();
  $('audio').pause();
  $('stop').disabled = true;
}

$('load').addEventListener('click', () => start().catch((e) => log('Error: ' + e.message)));
$('stop').addEventListener('click', stop);
log('Ready. In a Tesla: load while parked, then shift to Drive and compare sides.');
