// Saved (ListenModel): one list for Up next and Read later, newest saved first, until started;
// marked read like a finished article; the flags that stay with an article saved again; one Save
// mode; copies made for old saved articles; reading and listening times; and pruning that never
// drops an article with highlights.
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("./listen-model.js");

const article = (url, text = "Some text here.") => ({ url, title: url, site: "a.com", paragraphs: [text, "Second paragraph."] });

test("Saved list: every article not started and not finished, newest saved first; not books, started, finished or playing ones", () => {
  let q = L.upsert([], { ...article("https://a.com/1"), readLater: 100 }, 1).queue;
  q = L.upsert(q, { ...article("https://a.com/2"), readLater: 200 }, 2).queue;
  q = L.upsert(q, article("https://a.com/3"), 150).queue;           // saved before the merge (Save for later): no readLater
  q = L.upsert(q, { ...article("https://a.com/4"), readLater: 300 }, 4).queue;
  const [one, two, three, four] = q;
  q = L.update(q, four.id, { index: 1 });                            // started: Continue listening now
  q.push({ id: "book", source: "file", readLater: 400, status: "next", lengths: [5], index: 0, charIndex: 0 });
  assert.deepEqual(L.savedList(q).map((i) => i.id), [two.id, three.id, one.id], "an old Up next item counts from when it was added");
  assert.deepEqual(L.savedList(q, two.id).map((i) => i.id), [three.id, one.id], "the one playing isn't listed");
  assert.equal(L.isSaved(three), true);
  assert.equal(L.isSaved(q.find((i) => i.id === four.id)), false);
  assert.equal(L.savedAt(three), 150);
  assert.equal(L.savedAt(one), 100);
  q = L.markRead(q, one.id, 999);
  const read = q.find((i) => i.id === one.id);
  assert.deepEqual([read.status, read.readAt, read.index, read.charIndex], ["done", 999, 0, 0]);
  assert.deepEqual(L.savedList(q).map((i) => i.id), [two.id, three.id]);
  assert.ok(L.finished(q).some((i) => i.id === one.id), "a read article is finished, like one listened to");
  // The old names still answer, the same way.
  assert.deepEqual(L.readLaterList(q).map((i) => i.id), L.savedList(q).map((i) => i.id));
  assert.equal(L.isReadLater(three), true);
  assert.equal(L.readLaterMeta, L.savedMeta);
});

test("saving again keeps the saved time and the highlight count; saving again moves it to the top", () => {
  let { queue, item } = L.upsert([], { ...article("https://a.com/x"), readLater: 50 }, 1);
  queue = L.update(queue, item.id, { highlights: 3 });
  const again = L.upsert(queue, article("https://a.com/x"), 2);      // Listen to this tab: the saved time stays
  assert.equal(again.item.readLater, 50);
  assert.equal(again.item.highlights, 3);
  assert.equal(again.item.id, item.id);
  const plain = L.upsert([], article("https://a.com/y"), 1).item;
  assert.equal("readLater" in plain, false);
  assert.equal("highlights" in plain, false);
  let q = L.upsert(again.queue, { ...article("https://a.com/z"), readLater: 60 }, 3).queue;
  assert.equal(L.savedList(q)[0].url, "https://a.com/z");
  const resaved = L.upsert(q, { ...article("https://a.com/x"), readLater: 70 }, 4);
  assert.equal(resaved.item.readLater, 70);
  assert.equal(resaved.queue.length, 2, "saved once, not twice");
  assert.equal(L.savedList(resaved.queue)[0].id, item.id, "saving it again moves it back to the top");
});

test("every way to save is one Save; other modes read the page", () => {
  for (const m of ["save", "later", "read"]) assert.equal(L.tabMode(m), "save", m);
  assert.equal(L.tabMode("selection"), "selection");
  assert.equal(L.tabMode("here"), "here");
  for (const m of ["page", undefined, "", "bogus"]) assert.equal(L.tabMode(m), "page", String(m));
});

test("migration: saved articles without an offline copy get one made from the text they still hold", () => {
  let q = L.upsert([], article("https://a.com/1"), 1).queue;         // old Up next, its copy never saved
  q = L.upsert(q, { ...article("https://a.com/2"), readLater: 5 }, 2).queue; // Read later, copy saved
  q = L.upsert(q, article("https://a.com/3"), 3).queue;
  const [one, two, three] = q;
  q = L.update(q, three.id, { index: 1 });                            // started: not in Saved, left alone
  q.push({ id: "gone", url: "https://a.com/4", status: "next", lengths: [4], index: 0, charIndex: 0, addedAt: 4 }); // no text left
  q.push({ id: "book", source: "file", status: "next", lengths: [5], index: 0, charIndex: 0 });
  assert.deepEqual(L.missingCopies(q, [two.id]), [one.id]);
  assert.deepEqual(L.missingCopies(q, [one.id, two.id]), []);
  assert.deepEqual(L.missingCopies([], []), []);
});

test("next item: the Saved list's order (newest saved first), skipping the one just played", () => {
  let q = L.upsert([], { ...article("https://a.com/1"), readLater: 10 }, 1).queue;
  q = L.upsert(q, { ...article("https://a.com/2"), readLater: 30 }, 2).queue;
  q = L.upsert(q, { ...article("https://a.com/3"), readLater: 20 }, 3).queue;
  const [one, two, three] = q;
  assert.equal(L.nextAfter(q, two.id).id, three.id);
  assert.equal(L.nextAfter(q, three.id).id, one.id);
  assert.equal(L.nextAfter(q, one.id).id, two.id, "after the last, the top");
  const finishedTwo = L.update(q, two.id, { status: "done" });
  assert.equal(L.nextAfter(finishedTwo, two.id).id, three.id, "a finished one isn't listed: the top of Saved");
  assert.equal(L.nextAfter([], "x"), null);
});

test("prune keeps a finished article with highlights past the 30 kept, text trimmed as usual", () => {
  const q = [];
  for (let i = 0; i < 35; i++) q.push({ id: `a${i}`, url: `https://a.com/${i}`, status: "done", updatedAt: 1000 + i, paragraphs: ["x"] });
  q[0].highlights = 2; // the oldest
  const kept = L.prune(q);
  assert.equal(kept.length, 31);
  const old = kept.find((i) => i.id === "a0");
  assert.ok(old && !old.paragraphs && old.lengths[0] === 1);
  assert.ok(!kept.some((i) => i.id === "a1"));
});

test("times and dates: reading and listening minutes, saved label, one meta line", () => {
  assert.equal(L.readingMinutes([1299]), 1);
  assert.equal(L.readingMinutes([1300, 1300]), 3);
  assert.equal(L.readingMinutes([]), 1);
  const now = new Date(2026, 9, 24, 15).getTime();
  assert.equal(L.savedLabel(new Date(2026, 9, 24, 1).getTime(), now), "Saved today");
  assert.equal(L.savedLabel(new Date(2026, 9, 23, 23).getTime(), now), "Saved yesterday");
  assert.equal(L.savedLabel(new Date(2026, 9, 2).getTime(), now), "Saved Oct 2");
  assert.equal(L.savedLabel(new Date(2025, 11, 30).getTime(), now), "Saved Dec 30, 2025");
  assert.equal(L.savedLabel(0, now), "");
  const item = { site: "a.com", paragraphs: ["x".repeat(2600 - 1)], readLater: now - 1000, status: "next", index: 0, charIndex: 0 };
  assert.equal(L.savedMeta(item, 1, now), "a.com · 2 min read · 3 min listen · Saved today");
  assert.equal(L.savedMeta({ ...item, readLater: undefined, addedAt: now - 86400000 }, 1, now), "a.com · 2 min read · 3 min listen · Saved yesterday", "an old Up next item: saved when added");
});

test("H opens the Reader's highlights", () => {
  assert.equal(L.readerShortcut({ key: "h" }), "highlights");
  assert.equal(L.readerShortcut({ key: "H" }), "highlights");
  assert.equal(L.readerShortcut({ key: "h", metaKey: true }), null);
});
