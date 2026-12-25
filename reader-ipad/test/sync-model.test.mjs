import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const SyncModel = createRequire(import.meta.url)("../app/js/sync-model.js");

test("ops in any order end in the same state", () => {
  const ops = [
    { book: "b", field: "progress", value: { index: 1, charIndex: 0 }, updatedAt: 1, device: "a" },
    { book: "b", field: "progress", value: { index: 9, charIndex: 3 }, updatedAt: 3, device: "b" },
    { book: "b", field: "progress", value: { index: 5, charIndex: 0 }, updatedAt: 2, device: "a" },
    { book: "b", field: "bookmark", value: { id: "x", index: 2, charIndex: 0 }, updatedAt: 1, device: "a" },
    { book: "b", field: "bookmark", value: { id: "x", deleted: true }, updatedAt: 4, device: "b" },
    { book: "b", field: "voice", value: "Ava (Premium)", updatedAt: 2, device: "b" },
  ];
  const forward = {}, backward = {};
  for (const op of ops) SyncModel.applyOp(forward, op);
  for (const op of [...ops].reverse()) SyncModel.applyOp(backward, op);
  assert.deepEqual(forward, backward);
  assert.deepEqual(forward.b.progress.value, { index: 9, charIndex: 3 });
  assert.deepEqual(SyncModel.bookmarks(forward.b), []);
  assert.equal(SyncModel.value(forward.b, "voice", ""), "Ava (Premium)");
});

test("a tie in time is settled by device name, the same everywhere", () => {
  const a = {}, b = {};
  const one = { book: "k", field: "rate", value: 1.5, updatedAt: 7, device: "ipad" };
  const two = { book: "k", field: "rate", value: 2, updatedAt: 7, device: "mac" };
  SyncModel.applyOp(a, one); SyncModel.applyOp(a, two);
  SyncModel.applyOp(b, two); SyncModel.applyOp(b, one);
  assert.equal(a.k.rate.value, 2);
  assert.deepEqual(a, b);
});

test("merge keeps the newer of each field and bookmark from both copies", () => {
  const local = {}, remote = {};
  SyncModel.applyOp(local, { book: "k", field: "progress", value: { index: 3, charIndex: 0 }, updatedAt: 5 });
  SyncModel.applyOp(local, { book: "k", field: "bookmark", value: { id: "l", index: 1 }, updatedAt: 5 });
  SyncModel.applyOp(remote, { book: "k", field: "progress", value: { index: 2, charIndex: 0 }, updatedAt: 4 });
  SyncModel.applyOp(remote, { book: "k", field: "rate", value: 1.25, updatedAt: 4 });
  SyncModel.applyOp(remote, { book: "k", field: "bookmark", value: { id: "r", index: 9 }, updatedAt: 4 });
  const m = SyncModel.merge(local, remote);
  assert.equal(m.k.progress.value.index, 3);
  assert.equal(m.k.rate.value, 1.25);
  assert.deepEqual(SyncModel.bookmarks(m.k).map((b) => b.id), ["l", "r"]);
  assert.equal(local.k.rate, undefined, "merge doesn't change its inputs");
});

test("speeds up to 4× sync", () => {
  const s = {};
  assert.equal(SyncModel.applyOp(s, { book: "k", field: "rate", value: 4, updatedAt: 2 }), true);
  assert.equal(s.k.rate.value, 4);
});

test("bad ops are refused", () => {
  const s = {};
  assert.equal(SyncModel.applyOp(s, { book: "k", field: "progress", value: { index: -1 }, updatedAt: 1 }), false);
  assert.equal(SyncModel.applyOp(s, { book: "k", field: "rate", value: "fast", updatedAt: 1 }), false);
  assert.equal(SyncModel.applyOp(s, { book: "k", field: "rate", value: 4.5, updatedAt: 1 }), false);
  assert.equal(SyncModel.applyOp(s, { book: "k", field: "progress", value: { index: 1 } }), false);
  assert.equal(SyncModel.applyOp(s, { book: "k", field: "bookmark", value: { index: 1 }, updatedAt: 1 }), false);
  assert.deepEqual(s, {});
});

test("archived: true or false, the newest change wins; anything else is dropped", () => {
  const books = {};
  assert.equal(SyncModel.applyOp(books, { book: "b1", field: "archived", value: true, updatedAt: 10, device: "a" }), true);
  assert.equal(SyncModel.applyOp(books, { book: "b1", field: "archived", value: false, updatedAt: 9, device: "b" }), false);
  assert.equal(SyncModel.value(books.b1, "archived", false), true);
  for (const value of [1, "true", null, undefined]) assert.equal(SyncModel.applyOp(books, { book: "b1", field: "archived", value, updatedAt: 99, device: "b" }), false);
  const merged = SyncModel.merge({ b1: { bookmarks: {}, archived: { value: false, updatedAt: 12, device: "b" } } }, books);
  assert.equal(SyncModel.value(merged.b1, "archived", true), false);
});
