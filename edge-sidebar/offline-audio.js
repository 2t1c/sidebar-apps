// Download for offline (worker): fetches every piece of a book's chosen chapters with the cloud voice
// (the same pieces and cache keys playback asks for, in the voice startCloud would use) into its own
// cache, listen-offline-v1, which the playback cache's trimming never touches. Playback looks in every
// cache (caches.match), so a downloaded piece plays for free with no internet. One download at a time,
// three requests at once, retries on busy/server errors; Cancel keeps what's in, and starting again
// skips it. State in storage.local listen_offline_v1 (the panel draws from it). Requests go only to
// OpenRouter, with the key the user saved; the key is never logged. Imported by background.js after
// listen-player.js.
const OfflineAudio = (() => {
  const M = OfflineAudioModel;
  let run = null;            // the download in progress: { id, abort, keepAlive, stopped, removed }
  let chain = Promise.resolve();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function read() {
    const d = await chrome.storage.local.get(M.KEY).catch(() => ({}));
    return M.normalize(d[M.KEY]);
  }
  // Changes run one at a time on a fresh read. change(state) → the next state, or null for no write.
  function mutate(change) {
    const p = chain.then(async () => {
      const state = await read();
      const next = change(state);
      if (next) await chrome.storage.local.set({ [M.KEY]: next });
      return next || state;
    });
    chain = p.catch(() => {});
    return p;
  }
  async function manifest(id) {
    try {
      const r = await (await caches.open(M.CACHE)).match(M.manifestUrl(id));
      const data = r ? await r.json() : null;
      return Array.isArray(data && data.urls) ? data.urls : [];
    } catch { return []; }
  }
  async function writeManifest(id, urls) {
    const cache = await caches.open(M.CACHE);
    await cache.put(M.manifestUrl(id), new Response(JSON.stringify({ id, urls }), { headers: { "Content-Type": "application/json" } }));
  }
  async function bytesOf(urls) {
    const cache = await caches.open(M.CACHE);
    let n = 0;
    for (const url of urls) { const r = await cache.match(url); if (r) n += Number(r.headers.get("X-Size")) || 0; }
    return n;
  }

  // The model and spoken voice a download of book `id` in `voice` uses: those of its download (or its
  // paused job) in the same voice, so downloading more extends it even after the model changed in
  // Audio downloads; else the current setup's.
  async function contextFor(id, voice, lang, setup) {
    const state = await read();
    const prior = [state.books[id], state.job && state.job.id === id ? state.job : null].find((r) => r && r.voice === voice && r.model && r.spoken);
    if (!prior) return Listen.cloudContext(voice, lang);
    const listed = (await Listen.cloudModels()).find((m) => m.id === prior.model);
    return { key: setup.key, model: prior.model, voice: prior.spoken, perMillion: (listed && listed.perMillion) || null };
  }

  async function itemOf(id) { return (await Listen.items()).find((q) => q.id === id && q.source === "file") || null; }

  // What the panel's chooser needs: the voice a download would use, its price, this book's download,
  // the running job and the space all downloads take. Works offline (stored model list).
  async function info(id) {
    const state = await read();
    const item = id ? await itemOf(id) : null;
    const setup = await Listen.cloudSetup();
    let voice = null, perMillion = null;
    if (setup && item) {
      const prefs = (await chrome.storage.local.get(ListenModel.SETTINGS_KEY).catch(() => ({})))[ListenModel.SETTINGS_KEY] || {};
      const value = M.downloadVoice(item, prefs, setup);
      const ctx = await contextFor(id, value, item.lang, setup).catch(() => null);
      if (ctx) { perMillion = ctx.perMillion; voice = { value, model: ctx.model, spoken: ctx.voice }; }
    }
    return { hasKey: !!setup, voice, perMillion, record: (id && state.books[id]) || null, job: state.job, total: M.totalBytes(state) };
  }

  // Start (or resume) a download of `ranges` ([[start, end]] paragraph ranges) of book `id`.
  // `run` is taken before the first await, so a second press (a double-click) gets "running".
  async function start(id, ranges) {
    if (run) return { error: run.id === id ? "running" : "busy" };
    const me = run = { id, abort: new AbortController(), keepAlive: null, stopped: false, removed: false };
    const give = (reply) => { if (run === me) run = null; return reply; };
    try {
      const item = await itemOf(id);
      if (!item) return give({ error: "gone" });
      const setup = await Listen.cloudSetup();
      if (!setup) return give({ error: "key" });
      // Without the model list the spoken voice (and so every piece's name) could differ from playback's.
      if (!(await Listen.cloudModels()).length) return give({ error: "models" });
      const prefs = (await chrome.storage.local.get(ListenModel.SETTINGS_KEY).catch(() => ({})))[ListenModel.SETTINGS_KEY] || {};
      const voice = M.downloadVoice(item, prefs, setup);
      const ctx = await contextFor(id, voice, item.lang, setup);
      if (!ctx) return give({ error: "key" });
      const book = await BookStore.get(id).catch(() => null);
      const paragraphs = book && Array.isArray(book.paragraphs) ? book.paragraphs : [];
      // Kept chapter by chapter (not merged), so a stop part way still counts each finished chapter.
      const wanted = (Array.isArray(ranges) ? ranges : []).filter((r) => Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[1] > r[0]).map((r) => [r[0], r[1]]);
      const list = M.pieces(paragraphs, wanted, item.skips);
      if (!list.length) return give({ error: "empty" });
      if (me.stopped) return give({ error: "cancelled" });
      me.keepAlive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000);
      const urls = await Promise.all(list.map((p) => CloudVoiceModel.cacheKey(ctx.model, ctx.voice, p.text)));
      // The manifest lists every piece first, so a stop part way still leaves nothing untracked. Another
      // voice's download of this book stays (and plays) until this one finishes, then it is replaced.
      await writeManifest(id, [...new Set([...(await manifest(id)), ...urls])]);
      const job = { id, title: item.title || "", voice, model: ctx.model, spoken: ctx.voice, ranges: wanted, done: 0, total: list.length, status: "running", error: "", at: Date.now() };
      await mutate((s) => ({ ...s, job }));
      // Pressing play afterwards uses the downloaded voice.
      if (ListenModel.itemPrefs(item, prefs, item.lang).voice !== voice) Listen.patchItem(id, () => ({ voice })).catch(() => {});
      download(me, job, ctx, list, urls, item.skips || []).catch((error) => console.warn("Listen: download for offline stopped", error && error.message));
      return { ok: true };
    } catch (error) {
      clearInterval(me.keepAlive);
      console.warn("Listen: download for offline couldn't start", error && error.message);
      return give({ error: "failed" });
    }
  }

  // One piece into the offline cache: already there (free), copied from the playback cache (free),
  // or fetched. Resolves to the characters fetched (0 when free). A full disk rejects with { full }.
  const store = (cache, url, response) => cache.put(url, response).catch((error) => { throw Object.assign(new Error("disk full"), { full: true, cause: error }); });
  async function piece(ctx, text, url, me) {
    const signal = me.abort.signal;
    const halt = () => Object.assign(new Error("cancelled"), { cancelled: true });
    const cache = await caches.open(M.CACHE);
    if (await cache.match(url)) return 0;
    const played = await (await caches.open(CloudVoiceModel.CACHE)).match(url);
    if (played) { await store(cache, url, played); return 0; }
    for (let attempt = 0; ; attempt++) {
      // Cancel also ends retries already waiting.
      if (signal.aborted || me.stopped) throw halt();
      if (navigator.onLine === false) throw Object.assign(new Error("offline"), { status: 0 });
      let response = null;
      try {
        // At most a minute a piece: a connection that hangs pauses the download (no retry, Resume later).
        response = await fetch(AudioExportModel.OR_SPEECH, {
          method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
          headers: { Authorization: `Bearer ${ctx.key}`, "Content-Type": "application/json" },
          body: JSON.stringify(CloudVoiceModel.speechBody(ctx.model, ctx.voice, text)),
        });
      } catch (error) {
        if (signal.aborted) throw halt();
        if (error && error.name === "TimeoutError") throw Object.assign(new Error("no answer"), { status: 0 });
      }
      const status = response ? response.status : 0;
      const blob = response && response.ok ? await response.blob().catch(() => null) : null;
      if (blob && blob.size) {
        Listen.cloudCount(text.length); // paid for, even if it can't be kept
        await store(cache, url, new Response(blob, { headers: { "Content-Type": "audio/mpeg", "X-Size": String(blob.size), "X-At": String(Date.now()) } }));
        return text.length;
      }
      if (!AudioExportModel.retryable(status === 200 ? 500 : status) || attempt >= 3) throw Object.assign(new Error("request failed"), { status: status === 200 ? 500 : status });
      const wait = M.retryWait(attempt, response && response.headers.get("Retry-After"));
      for (let t = 0; t < wait && !me.stopped; t += 250) await sleep(Math.min(250, wait - t));
    }
  }

  async function download(me, job, ctx, list, urls, skips) {
    const { id } = job;
    const done = {};
    let next = 0, count = 0, failure = null, savedAt = 0;
    const report = (force = false) => {
      if (!force && Date.now() - savedAt < 400) return;
      savedAt = Date.now();
      const n = count;
      mutate((s) => (s.job && s.job.id === id && s.job.at === job.at ? { ...s, job: { ...s.job, done: n } } : null)).catch(() => {});
    };
    const worker = async () => {
      while (!failure && !me.stopped && next < list.length) {
        const k = next++;
        try { await piece(ctx, list[k].text, urls[k], me); done[k] = true; count++; report(); }
        catch (error) { if (!failure) failure = error; }
      }
    };
    try {
      await Promise.all(Array.from({ length: M.CONCURRENCY }, worker));
      // Removed while it ran: Remove download has cleared everything; write nothing back.
      if (me.removed) return;
      // What's in is kept: the chapters whose pieces are all here count as downloaded.
      const got = M.doneRanges(job.ranges, M.finishedRanges(list, done), skips);
      if (!failure && me.stopped && count < list.length) failure = { cancelled: true };
      const status = !failure ? null : failure.cancelled || failure.status === 0 || AudioExportModel.retryable(failure.status) ? "paused" : "failed";
      const error = !failure || failure.cancelled ? "" : failure.full ? "Not enough disk space for the download. Free some space, then Resume." : AudioExportModel.orErrorMessage(failure.status);
      const prev = (await read()).books[id];
      const same = prev && prev.voice === job.voice && prev.model === job.model && prev.spoken === job.spoken;
      // Finished in another voice: that one's audio goes now (a book keeps one download).
      if (prev && !same && !status) {
        const keep = new Set(urls);
        const others = await othersOf(id);
        const cache = await caches.open(M.CACHE);
        for (const url of M.orphans((await manifest(id)).filter((u) => !keep.has(u)), others)) await cache.delete(url);
        await writeManifest(id, [...keep]);
      }
      const all = await manifest(id);
      const bytes = await bytesOf(all).catch(() => 0);
      if (me.removed) return;
      await mutate((s) => {
        if (me.removed) return null;
        const books = { ...s.books };
        const now = books[id];
        const kept = now && now.voice === job.voice && now.model === job.model && now.spoken === job.spoken;
        // Another voice's finished download stays until this one finishes.
        if (!(now && !kept && status)) {
          const ranges = M.mergeRanges([...(kept ? now.ranges : []), ...got]);
          // Pieces in but no whole chapter yet: still recorded, so they show and can be removed.
          if (ranges.length || bytes > 0) books[id] = { voice: job.voice, model: job.model, spoken: job.spoken, ranges, bytes, pieces: all.length, at: Date.now() };
        } else books[id] = { ...now, bytes, pieces: all.length };
        const mine = s.job && s.job.id === id && s.job.at === job.at;
        return { books, job: mine ? (status ? { ...s.job, done: count, status, error } : null) : s.job };
      });
      if (!failure) Listen.toast(`Downloaded for offline: ${job.title}`);
      else if (error) Listen.toast(error);
    } finally {
      clearInterval(me.keepAlive);
      if (run === me) run = null;
    }
  }

  // Cancel: no new requests or retries start; the ones on their way (at most three, likely paid for)
  // get 5 s to arrive and are kept; then they are dropped, so a hanging Wi-Fi can't hold the job.
  function cancel() {
    const me = run;
    if (me) { me.stopped = true; setTimeout(() => me.abort.abort(), 5000); }
    return { ok: true };
  }

  // Delete a book's download: its pieces (unless another downloaded book uses the same one), its list
  // and its record. A download running for it stops first.
  // The piece lists of every other book with a download or a job, whose pieces must stay.
  async function othersOf(id) {
    const state = await read();
    const others = [];
    for (const other of Object.keys(state.books)) if (other !== id) others.push(await manifest(other));
    if (state.job && state.job.id !== id) others.push(await manifest(state.job.id));
    return others;
  }
  async function removeNow(id) {
    const cache = await caches.open(M.CACHE);
    for (const url of M.orphans(await manifest(id), await othersOf(id))) await cache.delete(url);
    await cache.delete(M.manifestUrl(id));
  }
  async function remove(id) {
    // The running download stops and writes nothing back (no record reappears after this).
    const me = run && run.id === id ? run : null;
    if (me) { me.removed = true; me.stopped = true; me.abort.abort(); for (let i = 0; i < 50 && run === me; i++) await sleep(100); }
    await removeNow(id);
    await mutate((s) => {
      const books = { ...s.books };
      delete books[id];
      return { books, job: s.job && s.job.id === id ? null : s.job };
    });
    return { ok: true };
  }
  // Books gone for good (not just in Recently removed) lose their download too.
  function drop(ids) {
    for (const id of ids || []) remove(id).catch((error) => console.warn("Listen: couldn't remove a book's offline audio", error && error.message));
  }

  // A worker that stopped mid-download left the job "running": it is paused now (Resume in the panel).
  function init() {
    mutate((s) => (s.job && s.job.status === "running" && !run ? { ...s, job: { ...s.job, status: "paused" } } : null)).catch(() => {});
  }

  async function handle(msg) {
    try {
      if (msg.op === "info") return await info(msg.id);
      if (msg.op === "start") return await start(msg.id, msg.ranges);
      if (msg.op === "cancel") return cancel();
      if (msg.op === "remove") return await remove(msg.id);
      if (msg.op === "dismiss") { await mutate((s) => (s.job && !run ? { ...s, job: null } : null)); return { ok: true }; }
    } catch (error) { console.warn("Listen: offline", msg.op, error && error.message); }
    return { error: "failed" };
  }

  return { init, handle, drop, running: () => (run ? run.id : null) };
})();
