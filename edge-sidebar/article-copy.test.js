// Saved copies of web articles (ListenModel): what the Reader shows for an article, and where its
// text comes from once the queue item was trimmed.
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("./listen-model.js");

test("links: only absolute web links, relative ones resolved", () => {
  assert.equal(L.webHref("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(L.webHref("/about", "https://example.com/news/x"), "https://example.com/about");
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "chrome-extension://abc/x.html", "mailto:a@b.c", "file:///etc/passwd", "", "#top"]) {
    assert.equal(L.webHref(bad), "", bad);
  }
});

test("link spans: each link's text found in order, repeats land on the next match", () => {
  const text = "Read the study and the study's data on the lab site.";
  const spans = L.linkSpans(text, [
    { text: "the study", href: "https://a.test/1" },
    { text: "the study", href: "https://a.test/2" },
    { text: "  lab   site ", href: "https://lab.test/" },
    { text: "missing words", href: "https://a.test/3" },
    { text: "data", href: "javascript:alert(1)" },
    { text: "", href: "https://a.test/4" },
  ]);
  assert.deepEqual(spans, [[5, 14, "https://a.test/1"], [19, 28, "https://a.test/2"], [43, 51, "https://lab.test/"]]);
  for (const [s, e] of spans) assert.ok(e <= text.length && s < e);
});

test("pictures: web and data images, once each, no icons or tracking pixels, capped", () => {
  const imgs = L.pickImages([
    { src: "https://a.test/1.jpg", alt: " A  chart ", before: 2 },
    { src: "https://a.test/1.jpg", before: 4 },
    { src: "https://a.test/pixel.gif", width: 1, height: 1, before: 1 },
    { src: "https://a.test/icon.png", width: "24", before: 1 },
    { src: "data:image/png;base64,AAAA", before: 0 },
    { src: "javascript:x", before: 0 },
    { src: "blob:https://a.test/x", before: 0 },
    { src: "", before: 0 },
  ]);
  assert.deepEqual(imgs.map((i) => i.src), ["https://a.test/1.jpg", "data:image/png;base64,AAAA"]);
  assert.equal(imgs[0].alt, "A chart");
  const many = Array.from({ length: 60 }, (_, i) => ({ src: `https://a.test/${i}.jpg`, before: i }));
  assert.equal(L.pickImages(many).length, L.COPY_IMAGES);
});

test("a picture keeps its place when boilerplate paragraphs are dropped", () => {
  // Paragraphs 0..5; 1 and 3 were boilerplate.
  const kept = [0, 2, 4, 5];
  assert.equal(L.keptBefore(kept, 0), 0);
  assert.equal(L.keptBefore(kept, 2), 1);   // before original 2 = before kept 1
  assert.equal(L.keptBefore(kept, 3), 2);   // before dropped 3 = before original 4 = kept 2
  assert.equal(L.keptBefore(kept, 6), 4);   // after the last paragraph
});

test("article copy: text, headings, links, pictures and what to fetch", () => {
  const article = {
    url: "https://news.test/a", title: "Brain map", site: "news.test", lang: "en", byline: " By A. Writer ", published: "2026-10-17",
    paragraphs: ["Intro with a link.", "Methods", "More text."],
    toc: [{ title: "Methods", index: 1, level: 2 }],
    links: [[{ text: "a link", href: "https://ref.test/" }], [], [{ text: "text", href: "javascript:x" }]],
    images: [{ src: "https://news.test/fig.png", alt: "Figure 1", before: 1 }, { src: "https://news.test/end.png", before: 9 }],
  };
  const { copy, fetches } = L.articleCopy("l1", article, 5);
  assert.equal(copy.id, "l1");
  assert.equal(copy.source, "web");
  assert.equal(copy.rich, true);
  assert.equal(copy.byline, "By A. Writer");
  assert.deepEqual(copy.levels, [[1, 2]]);
  assert.deepEqual(copy.links, [[0, 11, 17, "https://ref.test/"]]);
  assert.deepEqual(copy.figures, [{ before: 1, src: "img0", alt: "Figure 1" }, { before: 3, src: "img1", alt: "" }]);
  assert.deepEqual(fetches, [{ path: "img0", url: "https://news.test/fig.png" }, { path: "img1", url: "https://news.test/end.png" }]);
  assert.equal(copy.savedAt, 5);
  // A selection or an X thread has no links or pictures.
  const plain = L.articleCopy("l2", { url: "https://x.test", paragraphs: ["One"] }).copy;
  assert.deepEqual([plain.links, plain.figures, plain.levels, plain.title], [[], [], [], "https://x.test"]);
});

test("plain copy from a queue item, and when a new copy is needed", () => {
  const item = { id: "l1", url: "https://a.test", title: "T", site: "a.test", paragraphs: ["A", "Head", "B"], toc: [{ index: 1, level: 1, title: "Head" }] };
  const copy = L.copyFromItem(item, 1);
  assert.equal(copy.rich, false);
  assert.deepEqual(copy.paragraphs, ["A", "Head", "B"]);
  assert.deepEqual(copy.levels, [[1, 1]]);
  assert.equal(L.sameCopy(copy, item), false, "a plain copy is replaced by a full one");
  const rich = L.articleCopy("l1", item).copy;
  assert.equal(L.sameCopy(rich, { paragraphs: ["A", "Head", "B"] }), true);
  assert.equal(L.sameCopy(rich, { paragraphs: ["A", "Head", "B", "C"] }), false);
  assert.equal(L.sameCopy(rich, { paragraphs: ["A", "Head", "Changed"] }), false);
  assert.equal(L.sameCopy(null, item), false);
});

test("Open in Reader: copy first, then the queue's text, then the page, else nothing", () => {
  const copy = { paragraphs: ["x"] };
  assert.equal(L.copySource({ paragraphs: ["y"] }, copy), "copy");
  assert.equal(L.copySource({ paragraphs: ["y"], url: "https://a.test" }, null), "queue");
  assert.equal(L.copySource({ lengths: [3, 4], url: "https://a.test" }, null), "page");
  assert.equal(L.copySource({ lengths: [3, 4], url: "https://a.test" }, { paragraphs: [] }), "page");
  assert.equal(L.copySource({ lengths: [3], url: "" }, undefined), "none");
});

test("a finished article's text: pruned from the queue, still there from its copy", () => {
  const queue = [{ id: "a", url: "https://a.test", status: "done", paragraphs: ["One.", "Two."], updatedAt: 1 }];
  const [kept] = L.prune(queue);
  assert.equal(kept.paragraphs, undefined);
  assert.deepEqual(kept.lengths, [4, 4]);
  assert.deepEqual(L.textOf(kept, null), []);
  assert.deepEqual(L.textOf(kept, { paragraphs: ["One.", "Two."] }), ["One.", "Two."]);
  assert.deepEqual(L.textOf({ paragraphs: ["Live."] }, { paragraphs: ["Old."] }), ["Live."]);
});

test("stored text goes when its item leaves for good, not while in Recently removed", () => {
  const before = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  assert.deepEqual(L.droppedIds(before, [{ id: "a" }, { id: "c" }], ["b"]), ["d"]);
  assert.deepEqual(L.droppedIds(before, before), []);
  // Pruning 31 finished articles drops the oldest one's copy.
  const finished = Array.from({ length: 31 }, (_, i) => ({ id: `f${i}`, url: `https://a.test/${i}`, status: "done", paragraphs: ["x"], updatedAt: i }));
  assert.deepEqual(L.droppedIds(finished, L.prune(finished)), ["f0"]);
});

test("contents from a copy's headings; dates and the line under the title", () => {
  const toc = L.tocFromLevels(["Intro", "Part one", "Body", "x".repeat(120)], [[1, 1], [3, 2], [9, 1], [0, 0]]);
  assert.deepEqual(toc.map((t) => [t.index, t.level]), [[1, 1], [3, 2]]);
  assert.ok(toc[1].title.length <= 91 && toc[1].title.endsWith("…"));
  assert.equal(L.formatDate("2026-10-17"), "October 17, 2026");
  assert.equal(L.formatDate("2026-10-17T12:00:00Z"), "October 17, 2026");
  assert.equal(L.formatDate("not a date"), "");
  assert.equal(L.formatDate(""), "");
  assert.equal(L.articleMeta({ site: "news.test", published: "2026-10-17" }), "news.test · October 17, 2026");
  assert.equal(L.articleMeta({ site: "news.test", published: "" }), "news.test");
});
