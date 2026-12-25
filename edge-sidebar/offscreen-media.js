// Media keys, AirPods and macOS Now Playing for Listen, and the player for its cloud voices (below).
// chrome.tts doesn't create a media session, so this offscreen page holds one: a silent looping
// <audio> plays while Listen plays (paused while Listen is paused, so ▶︎/⏸ still reach us; removed
// when Listen stops, so nothing pretends to play), with the title, chapter and cover, and every
// media action goes back to the worker.
// The worker sends { type: "listenMedia", state } (state: see Listen.mediaState in listen-player.js).
const mediaAudio = new Audio();
mediaAudio.loop = true;
let mediaSilence = "";     // object URL of the silent clip, made once
let mediaCover = { key: "", url: "" };
let mediaTitleKey = "";

// 20 seconds of silence: 8 kHz, 8-bit mono WAV (every sample at the midpoint, 128). Chromium treats
// clips under 5 s as one-shot sounds that get no media controls, hence the length.
function silentClip() {
  if (mediaSilence) return mediaSilence;
  const rate = 8000, samples = rate * 20;
  const buf = new ArrayBuffer(44 + samples);
  const v = new DataView(buf);
  const text = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); v.setUint32(4, 36 + samples, true); text(8, "WAVE");
  text(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  text(36, "data"); v.setUint32(40, samples, true);
  new Uint8Array(buf, 44).fill(128);
  mediaSilence = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
  return mediaSilence;
}

// A book's cover from IndexedDB, made small (Now Playing shows it at thumbnail size) as a data URL.
async function coverUrl(cover) {
  if (!cover) return "";
  const key = `${cover.id}|${cover.path}`;
  if (mediaCover.key === key) return mediaCover.url;
  let url = "";
  try {
    const blob = await BookStore.image(cover.id, cover.path);
    if (blob) {
      const bitmap = await createImageBitmap(blob);
      const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const small = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
      url = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => resolve(""); r.readAsDataURL(small); });
    }
  } catch { url = ""; }
  mediaCover = { key, url };
  return url;
}

async function applyMedia(state) {
  const ms = navigator.mediaSession;
  if (!state) {
    mediaAudio.pause();
    mediaAudio.removeAttribute("src");
    mediaAudio.load();
    mediaTitleKey = "";
    if (ms) { ms.metadata = null; ms.playbackState = "none"; }
    return;
  }
  if (!mediaAudio.getAttribute("src")) mediaAudio.src = silentClip();
  if (state.playing) mediaAudio.play().catch(() => {}); else mediaAudio.pause();
  if (!ms) return;
  ms.playbackState = state.playing ? "playing" : "paused";
  const key = JSON.stringify([state.title, state.artist, state.album, state.cover]);
  if (key !== mediaTitleKey) {
    mediaTitleKey = key;
    const artwork = [{ src: chrome.runtime.getURL("icons/icon128.png"), sizes: "128x128", type: "image/png" }];
    ms.metadata = new MediaMetadata({ title: state.title || "Listen", artist: state.artist || "", album: state.album || "", artwork });
    const cover = await coverUrl(state.cover);
    if (cover && mediaTitleKey === key) ms.metadata = new MediaMetadata({ title: state.title || "Listen", artist: state.artist || "", album: state.album || "", artwork: [{ src: cover, sizes: "512x512" }] });
  }
  // Times are already at the listening speed, so the clock runs at 1×.
  if (state.duration > 0) {
    try { ms.setPositionState({ duration: state.duration, position: Math.min(state.duration, Math.max(0, state.position)), playbackRate: 1 }); } catch {}
  }
}

// What each key or gesture does is decided by the worker (Listen.mediaAction).
const mediaActions = {
  play: () => mediaSend("play"),
  pause: () => mediaSend("pause"),
  stop: () => mediaSend("stop"),
  previoustrack: () => mediaSend("previoustrack"),
  nexttrack: () => mediaSend("nexttrack"),
  seekbackward: () => mediaSend("seekbackward"),
  seekforward: () => mediaSend("seekforward"),
  seekto: (details) => mediaSend("seekto", details && details.seekTime),
};
function mediaSend(action, value) { chrome.runtime.sendMessage({ type: "listenMediaAction", action, value }).catch(() => {}); }
if (navigator.mediaSession) {
  for (const [name, run] of Object.entries(mediaActions)) {
    try { navigator.mediaSession.setActionHandler(name, run); } catch {} // an action this browser doesn't know
  }
}

// ── Cloud voices ──
// The worker fetches each piece of a cloud voice's speech into Cache Storage and sends
// { type: "listenCloudAudio", op: "play", url, token, rate, from, marks } (from: where to start, as a
// fraction of the piece; marks: each word's start, as fractions). This page plays it at the listening
// speed (pitch kept) and reports { type: "listenCloudEvent", token, event: "playing" | "word" | "ended"
// | "error", i } back. "rate" changes the speed in place; "stop" ends it. The media session above
// stays as it is: the silent clip keeps it while pieces change.
const speechAudio = new Audio();
speechAudio.preservesPitch = true;
let speech = { token: 0, marks: [], word: -1, url: "" };
let speechTicker = null;

function speechReport(token, event, extra = {}) {
  if (!token || token !== speech.token) return;
  chrome.runtime.sendMessage({ type: "listenCloudEvent", token, event, ...extra }).catch(() => {});
}
// The word reached, whenever it changes (checked often while playing; timeupdate as a backstop).
function speechTick() {
  const d = speechAudio.duration;
  if (!speech.token || !(d > 0) || speechAudio.paused) return;
  const i = CloudVoiceModel.wordAt(speech.marks, speechAudio.currentTime / d);
  if (i >= 0 && i !== speech.word) { speech.word = i; speechReport(speech.token, "word", { i }); }
}
function speechRelease() {
  clearInterval(speechTicker); speechTicker = null;
  speechAudio.pause();
  if (speech.url) { URL.revokeObjectURL(speech.url); speech.url = ""; }
  speechAudio.removeAttribute("src");
}
speechAudio.addEventListener("timeupdate", speechTick);
speechAudio.addEventListener("ended", () => { const token = speech.token; clearInterval(speechTicker); speechReport(token, "ended"); });
speechAudio.addEventListener("error", () => { if (speechAudio.getAttribute("src")) speechReport(speech.token, "error"); });

async function cloudAudio(msg) {
  if (msg.op === "stop") { speech.token = 0; speechRelease(); return; }
  if (msg.op === "rate") { speechAudio.playbackRate = Number(msg.rate) || 1; return; }
  if (msg.op !== "play") return;
  const token = msg.token;
  speech.token = 0;
  speechRelease();
  speech = { token, marks: Array.isArray(msg.marks) ? msg.marks : [], word: -1, url: "" };
  let blob = null;
  // Any of the extension's caches: played pieces (listen-cloud-v1) or downloaded ones (listen-offline-v1).
  try { const r = await caches.match(msg.url); blob = r ? await r.blob() : null; } catch {}
  if (speech.token !== token) return;
  if (!blob) { speechReport(token, "error"); return; }
  speech.url = URL.createObjectURL(blob);
  speechAudio.src = speech.url;
  const loaded = await new Promise((resolve) => {
    if (speechAudio.readyState >= 1) { resolve(true); return; }
    const done = (ok) => { speechAudio.removeEventListener("loadedmetadata", yes); speechAudio.removeEventListener("error", no); resolve(ok); };
    const yes = () => done(true), no = () => done(false);
    speechAudio.addEventListener("loadedmetadata", yes);
    speechAudio.addEventListener("error", no);
  });
  if (speech.token !== token) return;
  if (!loaded) { speechReport(token, "error"); return; }
  const from = Number(msg.from) || 0;
  if (from > 0 && from < 1 && speechAudio.duration > 0) speechAudio.currentTime = from * speechAudio.duration;
  speechAudio.playbackRate = Number(msg.rate) || 1;
  try { await speechAudio.play(); }
  catch { if (speech.token === token) speechReport(token, "error"); return; }
  if (speech.token !== token) return;
  speechReport(token, "playing");
  speechTick();
  clearInterval(speechTicker);
  speechTicker = setInterval(speechTick, 60);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "listenMedia") applyMedia(msg.state);
  if (msg && msg.type === "listenCloudAudio") cloudAudio(msg);
});
// This page can be (re)created while Listen is already playing: ask where things are.
chrome.runtime.sendMessage({ type: "listenMediaGet" }).then((r) => applyMedia(r && r.state)).catch(() => {});
