// iPad sync for books (BookSyncModel): ids, matching a shelf book to a server book, whose text wins,
// highlights found again in a new text, the shelf's "On iPad" line.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const M = require("./book-sync-model.js");
const H = require("./highlight-model.js");

const sha = (s) => createHash("sha256").update(s).digest("hex");
const NAP = { id: "ba26281cc049db6c8", kind: "epub", title: "Napoleon", author: "Andrew Roberts", parsed: true, count: 7200, textAt: 0 };
const HOW = { id: "bac5f3b4353f866e2", kind: "epub", title: "How to Read a Book", author: "Mortimer J. Adler", parsed: true, count: 2205 };

test("ids: the server's id is b + the file's SHA-256 prefix; file names keep the kind", () => {
  const h = sha("bytes");
  assert.equal(M.idOfHash(h), `b${h.slice(0, 16)}`);
  assert.equal(M.idOfHash("nothex"), "");
  assert.ok(M.validId(M.idOfHash(h)) && !M.validId("lmv123") && !M.validId("b123"));
  assert.equal(M.hex(new Uint8Array([0, 15, 255]).buffer), "000fff");
  assert.equal(M.fileNameOf({ fileKey: "Napoleon A Life.epub|54289652|1700000000000" }, "epub"), "Napoleon A Life.epub");
  assert.equal(M.fileNameOf({ fileKey: "a|b.pdf|12|34" }, "pdf"), "a|b.pdf");
  assert.equal(M.fileNameOf({ fileKey: "notes.md|10|1" }, "txt"), "notes.md");
  assert.equal(M.fileNameOf({ title: "War: and Peace?" }, "epub"), "War  and Peace.epub");
  assert.equal(M.fileNameOf({ fileKey: "ipad:b0123456789abcdef", title: "From the iPad" }, "pdf"), "From the iPad.pdf");
  assert.equal(M.fileNameOf({ fileKey: "weird|1|2" }, "pdf"), "weird.pdf");
  // A Markdown book from the iPad keeps its name, so it's read as Markdown when it's sent again.
  const md = M.recordFrom("l1", { id: "b0123456789abcdef", kind: "txt", fileName: "My notes.md", title: "My notes" }, { paragraphs: ["a"] });
  assert.equal(M.fileNameOf(md, "txt"), "My notes.md");
  assert.equal(M.recordFrom("l1", { id: "b0123456789abcdef", kind: "epub", fileName: "x.epub" }, {}).fileKey, "ipad:b0123456789abcdef");
});

test("textBody / recordFrom / queueBook: the server's book.json shape both ways; no text → null", () => {
  const record = { id: "l1", kind: "epub", fileKey: "k", title: "T", author: "A", lang: "en", paragraphs: ["One.", "Two."], levels: [[0, 1]], toc: [{ title: "One", index: 0 }], skips: [],
    figures: [{ before: 1, src: "OEBPS/a.png", alt: "" }], links: [], notes: [], anchors: {}, noteTexts: {}, cover: "OEBPS/c.jpg", savedAt: 5 };
  const body = M.textBody(record, { textAt: 99, kind: "epub", fileName: "T.epub" });
  assert.deepEqual(Object.keys(body).sort(), [...M.TEXT_FIELDS, "textAt", "kind", "fileName"].sort());
  assert.equal(body.savedAt, undefined);
  assert.equal(M.textBody({ paragraphs: [] }), null);
  assert.equal(M.textBody({ scanned: true }), null);
  assert.equal(M.textBody(record).textAt, undefined);
  const back = M.recordFrom("l9", { id: "b0123456789abcdef", kind: "pdf", title: "T", author: "A", lang: "en", textAt: 7 }, body);
  assert.equal(back.fileKey, "ipad:b0123456789abcdef");
  assert.deepEqual(back.paragraphs, record.paragraphs);
  assert.equal(back.textAt, 7);
  const q = M.queueBook(back);
  assert.deepEqual(q.lengths, [4, 4]);
  assert.equal(q.paragraphs, undefined);
  assert.equal(q.id, "l9");
  assert.deepEqual(M.imagePaths({ cover: "c.jpg", figures: [{ src: "a.png" }, { src: "c.jpg" }, {}] }), ["c.jpg", "a.png"]);
});

test("match: by the file's hash, else title + author + paragraphs, else one book with the same title and kind", () => {
  const h = sha("napoleon file");
  const mine = { id: `b${h.slice(0, 16)}`, kind: "epub", title: "Other", author: "", parsed: false };
  assert.deepEqual(M.match({ hash: h, title: "Napoleon", author: "Andrew Roberts", kind: "epub", count: 7200 }, [NAP, HOW, mine]), { id: mine.id, how: "hash" });
  // No file here (an EPUB opened before files were kept): Napoleon and How to Read a Book are found.
  assert.deepEqual(M.match({ title: "napoleon ", author: "Andrew  Roberts", kind: "epub", count: 7200 }, [NAP, HOW]), { id: NAP.id, how: "title" });
  assert.deepEqual(M.match({ title: "How to Read a Book", author: "Mortimer J. Adler", kind: "epub", count: 2205 }, [NAP, HOW]), { id: HOW.id, how: "title" });
  // An older reader's text (a different count): the one book with that title and kind, its text then decides.
  assert.deepEqual(M.match({ title: "Napoleon", author: "Andrew Roberts", kind: "epub", count: 7190 }, [NAP, HOW]), { id: NAP.id, how: "loose" });
  assert.equal(M.match({ title: "Napoleon", author: "Andrew Roberts", kind: "pdf", count: 7190 }, [NAP]), null);
  assert.equal(M.match({ title: "Napoleon", author: "Andrew Roberts", kind: "epub", count: 7190 }, [NAP, { ...NAP, id: "b1111111111111111" }]), null, "two candidates: not a guess");
  assert.equal(M.match({ title: "Napoleon", author: "Andrew Roberts", kind: "epub", count: 7200 }, [NAP], new Set([NAP.id])), null, "already another book's");
  assert.equal(M.match({ title: "", author: "", kind: "epub", count: 3 }, [NAP]), null);
});

test("pullList: read books not mapped and not already on the shelf (or in Recently removed)", () => {
  const ipad = { id: "b2222222222222222", kind: "txt", title: "From the iPad", author: "", parsed: true, count: 4 };
  const unread = { id: "b3333333333333333", kind: "epub", title: "Not read yet", parsed: false };
  const got = M.pullList([NAP, HOW, ipad, unread], new Set([HOW.id]), [{ title: "Napoleon", author: "Andrew Roberts", count: 7200 }]);
  assert.deepEqual(got.map((b) => b.id), [ipad.id]);
});

test("textDecision: the newer text wins; first time, equal counts are the same book, a tie keeps the server's", () => {
  assert.equal(M.textDecision({ count: 5 }, { parsed: false }), "push", "unread there: this text goes");
  assert.equal(M.textDecision({ count: 0 }, { parsed: false }), "same", "nothing to send (scanned)");
  assert.equal(M.textDecision({ count: 7200 }, { ...NAP }, undefined), "same");
  assert.equal(M.textDecision({ count: 7190, textAt: 0 }, { ...NAP }, undefined), "pull", "tie: the server's text stays");
  assert.equal(M.textDecision({ count: 7190, textAt: 5 }, { ...NAP, textAt: 4 }, undefined), "push", "newer here");
  assert.equal(M.textDecision({ count: 7200, dirty: 50 }, { ...NAP, textAt: 40 }, 40), "push", "OCR here after the last agreed text");
  assert.equal(M.textDecision({ count: 7200, dirty: 30 }, { ...NAP, textAt: 40 }, 20), "pull", "a newer text there beats an older change here");
  assert.equal(M.textDecision({ count: 7200 }, { ...NAP, textAt: 60 }, 40), "pull");
  assert.equal(M.textDecision({ count: 7200 }, { ...NAP, textAt: 40 }, 40), "same");
  assert.equal(M.textDecision({ count: 3 }, null), "same");
});

test("reanchor: highlights move with a new text (quote + context) and are bumped to be sent; unchanged ones aren't", () => {
  const old = ["Intro.", "The brain reuses old circuits. Old circuits learn fast.", "End."];
  const now = ["Cover page.", "Intro.", "The brain reuses old circuits. Old circuits learn fast.", "End."];
  const h = { id: "h1", itemId: "l1", index: 1, start: 31, endIndex: 1, end: 43, text: "Old circuits", prefix: "reuses old circuits. ", suffix: " learn fast.", updatedAt: 100 };
  const same = { id: "h2", itemId: "l1", index: 2, start: 0, endIndex: 2, end: 3, text: "End", updatedAt: 100 };
  const lost = { id: "h3", itemId: "l1", index: 0, start: 0, endIndex: 0, end: 5, text: "Gone!", updatedAt: 100 };
  assert.equal(old[1].slice(31, 43), "Old circuits");
  const moved = M.reanchor(now, [h, { ...same, index: 3, endIndex: 3 }, lost], H.anchor, 1000);
  assert.equal(moved.length, 1);
  assert.deepEqual([moved[0].index, moved[0].start, moved[0].endIndex, moved[0].end, moved[0].updatedAt], [2, 31, 2, 43, 1000]);
  assert.deepEqual(M.reanchor(old, [h], H.anchor, 1000), []);
  assert.deepEqual(M.clampPlace({ index: 9, charIndex: 99 }, [5, 7]), { index: 1, charIndex: 7 });
  assert.deepEqual(M.clampPlace({ index: 1, charIndex: 2 }, []), { index: 0, charIndex: 0 });
});

test("a place and bookmarks move with a new text by their words, never to a guess", () => {
  const P = (n) => `Paragraph number ${n} says something of its own, in words no other one has (${n * 7919}).`;
  const old = [P(1), "* * *", P(2), P(3), "* * *", P(4), P(5)];
  const now = ["A new title page.", P(1), "* * *", P(2), P(3), "* * *", `${P(4)} ${P(5)}`];
  assert.deepEqual(M.findPlace(old, now, { index: 3, charIndex: 10 }), { index: 4, charIndex: 10 });
  assert.deepEqual(M.findPlace(old, now, { index: 6, charIndex: 10 }), { index: 6, charIndex: P(4).length + 11 }, "a paragraph joined to another");
  assert.deepEqual(M.findPlace(old, now, { index: 1, charIndex: 0 }), { index: 2, charIndex: 0 }, "repeated text: the one with the same neighbours");
  assert.equal(M.findPlace(["x", "* * *", "y"], ["* * *", "* * *"], { index: 1, charIndex: 0 }), null, "repeated text, no neighbours: not a guess");
  assert.equal(M.findPlace(old, ["Nothing of it."], { index: 3, charIndex: 0 }), null);
  assert.equal(M.findPlace(old, now, { index: 99, charIndex: 0 }), null);
  // The place: found, else the nearest paragraph before it that's still there, else kept inside the book.
  assert.deepEqual(M.movePlace(old, now, { index: 3, charIndex: 10 }), { index: 4, charIndex: 10 });
  assert.deepEqual(M.movePlace([P(1), P(2), "Cut out of the new text, all of it."], [P(0), P(1), P(2)], { index: 2, charIndex: 5 }), { index: 2, charIndex: 0 });
  assert.deepEqual(M.movePlace(old, ["Nothing of it."], { index: 3, charIndex: 4 }), { index: 0, charIndex: 4 });
  // Bookmarks: by their paragraph and words; one already right, or not found, stays.
  assert.deepEqual(M.moveMark(old, now, { id: "b1", index: 3, charIndex: 0, snippet: P(3) }), { index: 4, charIndex: 0 });
  assert.equal(M.moveMark(old, now, { id: "b2", index: 4, charIndex: 0, snippet: P(3) }), null, "made in the new text already");
  assert.equal(M.moveMark(old, now, { id: "b3", index: 3, charIndex: 0, snippet: "Words that are in neither text." }), null);
  assert.deepEqual(M.moveMark(old, now, { id: "b4", index: 0, charIndex: 0, snippet: `${P(3).slice(0, 60)}…` }), { index: 4, charIndex: 0 }, "a wrong number, the right words");
  assert.equal(M.moveMark(old, now, { id: "b5", index: 0, charIndex: 0, snippet: "* * *" }), null, "words found twice aren't a place");
  assert.equal(M.moveMark(old, ["Nothing of it."], { id: "b6", index: 3, charIndex: 0, snippet: P(3) }), null);
});

test("fits and the shelf's line: too big over the server's limit; badges and the section's count", () => {
  assert.ok(M.fits(95e6, 95e6) && !M.fits(95e6 + 1, 95e6) && M.fits(5, undefined) && !M.fits(0, 10));
  assert.equal(M.badge("on"), "On iPad ✓");
  assert.equal(M.badge("too big"), "Too big for the iPad");
  assert.equal(M.badge(""), "");
  assert.equal(M.booksLine({ a: "on", b: "on", c: "too big", d: "" }), "2 books on the iPad · 1 too big");
  assert.equal(M.booksLine({ a: "syncing" }), "0 books on the iPad · 1 syncing");
  assert.equal(M.booksLine({}), "");
});

test("a place whose paragraph is gone: at most 200 paragraphs back are tried, then it stays inside the book", () => {
  const before = Array.from({ length: 600 }, (_, i) => `Paragraph ${i} in the old text, long enough to be found by its words (${i * 7919}).`);
  const after = before.map((p, i) => (i <= 100 ? p : `New words ${i * 104729}.`));
  assert.deepEqual(M.movePlace(before, after, { index: 250, charIndex: 3 }), { index: 100, charIndex: 0 });
  assert.deepEqual(M.movePlace(before, after, { index: 500, charIndex: 3 }), { index: 500, charIndex: 3 });
});
