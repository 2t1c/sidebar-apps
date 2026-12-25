// Which voice reads, and the small decisions around the cloud voice on the iPad. Pure; the cloud
// voice's own logic (pieces, word timings, cache keys, cost) is the extension's CloudVoiceModel.
// - The Voice menu: "Cloud · <voice>" (the default when the server has cloud audio on) and
//   "Apple · <voice>" (free, offline). The choice is kept per device ("cloud" | "apple").
// - When a piece can't be had: retry once or not, and the short notice when Apple takes over.
// - The pieces kept on the iPad: an index of { url, size, at }, oldest out past the cap.
const NarrationModel = (() => {
  const CVM = () => (typeof CloudVoiceModel !== "undefined" ? CloudVoiceModel : require("../shared/cloud-voice-model.js"));
  const AEM = () => (typeof AudioExportModel !== "undefined" ? AudioExportModel : require("../shared/audio-export-model.js"));
  const SOURCE_KEY = "reader-narration-v1";

  // The server can make cloud audio: it said so, with a model and voices.
  const cloudReady = (info) => !!(info && info.enabled && info.model && Array.isArray(info.voices) && info.voices.length);
  // Cloud unless you chose Apple on this device, or the server has no cloud audio. Offline still
  // starts with the cloud voice: pieces heard before play from the iPad, the rest fall back.
  const source = (choice, info) => (choice !== "apple" && cloudReady(info) ? "cloud" : "apple");

  // The menu: cloud voices first (values "openrouter:<voice>", as in the extension), then Apple's.
  // apple: [{ value, label }] from the Narrator.
  function options(cloudVoices, apple) {
    const cloud = (cloudVoices || []).map((v) => ({ value: CVM().valueOf(v), label: `Cloud · ${AEM().orVoiceLabel(v)}`, group: "cloud" }));
    return cloud.concat((apple || []).map((v) => ({ value: v.value, label: `Apple · ${v.label}`, group: "apple" })));
  }
  // The menu value to show as chosen.
  function picked(src, cloudVoice, appleVoice, list) {
    const values = (list || []).map((o) => o.value);
    const want = src === "cloud" && cloudVoice ? CVM().valueOf(cloudVoice) : appleVoice || "";
    return values.includes(want) ? want : (list || []).find((o) => o.group === src)?.value || values[0] || "";
  }

  // Worth one more try? Not when the answer won't change (cap, credits, key, bad input, no key,
  // rate limit) or the iPad is offline; yes for a dropped connection or a busy server.
  const FINAL = ["invalid", "disabled", "over-cap", "credits", "key", "limited", "offline"];
  function retryable(status, code) {
    if (FINAL.includes(code)) return false;
    return status === 0 || status === 429 || status >= 500;
  }
  // The short notice when the Apple voice takes over.
  function notice(status, code) {
    const why = code === "over-cap" ? "Today's cloud voice limit is reached"
      : code === "credits" || status === 402 ? "OpenRouter credits are used up"
      : code === "key" ? "OpenRouter didn't accept the key"
      : code === "disabled" ? "The cloud voice isn't set up on the server"
      : code === "limited" || code === "busy" || status === 429 ? "The cloud voice is busy right now"
      : code === "offline" || status === 0 ? "You're offline"
      : "The cloud voice isn't available";
    return `${why} · using the Apple voice`;
  }

  // A piece kept (or played again): the index with it newest, and which urls to delete to fit.
  function remember(index, entry, cap) {
    const list = (Array.isArray(index) ? index : []).filter((e) => e && e.url !== entry.url).concat([entry]);
    const evict = CVM().evictions(list, cap);
    return { index: list.filter((e) => !evict.includes(e.url)), evict };
  }

  // The line under the Voice menu: "Cloud voice · about $0.04 today · ≈ $0.30/hr".
  function costLine(info) {
    if (!cloudReady(info)) return "";
    const parts = [CVM().usageText(info.liveToday || 0)];
    if (info.perMillion) parts.push(CVM().perHour(info.perMillion));
    return parts.join(" · ");
  }

  // How fast each voice really reads. The cloud voice and saved chapters are audio played faster with
  // the pitch kept (to 4×). Apple's voices: WebKit maps a Web Speech rate of 2 onto
  // AVSpeechUtteranceMaximumSpeechRate, so above 2× they read at that maximum (and the label says so).
  const MAX_RATE = 4, APPLE_MAX_RATE = 2;
  const clampRate = (rate) => Math.max(0.5, Math.min(MAX_RATE, Number(rate) || 1));
  const effectiveRate = (rate, src) => Math.min(clampRate(rate), src === "apple" ? APPLE_MAX_RATE : MAX_RATE);
  function rateLabel(rate, src) {
    const chosen = clampRate(rate), real = effectiveRate(rate, src);
    return real < chosen ? `${chosen}× (voice max ${real}×)` : `${chosen}×`;
  }
  // A saved chapter made at `speed` plays at rate / speed to sound like `rate`.
  const audioRate = (rate, speed) => Math.max(0.5, Math.min(MAX_RATE, clampRate(rate) / (Number(speed) || 1)));

  return { SOURCE_KEY, cloudReady, source, options, picked, retryable, notice, remember, costLine, MAX_RATE, APPLE_MAX_RATE, clampRate, effectiveRate, rateLabel, audioRate };
})();
if (typeof module !== "undefined") module.exports = NarrationModel;
