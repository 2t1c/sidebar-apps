const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("./notes-backup-model.js");

const id = (n) => `id-${String(n).padStart(8, "0")}`;

test("keeps notes and the copies you kept, not throwaway copies", () => {
  assert.ok(B.worthKeeping({ kind: "note" }));
  assert.ok(B.worthKeeping({ kind: "text", pinned: true }));
  assert.ok(B.worthKeeping({ kind: "image", notebookId: id(1) }));
  assert.ok(!B.worthKeeping({ kind: "text" }));
});

test("files go to Downloads › Sidebar Notes with a dated copy", () => {
  const f = B.files(Date.UTC(2026, 9, 17, 12));
  assert.equal(f.latest, "Sidebar Notes/notes-backup-latest.json");
  assert.equal(f.dated, "Sidebar Notes/history/notes-backup-2026-10-17.json");
  assert.equal(f.markdown, "Sidebar Notes/All notes.md");
});

test("a backup is due about once a day", () => {
  assert.ok(B.due(null));
  assert.ok(!B.due({ at: 1000 }, 1000 + 3600e3));
  assert.ok(B.due({ at: 1000 }, 1000 + 21 * 3600e3));
});

test("the readable copy groups notes by notebook and hides image ids", () => {
  const md = B.markdown([
    { kind: "note", text: "Alpha ![Image](note-image:abcdefgh-1)", notebookId: id(1), createdAt: 1 },
    { kind: "note", text: "Loose", notebookId: null, createdAt: 2 },
    { kind: "text", text: "not a note", createdAt: 3 },
  ], [{ id: id(1), name: "Research" }], 0);
  assert.match(md, /## Research\n\n###[^\n]*\n\nAlpha \[image: Image\]/);
  assert.ok(md.indexOf("## Research") < md.indexOf("## Unfiled"));
  assert.ok(!md.includes("not a note"));
});

test("a backup file is checked before anything is restored", () => {
  assert.equal(B.validate({}).ok, false);
  assert.equal(B.validate({ app: "other", version: 1 }).ok, false);
  const ok = B.validate({ app: "sidebar-notes", version: 1, exportedAt: 5,
    notebooks: [{ id: id(1), name: " Research ", createdAt: 1 }, { id: "bad id", name: "x" }],
    items: [
      { id: id(2), kind: "note", text: "Hello", notebookId: id(1), createdAt: 2 },
      { id: id(3), kind: "script", text: "x" },
      { id: id(4), kind: "image", data: "javascript:alert(1)" },
      { id: id(5), kind: "image", data: "data:image/png;base64,AAAA", pinned: true },
      { id: id(6), kind: "note", text: "x".repeat(100001) },
    ],
    images: [{ id: id(7), data: "data:image/png;base64,AAAA" }, { id: id(8), data: "data:text/html;base64,AAAA" }] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.notebooks.map((b) => b.name), ["Research"]);
  assert.deepEqual(ok.items.map((it) => it.id), [id(2), id(5)]);
  assert.deepEqual(ok.images.map((im) => im.id), [id(7)]);
});

test("restore summary says what happened", () => {
  assert.equal(B.summary({ notes: 3, copies: 1, notebooks: 1, skipped: 0 }), "Restored 3 notes, 1 saved copy, 1 notebook.");
  assert.equal(B.summary({ notes: 0, copies: 0, notebooks: 0, skipped: 4 }), "Nothing new to restore. 4 already here, kept as they are.");
});
