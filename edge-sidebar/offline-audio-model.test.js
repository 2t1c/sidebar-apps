const test = require("node:test");
const assert = require("node:assert/strict");
const O = require("./offline-audio-model.js");
const C = require("./cloud-voice-model.js");
const L = require("./listen-model.js");

const sentence = (n) => `Sentence number ${n} has a few plain words in it, then it ends.`;
const para = (k, n = 20) => Array.from({ length: n }, (_, i) => sentence(k * 100 + i)).join(" ");
const paragraphs = [para(1), para(2, 3), para(3), para(4), "Notes.", para(6, 30)];

test("the download's pieces are exactly the sentence groups playback asks for", () => {
  const list = O.pieces(paragraphs, [[0, 4]], []);
  const expected = [0, 1, 2, 3].flatMap((i) => C.piecesFrom(paragraphs[i], 0, false).map((p) => ({ index: i, ...p })));
  assert.deepEqual(list, expected);
  for (const p of list) assert.equal(paragraphs[p.index].slice(p.start, p.end), p.text);
  // A skipped paragraph (back matter) isn't fetched, like playback steps over it.
  assert.ok(!O.pieces(paragraphs, [[0, 6]], [[4, 5]]).some((p) => p.index === 4));
  assert.deepEqual(O.pieces(paragraphs, [], []), []);
});

test("any spot in a downloaded paragraph lies in one downloaded piece (mid-paragraph resume, seek, skip)", () => {
  const text = paragraphs[0];
  const groups = O.pieces(paragraphs, [[0, 1]], []);
  for (let from = 0; from < text.length; from += 7) {
    let at = from;
    while (at < text.length && /\s/.test(text[at])) at++; // playback steps over the space too
    const holder = groups.filter((g) => g.start <= at && at < g.end);
    assert.equal(holder.length, 1, `offset ${from}`);
    // A sentence start (where a resume lands) is found the same way.
    const start = L.resumeOffset(text, from);
    let s = start; while (s < text.length && /\s/.test(text[s])) s++;
    assert.ok(groups.some((g) => g.start <= s && s < g.end), `resume at ${start}`);
  }
});

test("ranges merge; characters to fetch leave out skips and what's already downloaded", () => {
  assert.deepEqual(O.mergeRanges([[3, 9], [0, 5], [12, 14], [14, 15], [7, 7], "x"]), [[0, 9], [12, 15]]);
  const lengths = [10, 20, 30, 40, 50];
  assert.equal(O.rangeChars(lengths, [[0, 5]]), 150);
  assert.equal(O.rangeChars(lengths, [[0, 5]], [[4, 5]]), 100);
  assert.equal(O.rangeChars(lengths, [[0, 5]], [], [[0, 2]]), 120);
});

test("chapters come from the contents; from here to the end; which are covered", () => {
  const item = { lengths: Array(30).fill(2500), toc: [{ index: 0, title: "One", level: 1 }, { index: 10, title: "Two", level: 1 }, { index: 20, title: "Three", level: 1 }], skips: [] };
  const list = O.chapters(item);
  assert.deepEqual(list.map((c) => [c.number, c.start, c.end]), [[1, 0, 10], [2, 10, 20], [3, 20, 30]]);
  assert.deepEqual(O.fromHere(list, 14).map((c) => c.number), [2, 3]);
  assert.deepEqual(O.fromHere(list, 0).map((c) => c.number), [1, 2, 3]);
  assert.deepEqual(O.covered([[0, 20]], list), [1, 2]);
  assert.deepEqual(O.covered([[0, 15]], list), [1]);
  // No contents: the whole book is one.
  assert.deepEqual(O.chapters({ lengths: [5, 5], toc: [] }), [{ title: "Whole book", start: 0, end: 2, number: 1 }]);
  assert.deepEqual(O.chapters({}), []);
});

test("the shelf mark names the voice and the chapters", () => {
  const list = [1, 2, 3, 4, 5].map((n) => ({ number: n, start: (n - 1) * 10, end: n * 10 }));
  const rec = (ranges) => ({ voice: "openrouter:en-US-Harper:MAI-Voice-2.1-Flash", ranges });
  assert.equal(O.markText(rec([[0, 50]]), list), "Offline · Harper · all chapters");
  assert.equal(O.markText(rec([[10, 30]]), list), "Offline · Harper · ch. 2–3");
  assert.equal(O.markText(rec([[0, 10], [30, 40]]), list), "Offline · Harper · ch. 1, 4");
  assert.equal(O.markText(null, list), "");
  assert.equal(O.chaptersLabel([1, 2, 4, 5], 9), "4 of 9 ch.");
  assert.equal(O.chaptersLabel([1], 1), "");
  assert.equal(O.voiceName("openrouter:vi-VN-Harper:MAI-Voice-2.1-Flash"), "Harper");
  assert.equal(O.voiceName("openrouter:alloy"), "alloy");
});

test("progress text", () => {
  assert.equal(O.jobText({ status: "running", done: 34, total: 100 }), "Downloading… 34%");
  assert.equal(O.jobText({ status: "paused", done: 1, total: 3 }), "Download paused · 33%");
  assert.equal(O.jobText({ status: "failed", done: 0, total: 3 }), "Download stopped · 0%");
  assert.equal(O.jobText(null), "");
  assert.equal(O.pct({ done: 5, total: 0 }), 0);
});

test("the download voice: the book's cloud voice, else the default for its language, else Audio downloads'", () => {
  const setup = { voice: "en-US-Jasper:MAI-Voice-2.1-Flash" };
  const harper = "openrouter:en-US-Harper:MAI-Voice-2.1-Flash";
  assert.equal(O.downloadVoice({ lang: "en", voice: harper }, { voices: {} }, setup), harper);
  assert.equal(O.downloadVoice({ lang: "en" }, { voices: { en: harper } }, setup), harper);
  assert.equal(O.downloadVoice({ lang: "en", voice: "Microsoft Ava Online (Natural)" }, { voices: { en: harper } }, setup), "openrouter:en-US-Jasper:MAI-Voice-2.1-Flash");
  assert.equal(O.downloadVoice({ lang: "en" }, {}, null), C.valueOf("en-US-Harper:MAI-Voice-2.1-Flash"));
});

test("price and size before starting; space in plain words", () => {
  const e = O.estimate(59400, 15); // an hour at 16.5 chars a second
  assert.ok(Math.abs(e.cost - 0.891) < 1e-9);
  assert.equal(Math.round(e.seconds), 3600);
  assert.equal(e.bytes, 3600 * O.BYTES_PER_SECOND);
  assert.equal(O.describe(59400, 15), "$0.89 · 1 h 0 min · 72 MB");
  assert.equal(O.describe(59400, null), "$0.89 · 1 h 0 min · 72 MB", "unknown price uses the cloud voice default");
  assert.equal(O.sizeText(0), "0 MB");
  assert.equal(O.sizeText(4000), "under 1 MB");
  assert.equal(O.sizeText(42e6), "42 MB");
  assert.equal(O.sizeText(2.4e9), "2.4 GB");
  assert.equal(O.totalBytes({ books: { a: { bytes: 10 }, b: { bytes: 5 } } }), 15);
});

test("a removal keeps pieces another downloaded book uses", () => {
  assert.deepEqual(O.orphans(["a", "b", "c", "a"], [["b"], ["x"]]), ["a", "c"]);
  assert.deepEqual(O.orphans(["a"], []), ["a"]);
});

test("a stopped download keeps the chapters whose pieces are all in", () => {
  const list = [{ index: 0 }, { index: 0 }, { index: 1 }, { index: 2 }, { index: 2 }];
  assert.deepEqual(O.finishedRanges(list, { 0: true, 1: true, 2: true, 3: true }), [[0, 2]]);
  assert.deepEqual(O.doneRanges([[0, 2], [2, 3]], [[0, 2]]), [[0, 2]]);
  // A skipped paragraph inside a chapter doesn't hold it back.
  assert.deepEqual(O.doneRanges([[0, 4]], [[0, 2], [3, 4]], [[2, 3]]), [[0, 4]]);
  assert.deepEqual(O.doneRanges([[0, 4]], [[0, 2]], []), []);
});

test("state is normalised; retries back off", () => {
  assert.deepEqual(O.normalize(null), { books: {}, job: null });
  assert.deepEqual(O.normalize({ books: { a: { voice: "v", ranges: [[2, 3], [0, 2]] }, b: { nope: 1 } }, job: {} }), { books: { a: { voice: "v", ranges: [[0, 3]] } }, job: null });
  assert.equal(O.retryWait(0), 1000);
  assert.equal(O.retryWait(2), 4000);
  assert.equal(O.retryWait(9), 15000);
  assert.equal(O.retryWait(0, "3"), 3000);
  assert.notEqual(O.CACHE, C.CACHE, "downloads live outside the trimmed playback cache");
  assert.match(O.manifestUrl("l1 x"), /^https:\/\/listen-offline\.invalid\/v1\/book\/l1%20x\.json$/);
});

test("after a fallback mid-sentence, the cloud voice only takes over with a piece that reaches the spot (no replay loop)", () => {
  const long = "The pilot said that " + Array.from({ length: 40 }, (_, i) => `word${i} and then some more of the long winding clause`).join(", ") + ". Then we landed.";
  const quoted = Array.from({ length: 30 }, (_, i) => `She wrote ("flight ${i} is boarding now at the gate.")`).join(" ");
  for (const text of [long, quoted]) {
    const groups = C.piecesFrom(text, 0, false);
    let boundaries = 0;
    for (const missing of groups.slice(1)) {
      // The fallback restarts at the missing piece; a return backs up to the sentence start.
      const from = L.resumeOffset(text, missing.start);
      if (from >= missing.start) continue;
      boundaries++;
      const held = groups.find((p) => p.start <= from && from < p.end);
      assert.ok(held.end <= missing.start, "the sentence start lies in an earlier piece");
      assert.equal(O.reaches(held, missing.start), false, "that piece would replay up to the gap and loop");
      assert.equal(O.reaches(missing, missing.start), true);
    }
    assert.ok(boundaries > 0, "the text has a piece starting mid-sentence");
    assert.ok(text.length > 600 || text.includes('.")'));
  }
  assert.equal(O.reaches(null, 0), false);
});

test("a download with pieces but no whole chapter is marked partly downloaded", () => {
  const list = [{ number: 1, start: 0, end: 3 }, { number: 2, start: 3, end: 6 }];
  assert.equal(O.markText({ voice: "openrouter:en-US-Harper:MAI-Voice-2.1-Flash", ranges: [] }, list), "Partly downloaded · Harper");
  assert.equal(O.markText({ voice: "openrouter:en-US-Harper:MAI-Voice-2.1-Flash", ranges: [[0, 3]] }, list), "Offline · Harper · ch. 1");
});
