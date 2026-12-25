// Listen, worker side: reads articles aloud with chrome.tts (Edge's free "Online (Natural)" voices)
// or a cloud voice (OpenRouter speech, played by the offscreen page), one paragraph at a time, and
// keeps the Listen-later queue. Imported by background.js.
const Listen = (() => {
  const SESSION_KEY = "listen_session_v1";   // storage.session: where playback was, for a worker restart
  let session = null;   // { id, source, url, title, site, lang, paragraphs, index, charIndex, playing, tabId, windowId, voiceName, rate, error }
  let generation = 0;   // bumps on every stop/skip so late speech events from old requests are ignored
  let keepAlive = null;
  let isPanelOpen = () => false;
  let ensureMediaHost = () => Promise.resolve(); // the offscreen page that holds the media session
  let saveTimer = null;
  let lastTick = 0;
  let lastQueueSave = 0;
  let seekCount = Date.now(); // explicit moves are numbered across sessions, so a page never mistakes a new one for an old one
  const READER = () => chrome.runtime.getURL("reader.html");
  const isFile = (s = session) => !!(s && s.source === "file");
  // Shown in the Reader: a book always, a web article when you play it there (session.reader). The
  // Reader is an extension page: it hears runtime messages, never tab messages.
  const inReader = (s = session) => !!(s && (s.source === "file" || s.reader));

  async function settings() {
    const d = await chrome.storage.local.get(ListenModel.SETTINGS_KEY).catch(() => ({}));
    return { rate: 1, voices: {}, ...(d[ListenModel.SETTINGS_KEY] || {}) };
  }
  async function saveSettings(patch) {
    const next = { ...(await settings()), ...patch };
    await chrome.storage.local.set({ [ListenModel.SETTINGS_KEY]: next }).catch(saveFailed);
    return next;
  }
  // A write the browser refused (usually a full disk or quota). Say so, at most once a minute, so
  // nobody loses their place silently; what's in memory stays as it is and the next save retries.
  let saveFailedAt = 0;
  function saveFailed(error) {
    console.warn("Listen: couldn't save", error);
    if (Date.now() - saveFailedAt < 60000) return;
    saveFailedAt = Date.now();
    const full = /quota|full|space|exceeded/i.test(String(error && error.message || error));
    toast(full ? "Couldn't save your place — storage is full" : "Couldn't save your place");
  }
  const toast = (text) => chrome.runtime.sendMessage({ type: "listenToast", text }).catch(() => {});
  async function readQueue() {
    const d = await chrome.storage.local.get(ListenModel.QUEUE_KEY).catch(() => ({}));
    return Array.isArray(d[ListenModel.QUEUE_KEY]) ? d[ListenModel.QUEUE_KEY] : [];
  }
  async function writeQueue(queue) {
    const kept = ListenModel.prune(queue);
    try { await chrome.storage.local.set({ [ListenModel.QUEUE_KEY]: kept }); }
    catch (error) { saveFailed(error); throw error; } // the caller's change didn't happen
    return kept;
  }
  // A book's text, and an article's saved copy, live in IndexedDB; once the queue item is gone for good
  // (removed, cleared, or pruned as an old finished article; not while in Recently removed), so is the
  // stored text. IndexedDB can be briefly unavailable (a closed connection): log it and try once more.
  // Its highlights go at the same moment (kept while it's in Recently removed, so Restore brings them back).
  // iPad sync then deletes an article it sent (ReaderSync.gone).
  function dropBooks(before, after, alsoKeep = []) {
    const gone = ListenModel.droppedIds(before, after, alsoKeep);
    if (gone.length && typeof ReaderSync !== "undefined") ReaderSync.gone(gone);
    if (gone.length && typeof OfflineAudio !== "undefined") OfflineAudio.drop(gone); // its downloaded audio too
    for (const id of gone) {
      BookStore.remove(id).catch((error) => {
        console.warn("Listen: couldn't remove stored text", id, error);
        setTimeout(() => BookStore.remove(id).catch((again) => console.warn("Listen: stored text still not removed", id, again)), 5000);
      });
      HighlightStore.removeItem(id).catch((error) => {
        console.warn("Listen: couldn't remove highlights", id, error);
        setTimeout(() => HighlightStore.removeItem(id).catch(() => {}), 5000);
      });
    }
  }
  // Every queue change runs here, one at a time, on a fresh read, so concurrent edits never undo each other.
  let queueChain = Promise.resolve();
  function mutateQueue(change) {
    const run = queueChain.then(async () => {
      const queue = await readQueue();
      const next = await change(queue);
      if (Array.isArray(next)) dropBooks(queue, await writeQueue(next));
      return next || queue;
    });
    queueChain = run.catch(() => {});
    return run;
  }
  // Recently removed books (listen_removed_v1): [{ id, item, at, removedAt }]. Changed together with
  // the queue, in one write and on the same chain, so a book is always in exactly one of the two.
  async function readRemoved() {
    const d = await chrome.storage.local.get(ListenModel.REMOVED_KEY).catch(() => ({}));
    return Array.isArray(d[ListenModel.REMOVED_KEY]) ? d[ListenModel.REMOVED_KEY] : [];
  }
  // change({ queue, removed }) → { queue, removed } or null (nothing to write). Books in neither list
  // afterwards are deleted from IndexedDB.
  function mutateLibrary(change) {
    const run = queueChain.then(async () => {
      const [queue, removed] = await Promise.all([readQueue(), readRemoved()]);
      const next = await change({ queue, removed });
      if (!next) return { queue, removed };
      const kept = ListenModel.prune(next.queue);
      try { await chrome.storage.local.set({ [ListenModel.QUEUE_KEY]: kept, [ListenModel.REMOVED_KEY]: next.removed }); }
      catch (error) { saveFailed(error); throw error; }
      dropBooks([...queue, ...removed.map((r) => r.item).filter(Boolean)], kept, next.removed.map((r) => r.id));
      return { queue: kept, removed: next.removed };
    });
    queueChain = run.catch(() => {});
    return run;
  }
  // Books removed more than 30 days ago are deleted for good (on worker start and once a day).
  function purgeRemoved(now = Date.now()) {
    return mutateLibrary(({ queue, removed }) => {
      const { keep, expired } = ListenModel.purgeBin(removed, now);
      return expired.length ? { queue, removed: keep } : null;
    });
  }
  const voices = () => new Promise((resolve) => chrome.tts.getVoices((list) => resolve(list || [])));

  // Paragraph lengths for timing, with a book's skipped back matter at 0. Cached with their total,
  // so the once-a-second state costs a short loop, not a pass over the whole book's text.
  function weights() {
    if (!session.weights || session.weights.length !== session.paragraphs.length) {
      session.weights = ListenModel.weightsOf({ paragraphs: session.paragraphs, skips: session.skips });
      session.weightSum = ListenModel.weightTotal(session.weights);
    }
    return session.weights;
  }

  // ── Listening stats: actual speaking time, per day (listen_stats_v1) ──
  let stats = null;          // { days: { "YYYY-MM-DD": ms } }, loaded at start
  let statsFrom = null;      // when the voice started speaking, while it speaks
  let statsSavedAt = 0;
  let statsLoaded = false;   // never save over the stored days before they are read
  // Listening per item too (listen_items_v1, reading-stats-model.js), for the Reading dashboard.
  const RS = typeof ReadingStatsModel !== "undefined" ? ReadingStatsModel : null;
  let itemStats = null;
  async function loadStats() {
    const d = await chrome.storage.local.get([ListenModel.STATS_KEY, ...(RS ? [RS.LISTEN_ITEMS_KEY] : [])]).catch(() => ({}));
    if (RS) itemStats = d[RS.LISTEN_ITEMS_KEY] || { days: {} };
    const saved = d[ListenModel.STATS_KEY] || { days: {} };
    // Time counted before the load finished is added on top.
    const days = { ...saved.days };
    for (const [k, v] of Object.entries((stats && stats.days) || {})) days[k] = (days[k] || 0) + v;
    stats = { days };
    statsLoaded = true;
  }
  // Called while speaking (on) and whenever playback stops (off). Saved every 15 s and on stop.
  function countListening(on) {
    const now = Date.now();
    if (statsFrom !== null) stats = ListenModel.addListened(stats, statsFrom, now);
    if (statsFrom !== null && RS && itemStats && session && session.id) itemStats = RS.addListenSpan(itemStats, session.id, statsFrom, now);
    statsFrom = on ? now : null;
    if (statsLoaded && stats && (!on || now - statsSavedAt > 15000)) {
      statsSavedAt = now;
      chrome.storage.local.set({ [ListenModel.STATS_KEY]: stats, ...(RS && itemStats ? { [RS.LISTEN_ITEMS_KEY]: itemStats } : {}) }).catch(() => {});
    }
  }
  function listenedNow() {
    const now = Date.now();
    return ListenModel.listened(statsFrom !== null ? ListenModel.addListened(stats, statsFrom, now) : stats, now);
  }

  // ── Sleep timer ──
  // Minutes (counting only while playing) or the end of this chapter. When time is up the voice
  // finishes its sentence, then pauses there with the place saved. (chrome.tts can't fade out.)
  let sleepTimer = null;     // ListenModel.sleepTimer(...) plus { choice }
  let sleepStop = null;      // armed when time is up: { index, end, at }, stop once the sentence ends
  let sleepTicker = null;
  function setSleep(choice) {
    const t = ListenModel.sleepTimer(choice, !!(session && session.playing));
    sleepTimer = t ? { ...t, choice } : null;
    sleepStop = null;
    clearInterval(sleepTicker);
    sleepTicker = sleepTimer && sleepTimer.kind === "time" ? setInterval(sleepCheck, 1000) : null;
    if (session) broadcast(false);
  }
  function sleepCheck() {
    if (!sleepTimer) { clearInterval(sleepTicker); return; }
    if (!session || !session.playing) return;
    if (!sleepStop && ListenModel.sleepLeft(sleepTimer) <= 0) {
      const text = session.paragraphs[session.index] || "";
      sleepStop = { index: session.index, end: ListenModel.sentenceBounds(text, session.charIndex)[1], at: Date.now() };
    }
    // A voice that sends no events still stops: at most 30 s after the time is up.
    if (sleepStop && Date.now() - sleepStop.at > 30000) sleepPause(session.index, session.charIndex);
  }
  // Pause at a sentence boundary; resume starts with the next sentence.
  function sleepPause(index, charIndex) {
    if (!session) return;
    sleepTimer = null; sleepStop = null; clearInterval(sleepTicker);
    session.index = index; session.charIndex = Math.max(0, charIndex); session.placeAt = Date.now();
    session.playing = false;
    generation++; clearInterval(estimateTimer); stopVoices(); setKeepAlive(false);
    broadcast(false);
    toast("Sleep timer ended. Paused here.");
  }
  function sleepState() {
    if (!sleepTimer) return null;
    const left = ListenModel.sleepLeft(sleepTimer);
    return { kind: sleepTimer.kind, choice: sleepTimer.choice, left: left === null ? null : Math.ceil(left / 1000) };
  }

  // ── Copywork: play one passage (or one sentence), then pause; or loop it ──
  // playAt with passage: { to: { index, charIndex }, loop, rate }. The voice stops at `to` (the device
  // voice is handed only the text up to there), then pauses and says so (listenPassageEnd); with loop
  // it starts the passage again after a breath. `rate` (e.g. 0.75) applies to the passage only, so
  // your usual speed isn't changed. Any other move (skip, next, a new item) ends the passage.
  let passageStop = null;    // { id, from, to, loop, rate }
  const inPassage = (s = session) => !!(passageStop && s && s.id === passageStop.id);
  const pastPassage = (index, charIndex) => inPassage() && (index > passageStop.to.index || (index === passageStop.to.index && charIndex >= passageStop.to.charIndex));
  function passageEnd() {
    const p = passageStop;
    if (!session || !p) return;
    generation++; clearInterval(estimateTimer); stopVoices();
    chrome.runtime.sendMessage({ type: "listenPassageEnd", id: session.id, loop: !!p.loop }).catch(() => {});
    if (p.loop && session.playing) {
      session.index = p.from.index; session.charIndex = p.from.charIndex; session.error = ""; moved();
      broadcast();
      setTimeout(() => { if (session && session.playing && passageStop === p) speak(); }, 700);
      return;
    }
    passageStop = null;
    // Paused on the passage's last character, so its sentence stays marked (not the next one).
    session.index = p.to.index; session.charIndex = Math.max(0, p.to.charIndex - 1); session.placeAt = Date.now();
    session.playing = false;
    setKeepAlive(false);
    broadcast(false);
  }

  // The speed the voice really reads at (a natural Edge voice stops at 2×); all time math uses it.
  const pace = (s = session) => (s ? ListenModel.effectiveRate(inPassage(s) && passageStop.rate ? passageStop.rate : s.rate, s.voiceName, CloudVoiceModel.isCloud(s.voiceName)) : 1);

  function publicState() {
    if (!session) return null;
    // One pass over the cached weights gives every time readout (no text is joined or split).
    const w = weights();
    const elapsed = ListenModel.secondsFor(ListenModel.offsetIn(w, session.index, session.charIndex), pace());
    const duration = ListenModel.secondsFor(session.weightSum, pace());
    const listenedTime = listenedNow();
    return {
      id: session.id, source: session.source || "web", url: session.url, title: session.title, site: session.site, lang: session.lang,
      index: session.index, charIndex: session.charIndex, total: session.paragraphs.length, playing: session.playing,
      seek: session.seek || 0, // bumps on every skip, seek or jump: pages scroll to it even if you scrolled away
      following: session.following !== false, tabId: session.tabId, hasToc: (session.toc || []).length >= 2,
      // Started from the saved place: the sidebar offers "Start from the beginning" (the page, briefly).
      resumed: !!session.resumed, resumedRecently: !!session.resumed && Date.now() - (session.resumedAt || 0) < 20000,
      rate: session.rate, voiceName: session.voiceName, error: session.error || "",
      effectiveRate: pace(), rateLabel: ListenModel.rateLabel(session.rate, session.voiceName, CloudVoiceModel.isCloud(session.voiceName)),
      paragraph: (session.paragraphs[session.index] || "").slice(0, 280),
      minutesLeft: Math.max(0, Math.ceil((duration - elapsed) / 60)),
      elapsed, duration,
      chapterLeft: ListenModel.chapterLeft(w, session.toc, session.index, session.charIndex, pace()),
      sleep: sleepState(),
      listenedToday: listenedTime.today, listenedWeek: listenedTime.week,
      cloud: CloudVoiceModel.isCloud(session.voiceName) ? { today: cloudToday() } : null,
      passage: inPassage() ? { loop: !!passageStop.loop, rate: passageStop.rate || null } : null, // Copywork
    };
  }

  // ── Media keys, AirPods and macOS Now Playing ──
  // chrome.tts makes no media session, so the offscreen page (offscreen-media.js) holds one with a
  // silent looping <audio> while something is loaded, and sends the keys back as listenMediaAction.
  let mediaKey = "";
  function mediaState() {
    const s = session;
    if (!s || !s.paragraphs.length || (s.error && !s.paragraphs[0])) return null;
    const section = (s.toc || []).length ? ListenModel.sectionAt(s.toc, s.index) : null;
    const book = isFile(s);
    const w = weights();
    return {
      playing: !!s.playing, id: s.id,
      title: book && section ? section.title : s.title,
      artist: book ? s.author || s.site || "" : s.site || "",
      album: book && section ? s.title : "",
      cover: book && s.cover ? { id: s.id, path: s.cover } : null,
      duration: ListenModel.secondsFor(s.weightSum, pace(s)),
      position: ListenModel.secondsFor(ListenModel.offsetIn(w, s.index, s.charIndex), pace(s)),
    };
  }
  function mediaUpdate() {
    const state = mediaState();
    // Now Playing moves the time along by itself; send again when something else changes, or every 5 s.
    const key = state ? JSON.stringify({ ...state, position: Math.floor(state.position / 5) }) : "";
    if (key === mediaKey) return;
    const first = !mediaKey && state;
    mediaKey = key;
    const send = () => chrome.runtime.sendMessage({ type: "listenMedia", state }).catch(() => {});
    if (first) ensureMediaHost().then(send, send); else send();
  }
  let prevTapTimer = null;
  function mediaAction(action, value) {
    if (!session) return;
    if (action === "play") { if (!session.playing) toggle(); return; }
    if (action === "pause" || action === "stop") { if (session.playing) toggle(); return; }
    if (action === "nexttrack" || action === "seekforward") return command("skip", 15);
    if (action === "seekbackward") return command("skip", -15);
    if (action === "previoustrack") {
      // One press: back 15 seconds. Two quick presses: the previous section (like a music player).
      if (prevTapTimer) { clearTimeout(prevTapTimer); prevTapTimer = null; return command("prev"); }
      prevTapTimer = setTimeout(() => { prevTapTimer = null; command("skip", -15); }, 400);
      return;
    }
    if (action === "seekto") {
      const d = ListenModel.secondsFor(session.weightSum || 0, pace());
      if (d > 0 && Number.isFinite(Number(value))) return command("seek", Number(value) / d);
    }
  }

  function broadcast(follow = true) {
    // The sleep clock runs only while playing.
    if (sleepTimer) sleepTimer = { ...ListenModel.sleepRun(sleepTimer, !!(session && session.playing)), choice: sleepTimer.choice };
    const state = publicState();
    chrome.runtime.sendMessage({ type: "listenState", state }).catch(() => {});
    const sent = session;
    // The Reader page is an extension page: it hears the runtime broadcast above, not tab messages.
    if (sent && sent.tabId !== null && !inReader(sent)) {
      chrome.tabs.sendMessage(sent.tabId, { type: "listenState", state, tabId: session.tabId, follow,
        panelOpen: isPanelOpen(sent.windowId) }).catch(() => { if (session === sent) { sent.tabId = null; reattach(); } });
    } else if (sent && sent.tabId === null && !inReader(sent)) reattach();
    persistSoon();
    mediaUpdate();
  }

  // The page lost its link to Listen (the extension reloaded, or the page navigated): find the
  // article's tab again, set the page up afresh and mark the passage, so the highlight and
  // "Back to reading" come back on their own. Set-ups are at least 3 seconds apart (a later try is
  // queued rather than dropped).
  let reattaching = false, reattachedAt = 0, reattachTimer = null;
  async function reattach() {
    const sent = session;
    if (!sent || reattaching || inReader(sent) || !/^https?:/.test(sent.url || "")) return;
    const wait = reattachedAt + 3000 - Date.now();
    if (wait > 0) { clearTimeout(reattachTimer); reattachTimer = setTimeout(reattach, wait); return; }
    reattaching = true;
    try {
      const tab = await pageTab(sent.url, false);
      if (!tab || tab.status !== "complete" || session !== sent || sent.tabId !== null) return;
      reattachedAt = Date.now();
      await extractFrom(tab.id, "page");
      if (session !== sent || sent.tabId !== null) return;
      sent.tabId = tab.id; sent.windowId = tab.windowId;
      broadcast(false);
      if (!sent.playing) {
        await showPassage(tab.id, sent.index, sent.charIndex);
        // A page that's still settling (late scripts, layout) can drop the first mark: mark again.
        setTimeout(() => { if (session === sent && !sent.playing && sent.tabId === tab.id) showPassage(tab.id, sent.index, sent.charIndex); }, 1500);
      }
    } catch {} finally { reattaching = false; }
  }
  // Paused, nothing is broadcast: so also look again when a tab finishes loading or comes to the front.
  // A reload of the article's page drops what was injected there; the tab's other content script can
  // still answer messages, so a send doesn't always fail: let go of the tab as soon as it reloads.
  chrome.tabs.onUpdated.addListener((id, info) => {
    if (info.status === "loading" && session && !inReader() && session.tabId === id) session.tabId = null;
    if (info.status === "complete" && session && session.tabId === null) reattach();
  });
  chrome.tabs.onActivated.addListener(() => { if (session && session.tabId === null) reattach(); });

  // Remember progress: the queue item's paragraph and character, and the session for a worker restart.
  // While speaking, the character is saved every few seconds; a new paragraph or a pause saves at once.
  function persistSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      if (!session) { chrome.storage.session.remove(SESSION_KEY).catch(() => {}); return; }
      const { paragraphs, weights: _weights, ...rest } = session;
      chrome.storage.session.set({ [SESSION_KEY]: { ...rest, playing: false, savedAt: Date.now() } }).catch(saveFailed);
      if (session.id) {
        const { id } = session, kept = session;
        // A failed write has already said so (saveFailed); the place stays in memory and the next save retries.
        await mutateQueue((queue) => {
          const item = queue.find((q) => q.id === id);
          const { index, charIndex, playing } = session && session.id === id ? session : kept; // it may have moved while this waited
          if (!item || item.status === "done") return null;
          if (item.index === index && (item.charIndex || 0) === charIndex) return null;
          if (item.index === index && playing && Date.now() - lastQueueSave < 5000) return null;
          lastQueueSave = Date.now();
          return ListenModel.update(queue, id, { index, charIndex });
        }).catch(() => { lastQueueSave = 0; });
      }
    }, 400);
  }

  // A worker only lives ~30s without events; extension API calls keep it alive while speaking.
  function setKeepAlive(on) {
    if (!on) countListening(false); // playback stopped: the speaking time so far is counted and saved
    clearInterval(keepAlive);
    keepAlive = on ? setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000) : null;
  }

  let estimateTimer = null;
  const isSpeaking = () => new Promise((resolve) => chrome.tts.isSpeaking((busy) => resolve(!!busy)));
  let speakTimer = null;

  // Everything that's talking goes quiet: the device voice and a cloud voice's audio.
  function stopVoices() {
    chrome.tts.stop();
    cloudStop();
  }

  // One voice at a time: stop what's playing, let quick repeated clicks settle into one jump,
  // and only start once Edge confirms the previous sentence has really stopped.
  // continuing: the previous paragraph just ended (a cloud voice then reads on in whole pieces).
  function speak(continuing = false) {
    const g = ++generation;
    clearInterval(estimateTimer);
    stopVoices();
    clearTimeout(speakTimer);
    if (!session || !session.playing) { setKeepAlive(false); return; }
    setKeepAlive(true);
    speakTimer = setTimeout(async () => {
      for (let i = 0; i < 15 && await isSpeaking(); i++) {
        if (g !== generation) return;
        chrome.tts.stop();
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (g === generation) startSpeaking(g, continuing);
    }, 150);
  }

  // The word being spoken goes to the page (or Reader) for highlighting, and moves the time readouts.
  function reportWord(charIndex, length) {
    if (pastPassage(session.index, charIndex)) { passageEnd(); return; }
    // Sleep timer: the sentence that was playing when time ran out has ended.
    if (sleepStop && (session.index !== sleepStop.index || charIndex >= sleepStop.end)) { sleepPause(session.index, charIndex); return; }
    countListening(true);
    session.charIndex = charIndex;
    const msg = { type: "listenWord", index: session.index, charIndex, length };
    // The Reader (a book, or an article open there) follows by item; the page by its tab.
    if (session.id) chrome.runtime.sendMessage({ ...msg, readerItem: session.id }).catch(() => {});
    if (!inReader() && session.tabId !== null) chrome.tabs.sendMessage(session.tabId, msg).catch(() => {});
    if (Date.now() - lastTick > 1000) { lastTick = Date.now(); broadcast(false); }
  }

  function startSpeaking(g, continuing = false, checked = false) {
    if (!session || !session.playing) return;
    if (CloudVoiceModel.isCloud(session.voiceName)) { startCloud(g, continuing); return; }
    // Reading with the device voice because a piece wasn't downloaded: back to the cloud voice where
    // the audio is there again.
    if (session.cloudBack && !checked) { cloudReturn(g, continuing); return; }
    const text = session.paragraphs[session.index] || "";
    const exact = inPassage() && session.index === passageStop.from.index && session.charIndex === passageStop.from.charIndex;
    const from = exact ? session.charIndex : ListenModel.resumeOffset(text, session.charIndex);
    const until = inPassage() && session.index === passageStop.to.index ? Math.max(from, passageStop.to.charIndex) : text.length;
    const chunks = ListenModel.splitChunks(text.slice(from, until)).map((c) => ({ ...c, start: c.start + from }));
    if (!chunks.length) { advance(g); return; }
    setKeepAlive(true);
    const word = reportWord;
    // Some voices send word events late, sparsely or not at all. If none has come for a second,
    // estimate the word from the time since the last known one; each real event re-syncs it.
    const timing = { at: 0, pos: 0, started: false, sayAt: 0, end: 0 };
    clearInterval(estimateTimer);
    estimateTimer = setInterval(() => {
      if (g !== generation || !session || !session.playing) { clearInterval(estimateTimer); return; }
      const now = Date.now();
      if (!timing.end || now - timing.at < 1000 || (!timing.started && now - timing.sayAt < 2000)) return;
      const text = session.paragraphs[session.index] || "";
      const guess = ListenModel.estimateWord(text, timing.pos, now - timing.at, pace(), timing.end);
      if (guess > session.charIndex) word(guess, 0);
    }, 250);
    const say = (k, retried = false) => {
      const chunk = chunks[k];
      Object.assign(timing, { at: Date.now(), pos: chunk.start, started: false, sayAt: Date.now(), end: chunk.start + chunk.text.length });
      chrome.tts.speak(chunk.text, {
        voiceName: session.voiceName || undefined, rate: pace(), enqueue: false,
        onEvent: (event) => {
          if (g !== generation || !session) return;
          if (event.type === "start") { timing.started = true; timing.at = Date.now(); if (statsFrom === null) countListening(true); }
          else if (event.type === "word" && typeof event.charIndex === "number" && event.charIndex >= 0 && event.charIndex <= chunk.text.length) {
            timing.started = true; timing.at = Date.now(); timing.pos = chunk.start + event.charIndex;
            word(chunk.start + event.charIndex, typeof event.length === "number" ? event.length : 0);
          }
          else if (event.type === "end") {
            const chunkEnd = chunk.start + chunk.text.length;
            if (sleepStop && sleepStop.index === session.index && chunkEnd >= sleepStop.end && k + 1 < chunks.length) { sleepPause(session.index, Math.min(text.length, chunkEnd + 1)); return; }
            if (k + 1 < chunks.length) say(k + 1); else advance(g);
          }
          else if (event.type === "error") {
            // Retry once, and only if the voice really went quiet (a duplicate would talk over it).
            if (!retried) setTimeout(async () => { if (g === generation && !(await isSpeaking())) say(k, true); }, 600);
            else { session.error = "This voice isn't responding. Try another voice."; session.playing = false; setKeepAlive(false); broadcast(false); }
          }
        },
      }, () => { if (chrome.runtime.lastError && g === generation && session) { session.error = chrome.runtime.lastError.message; broadcast(false); } });
    };
    say(0);
  }

  // ── Cloud voices: OpenRouter speech, played by the offscreen page ──
  // A paragraph is read in pieces (CloudVoiceModel.piecesFrom). The worker fetches each piece's MP3
  // (at speed 1) into Cache Storage; the offscreen page plays it at the listening speed and says
  // which word it has reached (word starts estimated from word lengths), so highlighting, progress
  // and the sleep timer work as with the device voice. The next two pieces are fetched ahead.
  // A piece that fails twice hands over to the device voice from there. The key never leaves
  // storage.local except in the request to OpenRouter, and is never logged.
  const cloud = { token: 0, gen: -1, ctx: null, k: 0, piece: null, words: null, retried: false };
  let cloudTokens = 0;
  let cloudUsed = false;          // a piece was sent to the offscreen page since the worker started
  let cloudWatch = null;          // a piece that never starts playing counts as failed
  let cloudUsage = null;          // { days }: characters fetched (cached pieces are free)
  let cloudPrice = CloudVoiceModel.PER_MILLION;
  let cloudCatalog = { at: 0, tried: 0, models: [], pending: null, loaded: null };
  let cloudIndex = null;          // cache URL → { size, at }, read from the cache once per worker
  let cloudSeen = { owner: null, byIndex: new Map() }; // pieces played in this session: paragraph → [{ start, end }]
  const cloudFetches = new Map(); // cache URL → the request in flight, shared by a prefetch and the play

  async function cloudSetup() {
    const d = await chrome.storage.local.get(AudioExportModel.OPENROUTER_KEY).catch(() => ({}));
    const saved = d[AudioExportModel.OPENROUTER_KEY];
    if (!saved || !saved.key) return null;
    return { key: saved.key, model: saved.model || AudioExportModel.OR_DEFAULT.model, voice: saved.voice || AudioExportModel.OR_DEFAULT.voice };
  }
  // OpenRouter's speech models with their voices and prices (a public list), looked up once an hour
  // (after a failed look-up, not again for five minutes). The last list is kept in storage.local, so
  // with no connection (or after a worker restart) the voice and price come from it: the spoken
  // voice, and so the cache keys, are the same as when the pieces were fetched.
  async function cloudModels() {
    if (!cloudCatalog.loaded) {
      cloudCatalog.loaded = (async () => {
        const saved = (await chrome.storage.local.get(CloudVoiceModel.MODELS_KEY).catch(() => ({})))[CloudVoiceModel.MODELS_KEY];
        if (!cloudCatalog.models.length && saved && Array.isArray(saved.models) && saved.models.length) Object.assign(cloudCatalog, { at: Number(saved.at) || 0, models: saved.models });
      })();
    }
    await cloudCatalog.loaded;
    const now = Date.now();
    const stale = !cloudCatalog.models.length || now - cloudCatalog.at >= 3600000;
    if (stale && !cloudCatalog.pending && navigator.onLine !== false && now - cloudCatalog.tried >= 300000) {
      cloudCatalog.tried = now;
      // At most 5 s: a Wi-Fi that hangs every request (a plane's, before paying) can't hold anything up.
      cloudCatalog.pending = (async () => {
        try {
          const models = AudioExportModel.speechModels((await (await fetch(AudioExportModel.OR_MODELS, { signal: AbortSignal.timeout(5000) })).json()).data);
          if (models.length) {
            Object.assign(cloudCatalog, { at: Date.now(), models });
            chrome.storage.local.set({ [CloudVoiceModel.MODELS_KEY]: { at: cloudCatalog.at, models } }).catch(() => {});
          }
        } catch {}
        cloudCatalog.pending = null;
        return cloudCatalog.models;
      })();
    }
    // A kept list is used at once (the look-up refreshes it in the background); only with none is it awaited.
    if (cloudCatalog.models.length || !cloudCatalog.pending) return cloudCatalog.models;
    return cloudCatalog.pending;
  }
  async function cloudModel(setup) {
    return (await cloudModels()).find((m) => m.id === setup.model) || null;
  }
  // What a cloud voice's requests use: key, model and the spoken voice (the chosen speaker in the
  // text's language when the model has it: Harper → Vietnamese Harper). Shared by playback and
  // Download for offline, so both name the same pieces. Null without a key.
  // A book downloaded for offline with this voice (bookId given) also looks for its pieces under the
  // model and spoken voice they were fetched with (ctx.held), so they play after the model changes in
  // Audio downloads; new pieces are still fetched with the current setup. The kept list is never waited on.
  async function cloudContext(voiceName, lang, bookId = null) {
    const setup = await cloudSetup();
    if (!setup) return null;
    const model = await cloudModel(setup);
    if (model && model.perMillion) cloudPrice = model.perMillion;
    const ctx = { key: setup.key, model: setup.model, voice: AudioExportModel.voiceForLang(model ? model.voices : [], CloudVoiceModel.voiceOf(voiceName), lang),
      perMillion: (model && model.perMillion) || null };
    if (bookId && typeof OfflineAudioModel !== "undefined") {
      const record = OfflineAudioModel.normalize((await chrome.storage.local.get(OfflineAudioModel.KEY).catch(() => ({})))[OfflineAudioModel.KEY]).books[bookId];
      if (record && record.voice === voiceName && record.model && record.spoken && (record.model !== ctx.model || record.spoken !== ctx.voice)) ctx.held = { model: record.model, voice: record.spoken };
    }
    return ctx;
  }
  // A piece's cached URL under the current setup or, for a downloaded book, its download's; else null.
  async function cloudCached(ctx, text) {
    for (const k of [ctx, ctx.held]) {
      if (!k) continue;
      const url = await CloudVoiceModel.cacheKey(k.model, k.voice, text);
      if (await caches.match(url).catch(() => null)) return url;
    }
    return null;
  }
  // For the panel's voice menu: the saved model's voices and the price of an hour, or null without a key.
  async function cloudVoices(lang = "en") {
    const setup = await cloudSetup();
    if (!setup) return null;
    const model = await cloudModel(setup);
    if (model && model.perMillion) cloudPrice = model.perMillion;
    return { voices: CloudVoiceModel.menuVoices(model ? model.voices : [setup.voice], lang), perHour: CloudVoiceModel.perHour(cloudPrice) };
  }

  async function loadCloudUsage() {
    const d = await chrome.storage.local.get(CloudVoiceModel.USAGE_KEY).catch(() => ({}));
    const saved = d[CloudVoiceModel.USAGE_KEY] || { days: {} };
    const days = { ...saved.days };
    for (const [k, v] of Object.entries((cloudUsage && cloudUsage.days) || {})) days[k] = (days[k] || 0) + v;
    cloudUsage = { days };
  }
  function cloudCount(chars) {
    cloudUsage = CloudVoiceModel.addUsage(cloudUsage, chars);
    chrome.storage.local.set({ [CloudVoiceModel.USAGE_KEY]: cloudUsage }).catch(() => {});
  }
  const cloudToday = () => CloudVoiceModel.costOf(CloudVoiceModel.charsToday(cloudUsage), cloudPrice);

  // A piece's MP3 in the cache, fetched first if it isn't there. Resolves to its cache URL; a failed
  // request rejects with { status } (0: no connection).
  async function cloudPiece(ctx, text) {
    const url = await CloudVoiceModel.cacheKey(ctx.model, ctx.voice, text);
    if (cloudFetches.has(url)) return cloudFetches.get(url);
    let request = null;
    const run = (async () => {
      // Played before, or downloaded for offline (listen-offline-v1): free, and no connection needed.
      const cached = await cloudCached(ctx, text);
      if (cached) return cached;
      if (navigator.onLine === false) throw Object.assign(new Error("No connection"), { status: 0 });
      request = (async () => {
        let response = null;
        try {
          response = await fetch(AudioExportModel.OR_SPEECH, {
            method: "POST", signal: AbortSignal.timeout(60000),
            headers: { Authorization: `Bearer ${ctx.key}`, "Content-Type": "application/json" },
            body: JSON.stringify(CloudVoiceModel.speechBody(ctx.model, ctx.voice, text)),
          });
        } catch {}
        const blob = response && response.ok ? await response.blob().catch(() => null) : null;
        if (!blob || !blob.size) throw Object.assign(new Error("Cloud voice request failed"), { status: response ? (response.ok ? 500 : response.status) : 0 });
        const cache = await caches.open(CloudVoiceModel.CACHE);
        const at = Date.now();
        cloudCount(text.length);
        await cache.put(url, new Response(blob, { headers: { "Content-Type": "audio/mpeg", "X-Size": String(blob.size), "X-At": String(at) } }));
        cloudTrim(cache, url, blob.size, at);
        return url;
      })();
      // No answer in 15 s (a Wi-Fi that hangs, or a slow reply): the device voice reads on (status 0).
      // The request goes on in the background (up to a minute) and its audio is kept for next time.
      let timer = null;
      const slow = new Promise((resolve, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("No answer yet"), { status: 0, timedOut: true })), 15000); });
      try { return await Promise.race([request, slow]); } finally { clearTimeout(timer); }
    })();
    cloudFetches.set(url, run);
    // A request still running in the background stays the one for this piece: never asked for twice.
    const forget = () => { if (cloudFetches.get(url) === run) cloudFetches.delete(url); };
    run.then(forget, (error) => { if (error && error.timedOut && request) request.then(forget, forget); else forget(); });
    return run;
  }
  // Keep the cache under its cap: the oldest pieces go first.
  async function cloudTrim(cache, url, size, at) {
    try {
      if (!cloudIndex) {
        const index = new Map();
        for (const request of await cache.keys()) {
          const r = await cache.match(request);
          index.set(request.url, { size: Number(r && r.headers.get("X-Size")) || 0, at: Number(r && r.headers.get("X-At")) || 0 });
        }
        cloudIndex = cloudIndex || index;
      }
      cloudIndex.set(url, { size, at });
      for (const old of CloudVoiceModel.evictions([...cloudIndex].map(([u, e]) => ({ url: u, ...e })))) {
        cloudIndex.delete(old);
        await cache.delete(old);
      }
    } catch {}
  }

  // Pieces heard in this session, so going back to them (a skip back, a resume) finds them cached.
  function cloudRemember(index, piece) {
    if (cloudSeen.owner !== session) cloudSeen = { owner: session, byIndex: new Map() };
    const list = cloudSeen.byIndex.get(index) || [];
    if (!list.some((p) => p.start === piece.start && p.end === piece.end)) list.push({ start: piece.start, end: piece.end });
    cloudSeen.byIndex.set(index, list);
  }
  // A cached piece of this paragraph that holds `from`, and where in its audio `from` is.
  async function cloudHeld(ctx, text, from) {
    // A sentence start can sit on the space between two pieces: the next piece holds it.
    while (from < text.length && /\s/.test(text[from])) from++;
    const seen = cloudSeen.owner === session ? (cloudSeen.byIndex.get(ctx.index) || []).map((p) => ({ ...p, text: text.slice(p.start, p.end) })) : [];
    const candidates = [...seen, ...CloudVoiceModel.piecesFrom(text, from, true).slice(0, 1), ...CloudVoiceModel.piecesFrom(text, 0, false)]
      .filter((p) => p.start <= from && from < p.end)
      .sort((a, b) => (b.start === from) - (a.start === from));
    for (const piece of candidates) {
      if (await cloudCached(ctx, piece.text)) {
        return { piece, fraction: CloudVoiceModel.fractionAt(CloudVoiceModel.wordTimings(piece.text), from - piece.start) };
      }
    }
    return null;
  }

  async function startCloud(g, continuing) {
    const live = () => g === generation && session && session.playing;
    const base = await cloudContext(session.voiceName, session.lang, session.id);
    if (!live()) return;
    if (!base) { cloudFallback(g, session.charIndex, -1); return; }
    const ctx = { ...base, index: session.index };
    const text = session.paragraphs[session.index] || "";
    const from = continuing ? 0 : ListenModel.resumeOffset(text, session.charIndex);
    // Already heard (a skip back, a resume after a pause, a replay): the cached piece plays from that
    // spot, at once and for free.
    const held = await cloudHeld(ctx, text, from);
    if (!live()) return;
    ctx.pieces = held ? [held.piece, ...CloudVoiceModel.piecesFrom(text, held.piece.end, false)] : CloudVoiceModel.piecesFrom(text, from, !continuing);
    if (!ctx.pieces.length) { advance(g, true); return; }
    playCloudPiece(g, ctx, 0, held ? held.fraction : 0);
  }

  // replay: the offscreen page couldn't play this piece once already.
  async function playCloudPiece(g, ctx, k, fraction = 0, replay = false) {
    const live = () => g === generation && session && session.playing;
    const piece = ctx.pieces[k];
    const wanted = cloudPiece(ctx, piece.text);
    for (const next of CloudVoiceModel.upcoming(session, ctx.index, ctx.pieces, k)) cloudPiece(ctx, next.piece.text).catch(() => {});
    let url;
    try { url = await wanted; }
    catch (error) {
      // A request that hung for 15 s isn't tried again: the device voice reads on at once.
      if (error && error.timedOut) { if (live()) cloudFallback(g, piece.start, 0); return; }
      // One more try, then the device voice reads on from this piece.
      await new Promise((resolve) => setTimeout(resolve, 700));
      if (!live()) return;
      try { url = await cloudPiece(ctx, piece.text); }
      catch (error) { if (live()) cloudFallback(g, piece.start, error.status); return; }
    }
    if (!live()) return;
    cloudRemember(ctx.index, piece);
    const words = CloudVoiceModel.wordTimings(piece.text);
    Object.assign(cloud, { token: ++cloudTokens, gen: g, ctx, k, piece, words, retried: replay });
    const token = cloud.token;
    await ensureMediaHost();
    if (!live() || cloud.token !== token) return;
    cloudUsed = true;
    clearTimeout(cloudWatch);
    cloudWatch = setTimeout(() => cloudEvent({ token, event: "error" }), 10000);
    chrome.runtime.sendMessage({ type: "listenCloudAudio", op: "play", url, token, rate: pace(), from: fraction, marks: words.map((w) => w.at) }).catch(() => {});
  }

  // What the offscreen page reports about the piece it plays: { token, event, i }.
  function cloudEvent(msg) {
    if (!msg || !msg.token || msg.token !== cloud.token || cloud.gen !== generation || !session || !session.playing) return;
    const { ctx, k, piece } = cloud;
    if (msg.event === "playing") { clearTimeout(cloudWatch); countListening(true); return; }
    if (msg.event === "word") {
      const w = cloud.words[msg.i];
      if (w) reportWord(piece.start + w.start, w.length);
      return;
    }
    if (msg.event === "ended") {
      cloud.token = 0;
      const text = session.paragraphs[session.index] || "";
      if (sleepStop && sleepStop.index === session.index && piece.end >= sleepStop.end && k + 1 < ctx.pieces.length) { sleepPause(session.index, Math.min(text.length, piece.end + 1)); return; }
      if (k + 1 < ctx.pieces.length) playCloudPiece(generation, ctx, k + 1); else advance(generation, true);
      return;
    }
    if (msg.event === "error") {
      clearTimeout(cloudWatch);
      cloud.token = 0;
      if (!cloud.retried) playCloudPiece(generation, ctx, k, 0, true);
      else cloudFallback(generation, piece.start, null);
    }
  }

  // The cloud voice gave up: the device voice reads on from `at`, and says so once. With no
  // connection (status 0) the cloud voice comes back where downloaded audio starts again (cloudBack);
  // a downloaded book (or no internet at all) gets the plain "Not downloaded" notice, once a session.
  async function cloudFallback(g, at, status) {
    if (g !== generation || !session) return;
    const all = await voices();
    const offline = status === 0 && typeof OfflineAudioModel !== "undefined"
      && (navigator.onLine === false || !!OfflineAudioModel.normalize((await chrome.storage.local.get(OfflineAudioModel.KEY).catch(() => ({})))[OfflineAudioModel.KEY]).books[session && session.id]);
    if (g !== generation || !session) return;
    if (status === 0 && CloudVoiceModel.isCloud(session.voiceName)) session.cloudBack = session.voiceName;
    session.voiceName = ListenModel.pickVoice(all, session.lang, null);
    session.charIndex = Math.max(0, at || 0);
    if (!offline) toast(CloudVoiceModel.notice(status));
    else if (!session.toldOffline) { session.toldOffline = true; toast(OfflineAudioModel.NOT_DOWNLOADED); }
    broadcast(false);
    if (session.playing) speak();
  }
  // Is this spot's audio in a cache for the cloud voice we fell back from? Then that voice reads on.
  async function cloudReturn(g, continuing) {
    const back = session.cloudBack;
    const live = () => g === generation && session && session.playing;
    const base = await cloudContext(back, session.lang, session.id).catch(() => null);
    if (!live()) return;
    const text = session.paragraphs[session.index] || "";
    const from = continuing ? 0 : ListenModel.resumeOffset(text, session.charIndex);
    const held = base && await cloudHeld({ ...base, index: session.index }, text, from);
    if (!live()) return;
    // Only audio that reaches the spot counts: a piece ending before it (the start of a long sentence
    // cut in two) would replay up to the missing piece, fall back again, and loop.
    if (held && OfflineAudioModel.reaches(held.piece, session.charIndex)) { session.voiceName = back; delete session.cloudBack; broadcast(false); }
    startSpeaking(g, continuing, true);
  }

  function cloudStop() {
    clearTimeout(cloudWatch);
    cloud.token = 0; cloud.gen = -1;
    if (cloudUsed) chrome.runtime.sendMessage({ type: "listenCloudAudio", op: "stop" }).catch(() => {});
  }

  async function advance(g, continuing = false) {
    if (g !== generation || !session) return;
    if (inPassage() && session.index >= passageStop.to.index) { passageEnd(); return; }
    // A book's notes and index are stepped over, unless you chose to play that part.
    const next = ListenModel.nextReadable(session.skips, session.index + 1, session.paragraphs.length, session.allow);
    if (next < session.paragraphs.length) {
      if (session.allow && !(next >= session.allow[0] && next < session.allow[1])) session.allow = null;
      // Sleep timer: time ran out in this paragraph, or "end of this chapter" and the chapter is over.
      const chapterOver = sleepTimer && sleepTimer.kind === "chapter" && next >= ListenModel.chapterEnd(session.toc, session.index, session.paragraphs.length);
      if (sleepStop || chapterOver) { session.error = ""; sleepPause(next, 0); return; }
      session.index = next; session.charIndex = 0; session.error = "";
      broadcast(); speak(continuing);
      return;
    }
    await finish();
  }

  // Article done: mark it finished and stop. The next saved article waits until you press play on it.
  async function finish() {
    passageStop = null;
    const g = generation;
    const doneId = session && session.id;
    if (doneId) await mutateQueue((q) => ListenModel.update(q, doneId, { status: "done", index: 0, charIndex: 0 }));
    if (g !== generation) return; // something new started meanwhile; it owns playback now
    clearPage();
    session = null; generation++; stopVoices(); setKeepAlive(false); setSleep(0); broadcast();
  }

  function clearPage() {
    if (session && session.tabId !== null && !inReader()) chrome.tabs.sendMessage(session.tabId, { type: "listenState", state: null }).catch(() => {});
  }

  // start: { index, charIndex } to begin somewhere else than the item's saved place.
  // reader: the tab is the Reader showing this web article (a book's always is).
  async function startSession(article, tabId, windowId, item, start = null, reader = false) {
    clearPage();
    const prefs = await settings();
    // The item's own speed and voice (set the last time it played), else the global ones.
    const own = ListenModel.itemPrefs(item, prefs, article.lang);
    const all = await voices();
    // A cloud voice needs its key; without one the device voice reads.
    const cloudVoice = CloudVoiceModel.isCloud(own.voice) && await cloudSetup() ? own.voice : null;
    const voiceName = cloudVoice || (own.voice && item && item.voice && all.some((v) => v.voiceName === own.voice) ? own.voice : ListenModel.pickVoice(all, article.lang, own.voice));
    const from = start || (item ? { index: item.index || 0, charIndex: item.charIndex || 0 } : { index: 0, charIndex: 0 });
    const skips = item && Array.isArray(item.skips) ? item.skips : [];
    let index = Math.max(0, Math.min(Number(from.index) || 0, article.paragraphs.length - 1));
    // Starting on its own (not a tap on a skipped section), a book steps over its front matter.
    if (!start && ListenModel.skipAt(skips, index)) { index = Math.min(ListenModel.nextReadable(skips, index, article.paragraphs.length), article.paragraphs.length - 1); from.charIndex = 0; }
    session = {
      id: item ? item.id : null, source: item && item.source === "file" ? "file" : "web", url: article.url, title: article.title, site: article.site, lang: article.lang,
      paragraphs: article.paragraphs, index, charIndex: Math.max(0, Math.min(Number(from.charIndex) || 0, (article.paragraphs[index] || "").length)),
      toc: (item && Array.isArray(item.toc) ? item.toc : article.toc) || [], seek: ++seekCount, following: true,
      resumed: !start && index + (Number(from.charIndex) || 0) > 0, resumedAt: Date.now(),
      skips, allow: start ? ListenModel.skipAt(skips, index) : null, weights: null,
      playing: true, tabId: tabId ?? null, windowId: windowId ?? null, reader: !!reader, voiceName, rate: own.rate, error: "",
      author: (item && item.author) || "", cover: (item && item.cover) || "",
    };
    broadcast(); speak();
  }

  // A web item carries its paragraphs (a finished one only in its saved copy); a book's are in IndexedDB.
  async function paragraphsOf(item) {
    if (!item) return [];
    if (item.source !== "file") {
      if (Array.isArray(item.paragraphs) && item.paragraphs.length) return item.paragraphs;
      return ListenModel.textOf(item, await BookStore.get(item.id).catch(() => null));
    }
    // A storage hiccup isn't "no text": try once more before giving up.
    let book = await BookStore.get(item.id).catch((error) => { console.warn("Listen: couldn't read the book's text", error); return undefined; });
    if (book === undefined) { await new Promise((r) => setTimeout(r, 400)); book = await BookStore.get(item.id).catch(() => null); }
    return book && Array.isArray(book.paragraphs) ? book.paragraphs : [];
  }

  // The Reader tab showing this book, if one is open.
  async function readerTab(id) {
    const tabs = await chrome.tabs.query({}).catch(() => []);
    return tabs.find((t) => (t.url || "").startsWith(READER()) && new URL(t.url).searchParams.get("item") === id) || null;
  }

  async function extractFrom(tabId, mode) {
    // Inject once per page; injecting again would redeclare the scripts' globals.
    // After an extension reload the page may still hold the old copy, which can no longer hear the
    // worker; a fresh copy replaces it (listen-model.js only loads once: its const can't be redeclared).
    const [{ result: ready } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: () => {
      const page = window.__sidebarListen;
      let live = false;
      try { live = !!(page && page.alive && page.alive()); } catch {}
      const model = typeof ListenModel !== "undefined";
      // A model from before saved copies (no keptBefore) is replaced too: it's a var, so it can be.
      return { live, model: model && typeof ListenModel.keptBefore === "function", stale: model && typeof ListenModel.alignText !== "function" };
    } });
    if (ready && ready.stale) throw new Error("stale");
    if (!ready || !ready.live) {
      const files = ready && ready.model ? ["vendor/Readability.js", "listen-page.js"] : ["vendor/Readability.js", "listen-model.js", "listen-page.js"];
      await chrome.scripting.executeScript({ target: { tabId }, files });
    }
    await chrome.scripting.insertCSS({ target: { tabId }, css: `[data-sidebar-listen="current"] { background-color: rgba(255, 196, 0, .22) !important; border-radius: 4px; box-shadow: 0 0 0 3px rgba(255, 196, 0, .22) !important; transition: background-color .2s; }
      ::highlight(sidebar-listen-sentence) { background-color: rgba(255, 196, 0, .2); }
      ::highlight(sidebar-listen-leftoff) { background-color: rgba(255, 196, 0, .12); text-decoration: underline dotted; text-decoration-color: #e09b00; text-decoration-thickness: 2px; text-underline-offset: 4px; }
      ::highlight(sidebar-listen-word) { background-color: rgba(255, 184, 0, .5); text-decoration: underline; text-decoration-color: #e09b00; text-decoration-thickness: 2px; text-underline-offset: 3px; }` });
    // A Markdown file open in the tab (a local .md, a raw file online): read without its marks.
    const tabUrl = await chrome.tabs.get(tabId).then((t) => t.url || "", () => "");
    if (mode !== "selection" && /\.(md|markdown)$/i.test(tabUrl.split(/[?#]/)[0])) {
      const [{ result: raw } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: () =>
        (document.contentType || "").startsWith("text/") && !document.querySelector("article, main, p") ? { text: document.body ? document.body.innerText : "" } : null }).catch(() => []);
      if (raw && raw.text) {
        const book = BookModel.markdownBook(raw.text);
        const heading = book.levels.find(([, level]) => level === 1);
        const title = heading ? book.paragraphs[heading[0]] : BookModel.titleFromFile(decodeURIComponent(tabUrl.split(/[?#]/)[0].split("/").pop()));
        const [{ result: md } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: (b, m) => window.__sidebarListen.fromParagraphs(b, m), args: [{ ...book, title }, mode] });
        if (md && md.paragraphs.length) return md;
      }
    }
    const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: (m) => window.__sidebarListen.extract(m), args: [mode] });
    if (result && result.paragraphs && result.paragraphs.length) return result;
    // Google Docs: the page fetches the document's text export; if Google sent that elsewhere, fetch it here.
    const docId = mode !== "selection" && await chrome.tabs.get(tabId).then((t) => (/^https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([\w-]+)/.exec(t.url || "") || [])[1], () => null);
    if (!docId) return result;
    const text = await fetch(`https://docs.google.com/document/d/${docId}/export?format=txt`, { credentials: "include" }).then((r) => (r.ok ? r.text() : ""), () => "");
    if (!text) return result;
    const [{ result: doc } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: (t, m) => window.__sidebarListen.fromGoogleDocText(t, m), args: [text, mode] });
    return doc || result;
  }

  function fail(message, tabId, windowId) {
    clearPage();
    generation++; stopVoices(); setKeepAlive(false);
    session = { id: null, url: "", title: "Can't read this page", site: "", lang: "en", paragraphs: [""], index: 0, charIndex: 0,
      playing: false, tabId: tabId ?? null, windowId: windowId ?? null, voiceName: null, rate: 1, error: message };
    broadcast(false);
  }

  // mode: "page" reads the article now; "save" saves it (with its full copy, ready offline, before
  // saying so; it never plays, and an article saved before goes back to the top of Saved); "selection"
  // reads the selected text; "here" reads the page from the paragraph that was right-clicked (or holds
  // the selection). The older "later" (Save for later) and "read" (Read later) are "save".
  async function fromTab(tab, requested = "page") {
    if (!tab || tab.id === undefined) return;
    const mode = ListenModel.tabMode(requested);
    // In the Reader, "listen to this page" means the book it shows.
    if ((tab.url || "").startsWith(READER())) {
      const id = new URL(tab.url).searchParams.get("item");
      if (mode !== "save" && id) { if (session && session.id === id) toggle(); else await playItem(id, null, tab); }
      return;
    }
    if (mode === "page" && session && session.tabId === tab.id && ListenModel.normalizeUrl(session.url) === ListenModel.normalizeUrl(tab.url)) { toggle(); return; }
    let article;
    try { article = await extractFrom(tab.id, mode); }
    catch (error) {
      fail(error && error.message === "stale" ? "Sidebar Apps was updated. Refresh this page, then try again."
        : "This page can't be read (browser pages, the web store and PDFs are off limits).", null, tab.windowId);
      return;
    }
    if (!article || !article.paragraphs.length) { fail(mode === "selection" ? "Select some text first." : "No readable article text was found here.", tab.id, tab.windowId); return; }
    if (mode === "selection") { await startSession(article, tab.id, tab.windowId, null); return; }
    let start = null;
    if (mode === "here") {
      const [{ result: at } = {}] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__sidebarListen.indexAt() }).catch(() => []);
      start = { index: Math.max(0, Number(at) || 0), charIndex: 0 };
    }
    let item;
    await mutateQueue((queue) => { const result = ListenModel.upsert(queue, mode === "save" ? { ...article, readLater: Date.now() } : article); item = result.item; return result.queue; });
    if (mode === "save") {
      const saved = await saveCopy(item.id, article);
      toast(saved ? `Saved: ${item.title}` : `Saved (no offline copy yet): ${item.title}`);
      return;
    }
    saveCopy(item.id, article);
    await startSession(article, tab.id, tab.windowId, item, start);
  }

  // Play a saved article or book, from where it was left or from `start` ({ index, charIndex }).
  // If its page (or its Reader) is open in a tab, the highlighting shows there too.
  async function playItem(id, start = null, fromReader = null) {
    let item = (await readQueue()).find((q) => q.id === id);
    if (!item) return;
    // Already loaded: move within it rather than starting over.
    if (session && session.id === id && session.paragraphs.length > 0 && !(session.error && !session.paragraphs[0])) {
      if (start) {
        session.index = Math.max(0, Math.min(Number(start.index) || 0, session.paragraphs.length - 1));
        session.charIndex = Math.max(0, Number(start.charIndex) || 0);
        session.allow = ListenModel.skipAt(session.skips, session.index);
      }
      if (fromReader) { if (!inReader()) clearPage(); session.tabId = fromReader.id; session.windowId = fromReader.windowId; session.reader = !isFile(); }
      if (start) moved();
      session.playing = true; session.error = "";
      broadcast(); speak();
      return;
    }
    let paragraphs = await paragraphsOf(item);
    let tab = null;
    let item2 = item;
    // A finished web article keeps no text in the queue (prune drops it) and normally plays from its
    // saved copy; one saved before copies were kept is read from its page again (and copied then).
    if (!paragraphs.length && item.source !== "file" && /^https?:/.test(item.url || "")) {
      tab = await pageTab(item.url, true);
      const article = tab ? await extractFrom(tab.id, "page").catch(() => null) : null;
      if (article && article.paragraphs.length) {
        paragraphs = article.paragraphs;
        await mutateQueue((queue) => { const r = ListenModel.upsert(queue, { ...article, url: item.url }); item2 = r.item; return r.queue; }).catch(() => {});
        saveCopy(item2.id, article);
      }
    }
    if (!paragraphs.length) { fail(item.scanned ? "This PDF is scanned pages with no text, so it can't be read aloud. Read it in the Reader." : item.source === "file" ? "This book's text is no longer stored. Open the file again." : "This article has no text.", null, null); return; }
    let reader = false;
    if (item.source === "file") tab = fromReader || await readerTab(id);
    else if (fromReader) { tab = fromReader; reader = true; }
    else if (!tab) {
      tab = await pageTab(item.url, false);
      if (tab) { try { await extractFrom(tab.id, "page"); } catch { tab = null; } }
      // No page open, but the article is open in the Reader: it follows there.
      if (!tab) { tab = await readerTab(id); reader = !!tab; }
    }
    item = { ...item2, rate: item.rate, voice: item.voice };
    const begin = start || (item.status === "done" ? { index: 0, charIndex: 0 } : null);
    await startSession({ ...item, paragraphs }, tab ? tab.id : null, tab ? tab.windowId : null, item, begin, reader);
    // Unfinished again: a web article carries its text in the queue again (from its copy or page).
    if (item.status === "done") await mutateQueue((queue) => ListenModel.update(queue, id, { status: "next", index: 0, charIndex: 0, ...(item.source !== "file" ? { paragraphs } : {}) }));
  }

  // A page with saved progress that isn't being read: mark "You left off here" with a Resume action.
  async function showLeftOff(tab) {
    if (!tab || tab.id === undefined) return;
    if (session && session.tabId === tab.id) return;
    const item = (await readQueue()).find((q) => q.source !== "file" && q.status !== "done" && ListenModel.normalizeUrl(q.url) === ListenModel.normalizeUrl(tab.url));
    if (!item || !ListenModel.progress(item).started) return;
    if (session && session.id === item.id) return;
    try { await extractFrom(tab.id, "page"); } catch { return; }
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (id, i, c) => window.__sidebarListen.leftOff(id, i, c), args: [item.id, item.index || 0, item.charIndex || 0] }).catch(() => {});
  }

  // Scroll a page to a paragraph and mark it, whether or not it is being read.
  async function showPassage(tabId, index, charIndex) {
    await chrome.scripting.executeScript({ target: { tabId }, func: (i, c) => window.__sidebarListen.show(i, c), args: [index, charIndex || 0] }).catch(() => {});
  }

  // Books open in the Reader page; it scrolls to the paragraph and becomes the session's tab.
  async function openReader(id, at) {
    const url = `${READER()}?item=${encodeURIComponent(id)}&p=${at.index}${at.charIndex ? `&c=${at.charIndex}` : ""}`;
    let tab = await readerTab(id);
    if (tab) {
      await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      // Still opening, or put to sleep by Edge: it doesn't answer, and opens again at the place asked for.
      const tabId = tab.id;
      chrome.runtime.sendMessage({ type: "readerShow", id, index: at.index, charIndex: at.charIndex || 0 }).catch(() => null)
        .then((reply) => (reply && reply.ok) || chrome.tabs.update(tabId, { url })).catch(() => {});
    } else {
      tab = await chrome.tabs.create({ url }).catch(() => null);
    }
    if (tab && session && session.id === id) {
      // A web article playing on its page follows in the Reader from now on.
      if (!inReader()) { clearPage(); session.reader = true; }
      session.tabId = tab.id; session.windowId = tab.windowId;
      broadcast(false);
    }
  }

  // The tab showing this article; with `open`, a new tab that has finished loading when none is.
  async function pageTab(url, open) {
    const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }).catch(() => []);
    const tab = tabs.find((t) => ListenModel.normalizeUrl(t.url) === ListenModel.normalizeUrl(url));
    if (tab || !open) return tab || null;
    const created = await chrome.tabs.create({ url }).catch(() => null);
    if (!created) return null;
    return (await loaded(created.id)) ? created : null;
  }
  // Resolves once the tab has finished loading (true), or was closed (false); gives up waiting after 15 s.
  function loaded(tabId) {
    return new Promise((resolve) => {
      const end = (ok) => { chrome.tabs.onUpdated.removeListener(done); chrome.tabs.onRemoved.removeListener(gone); clearTimeout(timer); resolve(ok); };
      const done = (id, info) => { if (id === tabId && info.status === "complete") end(true); };
      const gone = (id) => { if (id === tabId) end(false); };
      const timer = setTimeout(() => end(true), 15000);
      chrome.tabs.onUpdated.addListener(done);
      chrome.tabs.onRemoved.addListener(gone);
      chrome.tabs.get(tabId).then((t) => { if (t && t.status === "complete" && t.url && t.url !== "about:blank") end(true); }).catch(() => end(false));
    });
  }

  // ── Saved copies of articles: what the Reader shows (ListenModel.articleCopy) ──
  // Written when an article is saved or read, with its pictures fetched by the worker (it may fetch
  // from any site). Kept until the queue item goes for good (dropBooks). Never blocks playback.
  async function fetchImage(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const response = await fetch(url, { signal: ctrl.signal, credentials: "omit" });
      if (!response.ok) return null;
      const blob = await response.blob();
      return /^image\//.test(blob.type) && blob.size > 100 && blob.size <= ListenModel.COPY_IMAGE_BYTES ? blob : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }
  async function saveCopyNow(id, article) {
    if (!id || !article || !article.paragraphs || !article.paragraphs.length) return false;
    const old = await BookStore.get(id).catch(() => null);
    if (ListenModel.sameCopy(old, article)) return true;
    const { copy, fetches } = ListenModel.articleCopy(id, article);
    const images = {};
    for (let k = 0; k < fetches.length; k += 6) { // a few at a time
      await Promise.all(fetches.slice(k, k + 6).map(async (f) => { const blob = await fetchImage(f.url); if (blob) images[f.path] = blob; }));
    }
    copy.figures = copy.figures.filter((f) => images[f.src]);
    // Written on the queue's chain, and only while the item is still saved (it may have been removed meanwhile).
    let saved = false;
    await mutateQueue(async (queue) => {
      if (!queue.some((q) => q.id === id)) return null;
      await BookStore.remove(id); // the old copy's pictures go with it
      await BookStore.put(copy);
      await BookStore.putImages(id, images);
      saved = true;
      return null;
    });
    if (saved && typeof ReaderSync !== "undefined") ReaderSync.copySaved(id); // iPad sync sends it
    return saved;
  }
  const saveCopy = (id, article) => saveCopyNow(id, article).catch((error) => { console.warn("Listen: couldn't save the article's copy", id, error); return false; });

  // Read an article's page in a tab of its own, in the background, and close it again. An open tab
  // showing it is used as it is. Resolves to the article, or null when the page can't be reached or read.
  async function extractQuietly(url) {
    const open = await pageTab(url, false);
    if (open) return extractFrom(open.id, "page").catch(() => null);
    const tab = await chrome.tabs.create({ url, active: false }).catch(() => null);
    if (!tab) return null;
    try {
      if (!(await loaded(tab.id))) return null;
      await new Promise((resolve) => setTimeout(resolve, 300)); // late scripts settle
      return await extractFrom(tab.id, "page").catch(() => null);
    } finally { chrome.tabs.remove(tab.id).catch(() => {}); }
  }

  // The copy "Open in Reader" needs: the stored one; else one from the text the queue item still has;
  // else (an article finished before copies were kept) one read from its page again. { ok, message }
  async function ensureCopy(item) {
    const copy = await BookStore.get(item.id).catch(() => null);
    const from = ListenModel.copySource(item, copy);
    if (from === "copy") return { ok: true };
    if (from === "queue") {
      await mutateQueue(async (queue) => { if (queue.some((q) => q.id === item.id)) await BookStore.put(ListenModel.copyFromItem(item)); return null; });
      if (typeof ReaderSync !== "undefined") ReaderSync.copySaved(item.id);
      return { ok: true };
    }
    if (from === "none") return { ok: false, message: "This article's text wasn't saved, and it has no page to read it from." };
    toast("Getting the article from its page…");
    const article = await extractQuietly(item.url);
    if (!article || !article.paragraphs || !article.paragraphs.length) {
      return { ok: false, message: "Couldn't reach the article's page, and its text wasn't saved before. Try again when the page is back." };
    }
    if (!(await saveCopyNow(item.id, { ...article, url: item.url }).catch(() => false))) return { ok: false, message: "Couldn't save a copy of this article." };
    // The queue item kept only lengths: match them (and the contents) to the text the Reader now has.
    await mutateQueue((queue) => {
      const q = queue.find((x) => x.id === item.id);
      if (!q || Array.isArray(q.paragraphs)) return null;
      return ListenModel.update(queue, item.id, { lengths: article.paragraphs.map((p) => p.length), toc: article.toc || [] });
    }).catch(() => {});
    return { ok: true };
  }

  // Saved articles from before every save kept an offline copy (Up next, from "Save for later"), or
  // whose copy failed: one is made in the background from the text the queue item still holds (no
  // page is opened). Runs when the worker starts; iPad sync sends each copy made (ensureCopy).
  async function backfillCopies() {
    const ids = await BookStore.ids().catch(() => null);
    if (!ids) return 0;
    const missing = ListenModel.missingCopies(await readQueue(), ids);
    for (const id of missing) {
      const item = (await readQueue()).find((q) => q.id === id);
      if (item) await ensureCopy(item).catch((error) => console.warn("Listen: couldn't make a saved copy", id, error));
    }
    return missing.length;
  }

  // "Open in Reader" for a saved article: its copy as a clean page, at the place playing or saved. Books go to their Reader as before.
  async function openInReader(id, at = null) {
    const item = (await readQueue()).find((q) => q.id === id);
    if (!item) return;
    if (item.source === "file") { await openPage(id, at); return; }
    const ready = await ensureCopy(item);
    if (!ready.ok) { toast(ready.message); return; }
    const playing = session && session.id === id;
    const where = at || (playing ? { index: session.index, charIndex: session.charIndex }
      : ListenModel.placeOf(item)); // a finished one: the top, or where you last reread it
    await openReader(id, where);
  }

  // Open (or switch to) the article's own page. If it's the one playing, highlighting follows there.
  // at: { index, charIndex } scrolls to that passage (a bookmark); without it, a playing article
  // shows where it is. Books open in the Reader.
  async function openPage(id, at = null) {
    const item = id ? (await readQueue()).find((q) => q.id === id) : null;
    const current = !!(session && (!id || session.id === id));
    if ((item && item.source === "file") || (!item && isFile())) {
      const bookId = item ? item.id : session.id;
      const where = at || (current ? { index: session.index, charIndex: session.charIndex } : ListenModel.placeOf(item));
      await openReader(bookId, where);
      return;
    }
    const url = item ? item.url : session && session.url;
    if (!url || !/^https?:/.test(url)) return;
    const tab = await pageTab(url, true);
    if (!tab) return;
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    if (session && ListenModel.normalizeUrl(session.url) === ListenModel.normalizeUrl(url)) {
      try { await extractFrom(tab.id, "page"); } catch { return; }
      if (!session || ListenModel.normalizeUrl(session.url) !== ListenModel.normalizeUrl(url)) return;
      if (session.tabId !== tab.id) clearPage();
      session.tabId = tab.id; session.windowId = tab.windowId; session.reader = false;
      broadcast();
      const spot = at || { index: session.index, charIndex: session.charIndex };
      if (!session.playing || at) await showPassage(tab.id, spot.index, spot.charIndex);
    } else if (at) {
      try { await extractFrom(tab.id, "page"); } catch { return; }
      await showPassage(tab.id, at.index, at.charIndex);
    } else await showLeftOff(tab);
  }

  function toggle() {
    if (!session || session.error && !session.paragraphs[0]) return;
    session.playing = !session.playing;
    session.error = "";
    if (session.playing) moved(); // pressing play is a request to see where it reads
    if (!session.playing) { generation++; stopVoices(); setKeepAlive(false); session.placeAt = Date.now(); }
    broadcast(false);
    if (session.playing) speak();
  }

  // An explicit move (skip, seek, contents, bookmark): pages scroll there and follow again.
  function moved() { session.seek = ++seekCount; session.following = true; session.placeAt = Date.now(); }

  // The page (or Reader) reports when you scroll away from the reading position, or come back.
  function setFollow(on, tab, readerItem) {
    if (!session) return;
    const mine = (tab && tab.id === session.tabId) || (inReader() && readerItem === session.id);
    if (!mine || session.following === !!on) return;
    session.following = !!on;
    broadcast(false);
  }

  // "Back to reading": bring the reading tab forward and scroll to the passage.
  async function backToReading() {
    if (!session) return;
    if (inReader()) { moved(); await openReader(session.id, { index: session.index, charIndex: session.charIndex }); broadcast(false); return; }
    const tab = session.tabId !== null ? await chrome.tabs.get(session.tabId).catch(() => null) : null;
    if (!tab) { moved(); await openPage(session.id); return; }
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    moved(); broadcast(false);
  }

  function jump(index) {
    if (!session) return;
    session.index = Math.max(0, Math.min(index, session.paragraphs.length - 1));
    session.charIndex = 0; session.error = ""; moved();
    session.allow = ListenModel.skipAt(session.skips, session.index);
    broadcast();
    if (session.playing) speak();
  }

  async function command(cmd, value) {
    if (placing) await placing.catch(() => {});
    if (!["toggle", "rate", "voice", "sleep", "bookmark", "follow"].includes(cmd)) passageStop = null;
    if (cmd === "toggle") return toggle();
    if (!session) return;
    if (cmd === "follow") return backToReading();
    if (cmd === "restart") { session.resumed = false; session.playing = true; return jump(0); }
    // With contents, previous/next move by section; otherwise by paragraph.
    if ((cmd === "next" || cmd === "prev") && (session.toc || []).length >= 2) {
      const lengths = session.paragraphs.map((p) => p.length);
      const target = ListenModel.sectionTarget(session.toc, lengths, session.index, session.charIndex, cmd === "next" ? 1 : -1, pace());
      return target === null ? (cmd === "next" ? finish() : undefined) : jump(target);
    }
    if (cmd === "next") return session.index + 1 < session.paragraphs.length ? jump(session.index + 1) : finish();
    if (cmd === "prev") return jump(session.charIndex > 40 ? session.index : session.index - 1);
    if (cmd === "jump") return jump(Number(value) || 0);
    if (cmd === "skip" || cmd === "seek") {
      // Move along the whole article's timeline: ±seconds, or to a fraction of the way through.
      const total = ListenModel.weightTotal(weights());
      const here = ListenModel.offsetIn(weights(), session.index, session.charIndex);
      const target = cmd === "skip" ? here + ListenModel.charsFor(Number(value) || 0, pace()) : Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * total);
      if (cmd === "skip" && target >= total - 1) return finish();
      const spot = ListenModel.locateIn(weights(), target);
      session.index = spot.index; session.charIndex = spot.charIndex; session.error = ""; moved();
      broadcast();
      if (session.playing) speak();
      return;
    }
    if (cmd === "bookmark") {
      const id = session.id;
      if (!id || !session.paragraphs[session.index]) return;
      const mark = ListenModel.makeBookmark(session.paragraphs, session.index, session.charIndex);
      await mutateQueue((queue) => ListenModel.addBookmark(queue, id, mark));
      toast("Bookmarked");
      return;
    }
    if (cmd === "stop") { generation++; stopVoices(); setKeepAlive(false); clearPage(); session = null; setSleep(0); broadcast(); return; }
    if (cmd === "sleep") { setSleep(ListenModel.SLEEP_CHOICES.includes(value) ? value : Number(value) || 0); return; }
    // Speed and voice are remembered for this article or book (and become the default for new ones).
    if (cmd === "rate") {
      const rate = ListenModel.clampRate(value);
      session.rate = rate;
      broadcast(false);
      // A cloud voice changes speed in place (its audio plays faster); the device voice starts the sentence again.
      if (session.playing) { if (CloudVoiceModel.isCloud(session.voiceName)) chrome.runtime.sendMessage({ type: "listenCloudAudio", op: "rate", rate }).catch(() => {}); else speak(); }
      await saveSettings({ rate });
      if (session && session.id) await saveForItem(session.id, { rate });
      return;
    }
    if (cmd === "voice" && value) {
      session.voiceName = value; session.error = ""; delete session.cloudBack;
      broadcast(false); if (session.playing) speak();
      const prefs = await settings();
      await saveSettings({ voices: { ...prefs.voices, [session.lang]: value } });
      if (session && session.id) await saveForItem(session.id, { voice: value });
      return;
    }
  }

  async function saveForItem(id, patch) {
    await mutateQueue((queue) => (queue.some((q) => q.id === id) ? ListenModel.update(queue, id, patch) : null)).catch(() => {});
  }

  // ── The place reached by reading silently (the Reader's "place" op) ──
  // One place per item, shared with Listen. While this item is being spoken, Listen owns it and the
  // Reader's is dropped. The queue decides (ListenModel.place: the newest wins); only a place it took and
  // stored moves a paused session on the item, with that place's time. Commands and Play wait for it
  // (placing), so a Play right behind this message starts from the new place.
  let placing = null;
  function readPlace(id, extra) {
    const run = storePlace(id, extra).finally(() => { if (placing === run) placing = null; });
    placing = run;
    return run;
  }
  async function storePlace(id, extra) {
    if (!session) await restored;
    const spot = { index: extra.index, charIndex: Number(extra.charIndex) || 0, at: Math.min(Number(extra.at) || Date.now(), Date.now()), fig: typeof extra.fig === "string" ? extra.fig : "", count: Number(extra.count) || 0 };
    let took = null;
    await mutateQueue((queue) => {
      if (session && session.id === id && session.paragraphs.length && (session.playing || (spot.at < (session.placeAt || 0) && session.placeAt <= Date.now()))) return null;
      // While something else is being read aloud, this one keeps its spot in the lists.
      const next = ListenModel.place(queue, id, spot, { touch: !(session && session.playing && session.id !== id) });
      took = next && next.find((q) => q.id === id);
      return next;
    });
    if (took) pausedHere(id, took, took.placeAt);
  }
  // The paused session on this item resumes from here: a place the queue took (read on the iPad, or
  // silently in the Reader), and when it was read, so nothing older moves the session after it.
  function pausedHere(id, at, when) {
    if (!session || session.id !== id || session.playing || !session.paragraphs.length) return;
    passageStop = null;
    session.index = Math.max(0, Math.min(Number(at.index) || 0, session.paragraphs.length - 1));
    session.charIndex = Math.max(0, Math.min(Number(at.charIndex) || 0, (session.paragraphs[session.index] || "").length));
    session.placeAt = when;
    session.allow = ListenModel.skipAt(session.skips, session.index);
    broadcast(false);
  }

  // extra: { index, charIndex } for "playAt", "open" and "bookmarkAt", { mark } for "unbookmark".
  async function queueOp(op, id, extra = {}, tab = null) {
    if (placing && op !== "place") await placing.catch(() => {});
    const at = Number.isFinite(extra.index) ? { index: extra.index, charIndex: Number(extra.charIndex) || 0 } : null;
    if (op === "remove") {
      if (session && session.id === id) await command("stop");
      // A book goes to Recently removed (30 days, Undo in the panel); an article is just removed.
      await mutateLibrary(({ queue, removed }) => {
        const moved = ListenModel.removeToBin(queue, removed, id);
        if (moved) return { queue: moved.queue, removed: moved.removed };
        return queue.some((q) => q.id === id) ? { queue: ListenModel.remove(queue, id), removed } : null;
      });
    }
    // Undo / Restore from Recently removed (extra.open: then open it in the Reader).
    if (op === "restore") {
      let back = null;
      await mutateLibrary(({ queue, removed }) => { back = ListenModel.restoreFromBin(queue, removed, id); return back && { queue: back.queue, removed: back.removed }; });
      if (back && extra.open) await openPage(back.item.id);
    }
    // Archive / Unarchive a book (My books ⇄ Archived): only `archivedAt` changes; playback goes on.
    if (op === "archive") await mutateQueue((queue) => ListenModel.archive(queue, id));
    if (op === "unarchive") await mutateQueue((queue) => ListenModel.unarchive(queue, id));
    if ((op === "archive" || op === "unarchive") && typeof ReaderSync !== "undefined") ReaderSync.highlightsChanged(id); // iPad sync sends it
    if (op === "deleteRemoved") await mutateLibrary(({ queue, removed }) => (removed.some((r) => r.id === id) ? { queue, removed: removed.filter((r) => r.id !== id) } : null));
    if (op === "play") { passageStop = null; await playItem(id); }
    if (op === "playAt") {
      const p = extra.passage;
      passageStop = p && p.to && Number.isFinite(p.to.index) ? { id, from: at || { index: 0, charIndex: 0 }, to: { index: p.to.index, charIndex: Number(p.to.charIndex) || 0 }, loop: !!p.loop, rate: p.rate ? ListenModel.clampRate(p.rate) : null } : null;
      await playItem(id, at || { index: 0, charIndex: 0 }, tab && (tab.url || "").startsWith(READER()) ? tab : passageStop ? await readerTab(id) : null);
    }
    if (op === "open") await openPage(id, at);
    if (op === "reader") await openInReader(id, at);
    // A bookmark where you are reading (the Reader's B key), whether or not this item is playing.
    if (op === "bookmarkAt" && at) {
      const item = (await readQueue()).find((q) => q.id === id);
      if (!item) return;
      const paragraphs = session && session.id === id ? session.paragraphs : await paragraphsOf(item);
      if (!paragraphs[at.index]) return;
      const mark = ListenModel.makeBookmark(paragraphs, at.index, at.charIndex);
      await mutateQueue((queue) => ListenModel.addBookmark(queue, id, mark));
      toast("Bookmarked");
    }
    if (op === "place" && at) await readPlace(id, extra);
    if (op === "unbookmark" && extra.mark) await mutateQueue((queue) => ListenModel.removeBookmark(queue, id, extra.mark));
    // Undo a removed bookmark: { bookmark } is the bookmark as it was (same id, so iPad sync sees it again).
    if (op === "restoreBookmark" && extra.bookmark && typeof extra.bookmark.id === "string" && Number.isInteger(extra.bookmark.index)) {
      await mutateQueue((queue) => (queue.some((q) => q.id === id && !(q.bookmarks || []).some((b) => b.id === extra.bookmark.id)) ? ListenModel.addBookmark(queue, id, extra.bookmark) : null));
    }
    // Rename a bookmark or give it a note (All bookmarks in the sidebar): { mark, label?, note? }.
    if (op === "editBookmark" && extra.mark && typeof BookmarksModel !== "undefined") {
      const patch = {};
      if (typeof extra.label === "string") patch.label = extra.label;
      if (typeof extra.note === "string") patch.note = extra.note;
      await mutateQueue((queue) => { const next = BookmarksModel.editMark(queue, id, extra.mark, patch); return next.some((q, i) => q !== queue[i]) ? next : null; });
    }
    // How many highlights the item has (the Reader says so after each change): a finished article with
    // highlights is never pruned.
    if (op === "highlights") {
      if (typeof ReaderSync !== "undefined") ReaderSync.highlightsChanged(id); // iPad sync sends the change
      if (typeof HighlightsFolder !== "undefined") HighlightsFolder.mark(id); // and the highlights folder rewrites its file
      const count = Math.max(0, Number(extra.count) || 0);
      await mutateQueue((queue) => {
        const item = queue.find((q) => q.id === id);
        if (!item || (item.highlights || 0) === count) return null;
        if (count) return ListenModel.update(queue, id, { highlights: count });
        return queue.map((q) => { if (q.id !== id) return q; const { highlights: _gone, ...rest } = q; return rest; });
      });
    }
    // Saved: finished reading (the end of it in the Reader, or Mark as read) is finished like an
    // article listened to the end. Mark as unread puts it back in Saved, with its text from the copy.
    if (op === "markRead") {
      if (session && session.id === id) await command("stop");
      await mutateQueue((queue) => (queue.some((q) => q.id === id && q.status !== "done") ? ListenModel.markRead(queue, id) : null));
    }
    if (op === "markUnread") {
      const item = (await readQueue()).find((q) => q.id === id);
      if (!item || item.status !== "done") return;
      const paragraphs = await paragraphsOf(item);
      await mutateQueue((queue) => queue.map((q) => {
        if (q.id !== id) return q;
        const { readAt: _r, ...rest } = q;
        return { ...rest, status: "next", index: 0, charIndex: 0, updatedAt: Date.now(), ...(paragraphs.length && q.source !== "file" ? { paragraphs } : {}) };
      }));
    }
    if (op === "clear-finished") await mutateQueue((queue) => queue.filter((q) => q.status !== "done" || q.source === "file")); // books stay on the shelf
  }

  // A restarted worker forgets the speech in flight: come back paused at the same paragraph.
  // A place saved after the session was (reading on silently, then the worker stopped) is the newer one.
  let restored = Promise.resolve();
  async function restore() {
    const d = await chrome.storage.session.get(SESSION_KEY).catch(() => ({}));
    const saved = d[SESSION_KEY];
    if (!saved || !saved.id || session) return;
    const item = (await readQueue()).find((q) => q.id === saved.id);
    if (!item) return;
    const paragraphs = await paragraphsOf(item);
    if (!paragraphs.length || session) return;
    session = { ...saved, paragraphs, playing: false };
    if ((item.placeAt || 0) > (saved.savedAt || 0) && item.status !== "done") {
      session.index = Math.min(item.index || 0, paragraphs.length - 1); session.charIndex = item.charIndex || 0; session.placeAt = item.placeAt;
      session.allow = ListenModel.skipAt(session.skips, session.index);
    }
    chrome.tts.stop();
  }

  // A book the panel just stored in IndexedDB joins the queue (the same file again keeps its place).
  // A removed copy of the same file is replaced by the new one (the panel normally restores it instead).
  async function addBook(book) {
    let result = null;
    await mutateLibrary(({ queue, removed }) => {
      result = ListenModel.addBook(queue, book);
      const rest = result.existing ? removed : removed.filter((r) => !(r.item && book.fileKey && r.item.fileKey === book.fileKey));
      if (result.existing) return result.changed ? { queue: result.queue, removed } : null;
      return { queue: result.queue, removed: rest };
    });
    if (result && !result.existing && typeof ReaderSync !== "undefined") ReaderSync.bookAdded(result.item.id); // iPad sync sends it
    return result;
  }

  return {
    init(options) {
      isPanelOpen = options.isPanelOpen || isPanelOpen; ensureMediaHost = options.ensureMediaHost || ensureMediaHost;
      loadStats(); loadCloudUsage(); restored = restore().catch(() => {}); purgeRemoved().catch(() => {});
      setTimeout(() => backfillCopies().catch(() => {}), 3000); // after start-up work settles
      // A cloud piece the previous worker left playing stops (nothing here can follow it).
      chrome.runtime.sendMessage({ type: "listenCloudAudio", op: "stop" }).catch(() => {});
    },
    fromTab, playItem, setFollow, showLeftOff, state: publicState, broadcast, voices, mediaState, mediaAction, cloudEvent,
    cloudVoices: (lang) => cloudVoices(lang).catch(() => null),
    // For Download for offline (offline-audio.js): the saved key and choice, the request context
    // playback uses, usage counting and the toast.
    cloudSetup, cloudContext, cloudModels, cloudCount, toast,
    // A refused storage write was already reported (saveFailed); don't leave it as an unhandled rejection.
    command: (cmd, value) => command(cmd, value).catch((e) => console.warn("Listen:", cmd, e)),
    place: readPlace, // rejects when it couldn't be stored
    queueOp: (op, id, extra, tab) => queueOp(op, id, extra, tab).catch((e) => console.warn("Listen:", op, e)),
    addBook, backfillCopies: () => backfillCopies().catch(() => 0),
    purgeRemoved: (now) => purgeRemoved(now).catch((e) => console.warn("Listen: purge", e)),
    // For iPad sync (reader-sync.js): the queue, a change to one item on the queue's chain (patch(item) →
    // fields to set, or null), and the item playing now.
    items: () => readQueue(),
    patchItem: (id, patch) => mutateQueue((queue) => { const item = queue.find((q) => q.id === id); const p = item && patch(item); return p ? ListenModel.update(queue, id, p) : null; }),
    playingId: () => (session && session.playing ? session.id : null),
    // A place read on the iPad, for an item that is loaded here but paused: it resumes from there.
    pausedAt: async (id, at, when) => { if (!session) await restored; pausedHere(id, at, when); },
  };
})();
