// The worker's side of the saved place (listen-player.js) while it is still starting: no browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

test("a place from the iPad that arrives while the worker restores a paused session moves that session", async () => {
  const listeners = { addListener() {}, removeListener() {} };
  const item = { id: "b", source: "file", kind: "txt", status: "next", index: 1, charIndex: 0, placeAt: 10, lengths: Array(80).fill(9) };
  let wake; const asleep = new Promise((r) => { wake = r; });
  const saved = { id: "b", source: "file", title: "B", index: 1, charIndex: 0, skips: [], rate: 1, savedAt: 20 };
  const event = new Proxy({}, { get: () => listeners });
  const ctx = {
    console, URL, Date, Math, JSON, setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; }, clearTimeout, setInterval: () => 0, clearInterval() {},
    ListenModel: require("./listen-model.js"), CloudVoiceModel: require("./cloud-voice-model.js"),
    BookStore: { get: async () => ({ id: "b", paragraphs: Array.from({ length: 80 }, () => "Some text") }), ids: async () => [] },
    chrome: {
      runtime: { sendMessage: async () => {}, getURL: (p) => `chrome-extension://x/${p}`, onMessage: listeners },
      storage: { local: { get: async (k) => (k === "listen_queue_v1" ? { [k]: [item] } : {}), set: async () => {} }, session: { get: () => asleep.then(() => ({ listen_session_v1: saved })), set: async () => {}, remove: async () => {} }, onChanged: listeners },
      tabs: { query: async () => [], sendMessage: async () => {}, onUpdated: listeners, onRemoved: listeners, onActivated: listeners }, windows: event, scripting: { executeScript: async () => [] },
      tts: { stop() {}, getVoices: (f) => f([]), isSpeaking: (f) => f(false) }, alarms: { create() {}, clear: async () => {}, onAlarm: listeners },
    },
  };
  ctx.self = ctx; vm.createContext(ctx);
  vm.runInContext(`${readFileSync(join(__dirname, "listen-player.js"), "utf8")}\nthis.Listen = Listen;`, ctx);
  ctx.Listen.init({});
  const moved = ctx.Listen.pausedAt("b", { index: 60, charIndex: 4 }, 30);
  wake(); await moved; await new Promise((r) => setTimeout(r, 50));
  const s = ctx.Listen.state();
  assert.deepEqual([s.id, s.index, s.charIndex, s.playing], ["b", 60, 4, false]);
});
