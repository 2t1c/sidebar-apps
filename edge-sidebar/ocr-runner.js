// Text recognition (OCR) for PDF books, worker side: runs one book at a time through the "Sidebar Apps
// OCR" native helper (Apple's Vision framework on this Mac; edge-sidebar-native/ocr-host), in the
// background. Imported by background.js after listen-player.js.
//   • A job starts when the panel adds a PDF that needs it (scanned pages, or a broken text layer:
//     OcrModel.needs), or from the Reader ("Recognise text", "Redo text recognition").
//   • The PDF goes to the helper in base64 chunks (the helper keeps it in its own temporary folder and
//     deletes it afterwards); each page's lines come back as they're ready and are stored at once
//     (BookStore.putOcrPage), so a worker restart carries on from the next page.
//   • Progress is in chrome.storage.local (OcrModel.STATE_KEY: { [itemId]: { status, done, total,
//     kind, error, updatedAt } }), which the shelf tile and the Reader show; Cancel stops it.
//   • Done: the book's text is built from the lines (OcrModel.build) and replaces the old text. Your
//     place, bookmarks and highlights are moved onto the new text (OcrModel.mapper), the page map now
//     points at the recognised lines (the Reader's page view lays them over the pages), and
//     "bookTextReplaced" is announced: a runtime message { type, id } for pages, an event on the worker's
//     global scope (self.addEventListener("bookTextReplaced", (e) => e.detail.id)) and
//     ReaderSync.bookTextReplaced(id) when iPad sync has it, so the new text can be sent on.
// Messages: { type: "ocr", op: "start" | "redo" | "cancel" | "ping" | "state", id } → { ok, state | error }.
const Ocr = (() => {
  const KEY = OcrModel.STATE_KEY;
  const CHUNK = 512 * 1024; // bytes per message to the helper (≈ 700 KB as base64)
  const LANGS = { en: "en-US", fr: "fr-FR", de: "de-DE", es: "es-ES", it: "it-IT", pt: "pt-BR", nl: "nl-NL", sv: "sv-SE", da: "da-DK", no: "nb-NO", nb: "nb-NO", pl: "pl-PL", cs: "cs-CZ", ro: "ro-RO", tr: "tr-TR", id: "id-ID", ms: "ms-MY", vi: "vi-VT", ru: "ru-RU", uk: "uk-UA", zh: "zh-Hans", ja: "ja-JP", ko: "ko-KR", th: "th-TH", ar: "ar-SA" };
  let current = null; // { id, cancelled, port }
  let pumping = false;
  const listeners = new Set();

  // ── State (one write at a time, on a fresh read) ──
  let chain = Promise.resolve();
  function mutate(change) {
    const run = chain.then(async () => {
      const all = ((await chrome.storage.local.get(KEY).catch(() => ({})))[KEY]) || {};
      const next = change({ ...all });
      if (next) await chrome.storage.local.set({ [KEY]: next });
      return next || all;
    });
    chain = run.catch(() => {});
    return run;
  }
  const states = async () => ((await chrome.storage.local.get(KEY).catch(() => ({})))[KEY]) || {};
  const setState = (id, patch) => mutate((all) => { all[id] = { ...(all[id] || {}), ...patch, updatedAt: Date.now() }; return all; });
  // Progress is written at most twice a second (and always for the last page).
  let progressAt = 0;
  function progress(id, done, total) {
    if (done < total && Date.now() - progressAt < 500) return;
    progressAt = Date.now();
    setState(id, { status: "running", done, total });
  }

  // ── The helper ──
  // A connection with a queue of its messages; next() waits for the next one.
  function connect() {
    const port = chrome.runtime.connectNative(OcrModel.HOST);
    const queue = [];
    let waiting = null, gone = null;
    port.onMessage.addListener((m) => { if (waiting) { const w = waiting; waiting = null; clearTimeout(w.timer); w.resolve(m); } else queue.push(m); });
    port.onDisconnect.addListener(() => {
      const message = (chrome.runtime.lastError && chrome.runtime.lastError.message) || "The text recognition helper stopped.";
      gone = new Error(message);
      gone.noHost = /not found|forbidden|not allowed|specified native messaging host/i.test(message);
      if (waiting) { const w = waiting; waiting = null; clearTimeout(w.timer); w.reject(gone); }
    });
    const next = (ms = 60000) => {
      if (queue.length) return Promise.resolve(queue.shift());
      if (gone) return Promise.reject(gone);
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject, timer: setTimeout(() => { waiting = null; reject(new Error("The text recognition helper didn't answer.")); }, ms) };
      });
    };
    // Closing it ourselves fires no onDisconnect: whoever waits is told here.
    const close = () => {
      try { port.disconnect(); } catch {}
      gone ||= new Error("closed");
      if (waiting) { const w = waiting; waiting = null; clearTimeout(w.timer); w.reject(gone); }
    };
    return { port, next, post: (m) => port.postMessage(m), close };
  }
  async function ping() {
    const c = connect();
    try { c.post({ op: "ping" }); const m = await c.next(8000); return m && m.op === "pong" ? { ok: true, version: m.version, macos: m.macos } : { ok: false }; }
    catch (error) { return { ok: false, noHost: !!error.noHost, error: error.message }; }
    finally { c.close(); }
  }
  function base64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const langsOf = (item) => [...new Set([LANGS[String((item && item.lang) || "en").slice(0, 2)] || "en-US", "en-US"])];

  // ── One book ──
  async function recognise(job, item, file, total) {
    const have = new Set((await BookStore.ocrPages(job.id).catch(() => [])).map((p) => p.page));
    const todo = [];
    for (let n = 0; n < total; n++) if (!have.has(n)) todo.push(n);
    if (!todo.length) return;
    await setState(job.id, { status: "running", done: have.size, total, from: have.size });
    const c = job.conn = connect();
    try {
      c.post({ op: "ping" });
      const pong = await c.next(8000);
      if (pong.op !== "pong") throw new Error("The text recognition helper didn't answer.");
      c.post({ op: "begin", size: file.size });
      if ((await c.next()).op !== "ready") throw new Error("The text recognition helper couldn't take the file.");
      for (let at = 0, seq = 0; at < file.size; at += CHUNK, seq++) {
        if (job.cancelled) return;
        c.post({ op: "chunk", seq, data: base64(new Uint8Array(await file.slice(at, at + CHUNK).arrayBuffer())) });
        const ack = await c.next();
        if (ack.op !== "ack") throw new Error(ack.error || "The file didn't reach the text recognition helper.");
      }
      c.post({ op: "run", pages: todo, langs: langsOf(item) });
      let done = have.size;
      const parts = new Map();
      for (;;) {
        if (job.cancelled) return;
        const m = await c.next(180000);
        if (m.op === "start") continue;
        if (m.op === "page") {
          const lines = [...(parts.get(m.page) || []), ...(m.lines || [])];
          if (m.more) { parts.set(m.page, lines); continue; }
          parts.delete(m.page);
          await BookStore.putOcrPage(job.id, { page: m.page, lines: OcrModel.pageLines(lines), width: m.width || 0, height: m.height || 0 });
          progress(job.id, ++done, total);
          continue;
        }
        if (m.op === "done") return;
        if (m.op === "cancelled") return;
        if (m.op === "error") throw new Error(m.error || "Text recognition failed.");
      }
    } finally { c.close(); job.conn = null; }
  }

  async function run(id) {
    const job = current = { id, cancelled: false, conn: null };
    try {
      const item = (await Listen.items()).find((q) => q.id === id);
      if (!item) { await mutate((all) => { delete all[id]; return all; }); return; }
      const [file, map] = await Promise.all([BookStore.pdfFile(id).catch(() => null), BookStore.pdfMap(id).catch(() => null)]);
      if (!file || !map || !Array.isArray(map.sizes)) { await setState(id, { status: "failed", error: "this book's PDF file isn't kept. Open the PDF again from the sidebar, then try again." }); return; }
      const total = map.pages || map.sizes.length;
      await setState(id, { status: "running", total, error: "" });
      await recognise(job, item, file, total);
      if (job.cancelled) return;
      await setState(id, { status: "building", done: total, total });
      const pages = [];
      for (const p of await BookStore.ocrPages(id)) pages[p.page] = p;
      const missing = [];
      for (let n = 0; n < total; n++) if (!pages[n]) missing.push(n);
      if (missing.length) throw new Error(`${missing.length} pages weren't recognised`);
      const built = OcrModel.build(pages, map.sizes, map.outline || []);
      if (!built.paragraphs.length) { await setState(id, { status: "done", empty: true, error: "" }); return; }
      await replace(id, built, pages, map);
      await setState(id, { status: "done", empty: false, error: "", paragraphs: built.paragraphs.length });
    } catch (error) {
      if (job.cancelled) return;
      console.warn("OCR:", id, error);
      if (error && error.noHost) await setState(id, { status: "nohost", error: "" });
      else await setState(id, { status: "failed", error: String((error && error.message) || error).replace(/\.$/, "") });
    } finally { if (current === job) current = null; }
  }

  // ── The recognised text replaces the book's text ──
  async function replace(id, built, pages, map) {
    const old = (await BookStore.get(id)) || {};
    const oldParas = Array.isArray(old.paragraphs) ? old.paragraphs : [];
    const paragraphs = built.paragraphs;
    const { toc, skips } = BookModel.markBackMatter(built.toc || [], paragraphs.length);
    const lang = ListenModel.detectLang(paragraphs.slice(0, 40).join(" "), old.lang || "");
    const m = oldParas.length ? OcrModel.mapper(oldParas, paragraphs) : null;
    // Where you are: the live session when this book is loaded, else the saved place.
    const live = Listen.state();
    const loaded = live && live.id === id ? live : null;
    const items = await Listen.items();
    const item = items.find((q) => q.id === id);
    if (!item) return;
    const from = loaded ? { index: loaded.index, charIndex: loaded.charIndex || 0 } : { index: item.index || 0, charIndex: item.charIndex || 0 };
    const to = m && (from.index || from.charIndex) ? m.at(from.index, from.charIndex) : { index: 0, charIndex: 0 };
    const wasPlaying = !!(loaded && loaded.playing);
    if (loaded) await Listen.command("stop");
    const { scanned: _s, ...rest } = old;
    await BookStore.put({ ...rest, paragraphs, levels: built.levels || [], toc, skips, figures: [], links: [], notes: [], anchors: {}, noteTexts: {}, lang,
      ocr: { v: OcrModel.VERSION, at: Date.now(), kind: old.scanned ? "scanned" : "broken", pages: pages.length } });
    await BookStore.putPdfMap(id, { ...map, spans: built.spans, ocr: { v: OcrModel.VERSION, lines: pages.map((p) => (p && p.lines) || []) } });
    await Listen.patchItem(id, (q) => {
      const bookmarks = (q.bookmarks || []).map((b) => {
        if (!m) return b;
        const at = m.at(b.index, b.charIndex || 0);
        if (!at.found) return null;
        const fresh = ListenModel.makeBookmark(paragraphs, at.index, at.charIndex);
        return { ...b, index: fresh.index, charIndex: fresh.charIndex, snippet: fresh.snippet, at: fresh.at };
      }).filter(Boolean);
      return { lengths: paragraphs.map((p) => p.length), toc, skips, lang, scanned: false, index: to.index, charIndex: to.charIndex, placeAt: q.placeAt, bookmarks };
    });
    // Highlights move with their letters; one whose text can't be found stays as it was (listed, not drawn).
    let moved = 0;
    if (m) {
      for (const h of await HighlightStore.list(id).catch(() => [])) {
        const r = m.range(h);
        const fresh = r && HighlightModel.make(paragraphs, id, r, h.color, Date.now(), h.heading);
        if (!fresh) continue;
        await HighlightStore.put({ ...h, index: fresh.index, start: fresh.start, endIndex: fresh.endIndex, end: fresh.end, text: fresh.text, prefix: fresh.prefix, suffix: fresh.suffix, updatedAt: Date.now() });
        moved++;
      }
      if (moved) await HighlightStore.changed(id).catch(() => {});
    }
    announce(id);
    if (wasPlaying) Listen.queueOp("playAt", id, { index: to.index, charIndex: to.charIndex });
  }

  function announce(id) {
    chrome.runtime.sendMessage({ type: "bookTextReplaced", id }).catch(() => {});
    try { self.dispatchEvent(new CustomEvent("bookTextReplaced", { detail: { id } })); } catch {}
    try { if (typeof ReaderSync !== "undefined" && typeof ReaderSync.bookTextReplaced === "function") ReaderSync.bookTextReplaced(id); } catch (e) { console.warn("OCR: sync hook", e); }
    for (const fn of listeners) { try { fn(id); } catch {} }
  }

  // ── The queue: queued jobs run one after another; a restarted worker carries on ──
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      for (;;) {
        const all = await states();
        const next = Object.entries(all).filter(([, s]) => s.status === "queued").sort((a, b) => (a[1].queuedAt || 0) - (b[1].queuedAt || 0))[0];
        if (!next) break;
        await run(next[0]);
      }
    } finally { pumping = false; }
  }
  async function start(id, redo = false, kind = "") {
    const items = await Listen.items();
    const item = items.find((q) => q.id === id);
    if (!item || item.kind !== "pdf") return { ok: false, error: "Only PDF books can be recognised." };
    if (!(await BookStore.hasPdfFile(id).catch(() => false))) return { ok: false, error: "This book's PDF file isn't kept. Open the PDF again from the sidebar first." };
    const host = await ping();
    if (!host.ok) {
      const state = await setState(id, host.noHost ? { status: "nohost", error: "", kind } : { status: "failed", error: host.error || "the helper didn't answer", kind });
      return { ok: false, state: state[id], error: host.noHost ? OcrModel.label({ status: "nohost" }) : host.error };
    }
    if (current && current.id === id) return { ok: true, state: (await states())[id] };
    if (redo) await BookStore.clearOcr(id).catch(() => {});
    const all = await mutate((s) => { s[id] = { ...(s[id] || {}), status: "queued", done: 0, total: 0, error: "", queuedAt: Date.now(), updatedAt: Date.now(), ...(kind ? { kind } : {}) }; return s; });
    pump();
    return { ok: true, state: all[id] };
  }
  async function cancel(id) {
    if (current && current.id === id) {
      current.cancelled = true;
      if (current.conn) { try { current.conn.post({ op: "cancel" }); } catch {} setTimeout(() => current && current.conn && current.conn.close(), 300); }
    }
    const all = await mutate((s) => (s[id] ? (s[id] = { ...s[id], status: "cancelled", updatedAt: Date.now() }, s) : null));
    return { ok: true, state: all[id] };
  }
  // A book removed for good: its state goes (its pages go with the PDF in BookStore.remove).
  async function forget(ids) {
    for (const id of ids) if (current && current.id === id) await cancel(id);
    await mutate((s) => { let changed = false; for (const id of ids) if (s[id]) { delete s[id]; changed = true; } return changed ? s : null; });
  }

  async function init() {
    // A job that was running when the worker stopped goes back in the queue (stored pages are kept).
    await mutate((s) => { let changed = false; for (const v of Object.values(s)) if (v.status === "running" || v.status === "building") { v.status = "queued"; changed = true; } return changed ? s : null; });
    // States of books no longer on the shelf (or in Recently removed) go.
    const items = await Listen.items();
    const removed = ((await chrome.storage.local.get(ListenModel.REMOVED_KEY).catch(() => ({})))[ListenModel.REMOVED_KEY]) || [];
    const known = new Set([...items.map((q) => q.id), ...removed.map((r) => r.id)]);
    const gone = Object.keys(await states()).filter((id) => !known.has(id));
    if (gone.length) await forget(gone);
    pump();
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== "ocr") return false;
    const reply = (p) => p.then(sendResponse, (e) => sendResponse({ ok: false, error: (e && e.message) || String(e) }));
    if (msg.op === "start" || msg.op === "redo") { reply(start(msg.id, msg.op === "redo", msg.kind || "")); return true; }
    if (msg.op === "cancel") { reply(cancel(msg.id)); return true; }
    if (msg.op === "ping") { reply(ping()); return true; }
    if (msg.op === "state") { reply(states().then((s) => ({ ok: true, state: s[msg.id] || null }))); return true; }
    return false;
  });
  setTimeout(() => init().catch((e) => console.warn("OCR: init", e)), 1500);

  return { start, cancel, ping, states, forget, onReplaced: (fn) => listeners.add(fn) };
})();
