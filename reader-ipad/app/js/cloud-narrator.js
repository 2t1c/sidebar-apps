// Narration with a cloud voice (OpenRouter, through the server), played live. The same interface
// as Narrator, so the Reader switches between the two. A paragraph is read in pieces
// (CloudVoiceModel.piecesFrom: a short lead piece so sound starts fast, then ~600-character
// sentence groups); each piece is one MP3 from api/speech at speed 1, kept in Cache Storage
// (capped, oldest out) so heard parts replay free and offline, and the next two are fetched ahead.
// Everything plays on one <audio> element, which keeps going with the screen locked; the speed is
// its playbackRate. The word lit up is estimated from the time into the piece
// (CloudVoiceModel.wordTimings). A piece that can't be had after one retry sends "fail", and the
// Reader hands over to the Apple voice from there.
const CloudNarrator = (() => {
  const el = document.getElementById("r-cloud-el");
  const C = CloudVoiceModel;
  const INFO_KEY = "reader-cloud-info-v1", INDEX_KEY = "reader-cloud-index-v1";
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
  let info = read(INFO_KEY, null);     // the server's GET api/speech, kept for when it can't be reached
  let paragraphs = [], skips = [];
  let rate = 1, voiceName = "";
  let pos = { index: 0, charIndex: 0 };
  let playing = false;
  let gen = 0;                         // bumps on every stop/start, so an old piece arriving is ignored
  let allow = null;                    // a skipped range the listener chose to play
  let now = null;                      // the piece in the element: { my, index, pieces, k, start, words, marks }
  let ticker = null, lastReport = "";
  const ahead = new Map();             // cache key → promise of the piece's MP3, the last few asked for
  const handlers = { position() {}, state() {}, end() {}, fail() {}, spend() {} };

  const available = () => NarrationModel.cloudReady(info);
  const voices = (lang = "en") => C.menuVoices(info ? info.voices : [], lang);

  async function refresh() {
    try {
      const d = await Net.apiJson("api/speech");
      info = { enabled: !!d.enabled, model: d.model, voice: d.voice, voices: d.voices || [], perMillion: d.perMillion, liveToday: d.liveToday || 0, spentToday: d.spentToday || 0, dailyCap: d.dailyCap, day: d.day };
      write(INFO_KEY, info);
      handlers.spend(info);
    } catch {}
    return info;
  }
  // Today's spend comes back with every piece made.
  function spent(res) {
    const live = Number(res.headers.get("X-Live-Today")), total = Number(res.headers.get("X-Spent-Today"));
    if (!info || !Number.isFinite(live)) return;
    info = { ...info, liveToday: live, spentToday: Number.isFinite(total) ? total : info.spentToday };
    write(INFO_KEY, info);
    handlers.spend(info);
  }

  // ── Pieces: from Cache Storage, else from the server (one retry) ──
  const hasCaches = typeof caches !== "undefined";
  async function remember(key, size, cache) {
    const r = NarrationModel.remember(read(INDEX_KEY, []), { url: key, size, at: Date.now() }, C.CACHE_CAP);
    write(INDEX_KEY, r.index);
    for (const url of r.evict) await cache.delete(url).catch(() => {});
  }
  async function fetchPiece(key, text, voice) {
    const cache = hasCaches ? await caches.open(C.CACHE).catch(() => null) : null;
    const hit = cache && (await cache.match(key).catch(() => null));
    if (hit) { const blob = await hit.blob(); remember(key, blob.size, cache); return blob; }
    for (let attempt = 0; ; attempt++) {
      let error;
      try {
        const res = await Net.api("api/speech", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, voice }) });
        if (res.ok) {
          const blob = await res.blob();
          spent(res);
          if (cache) cache.put(key, new Response(blob, { headers: { "Content-Type": "audio/mpeg" } })).then(() => remember(key, blob.size, cache)).catch(() => {});
          return blob;
        }
        let data = {};
        try { data = await res.json(); } catch {}
        error = Object.assign(new Error(data.error || `The server answered ${res.status}.`), { status: res.status, code: data.code || "" });
      } catch (e) {
        error = Object.assign(new Error(e && e.message ? e.message : "Couldn't reach the server."), { status: 0, code: navigator.onLine === false ? "offline" : "network" });
      }
      if (attempt >= 1 || !NarrationModel.retryable(error.status, error.code)) throw error;
      await new Promise((r) => setTimeout(r, 700));
    }
  }
  async function piece(text) {
    const voice = voiceName, key = await C.cacheKey(info.model, voice, text);
    if (!ahead.has(key)) {
      const p = fetchPiece(key, text, voice);
      ahead.set(key, p);
      p.catch(() => ahead.delete(key));
      while (ahead.size > 6) ahead.delete(ahead.keys().next().value);
    }
    return ahead.get(key);
  }

  // ── Playing ──
  // iPadOS lets an <audio> element start later (after a fetch, or with the screen locked) once it
  // has played in a tap. A moment of silence, started right in the tap, does that.
  const SILENCE = (() => {
    const frame = new Uint8Array(417); // one MPEG-1 Layer III frame, 128 kbps, 44.1 kHz, mono, all silent
    frame.set([0xff, 0xfb, 0x90, 0xc0]);
    const out = new Uint8Array(frame.length * 4);
    for (let i = 0; i < 4; i++) out.set(frame, i * frame.length);
    return out;
  })();
  let primed = false;
  function prime() {
    if (primed) return;
    primed = true;
    try { setSrc(new Blob([SILENCE], { type: "audio/mpeg" })); el.play().catch((e) => { if (e && e.name === "NotAllowedError") primed = false; }); } catch { primed = false; }
  }
  function setSrc(blob) {
    const old = el.src;
    el.src = URL.createObjectURL(blob);
    if (old && old.startsWith("blob:")) URL.revokeObjectURL(old);
  }
  function applyRate() {
    el.defaultPlaybackRate = rate;
    el.playbackRate = rate;
    el.preservesPitch = true;
    if ("webkitPreservesPitch" in el) el.webkitPreservesPitch = true;
  }

  function load(book) {
    stop();
    paragraphs = book.paragraphs || [];
    skips = book.skips || [];
    pos = { index: 0, charIndex: 0 };
  }

  function stop() {
    gen++;
    stopTick();
    now = null;
    if (!el.paused) el.pause();
    if (playing) { playing = false; handlers.state(false); }
  }

  // Play from a paragraph and character. A start inside skipped back matter plays that section.
  function play(index, charIndex = 0) {
    if (!available() || !paragraphs.length) return false;
    stop();
    prime();
    const at = Math.max(0, Math.min(index, paragraphs.length - 1));
    allow = ListenModel.skipAt(skips, at);
    pos = { index: at, charIndex: Math.max(0, charIndex) };
    playing = true;
    handlers.state(true);
    startParagraph(gen, at, pos.charIndex, true);
    return true;
  }
  function pause() {
    if (!playing) return;
    playing = false;
    el.pause();
    stopTick();
    handlers.state(false);
  }
  // Resuming goes on from the exact word; if nothing is loaded (it was still arriving, or you moved),
  // it starts again from the place.
  function resume() {
    if (!now || now.my !== gen || el.ended) return play(pos.index, pos.charIndex);
    playing = true;
    handlers.state(true);
    applyRate();
    el.play().then(tick).catch((e) => { if (e && e.name === "NotAllowedError") pause(); else fail(e); });
    return true;
  }
  const toggle = () => (playing ? pause() : resume());

  function startParagraph(my, index, from, first) {
    const pieces = C.piecesFrom(paragraphs[index] || "", from, first);
    if (!pieces.length) { advance(my, index); return; }
    playPiece(my, index, pieces, 0);
  }

  async function playPiece(my, index, pieces, k) {
    const p = pieces[k];
    const wanted = piece(p.text);
    for (const u of C.upcoming({ paragraphs, skips, allow }, index, pieces, k, 2)) piece(u.piece.text).catch(() => {});
    let blob;
    try { blob = await wanted; } catch (error) { if (my === gen) fail(error); return; }
    if (my !== gen) return;
    const words = C.wordTimings(p.text);
    now = { my, index, pieces, k, start: p.start, words, marks: words.map((w) => w.at) };
    setSrc(blob);
    applyRate();
    report(index, p.start, 0, false);
    if (!playing) return; // paused while it arrived: resume plays it
    try { await el.play(); }
    catch (error) {
      if (my !== gen || error.name === "AbortError") return;
      if (error.name === "NotAllowedError") { pause(); return; } // needs a tap: the play button shows Play
      fail(error);
      return;
    }
    applyRate();
    tick();
  }

  el.addEventListener("ended", () => {
    if (!now || now.my !== gen) return;
    const { my, index, pieces, k } = now;
    stopTick();
    now = null;
    if (k + 1 < pieces.length) { pos = { index, charIndex: pieces[k + 1].start }; playPiece(my, index, pieces, k + 1); }
    else advance(my, index);
  });
  el.addEventListener("error", () => {
    if (now && now.my === gen && playing) fail(Object.assign(new Error("This piece of audio couldn't be played."), { status: -2, code: "audio" }));
  });

  function advance(my, index) {
    if (my !== gen) return;
    const next = ListenModel.nextReadable(skips, index + 1, paragraphs.length, allow);
    if (next >= paragraphs.length) { stop(); pos = { index: paragraphs.length - 1, charIndex: 0 }; handlers.end(); return; }
    pos = { index: next, charIndex: 0 };
    handlers.position(next, 0, 0, false);
    startParagraph(my, next, 0, false);
  }

  // The word being spoken, from the time into the piece, ten times a second.
  function report(index, charIndex, length, word) {
    pos = { index, charIndex };
    const key = `${index}:${charIndex}:${word}`;
    if (key === lastReport) return;
    lastReport = key;
    handlers.position(index, charIndex, length, word);
  }
  function tick() {
    stopTick();
    ticker = setInterval(() => {
      if (!now || now.my !== gen || el.paused || !el.duration || !Number.isFinite(el.duration)) return;
      const w = now.words[C.wordAt(now.marks, el.currentTime / el.duration)];
      if (w) report(now.index, now.start + w.start, w.length, true);
    }, 100);
  }
  function stopTick() { clearInterval(ticker); ticker = null; }

  function fail(error) {
    const at = { ...pos };
    stop();
    handlers.fail({ status: error && Number.isFinite(error.status) ? error.status : -2, code: (error && error.code) || "", message: (error && error.message) || "", at });
  }

  // ±seconds, by characters at this speed; inside the piece playing it just seeks, otherwise it
  // starts again at a sentence start there.
  function skip(seconds) {
    const weights = ListenModel.weightsOf({ lengths: paragraphs.map((p) => p.length), skips });
    const offset = ListenModel.offsetIn(weights, pos.index, pos.charIndex) + ListenModel.charsFor(seconds, rate);
    const at = ListenModel.locateIn(weights, Math.max(0, offset));
    const p = now && now.my === gen ? now.pieces[now.k] : null;
    if (p && at.index === now.index && at.charIndex >= p.start && at.charIndex < p.end && el.duration) {
      el.currentTime = C.fractionAt(now.words, at.charIndex - p.start) * el.duration;
      report(at.index, at.charIndex, 0, false);
      return;
    }
    const charIndex = ListenModel.resumeOffset(paragraphs[at.index] || "", at.charIndex);
    if (playing) play(at.index, charIndex); else { gen++; now = null; pos = { index: at.index, charIndex }; handlers.position(at.index, charIndex, 0, false); }
  }

  function setRate(r) { rate = r; applyRate(); }
  function setVoice(name) {
    if ((name || "") === voiceName) return;
    voiceName = name || "";
    if (playing) play(pos.index, ListenModel.resumeOffset(paragraphs[pos.index] || "", pos.charIndex));
    else { gen++; now = null; }
  }
  function seekTo(index, charIndex = 0) { if (playing) play(index, charIndex); else { gen++; now = null; pos = { index, charIndex }; } }

  return {
    load, play, pause, toggle, stop, skip, setRate, setVoice, seekTo, voices, refresh,
    on(name, fn) { handlers[name] = fn; },
    get available() { return available(); }, get info() { return info; }, get voice() { return voiceName; },
    get playing() { return playing; }, get position() { return { ...pos }; }, get rate() { return rate; }, element: el,
  };
})();
