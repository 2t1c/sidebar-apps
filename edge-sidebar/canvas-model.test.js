// The project canvas (CanvasModel): items and frames, arrows (attached or floating ends, direction,
// heads, types), arrowhead geometry at the item's border, copy/paste, undo, frame facts, the relation
// cue rules behind "Suggest connections", and the outline written into the project's note.
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("./canvas-model.js");

const board = () => {
  let c = C.blank();
  const add = (spec) => { const r = C.addItem(c, spec); c = r.canvas; return r.item; };
  const a = add({ kind: "keyword", label: "practice", x: 0, y: 0, w: 160, h: 48 });
  const b = add({ kind: "term", label: "talent", x: 400, y: 0, refId: "g1", w: 170, h: 52 });
  const p = add({ kind: "passage", ref: { itemId: "e", index: 7, start: 0, end: 20, text: "Deliberate practice beats talent." }, x: 0, y: 300 });
  return { c, a, b, p };
};

test("items: kinds and sizes, snapped; the same keyword or passage isn't added twice", () => {
  const { c, a, p } = board();
  assert.deepEqual([a.kind, a.w, a.h, a.x], ["keyword", 160, 48, 0]);
  assert.equal(p.label, "Deliberate practice beats talent.");
  assert.equal(C.addItem(c, { kind: "keyword", label: "Practice" }).existing, true);
  assert.equal(C.addItem(c, { kind: "passage", ref: { itemId: "e", index: 7, start: 0, text: "x" } }).existing, true);
  assert.equal(C.addItem(c, { kind: "note", label: "" }).item.kind, "note"); // empty notes are fine
  assert.equal(C.addItem(c, { kind: "keyword", label: " " }).item, null);
  assert.equal(C.addItem(c, { kind: "note", x: 33, y: 47 }).item.x, 40);
  assert.equal(C.addItem(c, { kind: "frame" }).item.label, "Frame 1");
  assert.deepEqual(C.SIZES.keyword, [120, 32]); // compact to start with (then sized to the text)
});

test("arrows: from where you start to where you end; floating ends; re-attach by dragging", () => {
  let { c, a, b } = board();
  let r = C.addArrow(c, { from: { item: a.id }, to: { item: b.id } });
  c = r.canvas;
  assert.deepEqual([r.arrow.heads, r.arrow.type, r.arrow.label, r.arrow.curved], ["end", null, "", false]);
  assert.equal(C.addArrow(c, { from: { item: a.id }, to: { item: a.id } }).arrow, null);
  r = C.addArrow(c, { from: { x: 10, y: 600 }, to: { x: 300, y: 620 } });
  c = r.canvas;
  const free = r.arrow;
  assert.deepEqual([free.from, free.to], [{ x: 10, y: 600 }, { x: 300, y: 620 }]);
  c = C.setEnd(c, free.id, "to", { item: b.id });
  assert.deepEqual(c.arrows[1].to, { item: b.id });
  c = C.setEnd(c, free.id, "to", { x: 5, y: 5 });
  assert.deepEqual(c.arrows[1].to, { x: 5, y: 5 });
  // Attached ends follow their item; floating ends move only when selected with it.
  c = C.moveItems(c, [b.id], 100, 0, [free.id]);
  assert.equal(C.byId(c, b.id).x, 500);
  assert.deepEqual(c.arrows[1].to, { x: 105, y: 5 });
  // Deleting an item leaves its arrows' ends floating where it was.
  c = C.remove(c, [b.id]);
  assert.deepEqual(c.arrows[0].to, { x: 585, y: 26 });
});

test("edit: a type sets its label (unless you wrote one); heads end/both/none; flip; curved", () => {
  let { c, a, b } = board();
  c = C.addArrow(c, { from: { item: a.id }, to: { item: b.id } }).canvas;
  const id = c.arrows[0].id;
  c = C.editArrow(c, id, { type: "cause" });
  assert.deepEqual([c.arrows[0].type, c.arrows[0].label], ["cause", "causes"]);
  c = C.editArrow(c, id, { type: "supports" });
  assert.equal(c.arrows[0].label, "supports");
  c = C.editArrow(c, id, { label: "my words" });
  c = C.editArrow(c, id, { type: "contrast" });
  assert.deepEqual([c.arrows[0].type, c.arrows[0].label], ["contrast", "my words"]);
  c = C.editArrow(c, id, { type: null });
  assert.equal(c.arrows[0].type, null);
  c = C.editArrow(c, id, { heads: "both" });
  assert.equal(c.arrows[0].heads, "both");
  c = C.editArrow(c, id, { heads: "bogus" });
  assert.equal(c.arrows[0].heads, "both");
  c = C.editArrow(c, id, { flip: true });
  assert.deepEqual([c.arrows[0].from.item, c.arrows[0].to.item], [b.id, a.id]);
  c = C.editArrow(c, id, { curved: true });
  assert.equal(c.arrows[0].curved, true);
});

test("geometry: the head's tip touches the target's border, the line stops at its base", () => {
  let { c, a, b } = board(); // a: 0..160 × 0..48, b: 400..570 × 0..52
  c = C.addArrow(c, { from: { item: a.id }, to: { item: b.id } }).canvas;
  let g = C.geometry(c, c.arrows[0]);
  assert.equal(g.heads.length, 1);
  const tip = g.heads[0][0];
  assert.ok(Math.abs(tip.x - 400) < 0.6, `tip at the border: ${tip.x}`);
  assert.ok(Math.abs(g.a.x - 160) < 0.6, `starts at a's border: ${g.a.x}`);
  const lineEnd = Number(/L([\d.]+)/.exec(g.d)[1]);
  assert.ok(Math.abs(lineEnd - (400 - C.HEAD)) < 1, `line stops at the base: ${lineEnd}`);
  c = C.editArrow(c, c.arrows[0].id, { heads: "both" });
  assert.equal(C.geometry(c, c.arrows[0]).heads.length, 2);
  c = C.editArrow(c, c.arrows[0].id, { heads: "none" });
  g = C.geometry(c, c.arrows[0]);
  assert.equal(g.heads.length, 0);
  c = C.editArrow(c, c.arrows[0].id, { heads: "end", curved: true });
  g = C.geometry(c, c.arrows[0]);
  assert.ok(g.control && g.d.includes("Q"));
  const t2 = g.heads[0][0]; // still on b's border
  assert.ok(t2.x >= 399.4 && t2.x <= 570.6 && t2.y >= -0.6 && t2.y <= 52.6, JSON.stringify(t2));
  assert.deepEqual(C.borderPoint({ x: 0, y: 0, w: 100, h: 50 }, { x: 50, y: 500 }), { x: 50, y: 50 });
});

test("frames: members by centre, moved together, facts to compare (no scores)", () => {
  let { c, a, b, p } = board();
  let r = C.addItem(c, { kind: "frame", label: "Practice camp", x: -20, y: -20, w: 300, h: 460 });
  c = r.canvas;
  const f = r.item;
  c = C.addArrow(c, { from: { item: p.id }, to: { item: a.id }, type: "supports", evidence: [{ itemId: "g", index: 3, start: 0, text: "x" }] }).canvas;
  c = C.addArrow(c, { from: { item: a.id }, to: { item: b.id }, type: "cause" }).canvas;
  assert.deepEqual(C.frameMembers(c, f).map((i) => i.id).sort(), [a.id, p.id].sort());
  assert.deepEqual(C.frameFacts(c, f, [{ id: "e", author: "Ericsson" }, { id: "g", author: "Gladwell" }]),
    { items: 2, arrows: 1, byType: { supports: 1 }, passages: 2, sources: 2, authors: 2 });
  c = C.moveItems(c, [f.id], 40, 0);
  assert.deepEqual([C.byId(c, a.id).x, C.byId(c, p.id).x, C.byId(c, b.id).x], [40, 40, 400]);
  assert.deepEqual(C.inRect(c, { x: 0, y: -10, w: 300, h: 100 }), [a.id]);
});

test("copy and paste: new ids, arrows among them kept; undo and redo", () => {
  let { c, a, b } = board();
  c = C.addArrow(c, { from: { item: a.id }, to: { item: b.id }, type: "cause" }).canvas;
  const clip = C.copy(c, [a.id, b.id]);
  assert.equal(clip.arrows.length, 1);
  const r = C.paste(c, clip);
  assert.equal(r.canvas.items.length, 5);
  assert.equal(r.canvas.arrows.length, 2);
  const pasted = r.canvas.arrows[1];
  assert.ok(r.ids.includes(pasted.from.item) && r.ids.includes(pasted.to.item));
  assert.equal(C.byId(r.canvas, r.ids[0]).x, 40);
  const h = C.history();
  h.push(c);
  const later = r.canvas;
  const back = h.undo(later);
  assert.equal(back.items.length, 3);
  assert.equal(h.redo(back).items.length, 5);
  assert.equal(h.redo(back), null);
});

test("cue rules: relation type and direction from the sentence, both terms needed", () => {
  const at = (text, a, b) => C.relationCues(text, a, b).map((x) => `${x.type}:${x.from}->${x.to}:${x.cue.toLowerCase()}`);
  assert.deepEqual(at("Practice leads to mastery over the years.", "practice", "mastery"), ["cause:a->b:leads to"]);
  assert.deepEqual(at("Mastery comes because of practice.", "practice", "mastery"), ["cause:a->b:because of"]);
  assert.deepEqual(at("Because of practice, mastery follows.", "practice", "mastery"), ["cause:a->b:because of"]);
  assert.deepEqual(at("Feedback solves the plateau.", "plateau", "feedback"), ["solution:a->b:solves"]);
  assert.deepEqual(at("The plateau is a problem that feedback fixes.", "plateau", "feedback"), ["solution:a->b:problem"]);
  assert.ok(at("Habits are part of identity.", "habits", "identity").includes("part:a->b:are part of"));
  assert.ok(at("Identity consists of habits.", "habits", "identity").includes("part:a->b:consists of"));
  assert.deepEqual(at("Talent, unlike practice, is fixed.", "talent", "practice"), ["contrast:a->b:unlike"]);
  assert.deepEqual(at("Skills such as chess and music need practice.", "chess", "skills"), ["example:a->b:such as"]);
  assert.deepEqual(at("The violin study shows that practice matters.", "study", "practice"), ["supports:a->b:shows"]);
  assert.deepEqual(at("The twin data contradicts the talent view.", "data", "talent"), ["contradicts:a->b:contradicts"]);
  assert.deepEqual(at("Practice matters. Talent is real.", "practice", "talent"), []); // not in one sentence
  assert.deepEqual(at("Practice and talent both matter.", "practice", "talent"), []); // no cue
});

test("suggest: grouped by type and direction, passages attached, most first", () => {
  const hits = [
    { id: "e", index: 4, text: "Practice leads to mastery. Nothing else." },
    { id: "g", index: 9, text: "In his view practice causes mastery. Mastery is part of practice." },
    { id: "g", index: 9, text: "duplicate" },
  ];
  const s = C.suggest(hits, "practice", "mastery");
  assert.deepEqual(s.map((x) => [x.type, x.from, x.passages.length]), [["cause", "a", 2], ["part", "b", 1]]);
  assert.equal(s[0].passages[0].ref.itemId, "e");
  assert.match(s[0].passages[0].sentence, /^Practice leads to mastery\.$/);
});

test("outline: frames → items → arrows with their direction written out, and links", () => {
  let { c, a, b, p } = board();
  c = C.addItem(c, { kind: "frame", label: "Practice camp", x: -20, y: -20, w: 300, h: 460 }).canvas;
  c = C.addArrow(c, { from: { item: p.id }, to: { item: a.id }, type: "supports" }).canvas;
  c = C.addArrow(c, { from: { item: a.id }, to: { item: b.id }, label: "shapes", heads: "both" }).canvas;
  c = C.addArrow(c, { from: { item: b.id }, to: { x: 900, y: 40 }, heads: "none", label: "open end" }).canvas;
  const o = C.outline(c, { base: "R" });
  assert.equal(o, [
    "- **Practice camp** *(frame)*",
    "  - practice *(keyword)*",
    "  - “Deliberate practice beats talent.” *(passage)* [Open](R?item=e&p=7)",
    "  - Supports: “Deliberate practice beats talent.” → practice",
    "  - practice ↔ talent (shapes)",
    "- **Outside frames**",
    "  - talent *(term)*",
    "  - talent — a point (open end)",
  ].join("\n"));
});

test("titles and figures from a book's scaffold: their refs and thumbnails", () => {
  let c = C.blank();
  let r = C.addItem(c, { kind: "title", label: "Chapter 2: The Gift", ref: { itemId: "e", index: 40, text: "Chapter 2: The Gift" } });
  c = r.canvas;
  assert.equal(C.addItem(c, { kind: "title", label: "other", ref: { itemId: "e", index: 40 } }).existing, true);
  r = C.addItem(c, { kind: "figure", label: "The violin study", src: "img/1.png", thumb: "data:image/jpeg;base64,AAAA", ref: { itemId: "e", index: 12, text: "" } });
  c = r.canvas;
  assert.deepEqual([r.item.src, r.item.thumb, r.item.w], ["img/1.png", "data:image/jpeg;base64,AAAA", 160]);
  assert.equal(C.addItem(c, { kind: "figure", src: "img/2.png", thumb: "javascript:x", ref: { itemId: "e", index: 12 } }).item.thumb, "");
  assert.match(C.outline(c, { base: "R" }), /- The violin study \*\(figure\)\* \[Open\]\(R\?item=e&p=12\)/);
});

test("marks: flag and emphasis persist and show in the outline, in canvas order", () => {
  let c = C.blank();
  const add = (spec) => { const r = C.addItem(c, spec); c = r.canvas; return r.item; };
  const f = add({ kind: "frame", label: "Core", x: 0, y: 0, w: 400, h: 300 });
  const a = add({ kind: "keyword", label: "alpha", x: 20, y: 20 });
  const b = add({ kind: "keyword", label: "beta", x: 20, y: 120 });
  const p = add({ kind: "passage", ref: { itemId: "e", index: 3, start: 5, text: "Myelin wraps nerve fibres." }, x: 600, y: 0 });
  c = C.toggleFlag(c, [a.id, f.id], "flag");
  c = C.cycleEmphasis(c, [b.id]);
  c = C.cycleEmphasis(c, [b.id]);
  assert.equal(C.byId(c, b.id).emphasis, 2);
  assert.equal(C.byId(C.cycleEmphasis(c, [b.id]), b.id).emphasis, 0);
  c = C.setFlag(c, [p.id], "isolated");
  assert.deepEqual(C.isolated(c).map((i) => i.id), [p.id]);
  const back = C.normalize(JSON.parse(JSON.stringify(c)));
  assert.deepEqual([C.byId(back, a.id).flag, C.byId(back, b.id).emphasis, C.byId(back, f.id).flag], [true, 2, true]);
  const o = C.outline(back);
  assert.ok(o.includes("- ⚑ **Core** *(frame)*"), o);
  assert.ok(o.indexOf("⚑ alpha *(keyword)*") < o.indexOf("**beta** *(keyword)*"), o); // canvas order
  assert.ok(o.includes("“Myelin wraps nerve fibres.” *(passage, isolated)*"), o);
});

test("card size from its text: compact, wraps, grows with lines, clamps with …, emphasis widens", () => {
  const m = (px = 7) => ({ measure: (t) => t.length * px, line: 17, chip: 0, thumb: 0, open: 0 });
  const short = C.fitCard({ kind: "keyword", label: "talent" }, m());
  assert.deepEqual([short.w, short.h, short.lines], [72, 29, ["talent"]]); // narrowest, one line
  const mid = C.fitCard({ kind: "note", label: "Practice comes first" }, m());
  assert.equal(mid.w, 20 * 7 + 22);
  const long = C.fitCard({ kind: "note", label: "Deliberate practice with feedback and a teacher beats raw talent in nearly every field the study looked at" }, m());
  assert.ok(long.w <= 200 && long.lines.length > 1 && long.h === 12 + long.lines.length * 17, JSON.stringify(long));
  assert.ok(long.lines.every((l) => l.length * 7 <= 180), JSON.stringify(long.lines));
  const huge = C.fitCard({ kind: "note", label: "word ".repeat(200) }, m());
  assert.equal(huge.lines.length, 8);
  assert.ok(huge.clipped && huge.lines[7].endsWith("…"));
  const quote = C.fitCard({ kind: "passage", label: "x ".repeat(120) }, { ...m(), chip: 16 });
  assert.equal(quote.lines.length, 3); // a passage: a short quote + its source chip
  assert.equal(quote.h, 12 + 3 * 17 + 19);
  const bold = C.fitCard({ kind: "note", label: "Practice comes first" }, m(9));
  assert.ok(bold.w > mid.w); // emphasis (a wider font) changes the wrap and size
  assert.deepEqual(C.fitCard({ kind: "note", label: "" }, m()).lines, [""]); // an empty note: one line
  assert.deepEqual(C.wrap("abcdefghij", 35, (t) => t.length * 7), ["abcde", "fghij"]); // a long word breaks
  // A saved board with big old boxes shrinks to fit; nothing changed → the same board.
  let c = C.blank();
  c = C.addItem(c, { kind: "note", label: "short", w: 400, h: 300 }).canvas;
  const fitted = C.fitAll(c, () => m());
  assert.ok(fitted.items[0].w < 400 && fitted.items[0].h < 60);
  assert.equal(C.fitAll(fitted, () => m()), fitted);
});
