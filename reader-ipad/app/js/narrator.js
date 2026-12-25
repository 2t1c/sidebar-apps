// Narration with the device's own voices (speechSynthesis): one paragraph at a time, in chunks the
// engine handles well (ListenModel.splitChunks), reporting the word being spoken. Voices that send
// word events (most Apple voices) give an exact highlight; for those that don't, the word is
// estimated from time and speed (ListenModel.estimateWord), like the sidebar does.
const Narrator = (() => {
  const synth = typeof speechSynthesis !== "undefined" ? speechSynthesis : null;
  let paragraphs = [], skips = [], lang = "en";
  let rate = 1, voiceName = "";
  let pos = { index: 0, charIndex: 0 };
  let playing = false;
  let gen = 0;               // bumps on every stop/start, so events from an old utterance are ignored
  let allow = null;          // a skipped range the listener chose to play (played, not stepped over)
  let estimateTimer = null;
  const handlers = { position() {}, state() {}, end() {} };

  // Better voices first: Premium, then Enhanced, then the known good ones, then the rest.
  const quality = (v) => (/premium/i.test(v.name) ? 0 : /enhanced/i.test(v.name) ? 1 : /^(Ava|Zoe|Evan|Nathan|Samantha|Allison|Susan|Tom|Daniel|Karen|Moira|Serena|Linh)\b/.test(v.name) ? 2 : /Natural|Neural|Online/.test(v.name) ? 1.5 : 3);
  function voices(forLang = lang) {
    if (!synth) return [];
    const base = (l) => String(l || "").toLowerCase().split(/[-_]/)[0];
    return synth.getVoices().filter((v) => base(v.lang) === base(forLang))
      .sort((a, b) => quality(a) - quality(b) || (b.lang === "en-US") - (a.lang === "en-US") || a.name.localeCompare(b.name));
  }
  function voice() {
    const list = voices();
    return list.find((v) => v.name === voiceName) || list[0] || null;
  }
  const label = (v) => `${v.name} · ${v.lang}`;

  function load(book) {
    stop();
    paragraphs = book.paragraphs || [];
    skips = book.skips || [];
    lang = book.lang || "en";
    pos = { index: 0, charIndex: 0 };
  }

  function stop() {
    gen++;
    clearInterval(estimateTimer);
    if (synth && (synth.speaking || synth.pending)) synth.cancel();
    if (playing) { playing = false; handlers.state(false); }
  }

  // Play from a paragraph and character. A start inside skipped back matter plays that section.
  function play(index, charIndex = 0) {
    if (!synth || !paragraphs.length) return false;
    stop();
    const at = Math.max(0, Math.min(index, paragraphs.length - 1));
    allow = ListenModel.skipAt(skips, at);
    pos = { index: at, charIndex: Math.max(0, charIndex) };
    playing = true;
    handlers.state(true);
    const my = gen;
    // Safari sometimes drops a speak() made right after cancel(); a tick later is reliable.
    setTimeout(() => speakParagraph(my), 30);
    return true;
  }
  // Pausing keeps the start of the sentence, so resuming never begins mid-sentence.
  function pause() {
    const text = paragraphs[pos.index] || "";
    pos = { index: pos.index, charIndex: ListenModel.resumeOffset(text, pos.charIndex) };
    stop();
  }
  const toggle = () => (playing ? pause() : play(pos.index, pos.charIndex));

  function speakParagraph(my) {
    if (my !== gen) return;
    const text = paragraphs[pos.index] || "";
    const from = Math.min(pos.charIndex, text.length);
    const chunks = ListenModel.splitChunks(text.slice(from)).map((c) => ({ text: c.text, start: c.start + from }));
    if (!chunks.length) { advance(my); return; }
    speakChunk(my, chunks, 0);
  }

  function speakChunk(my, chunks, k) {
    if (my !== gen) return;
    const c = chunks[k];
    const u = new SpeechSynthesisUtterance(c.text);
    const v = voice();
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = lang;
    u.rate = rate;
    let words = false, started = 0;
    const report = (charIndex, length, word) => { pos = { index: pos.index, charIndex }; handlers.position(pos.index, charIndex, length, word); };
    u.onstart = () => {
      if (my !== gen) return;
      started = performance.now();
      report(c.start, 0, false);
      clearInterval(estimateTimer);
      // No word events after a moment: estimate the word from the time spoken.
      estimateTimer = setInterval(() => {
        if (my !== gen || words || performance.now() - started < 700) return;
        const at = ListenModel.estimateWord(c.text, 0, performance.now() - started, rate, c.text.length);
        report(c.start + at, 0, true);
      }, 250);
    };
    u.onboundary = (e) => {
      if (my !== gen || (e.name && e.name !== "word")) return;
      words = true;
      report(c.start + e.charIndex, e.charLength || 0, true);
    };
    u.onend = () => {
      clearInterval(estimateTimer);
      if (my !== gen) return;
      if (k + 1 < chunks.length) speakChunk(my, chunks, k + 1);
      else advance(my);
    };
    u.onerror = (e) => {
      clearInterval(estimateTimer);
      if (my !== gen || e.error === "interrupted" || e.error === "canceled") return;
      stop();
    };
    synth.speak(u);
  }

  function advance(my) {
    const next = ListenModel.nextReadable(skips, pos.index + 1, paragraphs.length, allow);
    if (next >= paragraphs.length) { stop(); pos = { index: paragraphs.length - 1, charIndex: 0 }; handlers.end(); return; }
    pos = { index: next, charIndex: 0 };
    handlers.position(next, 0, 0, false);
    speakParagraph(my);
  }

  // ±seconds, by characters at this speed; lands on a sentence start.
  function skip(seconds) {
    const weights = ListenModel.weightsOf({ lengths: paragraphs.map((p) => p.length), skips });
    const offset = ListenModel.offsetIn(weights, pos.index, pos.charIndex) + ListenModel.charsFor(seconds, rate);
    const at = ListenModel.locateIn(weights, Math.max(0, offset));
    const charIndex = ListenModel.resumeOffset(paragraphs[at.index] || "", at.charIndex);
    if (playing) play(at.index, charIndex); else { pos = { index: at.index, charIndex }; handlers.position(at.index, charIndex, 0, false); }
  }

  // iPadOS speaks only after a tap. When the cloud voice starts (its sound arrives later), a silent
  // space is spoken in the tap, so this voice can take over later without one.
  let primed = false;
  function prime() {
    if (!synth || primed) return;
    primed = true;
    try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; synth.speak(u); } catch {}
  }

  // Apple's voices stop at 2× (NarrationModel.effectiveRate); the word estimate uses the same speed.
  function setRate(r) { rate = NarrationModel.effectiveRate(r, "apple"); if (playing) { const text = paragraphs[pos.index] || ""; play(pos.index, ListenModel.resumeOffset(text, pos.charIndex)); } }
  function setVoice(name) { voiceName = name || ""; if (playing) pause(), play(pos.index, pos.charIndex); }
  function seekTo(index, charIndex = 0) { if (playing) play(index, charIndex); else pos = { index, charIndex }; }

  return {
    available: !!synth, load, play, pause, toggle, stop, skip, setRate, setVoice, seekTo, voices, voice, label, prime,
    on(name, fn) { handlers[name] = fn; },
    get playing() { return playing; }, get position() { return { ...pos }; }, get rate() { return rate; },
  };
})();
