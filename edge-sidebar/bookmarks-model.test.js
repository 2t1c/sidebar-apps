// Bookmarks across Listen (BookmarksModel): grouping for "All bookmarks", search, renaming, and the
// automatic block in each item's note (made, updated in place, your own text kept, marked removed).
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("./listen-model.js");
const B = require("./bookmarks-model.js");

const P = ["Chapter one.", "The brain reuses old circuits. They learn fast.", "Chapter two.", "Café culture spread across Europe."];
const book = {
  id: "bk", source: "file", kind: "epub", title: "The Reading Brain", author: "S. Dehaene", site: "S. Dehaene", cover: "c.jpg",
  lengths: P.map((p) => p.length), toc: [{ index: 0, title: "One" }, { index: 2, title: "Two" }], index: 0, charIndex: 0,
  bookmarks: [L.makeBookmark(P, 1, 35, 1000), L.makeBookmark(P, 3, 0, 3000)],
};
const article = { id: "ar", url: "https://example.com/post", title: "A post", site: "example.com", paragraphs: ["Hello there. General Kenobi."], toc: [], bookmarks: [L.makeBookmark(["Hello there. General Kenobi."], 0, 14, 2000)] };
const queue = [article, { id: "none", title: "No marks", bookmarks: [] }, book];

test("groups: items with bookmarks, most recently bookmarked first; newest bookmark first in each", () => {
  const g = B.groups(queue);
  assert.deepEqual(g.map((x) => x.id), ["bk", "ar"]);
  assert.deepEqual(g[0].marks.map((m) => m.index), [3, 1]);
  assert.equal(g[0].marks[0].section, "Two");
  assert.equal(g[0].marks[1].section, "One");
  assert.equal(g[0].marks[1].snippet, "They learn fast.");
  assert.equal(g[0].source, "file");
  assert.equal(g[0].cover, "c.jpg");
  assert.equal(g[1].site, "example.com");
  assert.equal(g[1].url, "https://example.com/post");
  assert.ok(g[0].marks[0].pct > 50 && g[0].marks[0].pct < 100);
  assert.ok(g[0].marks[0].time > g[0].marks[1].time, "time from the start");
  assert.ok(B.groups(queue, 2)[0].marks[0].time < g[0].marks[0].time, "faster speed, earlier time");
  assert.equal(B.total(g), 3);
});

test("search: every word, in snippet, label, note, chapter or title; accents and case don't matter", () => {
  const g = B.groups(B.editMark(queue, "ar", article.bookmarks[0].id, { label: "Star Wars", note: "the famous line" }));
  assert.deepEqual(B.search(g, "cafe").map((x) => [x.id, x.marks.length]), [["bk", 1]]);
  assert.deepEqual(B.search(g, "TWO café").map((x) => x.marks.length), [1]);
  assert.deepEqual(B.search(g, "reading brain").map((x) => x.marks.length), [2], "title matches all its bookmarks");
  assert.deepEqual(B.search(g, "famous").map((x) => x.id), ["ar"]);
  assert.deepEqual(B.search(g, "star wars").map((x) => x.id), ["ar"]);
  assert.equal(B.search(g, "nothing here").length, 0);
  assert.equal(B.search(g, "  ").length, 2);
});

test("editMark: label and note set, trimmed and taken off when empty; nothing else changes", () => {
  const id = book.bookmarks[0].id;
  let q = B.editMark(queue, "bk", id, { label: "  Key   idea ", note: " line one \r\n line two " }, 5000);
  let m = q.find((i) => i.id === "bk").bookmarks.find((x) => x.id === id);
  assert.equal(m.label, "Key idea");
  assert.equal(m.note, "line one \n line two");
  assert.equal(m.updatedAt, 5000);
  assert.equal(m.snippet, book.bookmarks[0].snippet);
  assert.equal(q.find((i) => i.id === "ar"), article, "other items untouched");
  const same = B.editMark(q, "bk", id, { label: "Key idea" }, 6000);
  assert.equal(same.find((i) => i.id === "bk"), q.find((i) => i.id === "bk"), "no change, same item");
  q = B.editMark(q, "bk", id, { label: "", note: "" }, 7000);
  m = q.find((i) => i.id === "bk").bookmarks.find((x) => x.id === id);
  assert.ok(!("label" in m) && !("note" in m));
  assert.equal(B.editMark(q, "bk", id, { label: "x".repeat(500) }).find((i) => i.id === "bk").bookmarks.find((x) => x.id === id).label.length, B.MAX_LABEL);
});

test("readerLink: the Reader at the bookmark", () => {
  assert.equal(B.readerLink("chrome-extension://abc/reader.html", "b k", { index: 3, charIndex: 0 }), "chrome-extension://abc/reader.html?item=b%20k&p=3");
  assert.equal(B.readerLink("chrome-extension://abc/reader.html", "bk", { index: 1, charIndex: 31 }), "chrome-extension://abc/reader.html?item=bk&p=1&c=31");
  assert.equal(B.readerLink("", "bk", { index: 1 }), "");
});

const BASE = "chrome-extension://abc/reader.html";
const NOW = Date.UTC(2026, 9, 24, 12); // midday: the same date in every time zone

test("block: from where, count, highlights link, then each bookmark in reading order with chapter, time, date and links", () => {
  const q = B.editMark(queue, "bk", book.bookmarks[1].id, { label: "Coffee", note: "Why it spread\nSecond line" });
  const src = B.sourceOf(q.find((i) => i.id === "bk"), BASE, "The Reading Brain");
  const text = B.block(src, { now: NOW });
  const lines = text.split("\n");
  assert.ok(lines[0].includes(B.START) && lines[lines.length - 1].includes(B.END));
  assert.equal(lines[1], "S. Dehaene");
  assert.equal(lines[2], "2 bookmarks · updated Oct 24, 2026");
  assert.equal(lines[3], "Highlights: “The Reading Brain” in the Highlights notebook");
  assert.ok(text.indexOf("> They learn fast.") < text.indexOf("> Café culture"), "reading order");
  assert.ok(text.includes("**Coffee** — Why it spread\nSecond line"));
  assert.match(text, /\nOne · 0:\d\d · \w{3} \d{1,2}, \d{4} · \[Open in Reader\]\(chrome-extension:\/\/abc\/reader\.html\?item=bk&p=1&c=31\)\n/);
  assert.ok(!text.includes("Original page"), "a book has no page");
  const web = B.block(B.sourceOf(article, BASE), { now: NOW });
  assert.ok(web.includes("[example.com](https://example.com/post)"));
  assert.ok(web.includes("[Original page](https://example.com/post#:~:text=General%20Kenobi)"));
  assert.ok(web.includes("1 bookmark · updated"));
  assert.ok(!web.includes("Highlights:"));
});

test("signature: changes with what the note shows, not with the date", () => {
  const a = B.signature(B.sourceOf(book, BASE));
  assert.equal(a, B.signature(B.sourceOf({ ...book, updatedAt: 99 }, BASE)));
  assert.notEqual(a, B.signature(B.sourceOf(B.editMark([book], "bk", book.bookmarks[0].id, { note: "n" })[0], BASE)));
  assert.notEqual(a, B.signature(B.sourceOf({ ...book, bookmarks: book.bookmarks.slice(1) }, BASE)));
  assert.notEqual(a, B.signature(B.sourceOf(book, BASE, "Highlights note")));
});

test("merge: a new note gets a title; an update replaces only the block; your text stays", () => {
  const block1 = B.block(B.sourceOf(book, BASE), { now: NOW });
  const made = B.merge(null, "The Reading Brain", block1);
  assert.ok(made.startsWith("# The Reading Brain — bookmarks\n\n"));
  assert.ok(!B.hasUserText(made));
  const mine = made.replace("# The Reading Brain — bookmarks\n", "# The Reading Brain — bookmarks\nMy intro line.\n") + "\nMy thoughts after.\n";
  assert.ok(B.hasUserText(mine));
  const block2 = B.block(B.sourceOf({ ...book, bookmarks: book.bookmarks.slice(0, 1) }, BASE), { now: NOW });
  const merged = B.merge(mine, "The Reading Brain", block2);
  assert.ok(merged.includes("My intro line.") && merged.includes("My thoughts after."));
  assert.ok(merged.includes("1 bookmark ·") && !merged.includes("Café culture"));
  assert.equal(merged.split(B.START).length, 2, "one block");
  assert.equal(B.merge(merged, "x", block2), merged, "same block, same note");
  // Markers deleted: the block is added at the end, the rest untouched.
  const broken = "# My own title\nSome text";
  const fixed = B.merge(broken, "The Reading Brain", block2);
  assert.ok(fixed.startsWith("# My own title\nSome text\n\n") && fixed.includes(B.START) && fixed.includes(B.END));
  // Only one marker left: nothing is overwritten.
  const half = made.split("\n").filter((l) => !l.includes(B.END)).join("\n") + "\nwritten after";
  assert.ok(B.merge(half, "x", block2).includes("written after"));
});

test("markRemoved: says so, drops the Reader links, keeps your text; done once", () => {
  const made = B.merge(null, "A post", B.block(B.sourceOf(article, BASE), { now: NOW })) + "\nMine.\n";
  const gone = B.markRemoved(made, NOW);
  assert.ok(gone.includes("*Removed from Listen on Oct 24, 2026. The links below no longer open.*"));
  assert.ok(!gone.includes("[Open in Reader]") && gone.includes("[Original page]"));
  assert.ok(gone.includes("Mine."));
  assert.equal(B.markRemoved(gone, NOW + 1000), gone);
  assert.ok(B.markRemoved("no block here", NOW).endsWith("*Removed from Listen on Oct 24, 2026. The links below no longer open.*\n"));
});

test("Reader: ⇧B opens the Bookmarks panel, B still bookmarks", () => {
  assert.equal(L.readerShortcut({ key: "B", shiftKey: true }), "bookmarks");
  assert.equal(L.readerShortcut({ key: "b" }), "bookmark");
  assert.equal(L.readerShortcut({ key: "B" }), "bookmark", "Caps Lock without Shift");
  assert.equal(L.readerShortcut({ key: "B", shiftKey: true, metaKey: true }), null);
});

test("prune never drops a finished article that has bookmarks", () => {
  const done = (id, at, marks = []) => ({ id, url: `https://x.com/${id}`, title: id, status: "done", updatedAt: at, paragraphs: ["Some text."], bookmarks: marks });
  const many = Array.from({ length: 40 }, (_, i) => done(`a${i}`, 1000 + i));
  const kept = L.prune([done("marked", 1, [L.makeBookmark(["Some text."], 0, 0, 5)]), ...many]);
  const marked = kept.find((i) => i.id === "marked");
  assert.ok(marked, "kept");
  assert.equal(marked.bookmarks.length, 1);
  assert.ok(kept.length < 41, "the others are still trimmed");
});
