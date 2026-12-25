// The Reader's look (ReaderLookModel): stored looks, CSS values, themes, and the focus line's lines.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./reader-look-model.js");

test("normalize: junk, nothing and partial looks become whole valid looks", () => {
  assert.deepEqual(M.normalize(null), M.DEFAULT);
  assert.deepEqual(M.normalize("{not json"), M.DEFAULT);
  assert.deepEqual(M.normalize('{"theme":"sepia","font":"comic"}'), { ...M.DEFAULT, theme: "sepia" });
  assert.deepEqual(M.normalize({ width: "wide", spacing: "loose", extra: 1 }), { ...M.DEFAULT, width: "wide", spacing: "loose" });
});

test("set changes one valid field only", () => {
  const a = M.set(M.DEFAULT, "font", "easy");
  assert.equal(a.font, "easy");
  assert.deepEqual(M.set(a, "font", "nope"), a);
  assert.deepEqual(M.set(a, "colour", "red"), a);
  assert.equal(M.DEFAULT.font, "spectral"); // not mutated
});

test("vars: the default matches the Reader's old values", () => {
  const v = M.vars(M.DEFAULT);
  assert.match(v["--font-read"], /^"Spectral"/);
  assert.equal(v["--read-leading"], "1.7");
  assert.equal(v["--read-col"], "40rem");
  assert.equal(v["--page-w"], "608");
  assert.equal(M.vars({ width: "narrow" })["--page-w"], "520");
  assert.equal(M.vars({ spacing: "loose" })["--read-leading"], "1.95");
});

test("fonts need no download: Spectral is bundled, the rest end in a system family", () => {
  for (const f of M.FONTS) assert.match(f.stack, /(serif|sans-serif)$/);
});

test("theme: auto follows the app; light, sepia, dark are pinned", () => {
  assert.deepEqual(M.theme({ theme: "auto" }, "parchment"), { theme: "parchment", paper: "" });
  assert.deepEqual(M.theme({ theme: "auto" }, "autumn"), { theme: "autumn", paper: "" });
  assert.deepEqual(M.theme({ theme: "sepia" }, "autumn"), { theme: "parchment", paper: "sepia" });
  assert.deepEqual(M.theme({ theme: "dark" }, "parchment"), { theme: "autumn", paper: "" });
  assert.deepEqual(M.theme({ theme: "light" }, "autumn"), { theme: "parchment", paper: "" });
});

test("same compares looks field by field", () => {
  assert.ok(M.same(null, M.DEFAULT));
  assert.ok(!M.same({ theme: "dark" }, M.DEFAULT));
});

test("spans and lineAt find the line holding a character", () => {
  const lines = [{ words: [{ start: 0, end: 3 }, { start: 4, end: 9 }] }, { words: [] }, { words: [{ start: 10, end: 14 }, { start: 15, end: 20 }] }];
  const s = M.spans(lines);
  assert.deepEqual(s, [{ start: 0, end: 9 }, { start: 10, end: 20 }]);
  assert.equal(M.lineAt(s, 0), 0);
  assert.equal(M.lineAt(s, 9), 0);
  assert.equal(M.lineAt(s, 10), 1);
  assert.equal(M.lineAt(s, 99), 1);
  assert.equal(M.lineAt([], 3), -1);
  assert.equal(M.lineAt([{ start: 5, end: 9 }], 2), 0);
});

test("pick: spoken, then clicked, then top line, whichever is on screen", () => {
  const a = { index: 1, charIndex: 0 }, b = { index: 2, charIndex: 5 }, c = { index: 3, charIndex: 0 };
  assert.equal(M.pick({ spoken: a, pinned: b, top: c }), a);
  assert.equal(M.pick({ spoken: a, pinned: b, top: c }, (p) => p !== a), b);
  assert.equal(M.pick({ pinned: b, top: c }, (p) => p === c), c);
  assert.equal(M.pick({ spoken: { index: -1 } }), null);
  assert.equal(M.pick({}, () => true), null);
});
