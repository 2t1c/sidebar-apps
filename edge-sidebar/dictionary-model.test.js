// The Reader's word meanings (DictionaryModel): which selections count as a word, simpler forms to
// try, and reading the dictionary's answer.
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("./dictionary-model.js");

test("a single word, cleaned; phrases, numbers and long text aren't looked up", () => {
  assert.equal(D.wordOf("  Memory, "), "memory");
  assert.equal(D.wordOf("“Ephemeral.”"), "ephemeral");
  assert.equal(D.wordOf("self-evident"), "self-evident");
  assert.equal(D.wordOf("Napoleon’s"), "napoleon");
  assert.equal(D.wordOf("don't"), "don't");
  assert.equal(D.wordOf("two words"), "");
  assert.equal(D.wordOf("1866"), "");
  assert.equal(D.wordOf(""), "");
  assert.equal(D.wordOf("a".repeat(41)), "");
  assert.equal(D.wordOf("café"), "café");
});

test("simpler forms", () => {
  assert.ok(D.baseForms("studies").includes("study"));
  assert.ok(D.baseForms("walked").includes("walk"));
  assert.ok(D.baseForms("stopped").includes("stop"));
  assert.ok(D.baseForms("making").includes("make"));
  assert.ok(D.baseForms("running").includes("run"));
  assert.ok(D.baseForms("boxes").includes("box"));
  assert.ok(D.baseForms("quickly").includes("quick"));
  assert.deepEqual(D.baseForms("memory"), []);
});

test("parse: phonetic, one sense per part of speech first, at most 3", () => {
  const json = [{ word: "run", phonetics: [{}, { text: "/ɹʌn/" }], meanings: [
    { partOfSpeech: "verb", definitions: [{ definition: "To move swiftly.", example: "Run home." }, { definition: "To operate." }] },
    { partOfSpeech: "noun", definitions: [{ definition: "An act of running." }] } ] },
    { word: "run", meanings: [{ partOfSpeech: "verb", definitions: [{ definition: "To flow." }] }] }];
  const r = D.parse(json);
  assert.equal(r.word, "run");
  assert.equal(r.phonetic, "/ɹʌn/");
  assert.deepEqual(r.senses, [
    { part: "verb", text: "To move swiftly.", example: "Run home." },
    { part: "noun", text: "An act of running.", example: "" },
    { part: "verb", text: "To operate.", example: "" }]);
  assert.equal(D.parse({ title: "No Definitions Found" }), null);
  assert.equal(D.parse([]), null);
  assert.equal(D.url("don't"), "https://api.dictionaryapi.dev/api/v2/entries/en/don't");
});
