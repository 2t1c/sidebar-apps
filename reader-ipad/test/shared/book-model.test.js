// Copied from edge-sidebar/book-model.test.js by scripts/sync-shared.mjs. Don't edit here.
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const B = require("../../app/shared/book-model.js");

// A tiny zip writer: one stored and one deflated entry are enough to exercise the reader.
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text, deflate] of files) {
    const raw = Buffer.from(text, "utf8");
    const data = deflate ? zlib.deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data); centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, dir, end]));
}
const inflate = async (bytes) => new Uint8Array(zlib.inflateRawSync(Buffer.from(bytes)));

test("zip: entries from the central directory, stored and deflated, found case-insensitively", async () => {
  const zip = makeZip([["mimetype", "application/epub+zip", false], ["OEBPS/Text/Ch 1.xhtml", "<p>Héllo</p>".repeat(50), true]]);
  const entries = B.zipEntries(zip);
  assert.deepEqual([...entries.keys()], ["mimetype", "OEBPS/Text/Ch 1.xhtml"]);
  const text = new TextDecoder().decode(await B.zipRead(zip, B.findEntry(entries, "oebps/text/Ch%201.xhtml"), inflate));
  assert.equal(text, "<p>Héllo</p>".repeat(50));
  assert.equal(new TextDecoder().decode(await B.zipRead(zip, entries.get("mimetype"), inflate)), "application/epub+zip");
  assert.throws(() => B.zipEntries(new Uint8Array(100)), /valid EPUB/);
});

test("paths resolve against the package folder", () => {
  assert.equal(B.resolvePath("OEBPS/content.opf", "Text/ch1.xhtml#p3"), "OEBPS/Text/ch1.xhtml");
  assert.equal(B.resolvePath("OEBPS/Text/nav.xhtml", "../Text/ch%202.xhtml"), "OEBPS/Text/ch 2.xhtml");
  assert.equal(B.resolvePath("content.opf", "./a.html"), "a.html");
  assert.equal(B.fragmentOf("a.xhtml#toc_marker-4"), "toc_marker-4");
});

test("container, OPF and NCX", () => {
  assert.equal(B.parseContainer(`<container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="x"/></rootfiles></container>`), "OEBPS/content.opf");
  const opf = B.parseOpf(`<package><metadata><dc:title>Napoleon &amp; Co</dc:title><dc:creator opf:role="aut">Andrew Roberts</dc:creator><dc:language>en-US</dc:language></metadata>
    <manifest><item href="nav.xhtml" id="nav" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item media-type="application/xhtml+xml" href="c1.xhtml" id="c1"/><item id="n1" href="note.xhtml" media-type="application/xhtml+xml"/></manifest>
    <spine toc="ncx"><itemref idref="c1"/><itemref idref="n1" linear="no"/></spine></package>`);
  assert.equal(opf.title, "Napoleon & Co");
  assert.equal(opf.author, "Andrew Roberts");
  assert.equal(opf.lang, "en-US");
  assert.deepEqual(opf.spine, [{ idref: "c1", linear: true }, { idref: "n1", linear: false }]);
  assert.equal(opf.navHref, "nav.xhtml");
  assert.equal(opf.ncxHref, "toc.ncx");
  const ncx = B.parseNcx(`<navMap><navPoint id="a"><navLabel><text>Part One</text></navLabel><content src="p1.xhtml"/>
    <navPoint id="b"><navLabel><text>1. Corsica</text></navLabel><content src="c1.xhtml#x"/></navPoint></navPoint>
    <navPoint id="c"><navLabel><text>Notes</text></navLabel><content src="n.xhtml"/></navPoint></navMap>`);
  assert.deepEqual(ncx, [{ label: "Part One", src: "p1.xhtml", level: 1 }, { label: "1. Corsica", src: "c1.xhtml#x", level: 2 }, { label: "Notes", src: "n.xhtml", level: 1 }]);
});

test("blocks become paragraphs; the book's contents map onto them by file and anchor", () => {
  const blocks = [
    { text: "  ", ids: ["start"], doc: "a.xhtml" },
    { text: "4", level: 2, ids: ["toc_marker-7"], doc: "a.xhtml" },
    { text: "Italy", level: 2, doc: "a.xhtml" },
    { text: "Some  would later claim…", doc: "a.xhtml" },
    { text: "", doc: "b.xhtml", ids: ["b-top"] },
    { text: "Marengo", level: 2, doc: "b.xhtml" },
    { text: "The battle.", doc: "b.xhtml" },
  ];
  const nav = [{ label: "4. Italy", path: "a.xhtml", frag: "toc_marker-7", level: 1 }, { label: "Marengo", path: "b.xhtml", frag: "", level: 1 },
    { label: "Cover", path: "cover.xhtml", frag: "", level: 1 }];
  const book = B.bookFromBlocks(blocks, nav);
  assert.deepEqual(book.paragraphs, ["4", "Italy", "Some would later claim…", "Marengo", "The battle."]);
  assert.deepEqual(book.toc, [{ title: "4. Italy", index: 0, level: 1 }, { title: "Marengo", index: 3, level: 1 }]);
  // A link to the title heading ("Italy") starts the chapter at its number heading ("4").
  const titled = blocks.map((b, i) => (i === 2 ? { ...b, ids: ["t"] } : b));
  assert.equal(B.bookFromBlocks(titled, [{ label: "4. Italy", path: "a.xhtml", frag: "t", level: 1 }, nav[1]]).toc[0].index, 0);
  assert.deepEqual(book.levels, [[0, 2], [1, 2], [3, 2]]);
  // Without usable contents, adjacent headings merge into one entry.
  assert.deepEqual(B.bookFromBlocks(blocks, []).toc.map((t) => t.title), ["4 · Italy", "Marengo"]);
});

test("note markers are recognised, words aren't", () => {
  for (const t of ["12", "*", "†", "[3]", " 4 "]) assert.ok(B.isNoteMark(t), t);
  for (const t of ["I", "See", "", "1815 was the year"]) assert.ok(!B.isNoteMark(t), t);
});

// A page of PDF text runs: y grows upward, as pdf.js reports it.
const run = (str, x, y, h = 10) => ({ str, x, y, w: str.length * h * 0.5, h });
function page(lines, n) {
  const items = [run(`The Running Header ${n}`, 72, 760)];
  let y = 700;
  for (const l of lines) { if (l === null) { y -= 26; continue; } items.push(run(l.text, l.x ?? 72, y, l.h)); y -= l.h ? l.h * 1.4 : 14; }
  items.push(run(String(n), 300, 30));
  return { lines: B.pdfLines(items), width: 612, height: 792 };
}

test("pdf: runs join into lines; lines into paragraphs; headers, footers and page numbers go", () => {
  const lines = B.pdfLines([run("Hello", 72, 700), run("world", 72 + 5 * 5 + 3, 700), run("again", 72, 686)]);
  assert.deepEqual(lines.map((l) => l.text), ["Hello world", "again"]);
  const long = "x".repeat(90);
  const pages = [
    page([{ text: "Chapter One", h: 18 }, null, { text: `The first paragraph runs on ${long}` }, { text: `and keeps go-` }, { text: "ing until it stops here." }, { text: `A new one, indented, starts ${long}`, x: 90 }, { text: "and ends." }], 1),
    page([{ text: `It continues on page two ${long}` }, { text: "to the end." }], 2),
    page([{ text: "Chapter Two", h: 18 }, null, { text: "Short last paragraph." }], 3),
  ];
  const book = B.pdfBook(pages, []);
  assert.equal(book.paragraphs[0], "Chapter One");
  assert.match(book.paragraphs[1], /and keeps going until it stops here\.$/, "hyphenated word joins");
  assert.ok(book.paragraphs.some((p) => p.startsWith("A new one")), "indent starts a paragraph");
  assert.ok(!book.paragraphs.some((p) => /Running Header/.test(p)), "running header dropped");
  assert.ok(!book.paragraphs.some((p) => /^\d+$/.test(p)), "page numbers dropped");
  assert.deepEqual(book.toc.map((t) => t.title), ["Chapter One", "Chapter Two"]);
  // An outline wins over font-size headings.
  const outlined = B.pdfBook(pages.map((p) => ({ ...p, lines: p.lines.slice() })), [{ title: "Start", page: 0, level: 1 }, { title: "Two", page: 2, level: 1 }]);
  assert.deepEqual(outlined.toc.map((t) => [t.title, outlined.paragraphs[t.index]]), [["Start", "Chapter One"], ["Two", "Chapter Two"]]);
});

test("a scanned PDF has no text", () => {
  assert.equal(B.hasText(0, 12), false);
  assert.equal(B.hasText(30, 1), false);
  assert.equal(B.hasText(5000, 12), true);
});

test("plain text: blank lines split paragraphs, wrapped lines join, chapter lines become contents", () => {
  const book = B.textBook("Chapter 1\n\nIt was a dark\nand stormy night.\n\nThen morning.\r\n\r\nChapter 2\n\nEnd.");
  assert.deepEqual(book.paragraphs, ["Chapter 1", "It was a dark and stormy night.", "Then morning.", "Chapter 2", "End."]);
  assert.deepEqual(book.toc.map((t) => t.index), [0, 3]);
  assert.equal(B.titleFromFile("my_book.final.txt"), "my book.final");
});

test("back matter is recognised by its title and skipped with its sub-entries", () => {
  for (const t of ["Notes", "Index", "Bibliography", "Select Bibliography", "Acknowledgements", "List of Illustrations", "List of Maps", "Copyright", "Also by Andrew Roberts", "About the Author", "12. Notes"]) assert.ok(B.isBackMatter(t), t);
  for (const t of ["4. Italy", "Introduction", "Notes from a small island and other journeys of a long life", "The Index Fund Revolution", "Epilogue"]) assert.ok(!B.isBackMatter(t), t);
  const toc = [{ title: "Copyright", index: 0, level: 1 }, { title: "1. Corsica", index: 2, level: 1 }, { title: "2. Revolution", index: 10, level: 1 },
    { title: "Notes", index: 20, level: 1 }, { title: "Chapter 1", index: 21, level: 2 }, { title: "Index", index: 30, level: 1 }];
  const { toc: marked, skips } = B.markBackMatter(toc, 40);
  assert.deepEqual(marked.map((t) => !!t.skip), [true, false, false, true, true, true]);
  assert.deepEqual(skips, [[0, 2], [20, 30], [30, 40]]);
});

test("block text keeps links, notes and pictures at their offsets", () => {
  const b = B.textBuilder();
  b.add("  Some\u00a0text,");
  b.note("12", "a.xhtml#n12");
  b.add(" see ");
  const start = b.length;
  b.add("chapter  three");
  b.link(start, "c3.xhtml#top");
  b.figure("OEBPS/img/map.jpg", "A map");
  b.add(" \u00adhere. ");
  const out = b.done();
  assert.equal(out.text, "Some text, see chapter three here.");
  assert.equal(out.text.slice(out.links[0].start, out.links[0].end), "chapter three");
  assert.equal(out.notes[0].at, "Some text,".length);
  assert.deepEqual(out.figures, [{ src: "OEBPS/img/map.jpg", alt: "A map" }]);
  const book = B.bookFromBlocks([{ ...out, doc: "a.xhtml", ids: ["p1"] }, { text: "", figures: [{ src: "x.png", alt: "" }], doc: "a.xhtml" }, { text: "Next.", doc: "c3.xhtml", ids: ["top"] }]);
  assert.deepEqual(book.links, [[0, 15, 28, "c3.xhtml#top"]]);
  assert.deepEqual(book.notes, [[0, 10, "12", "a.xhtml#n12"]]);
  assert.deepEqual(book.figures, [{ before: 0, src: "OEBPS/img/map.jpg", alt: "A map" }, { before: 1, src: "x.png", alt: "" }]);
  assert.deepEqual(book.anchors, { "c3.xhtml#top": 1 });
  assert.equal(B.mimeOf("a/b/cover.JPG"), "image/jpeg");
  const opf = B.parseOpf(`<package><metadata><meta name="cover" content="c"/></metadata><manifest><item id="c" href="images/cover.jpg" media-type="image/jpeg"/></manifest><spine/></package>`);
  assert.equal(B.coverOf(`<meta name="cover" content="c"/>`, opf.manifest), "images/cover.jpg");
});

// The page view: every paragraph character traced back to the PDF text item it came from.
test("pdf: traced lines and paragraphs come out exactly as untraced ones, and their spans point at the runs", () => {
  const long = "x".repeat(90);
  const texts = [
    [{ text: "Chapter One", h: 18 }, null, { text: `The first paragraph runs on ${long}` }, { text: "and keeps go-" }, { text: "ing until it stops here." }, { text: `A new one, indented, starts ${long}`, x: 90 }, { text: "and ends." }],
    [{ text: `It continues on page two ${long}` }, { text: "to the end." }],
    [{ text: "Chapter Two", h: 18 }, null, { text: "Short last  para­graph." }],
  ];
  const itemsOf = (lines, n) => {
    const items = [run(`The Running Header ${n}`, 72, 760)];
    let y = 700;
    for (const l of lines) { if (l === null) { y -= 26; continue; } items.push(run(l.text, l.x ?? 72, y, l.h)); y -= l.h ? l.h * 1.4 : 14; }
    items.push(run(String(n), 300, 30));
    return items.map((it, k) => ({ ...it, k }));
  };
  const items = texts.map((t, i) => itemsOf(t, i + 1));
  const plain = B.pdfBook(items.map((it) => ({ lines: B.pdfLines(it), width: 612, height: 792 })), []);
  const traced = B.pdfBook(items.map((it, p) => ({ lines: B.pdfLines(it, p), width: 612, height: 792 })), []);
  assert.deepEqual(traced.paragraphs, plain.paragraphs);
  assert.deepEqual(traced.toc, plain.toc);
  assert.equal(plain.spans, undefined);
  assert.equal(traced.spans.length, traced.paragraphs.length);
  for (let i = 0; i < traced.paragraphs.length; i++) {
    const s = traced.spans[i];
    let covered = 0;
    for (let j = 0; j < s.length; j += 5) {
      const [at, page, item, ch, len] = s.slice(j, j + 5);
      assert.equal(traced.paragraphs[i].slice(at, at + len), items[page][item].str.slice(ch, ch + len), `paragraph ${i} span ${j / 5}`);
      covered += len;
    }
    assert.ok(covered >= traced.paragraphs[i].replace(/ /g, "").length - 2, `paragraph ${i} mostly traced`);
  }
  // The hyphenated word joins across two runs: "go" from one, "ing" from the next.
  const p = traced.paragraphs.findIndex((t) => t.includes("going"));
  const at = traced.paragraphs[p].indexOf("going");
  const spanAt = (c) => { const s = traced.spans[p]; for (let j = 0; j < s.length; j += 5) if (c >= s[j] && c < s[j] + s[j + 4]) return s.slice(j, j + 5); return null; };
  assert.notEqual(spanAt(at)[2], spanAt(at + 2)[2]);
});

test("pdf: cleanTraced matches clean() on awkward text", () => {
  const pieces = ["a", " ", " ", "­", "​", "﻿", " ", "\n", "\t", "é", "😀", "-", "　", " "];
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let n = 0; n < 400; n++) {
    let text = "";
    for (let i = 0; i < 1 + Math.floor(rnd() * 14); i++) text += pieces[Math.floor(rnd() * pieces.length)];
    const src = [...Array(text.length).keys()];
    const out = B.cleanTraced(text, src);
    assert.equal(out.text, B.clean(text), JSON.stringify(text));
    assert.equal(out.src.length, out.text.length);
    for (let i = 0; i < out.text.length; i++) if (out.src[i] >= 0) assert.equal(text[out.src[i]], out.text[i]);
  }
  assert.deepEqual(B.srcParts(B.srcOf(3, 70, 12)), [3, 70, 12]);
  assert.equal(B.srcOf(0, 70000, 0), -1);
  assert.deepEqual(B.spansOf([B.srcOf(0, 1, 0), B.srcOf(0, 1, 1), -1, B.srcOf(1, 0, 4)]), [0, 0, 1, 0, 2, 3, 1, 0, 4, 1]);
});
