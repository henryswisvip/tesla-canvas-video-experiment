# Canvas Video Experiment — Tesla Drive-Mode Restriction

Research experiment for a paper on how browser-based players (e.g. EVStream's
"Flex Mode") can keep video playing on a Tesla touchscreen while the car is in
Drive, for passenger viewing.

## Hypothesis

Tesla's Drive-mode restriction is **syntactic, not semantic**: it hooks the
HTML5 `<video>` element (and Tesla Theater apps) and pauses/freezes them when
the car leaves Park. It does not block moving imagery in general. Therefore
video re-encoded through a path that never touches a `<video>` element —
decoded in JavaScript and painted onto a `<canvas>` — should keep rendering
in Drive.

## Design

One page, same MP4 file, two players side by side:

| Side | Pipeline | Prediction in Drive |
|------|----------|---------------------|
| Control | Native `<video>` element | Freezes / pauses on leaving Park |
| Experiment | MP4Box demux → WebCodecs `VideoDecoder` → `VideoFrame` → canvas `drawImage()`, paced by a separate `<audio>` clock | Keeps painting frames |

Audio is deliberately a separate `<audio>` element: Tesla does not block
audio playback in Drive, and the audio clock doubles as the sync reference
for frame pacing (late frames are dropped, newest due frame is painted).

Commercial players in this category (EVStream Flex Mode, Roadly, etc.) use
the same principle with variations: server-side transcoding (e.g. ffmpeg →
MPEG1-TS over WebSocket), JS decoders (JSMpeg/WebGL), or WebCodecs, plus a
separate audio pipe. This experiment isolates the core mechanism with no
server: everything runs in the car browser.

## Run it

Static site, no build step:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Or deploy to GitHub Pages (Settings → Pages → deploy from `main`).

Requirements: a Chromium-based browser with WebCodecs (Tesla browser,
Chrome/Edge desktop). The default sample MP4 is CORS-enabled; any H.264 MP4
served with CORS headers works.

## Test protocol (in-car)

1. Park. Open the page in the Tesla browser, press **Load & play both**.
2. Confirm both sides play and FPS counter is live.
3. Shift to Drive (passenger observes; driver does not interact).
4. Record: does the control freeze? Does the canvas side keep painting?
   Note FPS, resolution, audio sync drift, and Tesla software version.
5. Repeat across software versions — Tesla can close this at any update by
   extending the lockout to canvas/WebCodecs.

## Known costs of the canvas path

- JS frame painting is far heavier than hardware `<video>` decode →
  resolution/FPS caps and stutter.
- Separate audio/video pipes → sync drift, added latency.
- Fragility: depends entirely on Tesla not widening the restriction.

## Safety / legality

Passenger or parked use only. Watching video while driving is dangerous and
illegal in most jurisdictions. This is a technical research artifact about
where a safety control is implemented, not a driving aid.

## v2 (Dec 16, 2026, in-car test)

First in-car test: native `<video>` control froze in Drive as predicted;
WebCodecs path did not play in the Tesla browser (older Chromium, no
`VideoDecoder`). Added Experiment A: JSMpeg pure-JS MPEG1 decode to canvas
(`sample.ts` + separate `sample.mp3` audio), which needs no WebCodecs.
Experiment canvas is now above the control so both fit the Tesla viewport.

## v3: YouTube integration

Search YouTube or paste a link in the page; click a result and it plays on
the canvas. Requires the backend in `server/` (Cloudflare Pages/GitHub Pages
are static-only and cannot run yt-dlp/ffmpeg):

```sh
cd server && npm install && node server.js   # PORT=8080
# needs ffmpeg + yt-dlp on PATH
```

Backend: `GET /api/search?q=` (yt-dlp ytsearch) and
`WS /stream?url=` (yt-dlp resolves <=480p, ffmpeg transcodes to
MPEG1-TS mpeg1video+mp2, JSMpeg decodes in JS and paints canvas).
Put the backend behind HTTPS/WSS (e.g. Cloudflare Tunnel) and paste its
URL into the page's Backend field once; it is saved in localStorage.
Verified locally Dec 16, 2026: search results + >200KB TS streamed.
