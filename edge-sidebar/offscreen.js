// Offscreen clipboard watcher. Reads the system clipboard every 1.5s so copied
// screenshots and copies from other apps land in the sidebar clipboard too.
// Reports whether reading works, so the panel can say so honestly.
const sink = document.getElementById("sink");
const FAST = 1500, SLOW = 20000;
let enabled = true;
let lastSig = null;
let first = true;          // first sighting is recorded without bumping it to "just now"
let failStreak = 0;
let lastReported = null;
let timer = null;

function quickSig(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16);
}

function report(ok) {
  if (ok === lastReported) return;
  lastReported = ok;
  chrome.runtime.sendMessage({ type: "clipWatchStatus", ok }).catch(() => {});
}

sink.addEventListener("paste", (e) => {
  e.preventDefault();
  const dt = e.clipboardData;
  if (!dt) return;
  const file = [...dt.items]
    .filter((i) => i.kind === "file" && /^image\//.test(i.type))
    .map((i) => i.getAsFile())
    .find(Boolean);
  handle(file, file ? "" : dt.getData("text/plain"));
});

async function handle(file, text) {
  let sig;
  if (file) sig = "i:" + file.type + ":" + file.size;
  else if (text && text.trim()) sig = "t:" + text.length + ":" + quickSig(text);
  else { first = false; return; }
  if (sig === lastSig) return;
  lastSig = sig;
  const bump = !first;
  first = false;
  try {
    const r = file ? await ClipDB.addImage(file, null, { bump }) : await ClipDB.addText(text, null, { bump });
    if (r && r.changed) ClipDB.notify();
  } catch (err) {
    console.error("clipboard capture failed", err);
  }
}

function tick() {
  clearTimeout(timer);
  if (!enabled) return;
  let ok = false;
  try {
    sink.textContent = "";
    sink.focus();
    ok = document.execCommand("paste");
  } catch { ok = false; }
  if (ok) { failStreak = 0; report(true); }
  else if (++failStreak >= 3) report(false);
  timer = setTimeout(tick, ok || failStreak < 3 ? FAST : SLOW);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "clipWatchConfig") {
    enabled = !!msg.enabled;
    clearTimeout(timer);
    if (enabled) { first = true; lastSig = null; tick(); }
  }
});

chrome.runtime.sendMessage({ type: "clipWatchGetConfig" })
  .then((r) => { enabled = !(r && r.enabled === false); if (enabled) tick(); })
  .catch(() => tick());
