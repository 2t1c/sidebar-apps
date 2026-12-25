// Book content is untrusted: links from an EPUB keep only web links and in-book paths, and the
// Reader never puts book text or attributes into HTML.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const BookModel = require("./book-model.js");

// bookHref from panel/books.js, run on its own with a stand-in <a>.
const src = fs.readFileSync(path.join(__dirname, "panel/books.js"), "utf8");
const fn = /function bookHref\([\s\S]*?\n}\n/.exec(src)[0];
const bookHref = new Function("BookModel", "XLINK", `${fn}; return bookHref;`)(BookModel, "http://www.w3.org/1999/xlink");
const a = (href) => ({ getAttribute: (n) => (n === "href" ? href : null), getAttributeNS: () => null });

test("EPUB links: web links and in-book paths only", () => {
  assert.equal(bookHref(a("https://example.com/x"), "OEBPS/ch1.xhtml"), "https://example.com/x");
  assert.equal(bookHref(a("HTTP://example.com"), "OEBPS/ch1.xhtml"), "HTTP://example.com");
  assert.equal(bookHref(a("#note1"), "OEBPS/ch1.xhtml"), "OEBPS/ch1.xhtml#note1");
  assert.equal(bookHref(a("ch2.xhtml#s3"), "OEBPS/ch1.xhtml"), "OEBPS/ch2.xhtml#s3");
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "blob:https://evil.com/uuid", "vbscript:x", "file:///etc/passwd",
    "chrome-extension://abc/x.html", "mailto:a@b.c", "tel:123", "//evil.com/x", "https:evil.com", ""]) {
    assert.equal(bookHref(a(bad), "OEBPS/ch1.xhtml"), "", bad);
  }
});

test("Reader: innerHTML only ever gets the page's own icons", () => {
  const reader = fs.readFileSync(path.join(__dirname, "reader.js"), "utf8");
  const uses = [...reader.matchAll(/\.innerHTML\s*=\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(uses.length > 0);
  for (const value of uses) assert.match(value, /^(PLAY|PAUSE|MARK|ICON_[A-Z]+|playing \? PAUSE : PLAY|paged\(\) \? ICON_SCROLL : ICON_PAGES|"")$/, value);
  assert.doesNotMatch(reader, /insertAdjacentHTML|outerHTML\s*=|document\.write/);
  // No attribute is copied from the book except through textContent, dataset or known-safe properties.
  assert.doesNotMatch(reader, /setAttribute\(\s*["']on/i);
  // Pictures only come from the blob URLs the Reader made from stored images.
  for (const m of reader.matchAll(/\.src\s*=\s*([^;]+);/g)) assert.match(m[1].trim(), /^images\[/, m[1]);
});
