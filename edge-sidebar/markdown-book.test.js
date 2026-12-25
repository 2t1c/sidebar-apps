// Reading a Markdown file aloud (BookModel.markdownBook): the marks go, the words stay, "#" lines
// become Contents, lists and quotes are their own paragraphs, code blocks and pictures are skipped.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./book-model.js");

const SAMPLE = `---
title: Notes
tags: [a, b]
---
# The Memory Palace

An **old** trick for _remembering_ lists, from [Cicero](https://example.com) and \`loci\`.
It still works.

## How it works

- Pick a place you know
- [ ] Walk it in order
1. Put each item at a spot

> Memory is the treasury
> of all things.

\`\`\`js
const x = 1; // never read
\`\`\`

![a palace](palace.png)

| Step | Time |
|------|------|
| Walk | 5 min |

---

Second heading
--------------

See [[Loci method|the method]] and ~~nothing~~ ==this==.[^1]
`;

test("marks go, words stay; headings make Contents", () => {
  const b = M.markdownBook(SAMPLE);
  assert.deepEqual(b.paragraphs, [
    "The Memory Palace",
    "An old trick for remembering lists, from Cicero and loci. It still works.",
    "How it works",
    "Pick a place you know",
    "Walk it in order",
    "Put each item at a spot",
    "Memory is the treasury of all things.",
    "a palace",
    "Step, Time",
    "Walk, 5 min",
    "Second heading",
    "See the method and nothing this.",
  ]);
  assert.deepEqual(b.levels, [[0, 1], [2, 2], [10, 2]]);
  assert.deepEqual(b.toc.map((t) => [t.title, t.index, t.level]), [["The Memory Palace", 0, 1], ["How it works", 2, 2], ["Second heading", 10, 2]]);
});

test("inline marks: snake_case and 2*3*4 are left alone", () => {
  assert.equal(M.clean(M.mdInline("snake_case_name and 2*3*4 and **bold** *it*")), "snake_case_name and 2*3*4 and bold it");
});

test("an unclosed code fence hides only what follows it; empty input is empty", () => {
  assert.deepEqual(M.markdownBook("Before\n\n```\ncode").paragraphs, ["Before"]);
  assert.deepEqual(M.markdownBook("").paragraphs, []);
  assert.deepEqual(M.markdownBook("﻿# Title\r\nBody").paragraphs, ["Title", "Body"]);
});
