// iPad sync (ReaderSyncModel): the pasted link, the one mapping between the extension's highlights and
// the server's, and what to send and take for highlights, bookmarks and place.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./reader-sync-model.js");
const H = require("./highlight-model.js");

const SECRET = "Abc_def-0123456789abcdefghijklmnopqrstu";
const P = ["Reading is a recent invention.", "The brain reuses old circuits for it. Old circuits learn fast.", "That is the whole story."];

test("parseLink: the Reader's link, normalised to its /r/<secret>/ base; never echoed back", () => {
  const a = M.parseLink(`  https://reader.example.com/r/${SECRET}/#/article/l1  `);
  assert.equal(a.base, `https://reader.example.com/r/${SECRET}/`);
  assert.equal(a.host, "reader.example.com");
  assert.ok(!a.masked.includes(SECRET));
  assert.equal(M.parseLink(`http://localhost:8790/r/${SECRET}`).base, `http://localhost:8790/r/${SECRET}/`);
  assert.equal(M.parseLink(`http://127.0.0.1:8790/r/${SECRET}/api/books`).base, `http://127.0.0.1:8790/r/${SECRET}/`);
  for (const bad of ["", "not a link", `http://reader.example.com/r/${SECRET}/`, "https://reader.example.com/r/short/", `https://reader.example.com/x/${SECRET}/`, `ftp://localhost/r/${SECRET}/`]) {
    const r = M.parseLink(bad);
    assert.ok(r.error && !r.base, bad);
    assert.ok(!r.error.includes(SECRET));
  }
});

test("toWire/fromWire: text ↔ quote, itemId ↔ item, multi-paragraph and context kept, round trip", () => {
  const h = { ...H.make(P, "l1", { index: 0, start: 13, endIndex: 1, end: 9 }, "blue", 1000, "Intro"), note: "two paragraphs" };
  const v = M.toWire(h);
  assert.deepEqual(Object.keys(v).sort(), ["color", "createdAt", "end", "endIndex", "heading", "id", "index", "note", "prefix", "quote", "start", "suffix"]);
  assert.equal(v.quote, h.text);
  assert.equal(v.endIndex, 1);
  assert.equal(v.heading, "Intro");
  assert.ok(!("itemId" in v) && !("text" in v) && !("updatedAt" in v));
  const back = M.fromWire("l1", { ...v, item: "l1", updatedAt: h.updatedAt, device: "edge-x" });
  assert.deepEqual(back, h);
  // A one-paragraph highlight has no endIndex on the wire (the iPad's shape).
  const one = M.toWire(H.make(P, "l1", { index: 1, start: 4, end: 9 }, "pink", 5));
  assert.equal(one.endIndex, undefined);
  // An iPad highlight (no endIndex, no context) becomes a full record here.
  const ipad = M.fromWire("l1", { id: "hip", item: "l1", index: 2, start: 0, end: 4, quote: "That", color: "green", note: "", createdAt: 7, updatedAt: 8, device: "ipad-1" });
  assert.deepEqual([ipad.itemId, ipad.endIndex, ipad.text, ipad.prefix, ipad.suffix, ipad.heading, ipad.updatedAt], ["l1", 2, "That", "", "", "", 8]);
  assert.equal(M.fromWire("l1", { id: "h1", deleted: true, updatedAt: 9 }), null, "a tombstone isn't a record");
  // Records the server would refuse aren't sent.
  assert.equal(M.toWire({ ...h, text: "x".repeat(M.LIMITS.quote + 1) }), null);
  assert.equal(M.toWire({ ...h, endIndex: 0, start: 5, end: 5 }), null);
  assert.equal(M.toWire({ ...h, color: "purple" }).color, "yellow");
});

test("copyBody: only a web article's copy, with the API's fields", () => {
  const copy = { id: "l1", source: "web", rich: true, url: "https://x.com/a", title: "T", site: "x.com", lang: "en", byline: "", published: "", paragraphs: ["a"], levels: [], links: [], figures: [{ before: 0, src: "img0", alt: "" }], savedAt: 5, junk: 1 };
  assert.deepEqual(Object.keys(M.copyBody(copy)).sort(), ["byline", "figures", "id", "lang", "levels", "links", "paragraphs", "published", "rich", "savedAt", "site", "source", "title", "url"]);
  assert.equal(M.copyBody({ ...copy, source: undefined }), null, "a book isn't sent");
  assert.equal(M.copyBody({ ...copy, paragraphs: [] }), null);
});

test("highlightOps: new and edited ones once, deletes only of ones the server knows", () => {
  const a = { ...H.make(P, "l1", { index: 0, start: 0, end: 7 }, "yellow", 100), id: "ha" };
  const b = { ...H.make(P, "l1", { index: 1, start: 4, end: 9 }, "green", 200), id: "hb" };
  let r = M.highlightOps("l1", [a, b], [], {}, "edge-1");
  assert.deepEqual(r.ops.map((o) => [o.book, o.field, o.value.id, o.updatedAt, o.device]), [["l1", "highlight", "ha", 100, "edge-1"], ["l1", "highlight", "hb", 200, "edge-1"]]);
  assert.deepEqual(r.known, { ha: 100, hb: 200 });
  assert.equal(M.highlightOps("l1", [a, b], [], r.known, "edge-1").ops.length, 0, "nothing new: nothing sent");
  const edited = H.edit(b, { note: "hm" }, 300);
  r = M.highlightOps("l1", [a, edited], [{ id: "ha", itemId: "l1", updatedAt: 400 }, { id: "hz", itemId: "l1", updatedAt: 400 }, { id: "hb", itemId: "other", updatedAt: 400 }], r.known, "edge-1");
  // a is still here, so its tombstone (an old one) is ignored; hz was never sent; hb's is another item's.
  assert.deepEqual(r.ops.map((o) => [o.value.id, o.value.note, o.updatedAt]), [["hb", "hm", 300]]);
  r = M.highlightOps("l1", [edited], [{ id: "ha", itemId: "l1", updatedAt: 50 }], r.known, "edge-1");
  assert.deepEqual(r.ops.map((o) => [o.value, o.updatedAt]), [[{ id: "ha", deleted: true }, 101]], "a delete is newer than what the server has");
});

test("pullHighlights: newer there replaces, iPad-made ones arrive, deletes both ways, local tombstones win", () => {
  const mine = { ...H.make(P, "l1", { index: 0, start: 0, end: 7 }, "yellow", 100), id: "h1" };
  const wire = (h, extra = {}) => ({ ...M.toWire(h), item: "l1", updatedAt: h.updatedAt, device: "ipad-1", ...extra });
  const known = { h1: 100 };
  // Changed on the iPad (newer), and a new one made there.
  let r = M.pullHighlights("l1", { h1: wire({ ...mine, color: "pink", updatedAt: 150 }), h2: { id: "h2", item: "l1", index: 2, start: 0, end: 4, quote: "That", color: "green", note: "", createdAt: 160, updatedAt: 160, device: "ipad-1" } }, [mine], [], known);
  assert.deepEqual(r.put.map((h) => [h.id, h.color, h.updatedAt]), [["h1", "pink", 150], ["h2", "green", 160]]);
  assert.deepEqual(r.known, { h1: 150, h2: 160 });
  // The same state again: nothing to do.
  const after = [{ ...mine, color: "pink", updatedAt: 150 }, M.fromWire("l1", { id: "h2", index: 2, start: 0, end: 4, quote: "That", color: "green", updatedAt: 160 })];
  r = M.pullHighlights("l1", { h1: wire(after[0]), h2: wire(after[1]) }, after, [], r.known);
  assert.deepEqual([r.put, r.drop], [[], []]);
  // Older there (this one changed here since): kept here, and known stays older so it's sent.
  r = M.pullHighlights("l1", { h1: wire(mine) }, [{ ...mine, updatedAt: 500 }], [], { h1: 100 });
  assert.deepEqual([r.put, r.drop, r.known.h1], [[], [], 100]);
  assert.equal(M.highlightOps("l1", [{ ...mine, updatedAt: 500 }], [], r.known, "e").ops.length, 1);
  // Deleted on the iPad.
  r = M.pullHighlights("l1", { h1: { id: "h1", item: "l1", deleted: true, updatedAt: 200, device: "ipad-1" } }, [mine], [], known);
  assert.deepEqual([r.drop, r.known.h1], [["h1"], 200]);
  // Deleted on the iPad, but edited here after: kept (last write wins), and sent again.
  r = M.pullHighlights("l1", { h1: { id: "h1", deleted: true, updatedAt: 200 } }, [{ ...mine, updatedAt: 300 }], [], known);
  assert.deepEqual(r.drop, []);
  // Deleted here (tombstone not sent yet): not brought back.
  r = M.pullHighlights("l1", { h1: wire(mine) }, [], [{ id: "h1", itemId: "l1", updatedAt: 120 }], known);
  assert.deepEqual(r.put, []);
  // Gone here with no tombstone, at a version that was known: not brought back either.
  assert.deepEqual(M.pullHighlights("l1", { h1: wire(mine) }, [], [], known).put, []);
  // The server lost it (no record): known forgets it, so it's sent again.
  r = M.pullHighlights("l1", {}, [mine], [], known);
  assert.deepEqual(r.known, {});
  assert.equal(M.highlightOps("l1", [mine], [], r.known, "e").ops.length, 1);
});

test("an iPad highlight pulled here re-anchors in the extension's paragraphs", () => {
  const rec = M.fromWire("l1", { id: "hip", index: 1, start: 4, end: 9, quote: "brain", color: "blue", updatedAt: 3 });
  const at = H.anchor(P, rec);
  assert.deepEqual([at.index, at.start, at.endIndex, at.end, at.moved], [1, 4, 1, 9, false]);
  // In a copy whose paragraphs moved (one more at the top), its quote is found again.
  const moved = H.anchor(["New intro.", ...P], rec);
  assert.deepEqual([moved.index, moved.start, moved.moved], [2, 4, true]);
});

test("bookmarks: added and removed both ways", () => {
  const m1 = { id: "b1", index: 1, charIndex: 0, snippet: "The brain…", at: 3, createdAt: 50 };
  let r = M.bookmarkOps("l1", [m1], {}, "e", 1000);
  assert.deepEqual(r.ops.map((o) => [o.field, o.value, o.updatedAt]), [["bookmark", { id: "b1", index: 1, charIndex: 0, snippet: "The brain…" }, 50]]);
  assert.equal(M.bookmarkOps("l1", [m1], r.known, "e", 1000).ops.length, 0);
  const removed = M.bookmarkOps("l1", [], r.known, "e", 2000);
  assert.deepEqual(removed.ops.map((o) => [o.value, o.updatedAt]), [[{ id: "b1", deleted: true }, 2000]]);
  assert.equal(M.bookmarkOps("l1", [], removed.known, "e", 3000).ops.length, 0, "sent once");
  // From the iPad: one added, one removed there.
  let p = M.pullBookmarks({ b2: { id: "b2", index: 2, charIndex: 5, snippet: "That", updatedAt: 70 }, b1: { id: "b1", deleted: true, updatedAt: 80 } }, [m1], r.known);
  assert.deepEqual(p.add.map((m) => [m.id, m.index, m.charIndex]), [["b2", 2, 5]]);
  assert.deepEqual(p.remove, ["b1"]);
  // Removed here (known, no longer in the item): not added back.
  p = M.pullBookmarks({ b1: { id: "b1", index: 1, charIndex: 0, updatedAt: 50 } }, [], r.known);
  assert.deepEqual(p.add, []);
});

test("place: compared with the server first, then sent when it moves; a newer iPad place is taken unless playing", () => {
  const item = { id: "l1", index: 3, charIndex: 10, status: "next", updatedAt: 1000 };
  assert.equal(M.progressOp("l1", item, undefined, "e", 2000), null, "not before the first pull");
  // The iPad read further, later: taken.
  let r = M.pullProgress({ value: { index: 5, charIndex: 2 }, updatedAt: 1500, device: "ipad-1" }, item, undefined, "e");
  assert.deepEqual(r.apply, { index: 5, charIndex: 2 });
  assert.equal(M.progressOp("l1", { ...item, index: 5, charIndex: 2 }, r.known, "e", 2000), null, "taken, not echoed back");
  // Playing here: not taken; this place is sent instead.
  r = M.pullProgress({ value: { index: 5, charIndex: 2 }, updatedAt: 1500, device: "ipad-1" }, item, undefined, "e", true);
  assert.equal(r.apply, null);
  const sent = M.progressOp("l1", item, r.known, "e", 2000);
  assert.deepEqual([sent.field, sent.value, sent.updatedAt], ["progress", { index: 3, charIndex: 10 }, 2000]);
  // Older there than this item's last change: this place is sent.
  r = M.pullProgress({ value: { index: 1, charIndex: 0 }, updatedAt: 500, device: "ipad-1" }, item, undefined, "e");
  assert.equal(r.apply, null);
  assert.ok(M.progressOp("l1", item, r.known, "e", 2000));
  // Our own op coming back: nothing to do.
  r = M.pullProgress({ value: sent.value, updatedAt: sent.updatedAt, device: "e" }, item, { value: sent.value, updatedAt: sent.updatedAt }, "e");
  assert.equal(r.apply, null);
  // Nothing there yet: compared, so the place is sent.
  r = M.pullProgress(undefined, item, undefined, "e");
  assert.ok(M.progressOp("l1", item, r.known, "e", 2000));
  assert.equal(M.progressOp("l1", { ...item, status: "done" }, r.known, "e", 2000), null, "a finished article's place isn't sent");
});

test("outbox, retries and the status line", () => {
  const o = (id, u) => ({ book: "l1", field: "highlight", value: { id }, updatedAt: u });
  assert.deepEqual(M.compact([o("a", 1), o("b", 2), o("a", 3), { book: "l1", field: "progress", value: {}, updatedAt: 4 }, { book: "l1", field: "progress", value: {}, updatedAt: 5 }]).map((x) => x.updatedAt), [3, 2, 5]);
  // The newest counts, not the last in line; on a tie, the last.
  assert.deepEqual(M.compact([o("a", 9), o("a", 4)]).map((x) => x.updatedAt), [9]);
  assert.equal(M.compact([{ ...o("a", 4), device: "first" }, { ...o("a", 4), device: "last" }])[0].device, "last");
  assert.ok(M.retryable(0) && M.retryable(503) && M.retryable(429) && !M.retryable(404) && !M.retryable(400));
  assert.deepEqual([1, 2, 3, 20].map(M.backoff), [30e3, 60e3, 120e3, 30 * 60e3]);
  assert.equal(M.errorText(0), "Can't reach the Reader");
  const now = 10_000_000;
  assert.equal(M.statusLine({ linked: false }, now), "iPad sync · off");
  assert.equal(M.statusLine({ linked: true, lastSync: now - 2 * 60e3 }, now), "iPad sync · last synced 2 min ago");
  assert.equal(M.statusLine({ linked: true, lastSync: now - 5e3, pending: 3 }, now), "iPad sync · last synced just now · 3 waiting");
  assert.equal(M.statusLine({ linked: true, error: "Can't reach the Reader", pending: 1 }, now), "iPad sync · can't reach the Reader, will retry · 1 waiting");
  assert.equal(M.statusLine({ linked: true, syncing: true }, now), "iPad sync · syncing…");
});

test("archived: nothing sent before the first compare; the newest change wins both ways; an older server or client is fine", () => {
  const on = { id: "l1", archivedAt: 1000 }, off = { id: "l1" };
  assert.equal(M.archivedOp("l1", on, undefined, "e", 2000), null, "not before the first pull");
  // Never archived there (or an older server that doesn't know the field): compared, then sent once.
  let r = M.pullArchived(undefined, on, undefined);
  assert.equal(r.apply, null);
  const sent = M.archivedOp("l1", on, r.known, "e", 2000);
  assert.deepEqual(sent, { book: "l1", field: "archived", value: true, updatedAt: 1000, device: "e" });
  const known = { value: sent.value, updatedAt: sent.updatedAt };
  assert.equal(M.archivedOp("l1", on, known, "e", 2000), null);
  assert.equal(M.archivedOp("l1", on, M.pullArchived(undefined, on, known).known, "e", 3000), null, "not sent again and again to a server that drops it");
  // Unarchived on the phone later: taken, not echoed back.
  r = M.pullArchived({ value: false, updatedAt: 1500 }, on, known);
  assert.equal(r.apply, "unarchive");
  assert.equal(M.archivedOp("l1", off, r.known, "e", 4000), null);
  // Archived on the phone before this one was unarchived here: the later change (here) stays.
  const gone = M.archivedOp("l1", off, known, "e", 5000);
  assert.deepEqual([gone.value, gone.updatedAt], [false, 5000]);
  assert.equal(M.pullArchived({ value: true, updatedAt: 4500 }, off, { value: false, updatedAt: 5000 }).apply, null);
  // First compare: archived here after the phone unarchived it → kept and sent; before → theirs.
  r = M.pullArchived({ value: false, updatedAt: 900 }, on, undefined);
  assert.equal(r.apply, null);
  assert.equal(M.archivedOp("l1", on, r.known, "e", 2000).value, true);
  assert.equal(M.pullArchived({ value: false, updatedAt: 1100 }, on, undefined).apply, "unarchive");
  assert.equal(M.pullArchived({ value: true, updatedAt: 1100 }, off, undefined).apply, "archive");
  assert.equal(M.pullArchived({ value: "yes", updatedAt: 1100 }, off, undefined).apply, null);
});
