// Copied from edge-sidebar/cloud-voice-model.test.js by scripts/sync-shared.mjs. Don't edit here.
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../../app/shared/cloud-voice-model.js");
const L = require("../../app/shared/listen-model.js");

const sentence = (n) => `Sentence number ${n} has a few plain words in it, then it ends.`;
const para = Array.from({ length: 30 }, (_, i) => sentence(i + 1)).join(" ");

test("cloud voice values round-trip and never look like device voices", () => {
  const v = C.valueOf("en-US-Harper:MAI-Voice-2.1-Flash");
  assert.equal(v, "openrouter:en-US-Harper:MAI-Voice-2.1-Flash");
  assert.ok(C.isCloud(v));
  assert.equal(C.voiceOf(v), "en-US-Harper:MAI-Voice-2.1-Flash");
  assert.ok(!C.isCloud("Microsoft Ava Online (Natural) - English (United States)"));
  assert.ok(!C.isCloud("openrouter:"));
  assert.ok(!C.isCloud(null));
  assert.equal(C.voiceOf("Samantha"), "");
});

test("menu voices: the article's language first, then English; everything when neither", () => {
  const voices = ["en-US-Jasper:M", "vi-VN-Harper:M", "en-US-Harper:M", "fr-FR-Lea:M"];
  assert.deepEqual(C.menuVoices(voices, "vi"), ["vi-VN-Harper:M", "en-US-Harper:M", "en-US-Jasper:M"]);
  assert.deepEqual(C.menuVoices(voices, "en"), ["en-US-Harper:M", "en-US-Jasper:M"]);
  assert.deepEqual(C.menuVoices(["fr-FR-Lea:M", "alloy"], "en"), ["alloy", "fr-FR-Lea:M"]);
  assert.deepEqual(C.menuVoices(null), []);
});

test("pieces cover the paragraph exactly, in order, each a slice of it", () => {
  for (const [from, first] of [[0, false], [0, true], [137, true], [137, false], [para.length - 10, true]]) {
    const pieces = C.piecesFrom(para, from, first);
    assert.ok(pieces.length > 0);
    for (const p of pieces) {
      assert.equal(para.slice(p.start, p.end), p.text, "offsets map back to the paragraph");
      assert.ok(p.text.length <= C.PIECE_CHARS);
    }
    for (let i = 1; i < pieces.length; i++) assert.ok(pieces[i].start >= pieces[i - 1].end, "no overlap");
    assert.equal(pieces[pieces.length - 1].end, para.length, "reaches the end");
    // Nothing between pieces but spaces.
    let at = Math.max(0, from);
    for (const p of pieces) { assert.match(para.slice(at, p.start), /^\s*$/); at = p.end; }
  }
});

test("a fresh start begins with a short lead piece; continuing reads whole sentence groups", () => {
  const fresh = C.piecesFrom(para, 0, true);
  assert.ok(fresh[0].text.length <= C.LEAD_CHARS, `lead piece is short (${fresh[0].text.length})`);
  assert.match(fresh[0].text, /[.,]$/, "cut at a sentence or comma");
  const cont = C.piecesFrom(para, 0, false);
  assert.ok(cont[0].text.length > 300 && cont[0].text.length <= 600);
  // After the first group, both plans are the same pieces (so the cache hits).
  const tail = (list) => list.filter((p) => p.start >= cont[0].end).map((p) => p.text);
  assert.deepEqual(tail(fresh), tail(cont));
  // A short paragraph is one piece either way.
  assert.deepEqual(C.piecesFrom("Hello there.", 0, true), [{ start: 0, end: 12, text: "Hello there." }]);
  assert.deepEqual(C.piecesFrom("", 0, true), []);
  assert.deepEqual(C.piecesFrom("Short.", 50, false), []);
});

test("starting inside a group reads its rest, then the same groups as from the top", () => {
  const groups = C.piecesFrom(para, 0, false);
  const from = L.resumeOffset(para, groups[0].start + 200);
  const pieces = C.piecesFrom(para, from, false);
  assert.equal(pieces[0].start, from);
  assert.equal(pieces[0].end, groups[0].end);
  assert.deepEqual(pieces.slice(1), groups.slice(1));
});

test("prefetch looks ahead into the next readable paragraphs", () => {
  const paragraphs = ["One. Two.", "Skipped note.", "Three is next.", "Four."];
  const pieces = C.piecesFrom(paragraphs[0], 0, false);
  const ahead = C.upcoming({ paragraphs, skips: [[1, 2]] }, 0, pieces, 0, 2);
  assert.deepEqual(ahead.map((a) => [a.index, a.piece.text]), [[2, "Three is next."], [3, "Four."]]);
  const long = C.piecesFrom(para, 0, true);
  const within = C.upcoming({ paragraphs: [para, "Next."] }, 0, long, 0, 2);
  assert.deepEqual(within.map((a) => a.piece), long.slice(1, 3));
  assert.deepEqual(C.upcoming({ paragraphs: ["Last."] }, 0, [{ start: 0, end: 5, text: "Last." }], 0), []);
});

test("word timings: by length, with pauses after punctuation, from 0 upward", () => {
  const words = C.wordTimings("Hi there, friend. Bye");
  assert.deepEqual(words.map((w) => [w.start, w.length]), [[0, 2], [3, 6], [10, 7], [18, 3]]);
  assert.equal(words[0].at, 0);
  for (let i = 1; i < words.length; i++) assert.ok(words[i].at > words[i - 1].at);
  // weights: Hi 3, there, 7+3, friend. 8+6, Bye 4 → total 31
  assert.equal(words[1].at, 3 / 31);
  assert.equal(words[2].at, 13 / 31);
  assert.equal(words[3].at, 27 / 31);
  assert.deepEqual(C.wordTimings("   "), []);
});

test("the word at a moment, and where to start for a character", () => {
  const words = C.wordTimings("Hi there, friend. Bye");
  const marks = words.map((w) => w.at);
  assert.equal(C.wordAt(marks, 0), 0);
  assert.equal(C.wordAt(marks, 0.2), 1);
  assert.equal(C.wordAt(marks, 0.5), 2);
  assert.equal(C.wordAt(marks, 1), 3);
  assert.equal(C.wordAt([], 0.5), -1);
  assert.equal(C.fractionAt(words, 0), 0);
  assert.equal(C.fractionAt(words, 18), 27 / 31);
  assert.equal(C.fractionAt(words, 5), 3 / 31, "inside a word: that word");
  assert.equal(C.fractionAt(words, 9), 13 / 31, "on a space: the next word");
  assert.equal(C.fractionAt(words, 99), 0);
});

test("cache keys depend on model, voice and text, and are stable", async () => {
  const a = await C.cacheKey("m", "v", "Hello.");
  assert.match(a, /^https:\/\/listen-cloud\.invalid\/v1\/[0-9a-f]{64}\.mp3$/);
  assert.equal(a, await C.cacheKey("m", "v", "Hello."));
  assert.notEqual(a, await C.cacheKey("m", "v2", "Hello."));
  assert.notEqual(a, await C.cacheKey("m2", "v", "Hello."));
  assert.notEqual(a, await C.cacheKey("m", "v", "Hello!"));
});

test("eviction drops the oldest pieces until the rest fit", () => {
  const entries = [{ url: "c", size: 50, at: 3 }, { url: "a", size: 40, at: 1 }, { url: "b", size: 30, at: 2 }];
  assert.deepEqual(C.evictions(entries, 200), []);
  assert.deepEqual(C.evictions(entries, 100), ["a"]);
  assert.deepEqual(C.evictions(entries, 50), ["a", "b"]);
  assert.deepEqual(C.evictions(entries, 0), ["a", "b", "c"]);
});

test("speech requests are made at speed 1", () => {
  assert.deepEqual(C.speechBody("m", "v", "Text."), { model: "m", input: "Text.", voice: "v", response_format: "mp3", speed: 1 });
});

test("usage: characters per day, cost and the stats line", () => {
  const day = new Date(2026, 9, 23, 10).getTime();
  let u = C.addUsage(null, 1000, day);
  u = C.addUsage(u, 500, day + 3600000);
  assert.equal(C.charsToday(u, day), 1500);
  assert.equal(C.charsToday(u, day + 86400000), 0);
  u = C.addUsage(u, 10, day + 40 * 86400000);
  assert.deepEqual(Object.keys(u.days).length, 1, "old days go");
  assert.equal(C.costOf(1e6, 15), 15);
  assert.equal(C.costOf(2000), 0.03);
  assert.equal(C.perHour(15), "≈ $0.90/hr");
  assert.equal(C.perHour(30), "≈ $1.80/hr");
  assert.equal(C.usageText(0), "Cloud voice");
  assert.equal(C.usageText(0.004), "Cloud voice · under $0.01 today");
  assert.equal(C.usageText(0.042), "Cloud voice · about $0.04 today");
  assert.equal(C.usageText(12.4), "Cloud voice · about $12 today");
});

test("notices are short and say the device voice took over", () => {
  assert.equal(C.notice(402), "OpenRouter credits are used up · using the device voice");
  assert.match(C.notice(401), /didn't accept the key/);
  assert.match(C.notice(0), /Couldn't reach/);
  assert.match(C.notice(500), /isn't available/);
  for (const s of [401, 402, 429, 0, 500, -1]) assert.ok(C.notice(s).length < 70);
});
