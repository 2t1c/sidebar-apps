// The highlights folder (HighlightsExportModel): file names, the Markdown for one book or article, the
// README, and which queue changes need a file written again.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./highlights-export-model.js");

const hl = (o) => ({ id: "h" + o.index + "-" + (o.start || 0), itemId: "bk", color: "yellow", note: "", start: 0, end: 5, heading: "", createdAt: Date.UTC(2026, 10, 3), updatedAt: Date.UTC(2026, 10, 3), ...o });
const book = {
  id: "bk", source: "file", kind: "epub", title: "Đắc Nhân Tâm", author: "Dale Carnegie",
  toc: [{ index: 0, title: "Phần một" }, { index: 10, title: "Phần hai: Sáu cách" }],
  bookmarks: [
    { id: "b1", index: 12, charIndex: 4, snippet: "Hãy mỉm cười.", createdAt: Date.UTC(2026, 10, 5), label: "Nụ cười", note: "" },
    { id: "b2", index: 3, charIndex: 0, snippet: "Không chỉ trích.", createdAt: Date.UTC(2026, 10, 4), note: "Dùng cho bài viết thứ Hai" },
    { id: "b3", index: 4, charIndex: 0, snippet: "A plain bookmark.", createdAt: Date.UTC(2026, 10, 4) },
  ],
};
const highlights = [
  hl({ index: 11, text: "Mọi người đều thích được khen.", color: "green", note: "Câu mở đầu hay.\nDòng hai.", createdAt: Date.UTC(2026, 10, 6), updatedAt: Date.UTC(2026, 10, 8) }),
  hl({ index: 2, text: "Đừng chỉ trích, oán trách hay than phiền.\nĐoạn thứ hai.", note: "   " }),
];

test("markdown: header, chapters in reading order, quotes, notes and meta lines; Vietnamese intact", () => {
  const md = M.markdown(book, highlights);
  assert.equal(md, [
    "# Đắc Nhân Tâm",
    "",
    "- Author: Dale Carnegie",
    "- Source: Book (EPUB)",
    "- Last updated: 2026-11-08",
    "- 2 highlights, 1 note, 2 bookmarks",
    "",
    "## Phần một",
    "",
    "> Đừng chỉ trích, oán trách hay than phiền.",
    ">",
    "> Đoạn thứ hai.",
    "",
    "Phần một · yellow highlight · 2026-11-03",
    "",
    "Bookmark",
    "",
    "> Không chỉ trích.",
    "",
    "Note: Dùng cho bài viết thứ Hai",
    "",
    "Phần một · bookmark · 2026-11-04",
    "",
    "## Phần hai: Sáu cách",
    "",
    "> Mọi người đều thích được khen.",
    "",
    "Note: Câu mở đầu hay.",
    "Dòng hai.",
    "",
    "Phần hai: Sáu cách · green highlight · 2026-11-06",
    "",
    "Bookmark: Nụ cười",
    "",
    "> Hãy mỉm cười.",
    "",
    "Phần hai: Sáu cách · bookmark · 2026-11-05",
    "",
  ].join("\n"));
});

test("markdown: bookmarks without a label or note are left out; nothing to list gives null", () => {
  assert.ok(!M.markdown(book, highlights).includes("A plain bookmark"));
  assert.equal(M.markdown({ ...book, bookmarks: [book.bookmarks[2]] }, []), null);
  assert.equal(M.markdown({ ...book, bookmarks: [] }, [hl({ index: 1, text: "   " })]), null);
  const onlyMarks = M.markdown({ ...book, bookmarks: [book.bookmarks[1]] }, []);
  assert.match(onlyMarks, /- 1 bookmark\n/);
  assert.ok(!onlyMarks.includes("highlight"));
});

test("markdown: an article names its site and link; with no contents the stored heading is the chapter", () => {
  const article = { id: "ar", url: "https://www.example.com/post?id=1", title: "How we read", site: "", toc: [], bookmarks: [] };
  const md = M.markdown(article, [hl({ index: 0, text: "Reading rewires the brain.", heading: "Intro", color: "blue" }), hl({ index: 5, text: "No heading here." , heading: "" })]);
  assert.match(md, /^# How we read\n\n- Source: Web article · example\.com · https:\/\/www\.example\.com\/post\?id=1\n/);
  assert.ok(!md.includes("Author:"));
  assert.match(md, /## Intro\n\n> Reading rewires the brain\.\n\nIntro · blue highlight · 2026-11-03\n\n> No heading here\.\n\nyellow highlight · 2026-11-03\n$/);
});

test("markdown: an empty note adds no Note line; the same input gives the same text and hash", () => {
  const md = M.markdown({ ...book, bookmarks: [] }, [hl({ index: 1, text: "Quote.", note: "" })]);
  assert.ok(!md.includes("Note:"));
  assert.equal(M.hash(M.markdown(book, highlights)), M.hash(M.markdown(book, highlights.slice().reverse())));
  assert.notEqual(M.hash(md), M.hash(md + " "));
});

test("fileName: '<Title> — <Author>.md', safe characters, Vietnamese kept", () => {
  assert.equal(M.fileName(book), "Đắc Nhân Tâm — Dale Carnegie.md");
  assert.equal(M.fileName({ title: "What/is: this? <a> \"b\" | c*", author: "X\\Y" }), "What is this a b c — X Y.md");
  assert.equal(M.fileName({ title: "..hidden. ", author: "" , source: "file" }), "hidden.md");
  assert.equal(M.fileName({ title: "Line\nbreak\u0000here​", author: "A" , source: "file" }), "Line breakhere — A.md");
  assert.equal(M.fileName({ title: "", author: "" , source: "file" }), "Untitled.md");
  assert.equal(M.fileName({ title: "Same", author: "same", source: "file" }), "Same.md");
  assert.equal(M.fileName({ title: "A post", url: "https://www.blog.example/x", source: undefined }), "A post — blog.example.md");
  assert.equal(M.fileName({ title: "A post", site: "Substack", url: "https://x.substack.com/p" }), "A post — Substack.md");
  // NFD input (as macOS sometimes hands it over) comes out NFC.
  assert.equal(M.fileName({ title: "Tiếng Việt".normalize("NFD"), author: "", source: "file" }), "Tiếng Việt.md");
});

test("fileName: very long titles are cut to fit in bytes; two items with one name get a number", () => {
  const long = "Lược sử thời gian ".repeat(40);
  const name = M.fileName({ title: long, author: "Stephen Hawking", source: "file" });
  assert.ok(new TextEncoder().encode(name).length <= M.MAX_NAME_BYTES + 3, name);
  assert.ok(name.endsWith("… — Stephen Hawking.md"), name);
  assert.ok(!/[\uD800-\uDFFF]/.test(name.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")), "no broken pairs");
  const taken = new Set(["đắc nhân tâm — dale carnegie.md"]);
  assert.equal(M.fileName(book, taken), "Đắc Nhân Tâm — Dale Carnegie 2.md");
  taken.add("đắc nhân tâm — dale carnegie 2.md");
  assert.equal(M.fileName(book, taken), "Đắc Nhân Tâm — Dale Carnegie 3.md");
  assert.equal(M.fileName({ title: "README", source: "file" }), "README 2.md");
  assert.equal(M.fileName({ title: "nul", source: "file" }), "nul (book).md");
  assert.equal(M.path("x.md"), "Sidebar Highlights/x.md");
});

test("README: two short paragraphs about the format", () => {
  const paras = M.README.trim().split(/\n\n/).slice(1);
  assert.equal(paras.length, 2);
  assert.match(M.README, /> quote/);
  assert.match(M.README, /Bookmark/);
});

test("emptyMarkdown: the title and one plain line", () => {
  assert.equal(M.emptyMarkdown(book), "# Đắc Nhân Tâm\n\nNo highlights or annotated bookmarks left.\n");
});

test("changedItems: only items whose annotated bookmarks, highlight count or title changed", () => {
  const a = { id: "a", title: "A", index: 3, bookmarks: [{ id: "m", index: 1, label: "x" }] };
  const b = { id: "b", title: "B", index: 0, bookmarks: [] };
  assert.deepEqual(M.changedItems([a, b], [{ ...a, index: 9, charIndex: 4 }, { ...b, index: 5 }]), [], "playback moving the place is not a change");
  assert.deepEqual(M.changedItems([a, b], [{ ...a, bookmarks: [{ id: "m", index: 1, label: "y" }] }, b]), ["a"]);
  assert.deepEqual(M.changedItems([a, b], [a, { ...b, bookmarks: [{ id: "n", index: 0 }] }]), [], "a plain bookmark isn't listed");
  assert.deepEqual(M.changedItems([a, b], [a, { ...b, highlights: 2 }]), ["b"]);
  assert.deepEqual(M.changedItems([a], [a, b, { id: "c", title: "C", highlights: 1 }]), ["c"], "new items only when they have something");
  assert.deepEqual(M.changedItems(undefined, [a]), ["a"]);
});

test("dataUrl: UTF-8 text survives the trip", () => {
  const text = "Tiếng Việt — “quotes” 😀\n".repeat(3000);
  const url = M.dataUrl(text);
  assert.match(url, /^data:text\/markdown;charset=utf-8;base64,/);
  assert.equal(Buffer.from(url.split(",")[1], "base64").toString("utf8"), text);
});
