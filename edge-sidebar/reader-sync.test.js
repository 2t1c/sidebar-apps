// iPad sync's worker (reader-sync.js) against a small stand-in for the server: what a change of link keeps,
// and a book whose text the server replaces. No browser, no network.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const ReaderSyncModel = require("./reader-sync-model.js");
const BookSyncModel = require("./book-sync-model.js");
const HighlightModel = require("./highlight-model.js");
const ListenModel = require("./listen-model.js");

const copy = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const SECRET = (n) => `${n}`.repeat(40);
const LINK = (n) => `https://s${n}.test/r/${SECRET(n)}/`;
const SID = "b0123456789abcdef";
const P = (n) => `Paragraph number ${n} says something of its own, in words no other one has (${n * 7919}).`;
const OLD = [P(1), P(2), P(3), P(4), P(5)];

// A server: its books (with their text), articles and synced state; newest change wins.
function server({ books = {}, articles = [], state = {} } = {}) {
  const s = { up: true, books: copy(books), articles: copy(articles), state: copy(state), ops: [], deleted: [], posted: [] };
  const newer = (a, b) => !a || b.updatedAt > a.updatedAt;
  s.answer = (path, init) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (path === "api/books" && !init.method) return { books: Object.values(s.books).map(({ text, ...m }) => m), articles: s.articles.map((id) => ({ id })) };
    if (path === "api/articles") return { articles: s.articles.map((id) => ({ id })) };
    if (path === "api/sync") {
      for (const op of body.ops) {
        s.ops.push(op);
        const st = s.state[op.book] || (s.state[op.book] = { bookmarks: {}, highlights: {} });
        const entry = { updatedAt: op.updatedAt, device: op.device };
        if (op.field === "bookmark" || op.field === "highlight") { const box = st[`${op.field}s`]; if (newer(box[op.value.id], entry)) box[op.value.id] = { ...op.value, ...entry }; }
        else if (newer(st[op.field], entry)) st[op.field] = { value: op.value, ...entry };
      }
      return { books: s.state };
    }
    const m = /^api\/(books|articles)\/([^/]+)(?:\/(text|file))?$/.exec(path);
    if (m && init.method === "DELETE") { s.deleted.push(`${m[1]}/${m[2]}`); if (!s.books[m[2]]) return null; delete s.books[m[2]]; return { ok: true }; }
    if (m && m[3] === "text" && !init.method && s.books[m[2]]) return s.books[m[2]].text;
    if (path === "api/books/text") { s.posted.push(body.title); return { book: { id: SID, parsed: true, count: body.paragraphs.length, textAt: 1, file: true } }; }
    if (m && !m[3] && s.books[m[2]]) return { book: { ...s.books[m[2]], hasFile: true } };
    return null;
  };
  return s;
}
const bookThere = (paragraphs = OLD, textAt = 1) => ({ [SID]: { id: SID, kind: "txt", title: "A book", author: "A. Writer", parsed: true, count: paragraphs.length, textAt, file: true, addedAt: 1, text: { paragraphs } } });

// The extension: its queue, books, highlights and storage, and the worker running in it.
function extension(servers) {
  const x = { storage: {}, queue: [], records: new Map(), files: new Map(), highlights: new Map(), tombs: new Map(), warned: [] };
  const worker = () => {
    const ctx = {
      ReaderSyncModel, BookSyncModel, HighlightModel, ListenModel, crypto, Blob, URL, AbortController, console: { warn: (...a) => x.warned.push(a.join(" ")) },
      setTimeout: (fn, ms) => { const t = setTimeout(fn, Math.min(ms, 60000)); t.unref(); return t; }, clearTimeout, encodeURIComponent, Date, Math, JSON,
      chrome: {
        storage: { local: { get: async (k) => ({ [k]: copy(x.storage[k]) }), set: async (o) => { Object.assign(x.storage, copy(o)); } } },
        runtime: { sendMessage: async () => {}, onMessage: { addListener() {} } },
        alarms: { get: async () => null, create() {}, clear: async () => {} },
      },
      fetch: async (url, init = {}) => {
        const s = Object.entries(servers).find(([n]) => url.startsWith(LINK(n)));
        if (!s || !s[1].up) throw new TypeError("refused");
        const data = s[1].answer(url.slice(LINK(s[0]).length), init);
        return { ok: !!data, status: data ? 200 : 404, json: async () => copy(data), blob: async () => new Blob([]) };
      },
      BookStore: { get: async (id) => copy(x.records.get(id)), put: async (r) => { x.records.set(r.id, copy(r)); }, remove: async (id) => { x.records.delete(id); }, ids: async () => [...x.records.keys()],
        images: async () => ({}), image: async () => null, original: async (id) => x.files.get(id) || null, pdfMap: async () => null, putImages: async () => {}, putOriginal: async () => {} },
      HighlightStore: {
        list: async (id) => copy([...x.highlights.values()].filter((h) => h.itemId === id)), put: async (h) => { x.highlights.set(h.id, copy(h)); x.tombs.delete(h.id); }, drop: async (id) => { x.highlights.delete(id); },
        tombstones: async (id) => { const f = x.onTombs; x.onTombs = null; if (f) f(); return copy([...x.tombs.values()].filter((t) => id === undefined || t.itemId === id)); }, clearTombstones: async (ids) => { for (const id of ids) x.tombs.delete(id); },
      },
      Listen: {
        items: async () => copy(x.queue), playingId: () => null, pausedAt() {}, queueOp: async () => {},
        patchItem: async (id, patch) => { const q = x.queue.find((i) => i.id === id); const p = q && patch(q); if (p) x.queue = ListenModel.update(x.queue, id, p); },
        addBook: async (b) => { const item = { ...b, source: "file", updatedAt: Date.now() }; x.queue.push(item); return { item }; },
      },
    };
    vm.createContext(ctx);
    vm.runInContext(`${readFileSync(join(__dirname, "reader-sync.js"), "utf8")}\nthis.ReaderSync = ReaderSync;`, ctx);
    return ctx.ReaderSync;
  };
  x.sync = worker();
  x.restart = () => { x.sync = worker(); };
  x.settle = async () => { for (let i = 0; i < 200; i++) { await new Promise((r) => setImmediate(r)); if (!x.sync.busy && i > 20) return; } };
  x.link = async (n) => { const r = await x.sync.handle({ op: "setLink", link: LINK(n) }); await x.settle(); return r; };
  x.now = async () => { await x.sync.handle({ op: "syncNow" }); await x.settle(); };
  x.item = (id) => x.queue.find((q) => q.id === id);
  x.remove = (id) => { const h = x.highlights.get(id); x.highlights.delete(id); x.tombs.set(id, { id, itemId: h.itemId, updatedAt: Date.now() }); };
  return x;
}
const addBook = (x, id, paragraphs = OLD, extra = {}) => {
  x.queue.push({ id, source: "file", kind: "txt", title: "A book", author: "A. Writer", lengths: paragraphs.map((p) => p.length), index: 2, charIndex: 5, bookmarks: [], status: "saved", updatedAt: 1000, ...extra });
  x.records.set(id, { id, kind: "txt", title: "A book", author: "A. Writer", paragraphs });
};
const highlight = (id, itemId, index, text) => ({ id, itemId, color: "green", note: "", index, start: 0, endIndex: index, end: text.length, text, prefix: "", suffix: "", heading: "", createdAt: 1000, updatedAt: 1000 });
const mark = (id, index) => ({ id, index, charIndex: 0, snippet: OLD[index], createdAt: 1000 });

// Linked to server 1 and in step with it; server 2 then starts as a copy of server 1.
async function inStep() {
  const one = server({ books: bookThere() });
  const servers = { 1: one };
  const x = extension(servers);
  addBook(x, "l1", OLD, { bookmarks: [mark("m1", 1), mark("m2", 3)] });
  x.highlights.set("h1", highlight("h1", "l1", 0, P(1))); x.highlights.set("h2", highlight("h2", "l1", 1, P(2)));
  await x.link(1);
  await x.now();
  assert.ok(one.state[SID].highlights.h1 && one.state[SID].bookmarks.m1, "the book is in step");
  const move = () => (servers[2] = server({ books: one.books, articles: one.articles, state: one.state }));
  return { x, one, move, servers };
}

test("relinking to the same library keeps what wasn't sent: deleted highlights and bookmarks stay deleted", async () => {
  const { x, one, move } = await inStep();
  one.up = false;
  const two = move();
  x.remove("h1");                                                                       // tried once while the server is down: waits in the outbox
  await x.now();
  assert.equal(x.tombs.size, 0);
  x.remove("h2");                                                                       // and these weren't looked at yet
  x.item("l1").bookmarks = [mark("m2", 3)];
  x.item("l1").index = 4; x.item("l1").charIndex = 0;
  await x.sync.handle({ op: "unlink" });
  await x.link(2);
  await x.now();
  assert.deepEqual([...x.highlights.keys()], []);
  assert.deepEqual(x.item("l1").bookmarks.map((b) => b.id), ["m2"]);
  assert.ok(two.state[SID].highlights.h1.deleted && two.state[SID].highlights.h2.deleted && two.state[SID].bookmarks.m1.deleted);
  assert.equal(two.state[SID].progress.value.index, 4);
  assert.equal(one.ops.filter((o) => o.value && o.value.deleted).length, 0, "nothing more went to the old server");
});

test("the same without Unlink, with the worker restarted in between", async () => {
  const { x, one, move } = await inStep();
  one.up = false;
  const two = move();
  x.remove("h1");
  x.restart();
  await x.link(2);
  await x.now();
  assert.deepEqual([...x.highlights.keys()], ["h2"]);
  assert.ok(two.state[SID].highlights.h1.deleted);
});

test("a highlight deleted after relinking, before the new server could be reached, stays deleted", async () => {
  const { x, one, move } = await inStep();
  one.up = false;
  const two = move();
  two.up = false;
  await x.sync.handle({ op: "unlink" });
  await x.link(2);
  x.remove("h1");
  await x.now();
  assert.equal(x.tombs.size, 1, "kept until the book has been compared with the server");
  two.up = true;
  await x.now();
  await x.now();
  assert.deepEqual([...x.highlights.keys()], ["h2"]);
  assert.ok(two.state[SID].highlights.h1.deleted);
  assert.equal(x.tombs.size, 0);
});

test("a server without the book gets none of the book's waiting changes", async () => {
  const { x, one, servers } = await inStep();
  one.up = false;
  x.remove("h1");
  await x.now();
  servers[2] = server({});
  await x.link(2);
  await x.now();
  assert.deepEqual(servers[2].ops, []);
  assert.deepEqual(servers[2].posted, []);
});

test("a book deleted for good and one just added, both waiting, go to the new server", async () => {
  const { x, one, move } = await inStep();
  one.up = false;
  const two = move();
  x.queue = x.queue.filter((q) => q.id !== "l1");
  await x.sync.gone(["l1"]);
  x.queue.push({ id: "l2", source: "file", kind: "txt", title: "Another", author: "B", lengths: [5], index: 0, charIndex: 0, bookmarks: [], updatedAt: 1 });
  x.records.set("l2", { id: "l2", kind: "txt", title: "Another", author: "B", paragraphs: ["Hello"] });
  await x.sync.bookAdded("l2");
  await x.sync.handle({ op: "unlink" });
  await x.link(2);
  await x.now();
  assert.deepEqual(two.deleted, [`books/${SID}`]);
  assert.deepEqual(two.posted, ["Another"]);
  assert.deepEqual(x.queue.map((q) => q.id), ["l2"], "it doesn't come back");
});

test("a text the server replaces: the place and bookmarks follow their words, and the server is told", async () => {
  const { x, one, move } = await inStep();
  one.up = false;
  const two = move();
  const NEW = ["A new title page.", ...OLD];
  two.books = bookThere(NEW, 2);
  x.item("l1").bookmarks.push({ id: "m3", index: 4, charIndex: 0, snippet: "Words that are in neither text.", createdAt: 1000 });
  await x.link(2);
  await x.now();
  const q = x.item("l1");
  assert.deepEqual([q.index, q.charIndex], [3, 5]);
  assert.deepEqual(q.bookmarks.map((b) => [b.id, b.index]).sort(), [["m1", 2], ["m2", 4], ["m3", 4]], "one that can't be found stays as it was");
  assert.deepEqual([...x.highlights.values()].map((h) => h.index).sort(), [1, 2]);
  assert.equal(two.state[SID].bookmarks.m1.index, 2);
  assert.equal(two.state[SID].progress.value.index, 3);
  await x.now();
  assert.deepEqual([x.item("l1").index, x.item("l1").bookmarks.find((b) => b.id === "m1").index], [3, 2], "and it stays there");
});

test("a newer place and a bookmark removed on the iPad aren't undone by a replaced text", async () => {
  for (const relink of [false, true]) {
    const { x, one, move } = await inStep();
    const two = relink ? move() : one;
    two.books = bookThere(["A new title page.", ...OLD], 2);
    const later = Date.now() + 5; // after everything above, before the text is taken
    await new Promise((r) => setTimeout(r, 30));
    two.state[SID].progress = { value: { index: 5, charIndex: 1 }, updatedAt: later, device: "ipad-1" };
    two.state[SID].bookmarks.m1 = { id: "m1", deleted: true, updatedAt: later, device: "ipad-1" };
    if (relink) { one.up = false; await x.link(2); }
    await x.now();
    await x.now();
    assert.deepEqual([x.item("l1").index, x.item("l1").charIndex], [5, 1], `relink: ${relink}`);
    assert.deepEqual(x.item("l1").bookmarks.map((b) => b.id), ["m2"]);
    assert.equal(two.state[SID].progress.device, "ipad-1");
    assert.ok(two.state[SID].bookmarks.m1.deleted);
  }
});

test("a sync that starts while the link is being changed doesn't take the waiting changes to the old server", async () => {
  const { x, one, move } = await inStep();
  one.up = false;
  const two = move();
  x.remove("h1");
  await x.now();
  one.up = true;
  x.onTombs = () => { x.sync.handle({ op: "syncNow" }); }; // the first thing read for the change of link
  await x.link(2);
  await x.now();
  assert.ok(two.state[SID].highlights.h1.deleted, "the new server gets the delete");
  assert.equal(one.ops.filter((o) => o.value && o.value.deleted).length, 0);
  assert.deepEqual([...x.highlights.keys()], ["h2"]);
  assert.deepEqual(x.item("l1").bookmarks.map((b) => b.id), ["m1", "m2"]);
});

test("nor one that starts during Unlink", async () => {
  const { x, one, move } = await inStep();
  one.up = false;
  const two = move();
  x.remove("h1");
  await x.now();
  one.up = true;
  x.onTombs = () => { x.sync.handle({ op: "syncNow" }); };
  await x.sync.handle({ op: "unlink" });
  await x.settle();
  await x.link(2);
  await x.now();
  assert.ok(two.state[SID].highlights.h1.deleted);
  assert.equal(one.ops.filter((o) => o.value && o.value.deleted).length, 0);
});

// A book deleted for good while the server can't be reached, then Unlink.
async function deletedBook() {
  const all = await inStep();
  all.one.up = false;
  all.two = all.move();
  all.x.queue = all.x.queue.filter((q) => q.id !== "l1");
  all.x.records.delete("l1");
  await all.x.sync.gone(["l1"]);
  await all.x.sync.handle({ op: "unlink" });
  return all;
}
test("a kept delete of a book that's back on the shelf is dropped: the server's copy stays and is used", async () => {
  const { x, two } = await deletedBook();
  addBook(x, "l2");
  await x.sync.bookAdded("l2");
  await x.link(2);
  await x.now();
  assert.deepEqual(two.deleted, []);
  assert.ok(two.books[SID]);
  assert.equal(x.sync.busy, false);
  assert.equal(x.storage.reader_sync_v1.books.l2.sid, SID, "the new one is that book");
  assert.deepEqual(x.queue.map((q) => q.id), ["l2"], "once");
});
test("the same when only its file says it's the same book (another title), and when its title does and the length doesn't", async () => {
  const { x, two } = await deletedBook();
  const file = new Blob(["the same file"]);
  const id = BookSyncModel.idOfHash(BookSyncModel.hex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())));
  x.storage.reader_sync_v1.kept.books = { l1: { delete: id } };
  two.books = { [id]: { ...two.books[SID], id } };
  addBook(x, "l2", OLD, { title: "Another name" });
  x.records.get("l2").title = "Another name";
  x.files.set("l2", file);
  x.restart();
  await x.link(2);
  await x.now();
  assert.deepEqual(two.deleted, []);

  const other = await deletedBook();
  addBook(other.x, "l2", OLD.slice(0, 3));
  await other.x.link(2);
  await other.x.now();
  assert.deepEqual(other.two.deleted, []);
});
test("a book back in Recently removed isn't deleted there either", async () => {
  const { x, two } = await deletedBook();
  x.storage[ListenModel.REMOVED_KEY] = [{ item: { id: "l2", source: "file", kind: "txt", title: "A book", author: "A. Writer", lengths: OLD.map((p) => p.length) } }];
  await x.link(2);
  await x.now();
  assert.deepEqual(two.deleted, []);
});

test("a bookmark delete that was sent, then undone, with the undo unsent at Unlink: the bookmark stays", async () => {
  const { x, one, move } = await inStep();
  const m1 = x.item("l1").bookmarks.find((b) => b.id === "m1");
  x.item("l1").bookmarks = [mark("m2", 3)];
  await x.now();
  assert.ok(one.state[SID].bookmarks.m1.deleted);
  const two = move();
  one.up = false;
  x.item("l1").bookmarks = [m1, mark("m2", 3)];
  await x.sync.handle({ op: "unlink" });
  await x.link(2);
  await x.now();
  await x.now();
  assert.deepEqual(x.item("l1").bookmarks.map((b) => b.id).sort(), ["m1", "m2"]);
  assert.ok(!two.state[SID].bookmarks.m1.deleted);
});

test("a deleted highlight of something that never syncs is remembered for a while, not for ever", async () => {
  const { x } = await inStep();
  x.queue.push({ id: "a1", source: "web", title: "Not sent", paragraphs: ["One."], index: 0, charIndex: 0, bookmarks: [], updatedAt: 1 });
  x.tombs.set("new", { id: "new", itemId: "a1", updatedAt: Date.now() - 80 * 86400e3 });
  x.tombs.set("old", { id: "old", itemId: "a1", updatedAt: Date.now() - 100 * 86400e3 });
  await x.now();
  assert.deepEqual([...x.tombs.keys()], ["new"]);
});

test("an iPad place is taken over one here stamped in the future (the clock was ahead)", async () => {
  const { x, one } = await inStep();
  x.item("l1").placeAt = Date.now() + 3600e3;
  one.state[SID].progress = { value: { index: 4, charIndex: 0 }, updatedAt: Date.now() + 5, device: "ipad" };
  await x.now();
  await x.now();
  assert.deepEqual([x.item("l1").index, one.state[SID].progress.value.index], [4, 4]);
  assert.ok(x.item("l1").placeAt <= Date.now());
});

test("syncs asked for while the server is down don't put off the automatic ones", async () => {
  const { x, one } = await inStep();
  one.up = false;
  const saved = () => x.storage[ReaderSyncModel.KEY];
  for (let i = 0; i < 7; i++) await x.now();
  assert.ok(saved().error && saved().nextAt <= Date.now(), `next try in ${saved().nextAt - Date.now()} ms`);
  await x.sync.tick(); await x.settle();
  assert.equal(saved().attempts, 1);
  assert.ok(saved().nextAt > Date.now() + 25000, "an automatic one still waits longer each time");
  const { nextAt } = saved();
  for (let i = 0; i < 3; i++) await x.now();
  assert.equal(saved().nextAt, nextAt);
  one.up = true;
  await x.now();
  assert.deepEqual([saved().error, saved().attempts, saved().nextAt], ["", 0, 0]);
});
