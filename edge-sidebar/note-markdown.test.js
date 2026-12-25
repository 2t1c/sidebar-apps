const test = require("node:test");
const assert = require("node:assert/strict");
const Markdown = require("./note-markdown.js");

test("parses headings, emphasis, lists, tasks, quotes, links and code", () => {
  const blocks = Markdown.parse("# Research\n\nRead **papers** and _write_.\n\n- [ ] Draft\n- [x] Review\n\n1. First\n2. Second\n\n> Context\n\n`inline` and [source](https://example.com/path)\n\n```\n<script>\n```");
  assert.deepEqual(blocks.map((b) => b.type), ["heading", "paragraph", "list", "ordered", "quote", "paragraph", "code"]);
  assert.equal(blocks[2].items[0].line, 4);
  assert.equal(blocks[2].items[0].checked, false);
  assert.equal(blocks[2].items[1].checked, true);
  assert.equal(blocks[5].content.find((token) => token.type === "link").href, "https://example.com/path");
  assert.equal(blocks[6].text, "<script>");
});

test("task toggles update only the requested Markdown line", () => {
  const original = "# Today\n- [ ] First\n- [x] Second\nOther [ ] text";
  const checked = Markdown.toggleTask(original, 1, true);
  assert.equal(checked, "# Today\n- [x] First\n- [x] Second\nOther [ ] text");
  assert.equal(Markdown.toggleTask(checked, 2, false), "# Today\n- [x] First\n- [ ] Second\nOther [ ] text");
  assert.equal(Markdown.toggleTask(original, 3, true), original);
  assert.equal(Markdown.toggleTask(original, -1, true), original);
  assert.equal(Markdown.toggleTask("1. [ ] Ordered task", 0, true), "1. [x] Ordered task");
});

test("rejects unsafe links and treats raw HTML as plain text", () => {
  assert.equal(Markdown.safeUrl("javascript:alert(1)"), null);
  assert.equal(Markdown.safeUrl("data:text/html,<script>"), null);
  const inline = Markdown.parseInline("<img src=x onerror=alert(1)> [unsafe](javascript:alert)");
  assert.equal(inline.every((token) => token.type === "text"), true);
});

test("renderer creates text nodes for untrusted note content", () => {
  const created = [];
  const doc = {
    createDocumentFragment: () => ({ children: [], appendChild(child) { this.children.push(child); } }),
    createElement: (tag) => {
      const node = { tag, children: [], attrs: {}, appendChild(child) { this.children.push(child); }, setAttribute(name, value) { this.attrs[name] = value; }, addEventListener() {} };
      created.push(node);
      return node;
    },
    createTextNode: (value) => ({ text: value })
  };
  Markdown.render("<script>alert(1)</script>\n\n- [ ] check **sources**", doc, () => {});
  assert.equal(created.some((el) => el.tag === "script"), false);
  assert.equal(created.some((el) => el.tag === "input"), true);
  assert.equal(created.find((el) => el.tag === "input").attrs["aria-label"], "Mark “check sources” complete");
});

test("task accessible name includes its text and updates with checked state", () => {
  const content = Markdown.parseInline("Draft **outline**");
  assert.equal(Markdown.taskAccessibleName(content, false), "Mark “Draft outline” complete");
  assert.equal(Markdown.taskAccessibleName(content, true), "Mark “Draft outline” incomplete");
});

test("note cards get a clean title, excerpt and task progress from Markdown", () => {
  assert.deepEqual(Markdown.summarize("# Research goals\n\n- [x] Read **paper**\n- [ ] Draft [outline](https://example.com)"), {
    title: "Research goals", excerpt: "Read paper · Draft outline", tasks: 2, done: 1
  });
  assert.deepEqual(Markdown.summarize("First line\nSecond _line_\n\n```\n- [x] code only\n```"), {
    title: "First line", excerpt: "Second line", tasks: 0, done: 0
  });
  assert.equal(Markdown.summarize("").title, "Untitled note");
  assert.equal(Markdown.summarize("![Image](note-image:12345678)").title, "Image");
  assert.equal(Markdown.summarize("![Diagram](note-image:12345678)\n\nAnalysis").excerpt, "Analysis");
});

test("model-written links: only http(s) and mailto become links; javascript:, data: and others stay text", () => {
  for (const url of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "file:///etc/passwd", "chrome-extension://abc/reader.html?item=1"]) {
    const tokens = Markdown.parse(`[go](${url})`).flatMap((block) => block.content || []);
    assert.equal(tokens.some((t) => t.type === "link"), false, url);
  }
  const ok = Markdown.parse("[go](https://example.com)").flatMap((block) => block.content || []);
  assert.equal(ok.find((t) => t.type === "link").href, "https://example.com/");
});
