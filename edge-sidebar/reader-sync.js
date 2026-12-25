// iPad sync, worker side. Saved web articles (their copy and pictures), their highlights, place and
// bookmarks go to the iPad Reader's server (reader-ipad, docs/articles-api.md); highlights, place and
// bookmarks changed on the iPad come back. Off until the user pastes the Reader link (side panel:
// Listen → iPad sync). The link holds the server's secret: it is kept in chrome.storage.local only,
// and never logged or shown (errors say what went wrong, never where).
//   Push: a copy saved or updated (Listen, Save) is sent with its pictures; an article removed for
//   good is deleted there; highlight, bookmark and place changes go as sync ops.
//   Pull: every 2 minutes (alarm), when the side panel or a Reader page opens, and after every push.
//   Offline: everything waits in an outbox in storage and is retried with backoff (reader-sync-model.js).
// Only articles this extension sent are synced.
// Books (EPUB, PDF, text) on the shelf sync too, with their highlights, place and bookmarks. A book has
// a queue id here (l…) and the server's id there (b + a hash of its file, or of its text when the file
// isn't kept here); `books` maps them (BookSyncModel says how a shelf book and a server book are matched,
// and whose text wins). A book opened after linking is sent (its file, else its text and pictures);
// books already on both sides are matched, never sent twice; "Send all books" sends the rest. Books
// added on the iPad come onto the shelf. A book removed here is deleted there only once it leaves
// Recently removed (dropBooks → gone), and not if the same book is back by the time it's sent (onShelf); one deleted on the iPad stays here and isn't sent again by itself.
// Imported by background.js after listen-player.js. Decisions are in ReaderSyncModel and BookSyncModel (pure, tested).
const ReaderSync = (() => {
  const M = ReaderSyncModel, BS = BookSyncModel;
  // { link, host, device, enabledAt, lastSync, error, attempts, nextAt, limit,
  //   pushed: { id: savedAt },               the copy the server has of each article sent
  //   books: { localId: { sid, hash, textAt, count, dirty, images, status } }, each shelf book's server copy
  //   known: { id: { h, b, p, a } },         what the server has of its highlights, bookmarks, place and (books) whether it's archived (id: the local one)
  //   outbox: { articles: { id: "put" | "delete" }, books: { localId: "put" | { delete: sid } }, ops: [op] },
  //   kept: an outbox left by Unlink, for the next link,
  //   relinked: true until the new server has said which books and articles it has (only then are ops sent) }
  // (an op's `book` is the server's id: an article's own, a book's sid).
  let state = null, loading = null, running = null, soonTimer = null, syncing = false, switching = false, applying = null; // applying: the item whose pulled highlights or archived state are being written
  const fresh = (device = "") => ({ link: "", host: "", device, enabledAt: 0, lastSync: 0, error: "", attempts: 0, nextAt: 0, limit: 0, pushed: {}, books: {}, known: {}, outbox: { articles: {}, books: {}, ops: [] } });

  async function load() {
    if (state) return state;
    if (!loading) {
      loading = chrome.storage.local.get(M.KEY).then((d) => {
        const saved = d[M.KEY] || {};
        state = { ...fresh(), ...saved, books: saved.books || {}, outbox: { articles: {}, books: {}, ops: [], ...(saved.outbox || {}) } };
        if (!state.device) state.device = `edge-${Math.random().toString(36).slice(2, 8)}`;
        return state;
      }).catch(() => (state = fresh(`edge-${Math.random().toString(36).slice(2, 8)}`))).finally(() => { loading = null; });
    }
    return loading;
  }
  let saving = Promise.resolve();
  function save() {
    const snapshot = JSON.parse(JSON.stringify(state));
    saving = saving.then(() => chrome.storage.local.set({ [M.KEY]: snapshot })).catch((error) => console.warn("iPad sync: couldn't save its state", error && error.name));
    return saving;
  }

  const pending = () => (state ? Object.keys(state.outbox.articles).length + Object.keys(state.outbox.books).length + state.outbox.ops.length : 0);
  // Each shelf book's state for the panel: { localId: "on" | "syncing" | "too big" | … } (BookSyncModel.badge).
  function bookStatuses() {
    const out = {};
    if (!state || !state.link) return out;
    for (const [id, e] of Object.entries(state.books)) out[id] = e.status || "";
    for (const [id, action] of Object.entries(state.outbox.books)) if (action === "put") out[id] = "syncing";
    return out;
  }
  const status = () => ({ linked: !!(state && state.link), host: state ? state.host : "", syncing, lastSync: state ? state.lastSync : 0, error: state ? state.error : "", pending: pending(), books: bookStatuses() });
  const announce = () => chrome.runtime.sendMessage({ type: "readerSyncStatus", status: status() }).catch(() => {});
  async function setAlarm(on) {
    if (!on) { await chrome.alarms.clear(M.ALARM).catch(() => {}); return; }
    const alarm = await chrome.alarms.get(M.ALARM).catch(() => null);
    if (!alarm) chrome.alarms.create(M.ALARM, { periodInMinutes: M.PERIOD_MIN });
  }

  // ── Requests (the X-Reader header on every one; a failure carries only its status) ──
  const failure = (status) => Object.assign(new Error(M.errorText(status)), { status });
  async function request(base, path, init = {}, ms = 60000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try { return await fetch(base + path, { ...init, headers: { "X-Reader": "1", ...(init.headers || {}) }, cache: "no-store", credentials: "omit", signal: ctrl.signal }); }
    catch { throw failure(0); } // offline, refused, timed out (the error's text may hold the link: dropped)
    finally { clearTimeout(timer); }
  }
  async function json(base, path, init, ms) {
    const res = await request(base, path, init, ms);
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) throw failure(res.status);
    return data || {};
  }

  // ── Push ──
  // An article's copy, then its pictures when the server doesn't have this copy's yet.
  async function pushArticle(base, id) {
    const copy = await BookStore.get(id).catch(() => null);
    const body = M.copyBody(copy);
    if (!body) return;
    const data = await json(base, `api/articles/${encodeURIComponent(id)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (data.status !== "older" && state.pushed[id] !== copy.savedAt) {
      const images = await BookStore.images(id).catch(() => ({}));
      for (const key of (data.article && data.article.images) || []) {
        const blob = images[key];
        if (!blob) continue;
        const res = await request(base, `api/articles/${encodeURIComponent(id)}/images/${encodeURIComponent(key)}`, { method: "PUT", headers: { "Content-Type": /^image\//.test(blob.type) ? blob.type : "image/png" }, body: blob }, 120000);
        if (!res.ok && M.retryable(res.status)) throw failure(res.status); // a refused picture (type, size) is left out
      }
    }
    state.pushed[id] = copy.savedAt;
  }
  // Changes here (highlights, bookmarks, place) of one synced item → ops in the outbox. wid: the item's
  // id on the server (an article's own; a book's sid).
  async function collect(item, tombs, wid = item.id) {
    const k = state.known[item.id] || (state.known[item.id] = { h: {}, b: {} });
    const local = await HighlightStore.list(item.id).catch(() => null);
    if (!local) return;
    const hl = M.highlightOps(item.id, local, tombs, k.h, state.device);
    const bm = M.bookmarkOps(item.id, item.bookmarks || [], k.b, state.device);
    const pr = M.progressOp(item.id, item, k.p, state.device);
    k.h = hl.known; k.b = bm.known;
    const ar = item.source === "file" ? M.archivedOp(item.id, item, k.a, state.device) : null;
    if (pr) k.p = { value: pr.value, updatedAt: pr.updatedAt };
    if (ar) k.a = { value: ar.value, updatedAt: ar.updatedAt };
    const ops = [...hl.ops, ...bm.ops, ...(pr ? [pr] : []), ...(ar ? [ar] : [])].map((o) => (wid === item.id ? o : { ...o, book: wid }));
    if (ops.length) state.outbox.ops = M.compact([...state.outbox.ops, ...ops]);
  }

  // Before the link goes: every change here goes into the outbox, from what the old server had, and the
  // outbox is kept for the next link. Ids there are made from the books themselves (and an article's is its
  // own), so on another server they mean the same book or article, or nothing. Its own copy (a sync still
  // running for the old link can't change it).
  async function unsent() {
    if (state.link) {
      const tombs = await HighlightStore.tombstones().catch(() => []);
      for (const { item, wid } of await syncedItems()) await collect(item, tombs, wid);
    }
    return JSON.parse(JSON.stringify(state.link ? state.outbox : state.kept || state.outbox));
  }

  // ── Pull: one item's state on the server, taken here ──
  async function take(item, remote) {
    const k = state.known[item.id] || (state.known[item.id] = { h: {}, b: {} });
    const [local, tombs] = await Promise.all([HighlightStore.list(item.id), HighlightStore.tombstones(item.id)]);
    const hl = M.pullHighlights(item.id, remote.highlights || {}, local, tombs, k.h);
    k.h = hl.known;
    let copy = null;
    const paragraphsOf = async () => { copy = copy || await BookStore.get(item.id).catch(() => null) || {}; return copy.paragraphs || item.paragraphs || []; };
    if (hl.put.length || hl.drop.length) {
      const paragraphs = await paragraphsOf();
      // Found again in this copy's text (an orphan whose quote is gone is kept and listed, not drawn).
      for (const rec of hl.put) {
        const at = HighlightModel.anchor(paragraphs, rec);
        await HighlightStore.put(at ? { ...rec, index: at.index, start: at.start, endIndex: at.endIndex, end: at.end } : rec);
      }
      for (const id of hl.drop) await HighlightStore.drop(id);
      const count = (await HighlightStore.list(item.id)).length;
      chrome.runtime.sendMessage({ type: "highlightsChanged", itemId: item.id, count }).catch(() => {});
      applying = item.id; // the count's queue op isn't a change to send back
      try { await Listen.queueOp("highlights", item.id, { count }); } finally { applying = null; }
    }
    const bm = M.pullBookmarks(remote.bookmarks || {}, item.bookmarks || [], k.b);
    k.b = bm.known;
    if (bm.add.length || bm.remove.length) {
      const paragraphs = await paragraphsOf();
      await Listen.patchItem(item.id, (q) => {
        const marks = (q.bookmarks || []).filter((m) => !bm.remove.includes(m.id));
        for (const a of bm.add) {
          if (marks.some((m) => m.id === a.id)) continue;
          const made = typeof paragraphs[a.index] === "string" ? ListenModel.makeBookmark(paragraphs, a.index, a.charIndex) : null;
          marks.push({ ...(made || {}), id: a.id, index: a.index, charIndex: a.charIndex, snippet: a.snippet || (made ? made.snippet : ""), createdAt: a.createdAt });
        }
        return { bookmarks: marks.sort((x, y) => x.index - y.index || (x.charIndex || 0) - (y.charIndex || 0)) };
      });
    }
    const pr = M.pullProgress(remote.progress, item, k.p, state.device, Listen.playingId() === item.id);
    k.p = pr.known;
    if (pr.apply) {
      let at = 0; // taken, and when it was read
      await Listen.patchItem(item.id, (q) => {
        if (q.status === "done") return null;
        // Read on here while this was on its way: that place is newer, and is sent next.
        if ((q.placeAt || 0) > remote.progress.updatedAt && q.placeAt <= Date.now()) { k.p = { value: null, updatedAt: remote.progress.updatedAt }; return null; }
        const count = Array.isArray(q.paragraphs) ? q.paragraphs.length : Array.isArray(q.lengths) ? q.lengths.length : 0;
        const index = count ? Math.min(pr.apply.index, count - 1) : pr.apply.index;
        return { index, charIndex: pr.apply.charIndex, placeAt: (at = Math.min(remote.progress.updatedAt, Date.now())) }; // never ahead of this clock: reading on here must count
      });
      if (at) await Listen.pausedAt(item.id, pr.apply, at);
    }
    if (item.source === "file") {
      const ar = M.pullArchived(remote.archived, item, k.a);
      k.a = ar.known;
      if (ar.apply) { applying = item.id; try { await Listen.queueOp(ar.apply, item.id); } finally { applying = null; } }
    }
  }

  // ── Books ──
  const sha = async (blob) => BS.hex(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
  const entry = (id) => state.books[id] || (state.books[id] = {});
  const taken = (except) => new Set(Object.entries(state.books).filter(([id, e]) => id !== except && e.sid).map(([, e]) => e.sid));
  const removedBooks = async () => ((await chrome.storage.local.get(ListenModel.REMOVED_KEY).catch(() => ({})))[ListenModel.REMOVED_KEY] || []).map((r) => r.item).filter((i) => i && i.source === "file");
  const lid = () => `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const TEXT_KEEP = ["paragraphs", "levels", "toc", "skips", "figures", "links", "notes", "anchors", "noteTexts"];

  // Pictures the server doesn't have: sent only for a book whose file isn't there (its text points
  // into the EPUB; with the file there, the server reads them from it).
  async function sendImages(base, item, record, meta, e) {
    if (e.images) return;
    let hasFile = meta.file === true;
    if (!hasFile && meta.file === undefined) hasFile = !!((await json(base, `api/books/${meta.id}`)).book || {}).hasFile;
    if (!hasFile) {
      for (const path of BS.imagePaths(record)) {
        const blob = await BookStore.image(item.id, path).catch(() => null);
        if (!blob) continue;
        const res = await request(base, `api/books/${meta.id}/image?path=${encodeURIComponent(path)}`, { method: "PUT", headers: { "Content-Type": /^image\//.test(blob.type) ? blob.type : "application/octet-stream" }, body: blob }, 120000);
        if (!res.ok && M.retryable(res.status)) throw failure(res.status); // a refused picture (type, size) is left out
      }
    }
    e.images = true;
  }
  // Pictures of a text that aren't here yet, from the server.
  async function fetchImages(base, sid, localId, text) {
    const have = await BookStore.images(localId).catch(() => ({}));
    const got = {};
    for (const path of BS.imagePaths(text)) {
      if (have[path]) continue;
      const res = await request(base, `api/books/${sid}/image?path=${encodeURIComponent(path)}`, {}, 120000).catch(() => null);
      if (res && res.ok) got[path] = await res.blob();
    }
    if (Object.keys(got).length) await BookStore.putImages(localId, got);
  }

  // The server's text replaces this one (it's newer): the record, the queue item's lengths and contents,
  // a PDF's page map, and the highlights, found again in the new text and sent with their new offsets.
  async function takeText(base, item, meta, e) {
    if (Listen.playingId() === item.id) return false; // not under the voice: next time
    const text = await json(base, `api/books/${meta.id}/text`, {}, 120000);
    const record = await BookStore.get(item.id).catch(() => null);
    if (!record || !Array.isArray(text.paragraphs) || !text.paragraphs.length) return false;
    const next = { ...record, textAt: Number(meta.textAt) || 0, cover: text.cover || record.cover || "" };
    for (const k of TEXT_KEEP) next[k] = text[k] !== undefined ? text[k] : k === "paragraphs" ? record.paragraphs : Array.isArray(record[k]) ? [] : {};
    if (item.kind === "pdf" && typeof PdfViewModel !== "undefined") {
      const map = await BookStore.pdfMap(item.id).catch(() => null);
      if (map && Array.isArray(map.spans)) await BookStore.putPdfMap(item.id, { ...map, spans: PdfViewModel.remap(next.paragraphs, { paragraphs: record.paragraphs, spans: map.spans }) });
    }
    await BookStore.put(next);
    await fetchImages(base, meta.id, item.id, text);
    const lengths = next.paragraphs.map((p) => p.length);
    // The place and bookmarks are found again by their words, and what moved is sent. Each keeps the time
    // it had (just after it), so a later change on the iPad still wins.
    const before = record.paragraphs || [], k = state.known[item.id] || (state.known[item.id] = { h: {}, b: {} });
    const here = { book: e.sid, device: state.device };
    let ops = state.outbox.ops.map((o) => {
      if (o.book !== e.sid || !o.value || o.value.deleted) return o;
      const at = o.field === "progress" ? BS.movePlace(before, next.paragraphs, o.value) : o.field === "bookmark" ? BS.moveMark(before, next.paragraphs, o.value) : null;
      return at ? { ...o, value: { ...o.value, ...at } } : o;
    });
    const waiting = ops.find((o) => o.book === e.sid && o.field === "progress");
    await Listen.patchItem(item.id, (q) => {
      const place = BS.movePlace(before, next.paragraphs, q);
      const unmoved = k.p && k.p.value && k.p.value.index === (Number(q.index) || 0) && (k.p.value.charIndex || 0) === (Number(q.charIndex) || 0);
      if (q.status !== "done" && (unmoved || !k.p)) {
        const at = Math.max(k.p ? (Number(k.p.updatedAt) || 0) + 1 : Number(q.updatedAt) || 0, waiting ? waiting.updatedAt : 0);
        ops.push({ ...here, field: "progress", value: place, updatedAt: at });
        k.p = { value: place, updatedAt: at };
      }
      const bookmarks = (q.bookmarks || []).map((m) => {
        const at = BS.moveMark(before, next.paragraphs, m);
        if (!at) return m;
        const u = Math.max(k.b[m.id] ? k.b[m.id].u : 0, Number(m.createdAt) || 0) + 1;
        ops.push({ ...here, field: "bookmark", value: { id: m.id, ...at, snippet: String(m.snippet || "").slice(0, 300) }, updatedAt: u });
        k.b[m.id] = { u };
        return { ...m, ...at };
      });
      return { lengths, toc: next.toc || [], skips: next.skips || [], ...place, placeAt: q.placeAt, ...(bookmarks.length ? { bookmarks: bookmarks.sort((x, y) => x.index - y.index || (x.charIndex || 0) - (y.charIndex || 0)) } : {}) };
    });
    state.outbox.ops = M.compact(ops);
    const moved = BS.reanchor(next.paragraphs, await HighlightStore.list(item.id).catch(() => []), HighlightModel.anchor);
    for (const h of moved) await HighlightStore.put(h);
    if (moved.length) chrome.runtime.sendMessage({ type: "highlightsChanged", itemId: item.id, count: (await HighlightStore.list(item.id)).length }).catch(() => {});
    e.textAt = Number(meta.textAt) || 0; e.count = lengths.length; delete e.dirty;
    return true;
  }
  // This text or the server's, whichever is newer (BookSyncModel.textDecision).
  async function settleText(base, item, record, meta, e) {
    const count = (record.paragraphs || []).length;
    const decision = BS.textDecision({ count, textAt: record.textAt || 0, dirty: e.dirty }, meta, e.textAt);
    if (decision === "push") {
      const body = BS.textBody(record, { textAt: e.dirty || record.textAt || Date.now() });
      if (!body) { delete e.dirty; e.status = "no text"; return false; } // not a text the server takes: never sent again and again
      const m = (await json(base, `api/books/${meta.id}/text`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 10 * 60e3)).book || {};
      if (m.older) return takeText(base, item, m, e); // a newer text got there first
      e.textAt = Number(m.textAt) || 0; e.count = m.count || count; delete e.dirty;
      return true;
    }
    if (decision === "pull") return takeText(base, item, meta, e);
    e.textAt = Number(meta.textAt) || 0; e.count = meta.count || count;
    if (e.dirty && e.dirty <= e.textAt) delete e.dirty;
    return true;
  }

  // A shelf book → its copy on the server: found there (same file, or same title, author and length),
  // else, when `upload`, sent (its file when it's kept here, else its text). Then the newer text wins,
  // and pictures go if the server has no file to read them from. → the server's meta, or null.
  async function placeBook(base, item, list, upload) {
    const record = await BookStore.get(item.id).catch(() => null);
    if (!record) return null;
    const e = entry(item.id);
    const count = (record.paragraphs || []).length;
    const file = await BookStore.original(item.id).catch(() => null);
    if (file && !e.hash) e.hash = await sha(file);
    let meta = null;
    if (e.sid) meta = list.find((b) => b.id === e.sid) || null;
    if (!meta) {
      const found = BS.match({ hash: e.hash, title: record.title || item.title, author: record.author || item.author, kind: item.kind, count }, list, taken(item.id));
      meta = found ? list.find((b) => b.id === found.id) : null;
    }
    if (!meta) {
      if (!upload) return null;
      if (!count) { e.status = "no text"; return null; } // a scanned PDF: sent once its text is recognised
      const name = BS.fileNameOf(item, item.kind);
      if (file) {
        if (!BS.fits(file.size, state.limit)) { e.status = "too big"; return null; }
        meta = (await json(base, `api/books?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file }, 30 * 60e3)).book;
      } else {
        const body = BS.textBody(record, { kind: item.kind, fileName: name, textAt: record.textAt || 0 });
        if (!body) { e.status = "no text"; return null; }
        meta = (await json(base, "api/books/text", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 10 * 60e3)).book;
      }
      if (!meta || !BS.validId(meta.id)) throw failure(500);
    }
    if (e.sid !== meta.id) { e.sid = meta.id; delete e.textAt; delete e.images; delete e.removed; }
    e.status = "on";
    await settleText(base, item, record, meta, e);
    await sendImages(base, item, await BookStore.get(item.id).catch(() => record) || record, meta, e);
    return meta;
  }

  // A book added on the iPad → onto the shelf: its text and pictures, its file, then a queue item.
  async function pullBook(base, meta) {
    const text = await json(base, `api/books/${meta.id}/text`, {}, 120000);
    const localId = lid();
    const record = BS.recordFrom(localId, meta, text);
    if (!record.paragraphs.length) return;
    await BookStore.put(record);
    await fetchImages(base, meta.id, localId, text);
    const res = await request(base, `api/books/${meta.id}/file`, {}, 30 * 60e3).catch(() => null);
    if (res && res.ok) {
      const blob = await res.blob();
      if (record.kind === "pdf") await BookStore.putPdfFile(localId, blob); else await BookStore.putOriginal(localId, blob);
    }
    // Mapped first, so the new queue item isn't taken for a book to send; the iPad's place is taken as it is.
    state.books[localId] = { sid: meta.id, textAt: Number(meta.textAt) || 0, count: record.paragraphs.length, images: true, status: "on" };
    state.known[localId] = { h: {}, b: {}, p: { value: null, updatedAt: 0 } };
    await save();
    let r = null;
    try { r = await Listen.addBook(BS.queueBook(record)); } catch (error) { console.warn("iPad sync: couldn't add a book from the iPad", error && error.name); }
    if (!r || !r.item || r.item.id !== localId) { // already on the shelf (pulled before): that one is it
      await BookStore.remove(localId).catch(() => {});
      delete state.books[localId]; delete state.known[localId];
      if (r && r.item) { const e = entry(r.item.id); e.sid = meta.id; e.status = "on"; }
    }
  }

  // Is this server book on the shelf, or in Recently removed? By its title and author (a missing author
  // is any), else by its file, or its text (which is what its id is made from). Asked before a delete.
  async function onShelf(meta) {
    const shelf = (await Listen.items()).filter((q) => q.source === "file");
    if (shelf.some((q) => state.books[q.id] && state.books[q.id].sid === meta.id)) return true;
    const t = BS.norm(meta.title), a = BS.norm(meta.author);
    const same = (b) => !!t && BS.norm(b.title) === t && (!a || !BS.norm(b.author) || BS.norm(b.author) === a);
    if ([...shelf, ...await removedBooks()].some(same)) return true;
    for (const q of shelf) {
      const e = entry(q.id);
      const file = e.hash ? null : await BookStore.original(q.id).catch(() => null);
      if (file) e.hash = await sha(file);
      if (e.hash && BS.idOfHash(e.hash) === meta.id) return true;
      const record = await BookStore.get(q.id).catch(() => null);
      if (record && record.paragraphs && BS.idOfHash(await sha(new Blob([JSON.stringify(record.paragraphs)]))) === meta.id) return true;
    }
    return false;
  }

  // Books, once per sync: deletes on the iPad, the books outbox, matching, newer texts, new books there.
  async function syncBooks(base, list) {
    const there = new Map(list.map((b) => [b.id, b]));
    const shelf = (await Listen.items()).filter((q) => q.source === "file");
    // Deleted on the iPad: the book stays here, unmapped, and isn't sent again by itself.
    for (const [id, e] of Object.entries(state.books)) {
      if (!e.sid || there.has(e.sid) || state.outbox.books[id]) continue;
      state.outbox.ops = state.outbox.ops.filter((o) => o.book !== e.sid);
      delete e.sid; delete e.textAt; delete e.images; delete state.known[id];
      e.status = "removed"; e.removed = true;
    }
    let sent = false;
    for (const [id, action] of Object.entries({ ...state.outbox.books })) {
      sent = true;
      try {
        if (action && action.delete) {
          // Not when it's back here since (or isn't there anyway): rather the delete lost than the book.
          const meta = there.get(action.delete);
          if (meta && !(await onShelf(meta))) {
            const res = await request(base, `api/books/${encodeURIComponent(action.delete)}`, { method: "DELETE" });
            if (!res.ok && res.status !== 404) throw failure(res.status);
            there.delete(action.delete);
          }
        } else {
          const item = shelf.find((q) => q.id === id);
          if (item) { const e = entry(id); delete e.removed; if (e.status !== "too big") e.status = ""; await placeBook(base, item, [...there.values()], true); }
        }
      } catch (error) {
        if (M.retryable(error.status)) throw error;
        const e = state.books[id];
        if (e) e.status = error.status === 413 ? "too big" : "failed";
        console.warn("iPad sync: a book was refused", error.status);
      }
      if (state.outbox.books[id] === action) delete state.outbox.books[id];
      await save();
    }
    // Every shelf book: already there (matched, never sent twice), or its text changed on either side.
    const fresh = sent ? (await json(base, "api/books")).books || [] : list;
    const sig = `${fresh.length}:${fresh.reduce((n, b) => Math.max(n, Number(b.addedAt) || 0), 0)}`; // what the server has, roughly
    for (const item of shelf) {
      const e = state.books[item.id];
      if (state.outbox.books[item.id] || (e && e.removed) || (e && (e.status === "too big" || e.status === "failed") && !e.sid)) continue;
      const meta = e && e.sid ? fresh.find((b) => b.id === e.sid) : null;
      if (e && e.sid && meta && (Number(meta.textAt) || 0) === e.textAt && meta.parsed && !e.dirty && e.images) continue; // nothing new
      if (e && !e.sid && e.checked === sig) continue; // no match last time, and nothing new there since
      const placed = await placeBook(base, item, fresh, false);
      if (!placed) entry(item.id).checked = sig;
    }
    // Books added on the iPad (not one here, nor one in Recently removed).
    const locals = [];
    for (const q of [...shelf, ...await removedBooks()]) locals.push({ title: q.title, author: q.author, count: (q.lengths || []).length });
    for (const meta of BS.pullList(fresh, taken(null), locals)) await pullBook(base, meta);
    await save();
  }
  // Every synced item and its id on the server: articles sent from here, books mapped to one there.
  async function syncedItems() {
    const out = [];
    for (const q of await Listen.items()) {
      if (q.source !== "file" && state.pushed[q.id] !== undefined) out.push({ item: q, wid: q.id });
      else if (q.source === "file" && state.books[q.id] && state.books[q.id].sid) out.push({ item: q, wid: state.books[q.id].sid });
    }
    return out;
  }

  // ── One sync: articles, then ops, then one request that sends them and returns every item's state ──
  async function sync({ force = false } = {}) {
    await load();
    if (!state.link || switching) return status();
    if (running) return running;
    if (!force && state.nextAt > Date.now()) return status();
    running = (async () => {
      syncing = true; announce();
      const base = state.link;
      try {
        // Changes made here go into the outbox first, so they wait there while the server can't be reached.
        const tombs = await HighlightStore.tombstones().catch(() => []);
        for (const { item, wid } of await syncedItems()) await collect(item, tombs, wid);
        // Their deletes are in the saved outbox now (or were never on the server): only then are tombstones
        // cleared, so a worker stopped in between sends them again rather than losing them.
        await save();
        // (One of a book or article not compared with this server yet is kept: the delete may be news there.)
        const items = (await syncedItems()).map(({ item }) => item.id), synced = new Set(items);
        const compared = new Set(items.filter((id) => state.known[id] && state.known[id].p));
        const queued = new Set((await Listen.items()).map((q) => q.id));
        // (One of something that isn't synced: kept 90 days, in case it's sent one day.)
        const old = (t) => !state.relinked && !synced.has(t.itemId) && t.updatedAt < Date.now() - 90 * 86400e3;
        const sent = tombs.filter((t) => compared.has(t.itemId) || !queued.has(t.itemId) || old(t));
        if (sent.length) await HighlightStore.clearTombstones(sent.map((t) => t.id)).catch(() => {});
        for (const [id, action] of Object.entries({ ...state.outbox.articles })) {
          try {
            if (action === "delete") {
              const res = await request(base, `api/articles/${encodeURIComponent(id)}`, { method: "DELETE" });
              if (!res.ok && res.status !== 404) throw failure(res.status);
              delete state.pushed[id]; delete state.known[id];
            } else await pushArticle(base, id);
          } catch (error) {
            if (M.retryable(error.status)) throw error;
            console.warn("iPad sync: an article was refused", error.status); // never retried (too big, not valid)
          }
          if (state.outbox.articles[id] === action) delete state.outbox.articles[id];
          await save();
        }
        // The library there: books and articles.
        const library = await json(base, "api/books");
        if (library.limits && Number.isFinite(library.limits.uploadBytes)) state.limit = library.limits.uploadBytes;
        // An article deleted on the iPad isn't synced any more (it stays here; saving it again sends it again).
        const there = new Set((library.articles || []).map((a) => a.id));
        for (const id of Object.keys(state.pushed)) {
          if (there.has(id) || state.outbox.articles[id]) continue;
          delete state.pushed[id]; delete state.known[id];
          state.outbox.ops = state.outbox.ops.filter((o) => o.book !== id);
        }
        await save();
        await syncBooks(base, library.books || []);
        // After a change of link: changes kept from before only go to books and articles this server has.
        if (state.relinked) {
          const has = new Set([...(library.books || []), ...(library.articles || [])].map((x) => x.id).concat(Object.keys(state.pushed), Object.values(state.books).map((e) => e.sid)));
          state.outbox.ops = state.outbox.ops.filter((o) => has.has(o.book));
          delete state.relinked;
        }
        for (const { item, wid } of await syncedItems()) await collect(item, [], wid); // books mapped just now
        const sending = state.outbox.ops.slice(0, M.LIMITS.ops);
        const data = await json(base, "api/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ops: sending }) });
        state.outbox.ops = state.outbox.ops.filter((o) => !sending.includes(o));
        const books = data.books || {};
        for (const { item, wid } of await syncedItems()) await take(item, books[wid] || {});
        // Anything to send back (a place newer here, more ops than one request takes): soon.
        for (const { item, wid } of await syncedItems()) await collect(item, [], wid);
        state.lastSync = Date.now(); state.error = ""; state.attempts = 0; state.nextAt = 0;
        if (state.outbox.ops.length || Object.keys(state.outbox.articles).length || Object.keys(state.outbox.books).length) soon(1000);
      } catch (error) {
        // (A forced one, asked for by a page or a button, doesn't put off the next automatic one.)
        if (!force) { state.attempts = (state.attempts || 0) + 1; state.nextAt = Date.now() + M.backoff(state.attempts); }
        state.error = error && error.status !== undefined ? error.message : "Sync stopped on an error";
        if (!error || error.status === undefined) console.warn("iPad sync:", error && error.name, error && error.message);
      } finally {
        syncing = false;
        await save();
        announce();
        running = null;
      }
      return status();
    })();
    return running;
  }
  function soon(ms = 1500) {
    clearTimeout(soonTimer);
    soonTimer = setTimeout(() => { sync().catch(() => {}); }, ms);
  }

  // ── Hooks from Listen (listen-player.js) ──
  async function copySaved(id) {
    await load();
    if (!state.link || !id) return;
    state.outbox.articles[id] = "put";
    await save(); soon();
  }
  async function gone(ids) {
    await load();
    if (!state.link) return;
    let any = false;
    for (const id of ids || []) {
      if (state.pushed[id] !== undefined) { state.outbox.articles[id] = "delete"; any = true; }
      else if (state.outbox.articles[id]) { delete state.outbox.articles[id]; any = true; }
      state.outbox.ops = state.outbox.ops.filter((o) => o.book !== id);
      // A book gone for good (it left Recently removed): deleted there too.
      const e = state.books[id];
      if (e && e.sid) { state.outbox.ops = state.outbox.ops.filter((o) => o.book !== e.sid); state.outbox.books[id] = { delete: e.sid }; any = true; }
      else if (state.outbox.books[id]) { delete state.outbox.books[id]; any = true; }
      if (e) { delete state.books[id]; delete state.known[id]; any = true; }
    }
    if (any) { await save(); soon(); }
  }
  // A book just added to the shelf here (opened in the panel): sent to the iPad.
  async function bookAdded(id) {
    await load();
    if (!state.link || !id || (state.books[id] && state.books[id].sid)) return;
    state.outbox.books[id] = "put";
    await save(); soon();
  }
  // A book's text was replaced here (a PDF's text recognised by OCR: the "bookTextReplaced" hook). The
  // new text is sent and wins (it's newer); highlights are found again in it and sent with new offsets.
  async function textReplaced(id) {
    await load();
    if (!state.link || !id) return;
    const record = await BookStore.get(id).catch(() => null);
    if (!record) return;
    // Every highlight goes again (found in the new text if it moved; the replacer may have moved it
    // already): a newer updatedAt is what makes the server take the new offsets.
    const now = Date.now();
    const list = await HighlightStore.list(id).catch(() => []);
    const moved = new Map(BS.reanchor(record.paragraphs || [], list, HighlightModel.anchor, now).map((h) => [h.id, h]));
    for (const h of list) await HighlightStore.put(moved.get(h.id) || { ...h, updatedAt: Math.max(now, (Number(h.updatedAt) || 0) + 1) });
    const e = entry(id);
    e.dirty = Date.now();
    const waiting = e.status === "no text"; // a scanned PDF waiting for its text: it goes now
    if (e.sid || waiting) state.outbox.books[id] = "put";
    if (waiting) e.status = "";
    await save(); soon();
  }
  // The hook as a message, from a page (the panel or the Reader): { type: "bookTextReplaced", id }.
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "bookTextReplaced" && msg.id) textReplaced(msg.id).catch(() => {}); });
  function highlightsChanged(id) {
    if (applying && applying === id) return;
    load().then(() => { if (state.link) soon(); }).catch(() => {});
  }

  // ── The side panel's settings (messages { type: "readerSync", op }) ──
  async function test(base) {
    try {
      const data = await json(base, "api/articles", {}, 15000);
      const n = (data.articles || []).length;
      return { ok: true, text: `Connected. The Reader has ${n} ${n === 1 ? "article" : "articles"}.` };
    } catch (error) {
      return { ok: false, status: error.status, error: error.status === 404 ? "The Reader doesn't know this link. Copy it again from the iPad's Reader." : `${M.errorText(error.status)}.` };
    }
  }
  async function handle(msg) {
    await load();
    const op = msg && msg.op;
    if (op === "pull" && msg.wait) { if (state.link) await sync({ force: true }); return { status: status() }; } // a Reader you came back to
    if (op === "status" || op === "pull") {
      if ((msg.pull || op === "pull") && state.link && !running && Date.now() - state.lastSync > 20000) sync({ force: true }).catch(() => {});
      return { status: status() };
    }
    if (op === "test") {
      const link = msg.link ? M.parseLink(msg.link) : state.link ? { base: state.link } : { error: "Paste the Reader link first." };
      if (link.error) return { ok: false, error: link.error };
      return test(link.base);
    }
    if (op === "setLink") {
      const link = M.parseLink(msg.link);
      if (link.error) return { ok: false, error: link.error, status: status() };
      const checked = await test(link.base);
      if (!checked.ok && checked.status === 404) return { ...checked, status: status() };
      if (link.base !== state.link) { // another server: start over, with what wasn't sent
        switching = true; // no sync starts until the link is changed: it would send the waiting changes to the old server
        try {
          if (running) await running;
          const outbox = await unsent();
          state = { ...fresh(state.device), link: link.base, host: link.host, enabledAt: Date.now(), outbox, relinked: true };
        } finally { switching = false; }
      }
      await save();
      await setAlarm(true);
      sync({ force: true }).catch(() => {});
      return { ok: true, text: checked.ok ? `Linked. ${checked.text.replace(/^Connected\. /, "")}` : "Linked, but the Reader can't be reached right now. It will keep trying.", status: status() };
    }
    if (op === "unlink") {
      switching = true;
      try { state = { ...fresh(state.device), kept: await unsent() }; } finally { switching = false; }
      await save();
      await setAlarm(false);
      announce();
      return { ok: true, status: status() };
    }
    if (op === "syncNow") return { ok: true, status: await sync({ force: true }) };
    if (op === "sendAllBooks") {
      if (!state.link) return { ok: false, error: "Paste the Reader link first." };
      let count = 0;
      for (const q of await Listen.items()) {
        if (q.source !== "file" || (state.books[q.id] && state.books[q.id].sid) || state.outbox.books[q.id]) continue;
        const e = entry(q.id);
        delete e.removed; delete e.checked; if (e.status !== "no text") e.status = "";
        state.outbox.books[q.id] = "put"; count++;
      }
      await save();
      if (count) sync({ force: true }).catch(() => {});
      return { ok: true, count, status: status() };
    }
    if (op === "sendAll") {
      if (!state.link) return { ok: false, error: "Paste the Reader link first." };
      const queued = new Set((await Listen.items()).filter((q) => q.source !== "file").map((q) => q.id));
      let count = 0;
      for (const id of await BookStore.ids().catch(() => [])) {
        if (!queued.has(id) || state.outbox.articles[id]) continue;
        const copy = await BookStore.get(id).catch(() => null);
        if (!M.copyBody(copy) || state.pushed[id] === copy.savedAt) continue;
        state.outbox.articles[id] = "put"; count++;
      }
      await save();
      if (count) sync({ force: true }).catch(() => {});
      return { ok: true, count, status: status() };
    }
    return { ok: false, error: "Unknown request." };
  }

  return {
    init: () => load().then(() => setAlarm(!!state.link)).catch(() => {}),
    tick: () => sync().catch(() => {}),
    handle, copySaved, gone, highlightsChanged, bookAdded, textReplaced, bookTextReplaced: textReplaced,
    // For tests.
    get busy() { return !!running; },
  };
})();
