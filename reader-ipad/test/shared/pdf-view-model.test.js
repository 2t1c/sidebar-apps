// Copied from edge-sidebar/pdf-view-model.test.js by scripts/sync-shared.mjs. Don't edit here.
const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../../app/shared/book-model.js");
const P = require("../../app/shared/pdf-view-model.js");

// Three pages of text runs (a running header, a page number), parsed the way the panel does it.
const run = (str, x, y, h = 10) => ({ str, x, y, w: str.length * h * 0.5, h });
const long = "word ".repeat(18).trim();
const PAGES = [
  [{ text: "Chapter One", h: 18 }, null, { text: `First paragraph ${long}` }, { text: "keeps go-" }, { text: "ing on. Then it ends here." }, { text: `Second one starts ${long}`, x: 90 }, { text: "and runs over" }],
  [{ text: `onto the next page ${long}` }, { text: "to its end." }],
  [{ text: "Chapter Two", h: 18 }, null, { text: "Short last paragraph. With two sentences." }],
];
function items(lines, n) {
  const out = [run(`The Running Header ${n}`, 72, 760)];
  let y = 700;
  for (const l of lines) { if (l === null) { y -= 26; continue; } out.push(run(l.text, l.x ?? 72, y, l.h)); y -= l.h ? l.h * 1.4 : 14; }
  out.push(run(String(n), 300, 30));
  return out.map((it, k) => ({ ...it, k }));
}
const ITEMS = PAGES.map((p, i) => items(p, i + 1));
const BOOK = B.pdfBook(ITEMS.map((it, p) => ({ lines: B.pdfLines(it, p), width: 612, height: 792 })), []);
const MAP = { v: P.VERSION, pages: 3, sizes: [[612, 792], [612, 792], [612, 792]], spans: BOOK.spans, outline: [] };
const IDX = P.pageIndex(MAP);
const textAt = (pdf, len = 1) => ITEMS[pdf.page][pdf.item].str.slice(pdf.ch, pdf.ch + len);

test("paragraph places map onto the PDF's runs and back, both ways", () => {
  for (let i = 0; i < BOOK.paragraphs.length; i++) {
    const text = BOOK.paragraphs[i];
    for (let c = 0; c < text.length; c++) {
      const pdf = P.toPdf(MAP, i, c);
      assert.ok(pdf, `${i}:${c}`);
      if (!pdf.exact) { assert.equal(text[c], " ", "only added spaces are untraced"); continue; }
      assert.equal(textAt(pdf), text[c], `${i}:${c}`);
      assert.deepEqual(P.fromPdf(IDX, pdf.page, pdf.item, pdf.ch), { index: i, charIndex: c, exact: true });
    }
  }
  // A paragraph that runs onto the next page: its end is on page 1.
  const over = BOOK.paragraphs.findIndex((t) => t.startsWith("Second one"));
  assert.equal(P.toPdf(MAP, over, 0).page, 0);
  assert.equal(P.toPdf(MAP, over, BOOK.paragraphs[over].length - 2).page, 1);
});

test("text that isn't in the paragraphs (headers, page numbers) snaps to the nearest traced text", () => {
  // Item 0 of page 1 is its running header: forward goes to the paragraph text on that page.
  const fwd = P.fromPdf(IDX, 1, 0, 3, 1);
  assert.equal(fwd.exact, false);
  assert.ok(BOOK.paragraphs[fwd.index].slice(fwd.charIndex).startsWith("onto the next page"));
  // The page number (last item) of page 0, looking back: the end of the text before it.
  const last = ITEMS[0].length - 1;
  const back = P.fromPdf(IDX, 0, last, 0, -1);
  assert.equal(BOOK.paragraphs[back.index].slice(0, back.charIndex).endsWith("and runs over"), true);
  // Looking forward from the last page number: nothing after, so the previous text.
  const end = P.fromPdf(IDX, 2, ITEMS[2].length - 1, 0, 1);
  assert.equal(end.index, BOOK.paragraphs.length - 1);
});

test("a range becomes text-layer pieces, joined per run and split across pages", () => {
  const i = BOOK.paragraphs.findIndex((t) => t.startsWith("Second one"));
  const text = BOOK.paragraphs[i];
  const ps = P.pieces(MAP, i, 0, i, text.length);
  assert.deepEqual([...new Set(ps.map((p) => p.page))], [0, 1]);
  const joined = ps.map((p) => ITEMS[p.page][p.item].str.slice(p.from, p.to)).join(" ");
  assert.equal(joined, text);
  // The hyphenated word: "go" in one run, "ing" in the next.
  const j = BOOK.paragraphs.findIndex((t) => t.includes("going"));
  const at = BOOK.paragraphs[j].indexOf("going");
  const word = P.pieces(MAP, j, at, j, at + 5);
  assert.deepEqual(word.map((p) => ITEMS[p.page][p.item].str.slice(p.from, p.to)), ["go", "ing"]);
  // Across paragraphs (a highlight from one paragraph into the next).
  const two = P.pieces(MAP, 0, 3, 1, 5);
  assert.ok(two.length >= 2 && two[0].from === 3);
});

test("a map made again is fitted onto stored paragraphs, missing ones left untraced", () => {
  const stored = [...BOOK.paragraphs.slice(0, 2), "A paragraph this PDF doesn't have", ...BOOK.paragraphs.slice(2)];
  const spans = P.remap(stored, BOOK);
  assert.equal(spans.length, stored.length);
  assert.deepEqual(spans[2], []);
  assert.deepEqual(spans[3], BOOK.spans[2]);
  assert.ok(P.coverage(spans) > 0.7);
  assert.ok(P.coverage(P.remap(["x", "y", "z"], BOOK)) === 0);
  // No spans near: null.
  assert.equal(P.toPdf({ spans: [[], []] }, 0, 0), null);
  // A paragraph without spans takes its neighbour's.
  assert.equal(P.toPdf({ spans: [[], [0, 4, 2, 0, 3]] }, 0, 0).page, 4);
});

test("layout: fit width or page, spreads, zoom; the rows near the screen", () => {
  const sizes = Array.from({ length: 9 }, () => [600, 800]);
  const one = P.layout({ sizes, cols: 1, width: 1000, height: 700, fit: "width", gap: 20, pad: 20 });
  assert.equal(Math.round(one.boxes[0].width), 960);
  assert.equal(one.rows.length, 9);
  assert.equal(Math.round(one.rows[1].top), Math.round(20 + 960 * 800 / 600 + 20));
  const spread = P.layout({ sizes, cols: 2, width: 1400, height: 900, fit: "page", gap: 20, pad: 20 });
  assert.equal(spread.rows.length, 5);
  assert.equal(Math.round(spread.boxes[0].height), 860, "a spread fits the height");
  assert.ok(spread.boxes[1].left > spread.boxes[0].left + spread.boxes[0].width);
  assert.ok(Math.abs((spread.boxes[0].left + spread.boxes[1].left + spread.boxes[1].width) / 2 - 700) < 1, "centred");
  const zoomed = P.layout({ sizes, cols: 1, width: 1000, height: 700, fit: "width", zoom: 2, gap: 20, pad: 20 });
  assert.ok(zoomed.width > 1000 && Math.round(zoomed.boxes[0].width) === 1920);
  assert.deepEqual(P.visibleRows(one.rows, one.rows[4].top + 10, 700, 0), [4, 4]);
  assert.deepEqual(P.visibleRows(one.rows, one.rows[4].top + 900, 700, 0), [4, 5]);
  assert.deepEqual(P.visibleRows(one.rows, 0, 700, 2000), [0, 2]);
  assert.equal(P.rowAt(one.rows, one.rows[3].top - 5), 3);
  // Scroll positions are whole pixels: a row ending 0.3 px into the screen isn't on it.
  const r = [{ top: 0, height: 100.3 }, { top: 116.3, height: 100 }, { top: 232.3, height: 100 }];
  assert.deepEqual(P.visibleRows(r, 100, 132, 0), [1, 1]);
});

test("zoom steps, anchored zoom, capped canvases, outline places", () => {
  assert.equal(P.zoomStep(1, 1), 1.25);
  assert.equal(P.zoomStep(0.9, 1), 1);
  assert.equal(P.zoomStep(4, 1), 4);
  assert.equal(P.zoomStep(0.5, -1), 0.5);
  const s = P.zoomScroll({ left: 0, top: 100, width: 500, height: 600 }, { left: 0, top: 200, width: 1000, height: 1200 }, 250, 300, 0, 100);
  assert.deepEqual(s, { left: 250, top: 500 });
  const c = P.canvasSize(2000, 3000, 2, 8e6);
  assert.ok(c.width * c.height <= 8e6 && c.ratio < 2);
  assert.deepEqual(P.canvasSize(500, 600, 2), { width: 1000, height: 1200, ratio: 2 });
  const outline = [{ title: "A", page: 0 }, { title: "B", page: 4 }, { title: "C", page: 9 }];
  assert.equal(P.outlineAt(outline, 5).title, "B");
  assert.equal(P.outlineAt([{ title: "Late", page: 3 }], 1), null);
  assert.equal(P.topShare(792, 792), 0);
  assert.equal(P.topShare(396, 792), 0.5);
  assert.equal(P.topShare(undefined, 792), 0);
});
