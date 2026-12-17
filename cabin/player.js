"use strict";

const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;
const youtubeHosts = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
  "youtu.be", "www.youtube-nocookie.com", "youtube-nocookie.com",
]);
// Canvas-stream backend: resolves + transcodes YouTube server-side and
// streams MPEG1-TS over WebSocket; JSMpeg decodes in JS and paints to
// <canvas>, which Tesla's Drive-mode restriction (targeting <video>)
// does not block. Reverse-tunneled through Henry's ColoCrossing VM.
const streamBackend = "https://interventions-suggesting-state-div.trycloudflare.com";
const historyKey = "cabin-screen-youtube";
const historyLimit = 4;

const form = document.getElementById("source-form");
const linkInput = document.getElementById("source-input");
const linkError = document.getElementById("source-error");
const fileInput = document.getElementById("file-input");
const player = document.getElementById("player");
const screen = document.getElementById("screen");
const idle = document.getElementById("idle");
const media = document.getElementById("media");
const sourceName = document.getElementById("source-name");
const message = document.getElementById("player-message");
const fullscreenButton = document.getElementById("fullscreen");
const closeButton = document.getElementById("close-video");
const shareButton = document.getElementById("share-link");
const youtubeLink = document.getElementById("youtube-link");
const recentList = document.getElementById("recent-list");
const recentEmpty = document.getElementById("recent-empty");
const recentClear = document.getElementById("clear-recent");

let current = null;
let hlsScript = null;
let recent = readRecent();

function startSeconds(value) {
  const text = (value || "").toLowerCase();
  if (/^\d+$/.test(text)) {
    const seconds = Number(text);
    return Number.isSafeInteger(seconds) ? seconds : 0;
  }

  const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(text);
  if (!parts) return 0;

  const seconds = Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0);
  return Number.isSafeInteger(seconds) ? seconds : 0;
}

function youtubeSource(input) {
  if (videoIdPattern.test(input)) return { kind: "youtube", id: input, start: 0 };

  const bareYoutube = /^(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\//i;
  let url;
  try {
    url = new URL(bareYoutube.test(input) ? `https://${input}` : input);
  } catch {
    return null;
  }
  if (!youtubeHosts.has(url.hostname) || !/^https?:$/.test(url.protocol) || url.username || url.password) return null;

  let id;
  if (url.hostname === "youtu.be") {
    id = url.pathname.split("/")[1];
  } else if (url.pathname === "/watch") {
    id = url.searchParams.get("v");
  } else {
    id = /^\/(?:embed|shorts|live)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  }
  if (!id || !videoIdPattern.test(id)) return null;

  const start = url.searchParams.get("start") || url.searchParams.get("t") ||
    new URLSearchParams(url.hash.slice(1)).get("t");
  return { kind: "youtube", id, start: startSeconds(start) };
}

function sourceFromLink(value) {
  const input = value.trim();
  // DIY debrid: magnet link or bare infohash -> backend fetches/caches the
  // torrent and streams it through the canvas pipeline.
  if (/^magnet:\?/i.test(input) && /[?&]xt=urn:btih:[a-zA-Z0-9]+/i.test(input)) {
    return { kind: "magnet", url: input, label: "Magnet stream" };
  }
  if (/^[a-fA-F0-9]{40}$/.test(input) || /^[a-zA-Z2-7]{32}$/.test(input)) {
    return { kind: "magnet", url: input, label: "Magnet stream" };
  }
  const youtube = youtubeSource(input);
  if (youtube) return youtube;

  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || youtubeHosts.has(url.hostname)) return null;
    return {
      kind: /\.m3u8$/i.test(url.pathname) ? "hls" : /\.(mp4|webm|mov)$/i.test(url.pathname) ? "video" : "embed",
      url: url.href,
      label: url.hostname,
    };
  } catch {
    return null;
  }
}

function youtubeWatchUrl(source) {
  const url = new URL("https://www.youtube.com/watch");
  url.searchParams.set("v", source.id);
  if (source.start) url.searchParams.set("t", `${source.start}s`);
  return url.href;
}

function setShareLocation(source) {
  const url = new URL(window.location.href);
  url.searchParams.delete("v");
  url.searchParams.delete("t");
  if (source?.kind === "youtube") {
    url.searchParams.set("v", source.id);
    if (source.start) url.searchParams.set("t", String(source.start));
  }
  if (url.href !== window.location.href) history.replaceState(null, "", url);
}

function setInputError(text = "") {
  linkError.textContent = text;
  if (text) linkInput.setAttribute("aria-invalid", "true");
  else linkInput.removeAttribute("aria-invalid");
}

function setPlayerMessage(text = "", isError = false) {
  message.textContent = text;
  message.toggleAttribute("data-error", isError);
}

function readRecent() {
  try {
    const entries = JSON.parse(localStorage.getItem(historyKey) || "[]");
    return entries.filter((entry) => entry && typeof entry.id === "string" && videoIdPattern.test(entry.id))
      .slice(0, historyLimit)
      .map(({ id, start }) => ({ kind: "youtube", id, start: startSeconds(String(start || 0)) }));
  } catch {
    return [];
  }
}

function renderRecent() {
  recentList.replaceChildren();
  for (const source of recent) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    const thumbnail = document.createElement("img");
    const label = document.createElement("span");

    button.className = "button button-subtle";
    button.type = "button";
    thumbnail.src = `https://i.ytimg.com/vi/${source.id}/mqdefault.jpg`;
    thumbnail.loading = "lazy";
    thumbnail.referrerPolicy = "no-referrer";
    thumbnail.alt = "";
    label.textContent = `youtu.be/${source.id}`;
    button.append(thumbnail, label);
    button.addEventListener("click", () => {
      linkInput.value = youtubeWatchUrl(source);
      openSource(source);
    });
    item.append(button);
    recentList.append(item);
  }
  recentEmpty.hidden = recent.length > 0;
  recentClear.hidden = recent.length === 0;
}

function saveRecent(entries) {
  recent = entries;
  try {
    localStorage.setItem(historyKey, JSON.stringify(recent));
  } catch {
    // Keep the current session usable when persistent storage is unavailable.
  }
  renderRecent();
}

function openYouTube(source) {
  // Canvas pipeline instead of the YouTube iframe: the iframe's <video>
  // is frozen by Tesla in Drive; canvas painting is not.
  const canvas = document.createElement("canvas");
  canvas.width = 854;
  canvas.height = 480;
  canvas.setAttribute("aria-label", "YouTube video (canvas stream)");
  media.append(canvas);
  setPlayerMessage("Loading stream… (takes ~15 seconds)");
  const wsUrl = streamBackend.replace(/^http/, "ws") +
    "/stream?url=" + encodeURIComponent(youtubeWatchUrl(source));
  const session = current;
  const player_ = new JSMpeg.Player(wsUrl, {
    canvas,
    audio: true,
    videoBufferSize: 1024 * 1024,
    onPlay: () => { if (current === session) setPlayerMessage(); },
  });
  session.jsmpeg = player_;
  saveRecent([source, ...recent.filter(({ id }) => id !== source.id)].slice(0, historyLimit));
}

async function searchYouTube(query) {
  setPlayerMessage(`Searching YouTube: ${query}`);
  try {
    const res = await fetch(`${streamBackend}/api/search?q=${encodeURIComponent(query)}`);
    const data = await res.json();
    const results = data.results || [];
    const panel = document.getElementById("results-panel");
    const list = document.getElementById("results-list");
    list.replaceChildren();
    for (const r of results) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      const thumbnail = document.createElement("img");
      const label = document.createElement("span");
      button.className = "button button-subtle";
      button.type = "button";
      thumbnail.src = r.thumbnail;
      thumbnail.loading = "lazy";
      thumbnail.referrerPolicy = "no-referrer";
      thumbnail.alt = "";
      label.textContent = `${r.title} — ${r.channel} · ${r.duration}`;
      button.append(thumbnail, label);
      button.addEventListener("click", () => {
        const source = youtubeSource(r.url);
        if (source) { linkInput.value = r.url; openSource(source); }
      });
      item.append(button);
      list.append(item);
    }
    panel.hidden = results.length === 0;
    setPlayerMessage(results.length ? `${results.length} results` : "No results.", !results.length);
  } catch {
    setPlayerMessage("Search failed — backend unreachable.", true);
  }
}

function loadHls() {
  if (hlsScript) return hlsScript;

  hlsScript = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "vendor/hls.light.min.js";
    script.addEventListener("load", () => resolve(window.Hls), { once: true });
    script.addEventListener("error", () => {
      script.remove();
      reject(new Error("HLS player failed to load"));
    }, { once: true });
    document.head.append(script);
  }).catch((error) => {
    hlsScript = null;
    throw error;
  });
  return hlsScript;
}

async function playHls(session) {
  try {
    const Hls = await loadHls();
    if (current !== session) return;
    if (!Hls?.isSupported()) {
      setPlayerMessage("This browser needs a compatible HLS player. Try an MP4 link here.", true);
      return;
    }

    const hls = new Hls();
    session.hls = hls;
    hls.once(Hls.Events.MEDIA_ATTACHED, () => hls.loadSource(session.source.url));
    hls.once(Hls.Events.MANIFEST_PARSED, () => void session.video.play().catch(() => {}));
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (current !== session || !data.fatal) return;
      session.failed = true;
      hls.destroy();
      session.hls = null;
      setPlayerMessage("The stream failed. Check that the HLS URL is active and its server allows cross-origin requests.", true);
    });
    hls.attachMedia(session.video);
  } catch {
    if (current === session) setPlayerMessage("The HLS player could not load. Reload this page and try again.", true);
  }
}

function openCanvasStream(session, url) {
  const canvas = document.createElement("canvas");
  canvas.width = 854;
  canvas.height = 480;
  canvas.setAttribute("aria-label", session.source.label || "Video (canvas stream)");
  media.append(canvas);
  setPlayerMessage("Loading stream… (takes ~15 seconds)");
  const wsUrl = streamBackend.replace(/^http/, "ws") +
    "/stream?url=" + encodeURIComponent(url);
  session.jsmpeg = new JSMpeg.Player(wsUrl, {
    canvas,
    audio: true,
    videoBufferSize: 1024 * 1024,
    onPlay: () => { if (current === session) setPlayerMessage(); },
  });
}

function openVideo(session) {
  if (session.source.kind === "embed") {
    const frame = document.createElement("iframe");
    frame.src = session.source.url;
    frame.allow = "autoplay; fullscreen; encrypted-media; picture-in-picture";
    frame.allowFullscreen = true;
    frame.setAttribute("aria-label", session.source.label);
    media.append(frame);
    setPlayerMessage("Tap play in the embed (first tap may open an ad — close it and tap again).");
    return;
  }
  // Remote direct/HLS links go through the canvas pipeline too, so they
  // keep playing in Drive (passenger). Local files stay native.
  if (!session.source.localFile && (session.source.kind === "magnet" || /^https?:/.test(session.source.url))) {
    openCanvasStream(session, session.source.url);
    return;
  }
  const video = document.createElement("video");
  video.controls = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.setAttribute("aria-label", session.source.label);
  session.video = video;
  media.append(video);

  setPlayerMessage("Loading video…");
  video.addEventListener("canplay", () => {
    if (current === session) setPlayerMessage();
  });
  video.addEventListener("error", () => {
    if (current === session && !session.failed) {
      setPlayerMessage("This video could not play. Check the link and try a browser-compatible MP4 or WebM file.", true);
    }
  });

  if (session.source.kind === "hls" && !video.canPlayType("application/vnd.apple.mpegurl")) {
    void playHls(session);
  } else {
    video.src = session.source.url;
    void video.play().catch(() => {});
  }
}

function releaseMedia() {
  const previous = current;
  current = null;
  previous?.hls?.destroy();
  try { previous?.jsmpeg?.destroy(); } catch { /* already gone */ }
  if (previous?.video) {
    previous.video.pause();
    previous.video.removeAttribute("src");
    previous.video.load();
  }
  if (previous?.source.localFile) URL.revokeObjectURL(previous.source.url);
  media.replaceChildren();
}

function openSource(source) {
  releaseMedia();
  setInputError();
  setPlayerMessage();
  current = { source };
  const isYouTube = source.kind === "youtube";
  idle.hidden = true;
  media.hidden = false;
  fullscreenButton.disabled = false;
  closeButton.hidden = false;
  shareButton.hidden = !isYouTube;
  youtubeLink.hidden = !isYouTube;
  sourceName.textContent = isYouTube ? "YouTube" : source.label;
  setShareLocation(source);

  if (isYouTube) {
    youtubeLink.href = youtubeWatchUrl(source);
    openYouTube(source);
  } else {
    youtubeLink.removeAttribute("href");
    openVideo(current);
  }
  screen.scrollIntoView({ block: "nearest" });
}

function syncFullscreen() {
  const theater = player.classList.contains("theater");
  const expanded = theater || document.fullscreenElement === player;
  player.classList.toggle("expanded", expanded);
  document.body.classList.toggle("theater-open", theater);
  fullscreenButton.textContent = expanded ? "Exit full screen" : "Full screen";
}

async function toggleFullscreen() {
  if (player.classList.contains("theater")) {
    player.classList.remove("theater");
  } else if (document.fullscreenElement === player) {
    await document.exitFullscreen();
  } else {
    try {
      await player.requestFullscreen();
    } catch {
      player.classList.add("theater");
    }
  }
  syncFullscreen();
}

function closeVideo() {
  releaseMedia();
  if (player.classList.contains("expanded")) void toggleFullscreen();
  idle.hidden = false;
  media.hidden = true;
  fullscreenButton.disabled = true;
  closeButton.hidden = true;
  shareButton.hidden = true;
  youtubeLink.hidden = true;
  youtubeLink.removeAttribute("href");
  sourceName.textContent = "Video player";
  setPlayerMessage();
  setShareLocation();
  linkInput.focus({ preventScroll: true });
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const source = sourceFromLink(linkInput.value);
  if (source) {
    openSource(source);
  } else if (linkInput.value.trim()) {
    void searchYouTube(linkInput.value.trim());
  } else {
    setInputError("Search YouTube, or enter a YouTube / direct HTTPS video / magnet link.");
    linkInput.focus();
  }
});

linkInput.addEventListener("input", () => setInputError());

document.getElementById("play-sample").addEventListener("click", () => {
  openSource({ kind: "video", url: "media/sample.mp4", label: "Sample clip" });
});

document.getElementById("open-file").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  if (file) openSource({ kind: "video", url: URL.createObjectURL(file), label: file.name, localFile: true });
  fileInput.value = "";
});

fullscreenButton.addEventListener("click", () => void toggleFullscreen());
document.addEventListener("fullscreenchange", syncFullscreen);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && player.classList.contains("theater")) void toggleFullscreen();
});
closeButton.addEventListener("click", closeVideo);
recentClear.addEventListener("click", () => saveRecent([]));

shareButton.addEventListener("click", async () => {
  const session = current;
  try {
    await navigator.clipboard.writeText(window.location.href);
    if (session === current) setPlayerMessage("Player link copied.");
  } catch {
    if (session === current) setPlayerMessage("Copy the player link from the address bar.");
  }
});

renderRecent();

const initial = new URLSearchParams(window.location.search);
const initialId = initial.get("v");
if (initialId && videoIdPattern.test(initialId)) {
  const source = { kind: "youtube", id: initialId, start: startSeconds(initial.get("t")) };
  linkInput.value = youtubeWatchUrl(source);
  openSource(source);
}
