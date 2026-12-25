// Silent speech for automated tests only. A test profile sets chrome.storage.local
// "dev_silent_tts" to true; this then swaps chrome.tts for a stand-in that keeps real timing
// (start, one word event per word, end) but makes no sound, and it survives worker restarts.
// For everyone else the flag is never set and nothing changes.
function installSilentTts() {
  if (globalThis.__silentTts) return true;
  const real = chrome.tts;
  let timers = [], speaking = false, paused = null, current = null;
  // Like the real engine: a new utterance or stop() interrupts the one still speaking.
  const clear = () => { timers.forEach(clearTimeout); timers = []; const c = current; current = null; if (c) c({ type: "interrupted" }); };
  const stand = {
    getVoices: real.getVoices.bind(real),
    isSpeaking: (cb) => { const v = speaking; if (cb) cb(v); return Promise.resolve(v); },
    stop: () => { clear(); speaking = false; paused = null; },
    pause: () => {}, resume: () => {},
    speak(text, options = {}, cb) {
      clear(); speaking = true;
      const on = options.onEvent || (() => {});
      current = on;
      const perWord = 60000 / 170 / Math.max(0.1, options.rate || 1);
      const words = [...String(text).matchAll(/\S+/g)];
      // Real voices take a moment to start (the online ones about half a second).
      let t = 500;
      timers.push(setTimeout(() => on({ type: "start", charIndex: 0 }), t));
      for (const m of words) { const at = t; timers.push(setTimeout(() => on({ type: "word", charIndex: m.index, length: m[0].length }), at)); t += perWord * Math.max(0.6, m[0].length / 5); }
      timers.push(setTimeout(() => { speaking = false; current = null; on({ type: "end", charIndex: String(text).length }); }, t + 50));
      if (cb) cb();
      return Promise.resolve();
    },
  };
  try { Object.defineProperty(chrome, "tts", { value: stand, configurable: true }); } catch { Object.assign(chrome.tts, stand); }
  globalThis.__silentTts = chrome.tts === stand || chrome.tts.speak === stand.speak;
  return globalThis.__silentTts;
}
chrome.storage.local.get("dev_silent_tts").then((d) => { if (d && d.dev_silent_tts === true) installSilentTts(); }).catch(() => {});
