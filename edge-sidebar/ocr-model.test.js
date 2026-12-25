const test = require("node:test");
const assert = require("node:assert/strict");
global.BookModel = require("./book-model.js");
const O = require("./ocr-model.js");
const P = require("./pdf-view-model.js");
const H = require("./highlight-model.js");

// ── Samples ──
const CLEAN = [
  "Another way of envisioning the importance of the Soft Zone is through an ancient parable that has been quite instructive in my life for many years.",
  "A man wants to walk across the land, but the earth is covered with thorns. He has two options. One is to pave his road, to tame all of nature into compliance. The other is to make sandals.",
  "Making sandals is the internal solution. Like the Soft Zone, it does not base success on a submissive world or overpowering force, but on intelligent preparation and cultivated resilience.",
  "My relationship to this issue of coping with distraction began with the quirkiness of a ten-year-old boy. In the last chapter I mentioned that as my chess understanding grew more sophisticated, my games tended to last longer.",
  "Kids have trouble focusing for that long, and I was no different. I had to learn to let the noise of the room pass through me, the way a river passes around a stone, without stopping to fight it.",
];
// The same text the way an old OCR left it in some PDFs: spaces inside words, misread letters.
const BROKEN = [
  "Another way of e nvis ioning the Importance of the Soft Zone is th rough an ancient Ind ian parable that has been quire instructive in my life for ma ny years.",
  "A man wants to walk across the la nd, but the earth is covered with thorns. He has two optio ns-c-om- is to pave his mad, to tame all of nat ure inro com pliance. The other is to make sandals.",
  "Mak ing sandals is the interna l solut ion. Like the Soft Zone, it does not base success on a submissive world or overpoweri ng forc e, bu t o n intel lige nt p reparat ion and cu ltivated resilience.",
  "My relationship to this issue of cop ing with disrracnon began with rhe q uirkiness of a ten-year-old boy. In the last chapter I men tioned that as my chess understand ing grew more sophisrkared, my games tended to last longer.",
  "Kids have trouble focusin g for that long, and I was no differ ent. I had to le arn to let the noise of the room pass th rough me, the way a river passes around a st one, wi thout stopping to fight it.",
];
const FRENCH = [
  "Il était une fois, dans un petit village au bord de la mer, une vieille femme qui vivait seule avec son chat. Chaque matin, elle allait au marché et achetait du pain, des fruits et un peu de poisson.",
  "Les enfants du village venaient souvent la voir, car elle connaissait des histoires merveilleuses. Elle leur parlait des marins, des tempêtes et des îles lointaines où poussent des arbres étranges.",
  "Un jour, un jeune homme arriva au village. Il cherchait du travail et un endroit où dormir. La vieille femme lui offrit une chambre et, en échange, il répara le toit de sa maison.",
];
const many = (paras, n = 6) => Array.from({ length: n }, () => paras).flat();

test("needs(): clean text needs nothing; a broken text layer and scanned pages do", () => {
  assert.equal(O.needs({ paragraphs: many(CLEAN) }), "");
  assert.equal(O.needs({ paragraphs: many(BROKEN) }), "broken");
  assert.equal(O.needs({ paragraphs: [], scanned: true }), "scanned");
  assert.equal(O.needs({ paragraphs: many(FRENCH) }, "fr"), "", "French short words are words");
  assert.equal(O.needs({ paragraphs: BROKEN.slice(0, 1) }), "", "too little text to judge");
  // The Art of Learning's own layer ("e nvis ioning", "you r ba by", odd marks from misread letters).
  const art = "you r ba by was so sm all wh en I fi rst sa w h im, TIlE ART O F L EAR:-lII\\\"G fi};htin} and be,.;innin} the ,!;oose.";
  const s = O.textSignals(art.repeat(20));
  assert.ok(s.score > O.BROKEN * 2, JSON.stringify(s));
  const clean = O.textSignals(many(CLEAN).join(" "));
  assert.ok(clean.score < 0.01, JSON.stringify(clean));
  // Modern text with links, prices, brand names and numbers isn't broken.
  const modern = "Visit https://example.com/path or email me@site.io. We made $100M with n8n, YouTube and LinkedIn in Q2, about 10X more than 3rd place. iPhone users and the OpenAI API agree. ".repeat(20);
  assert.ok(O.textSignals(modern).score < 0.01, JSON.stringify(O.textSignals(modern)));
});

// ── A recognised page, laid out like a printed book (shares of a 612 × 792 page) ──
// blocks: { head } (running head), { h } (a heading), { p, indent }, { num } (page number).
const LINE = 0.0185, GAP = 0.0048;
function page(blocks) {
  const lines = [];
  let y = 0.09;
  for (const b of blocks) {
    if (b.head) { lines.push([b.head, 0.4, 0.045, 0.2, 0.012]); continue; }
    if (b.num) { lines.push([String(b.num), 0.49, 0.93, 0.02, 0.013]); continue; }
    if (b.h) { lines.push([b.h, 0.118, y, 0.3, 0.03]); y += 0.03 + 0.03; continue; }
    const words = b.p.split(" ");
    let first = true, line = [];
    const flush = (last) => {
      const x = first && b.indent !== false ? 0.154 : 0.118;
      const w = last ? Math.min(0.76, line.join(" ").length * 0.0085) : 0.765 - (x - 0.118);
      lines.push([line.join(" "), x, y, w, LINE]);
      y += LINE + GAP; first = false; line = [];
    };
    for (const word of words) { line.push(word); if (line.join(" ").length >= 84) flush(false); }
    if (line.length) flush(true);
  }
  return { lines: O.pageLines(lines) };
}
const SIZES = [[612, 792], [612, 792], [612, 792]];
const PAGES = [
  page([{ head: "THE QUIET GARDEN" }, { h: "Chapter One" }, { p: CLEAN[0], indent: false }, { p: CLEAN[1] }, { p: "The last line of this page breaks a word in two: we were never told what the gate had been made for, or why it was so wonder-" }, { num: 1 }]),
  page([{ head: "THE QUIET GARDEN" }, { p: "fully heavy, and so the paragraph goes on here after the page turn.", indent: false }, { p: CLEAN[2] }, { num: 2 }]),
  page([{ head: "THE QUIET GARDEN" }, { h: "Chapter Two" }, { p: CLEAN[3], indent: false }, { p: CLEAN[4] }, { num: 3 }]),
];
const OUTLINE = [{ title: "Chapter One", page: 0, top: null, level: 1 }, { title: "Chapter Two", page: 2, top: null, level: 1 }];

test("pageLines(): reading order (top to bottom, then left to right), tidy text, empty lines dropped", () => {
  const out = O.pageLines([{ t: "second", x: 0.5, y: 0.2, w: 0.1, h: 0.02 }, { t: " first  line ", x: 0.1, y: 0.2005, w: 0.3, h: 0.02 }, { t: "top", x: 0.4, y: 0.05, w: 0.1, h: 0.02 }, { t: " ", x: 0, y: 0, w: 0.1, h: 0.1 }]);
  assert.deepEqual(out.map((l) => l[0]), ["top", "first line", "second"]);
});

test("readingLines(): running heads and page numbers are left out", () => {
  const kept = O.readingLines(PAGES[0].lines).map(([, l]) => l[0]);
  assert.ok(!kept.includes("THE QUIET GARDEN") && !kept.includes("1"));
  assert.equal(kept[0], "Chapter One");
  // A page whose first line is just a number at the top (no head) loses it too.
  const numbered = O.readingLines(O.pageLines([["17", 0.48, 0.05, 0.03, 0.013], ["Some text that starts the page and goes on for a while longer.", 0.118, 0.09, 0.76, LINE]]));
  assert.deepEqual(numbered.map(([, l]) => l[0]), ["Some text that starts the page and goes on for a while longer."]);
});

test("build(): paragraphs by indentation, words joined across lines and pages, headings, outline contents, traced to the lines", () => {
  const book = O.build(PAGES, SIZES, OUTLINE);
  const text = book.paragraphs;
  assert.equal(text[0], "Chapter One");
  assert.equal(text[1], CLEAN[0]);
  assert.equal(text[2], CLEAN[1]);
  assert.ok(text.includes("The last line of this page breaks a word in two: we were never told what the gate had been made for, or why it was so wonderfully heavy, and so the paragraph goes on here after the page turn."), text.join("\n"));
  assert.ok(text.includes(CLEAN[2]) && text.includes(CLEAN[3]) && text.includes(CLEAN[4]));
  assert.equal(text.indexOf("Chapter Two") > 0, true);
  assert.ok(!text.some((t) => /QUIET GARDEN/.test(t) || /^\d$/.test(t)), "no running heads or page numbers");
  assert.deepEqual(book.levels.map(([i]) => text[i]), ["Chapter One", "Chapter Two"]);
  assert.deepEqual(book.toc.map((t) => t.title), ["Chapter One", "Chapter Two"]);
  assert.equal(book.toc[1].index, text.indexOf("Chapter Two"));
  // Every traced character is the character of its line, so the page view's spans are exact.
  const map = { v: P.VERSION, pages: 3, sizes: SIZES, spans: book.spans, outline: OUTLINE };
  let traced = 0, letters = 0;
  text.forEach((t, i) => {
    for (const ch of t) if (ch !== " ") letters++;
    for (let c = 0; c < t.length; c++) {
      const at = P.toPdf(map, i, c);
      if (!at.exact) continue;
      traced++;
      assert.equal(PAGES[at.page].lines[at.item][0][at.ch], t[c], `paragraph ${i} char ${c}`);
    }
  });
  assert.ok(traced / letters > 0.98, `${traced}/${letters}`);
  // And back: a line's character finds its paragraph.
  const idx = P.pageIndex(map);
  const k = PAGES[1].lines.findIndex((l) => l[0].startsWith("fully heavy"));
  const back = P.fromPdf(idx, 1, k, 0);
  assert.ok(back.exact && text[back.index].slice(back.charIndex).startsWith("fully heavy"));
});

test("build(): a page with nothing recognised, and a book with no text", () => {
  const book = O.build([PAGES[0], { lines: [] }, PAGES[2]], SIZES, OUTLINE);
  assert.ok(book.paragraphs.length >= 5);
  assert.deepEqual(O.build([{ lines: [] }, { lines: [] }], SIZES.slice(0, 2), []).paragraphs, []);
});

test("mapper(): places and highlights in a broken text land on the same words in the recognised one", () => {
  const m = O.mapper(BROKEN, CLEAN);
  // "e nvis ioning" → "envisioning"; "sandals" in the third paragraph; the very start; the end.
  const at = (i, word) => m.at(i, BROKEN[i].indexOf(word));
  let p = at(0, "e nvis ioning");
  assert.ok(p.found && CLEAN[p.index].slice(p.charIndex).startsWith("envisioning"), JSON.stringify(p));
  p = at(2, "sandals is");
  assert.ok(p.found && p.index === 2 && CLEAN[2].slice(p.charIndex).startsWith("sandals is"));
  p = at(4, "st one");
  assert.ok(p.found && CLEAN[4].slice(p.charIndex).startsWith("stone"));
  assert.deepEqual(m.at(0, 0), { index: 0, charIndex: 0, found: true });
  // A highlight over "cu ltivated resilience" → "cultivated resilience".
  const start = BROKEN[2].indexOf("cu ltivated"), end = BROKEN[2].indexOf("resilience") + "resilience".length;
  const old = H.make(BROKEN, "b1", { index: 2, start, endIndex: 2, end });
  const r = m.range(old);
  const fresh = H.make(CLEAN, "b1", r);
  assert.equal(fresh.text, "cultivated resilience");
  // Across paragraphs.
  const cross = m.range({ index: 3, start: BROKEN[3].indexOf("longer"), endIndex: 4, end: BROKEN[4].indexOf("trouble") + 7 });
  assert.equal(H.make(CLEAN, "b1", cross).text, "longer.\nKids have trouble");
  // Text that isn't there any more: no range; a place falls back to the same share of the book.
  assert.equal(O.mapper(["Completely different words entirely here"], CLEAN).range({ index: 0, start: 0, endIndex: 0, end: 10 }), null);
  const lost = O.mapper(["zzzz qqqq xxxx", "wwww"], CLEAN).at(1, 2);
  assert.equal(lost.found, false);
  // A scanned book had no text: everything goes to the start.
  assert.equal(O.mapper([], CLEAN).at(0, 0).index, 0);
});

test("label() and active(): what the shelf and the Reader say", () => {
  assert.equal(O.label({ status: "running", done: 119, total: 300 }), "Recognising text · page 120 of 300");
  assert.equal(O.label({ status: "running", done: 300, total: 300 }), "Recognising text · page 300 of 300");
  assert.match(O.label({ status: "nohost" }), /install-native-host\.sh/);
  assert.match(O.label({ status: "failed", error: "the file is locked" }), /stopped: the file is locked/);
  assert.equal(O.label(null), "");
  assert.ok(O.active({ status: "queued" }) && O.active({ status: "running" }) && !O.active({ status: "done" }) && !O.active(null));
});
