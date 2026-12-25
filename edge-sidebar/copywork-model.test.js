// Copywork (CopyworkModel): sentences of a passage and their places, how long a passage may be, telling
// the pasted source from your own words, the entry's Markdown, the swipe file note, and the journal's
// streak and totals.
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("./copywork-model.js");
const H = require("./highlight-model.js");

test("sentenceSpans: ends at . ! ? … with closing quotes; not after Mr., initials, e.g. or decimals; a line break ends one", () => {
  const t = "Mr. Smith paid $4.5 million. J. K. Rowling wrote it, e.g. the first one! Did he? “Yes.” Then…\nNew line";
  const s = C.sentenceSpans(t).map(([a, b]) => t.slice(a, b));
  assert.deepEqual(s, ["Mr. Smith paid $4.5 million.", "J. K. Rowling wrote it, e.g. the first one!", "Did he?", "“Yes.”", "Then…", "New line"]);
  assert.deepEqual(C.sentenceSpans("  "), []);
  assert.deepEqual(C.sentenceSpans("No end here").map(([a, b]) => [a, b]), [[0, 11]]);
});

test("sentences: places in the item's paragraphs, across paragraphs, from where the passage starts", () => {
  const cw = { index: 4, start: 10, endIndex: 5, end: 9, text: "One two. Three four.\nNext para." };
  const s = C.sentences(cw);
  assert.equal(s.length, 3);
  assert.deepEqual([s[0].from, s[0].to], [{ index: 4, charIndex: 10 }, { index: 4, charIndex: 18 }]);
  assert.deepEqual([s[1].from, s[1].to], [{ index: 4, charIndex: 19 }, { index: 4, charIndex: 30 }]);
  assert.deepEqual([s[2].from, s[2].to], [{ index: 5, charIndex: 0 }, { index: 5, charIndex: 10 }]);
  assert.deepEqual(C.bounds(cw), { from: { index: 4, charIndex: 10 }, to: { index: 5, charIndex: 10 } });
  assert.deepEqual(C.placeAt(cw, 22), { index: 5, charIndex: 1 });
});

test("sentences line up with the item's text (a passage made like a highlight)", () => {
  const P = ["Heading", "It began at dawn. The sky was grey. Nobody spoke.", "Then the bell rang."];
  const h = H.make(P, "i1", { index: 1, start: 18, endIndex: 2, end: P[2].length });
  const cw = { ...h, itemId: "i1" };
  for (const s of C.sentences(cw)) {
    const joined = s.from.index === s.to.index ? P[s.from.index].slice(s.from.charIndex, s.to.charIndex) : null;
    assert.equal(joined, s.text);
  }
});

test("measure: a long passage is offered trimmed at a sentence end near TRIM_WORDS words", () => {
  const sentence = "This sentence has exactly ten words in it, you see.";
  const P = [Array(20).fill(sentence).join(" "), Array(20).fill(sentence).join(" ")];
  const sel = { index: 0, start: 0, endIndex: 1, end: P[1].length };
  const m = C.measure(P, sel);
  assert.equal(m.words, 400);
  assert.equal(m.long, true);
  assert.equal(m.trimmedWords, 220);
  assert.equal(C.selText(P, m.trimmed).trim().endsWith("you see."), true);
  assert.equal(m.trimmed.endIndex, 1);
  const short = C.measure(P, { index: 0, start: 0, endIndex: 0, end: 51 });
  assert.deepEqual([short.long, short.words], [false, 10]);
  // One endless sentence: cut at a word.
  const run = [Array(400).fill("word").join(" ")];
  const r = C.measure(run, { index: 0, start: 0, endIndex: 0, end: run[0].length });
  assert.equal(r.trimmedWords, 220);
});

test("sectionSel: a contents entry's text, without its heading, up to the next entry", () => {
  const P = ["Chapter 1", "First para.", "Second para.", "Chapter 2", "Other."];
  const toc = [{ index: 0, title: "Chapter 1" }, { index: 3, title: "Chapter 2" }];
  const levels = [[0, 1], [3, 1]];
  assert.deepEqual(C.sectionSel(P, toc, levels, 0), { index: 1, start: 0, endIndex: 2, end: 12 });
  assert.deepEqual(C.sectionSel(P, toc, levels, 3), { index: 4, start: 0, endIndex: 4, end: 6 });
  assert.equal(C.sectionSel(["Only a heading"], [{ index: 0 }], [[0, 1]], 0), null);
  assert.deepEqual(C.paragraphSel(P, 2), { index: 2, start: 0, endIndex: 2, end: 12 });
});

test("pastedSource: the passage (any case, quotes or punctuation) is turned away; a word or two, or your own words, are fine", () => {
  const src = "We shall fight on the beaches, we shall fight on the landing grounds. We’ll never surrender.";
  assert.equal(C.pastedSource("we shall fight on the beaches", src), true);
  assert.equal(C.pastedSource("WE SHALL FIGHT, on the beaches!", src), true);
  assert.equal(C.pastedSource("landing grounds. We'll never", src), true);
  assert.equal(C.pastedSource("We'll never surrender", src), false); // three words: fine
  assert.equal(C.pastedSource("beaches", src), false);
  assert.equal(C.pastedSource("the beaches", src), false);
  assert.equal(C.pastedSource("I would rather go to the mountains this summer", src), false);
  // Most of a longer paste's five-word runs are in it (with a word or two changed).
  assert.equal(C.pastedSource("We shall fight on the beaches, we shall fight on the landing fields. We’ll never surrender.", src), true);
});

test("entryText: title, date and source, the reader link, the passage as a quote, my copy and the Franklin steps", () => {
  const cw = { itemId: "b1", kind: "book", title: "The Old Man", author: "E. H.", heading: "Day One", index: 3, start: 5, text: "He was old.\nHe fished alone.", createdAt: Date.UTC(2026, 9, 24, 12), writing: "He was old.", hints: ["old", ""], rebuild: "", imitate: "She was young.", topic: "youth" };
  const link = C.readerLink("chrome-extension://x/reader.html", cw);
  assert.equal(link, "chrome-extension://x/reader.html?item=b1&p=3&c=5");
  assert.deepEqual(C.parseLink(link), { itemId: "b1", index: 3, charIndex: 5 });
  const md = C.entryText(cw, link, Date.now(), "en-US");
  assert.match(md, /^# Copywork · The Old Man\n/);
  assert.match(md, /October 24, 2026 · E\. H\. · Day One/);
  assert.match(md, /\[Open the passage in the Reader\]\(chrome-extension:\/\/x\/reader\.html\?item=b1&p=3&c=5\)/);
  assert.match(md, /> He was old\.\n> He fished alone\./);
  assert.match(md, /## My copy\n\nHe was old\./);
  assert.match(md, /### Hints\n1\. old\n2\. …/);
  assert.match(md, /### Imitate · youth\n\nShe was young\./);
  assert.doesNotMatch(md, /### Rebuild/);
  assert.equal(C.sourceLine({ kind: "web", site: "", url: "https://www.example.com/a", heading: "Intro" }), "example.com · Intro");
});

test("wordsWritten, addTime (long pauses capped) and markDay", () => {
  assert.equal(C.wordsWritten({ writing: "one two", hints: ["three"], rebuild: "four", imitate: "five six" }), 6);
  assert.equal(C.addTime(1000, 0, 5000), 1000);
  assert.equal(C.addTime(1000, 4000, 5000), 2000);
  assert.equal(C.addTime(0, 1000, 1000 + 10 * 60000), C.TYPING_GAP);
  const d = C.markDay([], new Date(2026, 9, 24, 9).getTime());
  assert.deepEqual(d, ["2026-10-24"]);
  assert.equal(C.markDay(d, new Date(2026, 9, 24, 22).getTime()), d);
});

test("skeleton: each sentence's shape for Imitate", () => {
  assert.deepEqual(C.skeleton("Why now? Because, at last, the tools exist. Done."), ["1. 2 words · question · opens “Why”", "2. 6 words · statement · 2 pauses · opens “Because”", "3. 1 word · fragment · opens “Done”"]);
});

test("swipe file: entries added under their type's heading, not twice; edits kept; parsed back with links", () => {
  const a = { type: "tricolon", quote: "faster, cheaper, and better", note: "Three beats.", source: "The Book · Ch 1", link: "chrome-extension://x/reader.html?item=b1&p=2&c=4" };
  let r = C.swipeAdd("", a, "Tricolon");
  assert.equal(r.added, true);
  assert.match(r.text, /^# Swipe file\n/);
  assert.match(r.text, /## Tricolon\n\n> faster, cheaper, and better\nThree beats\. · \[The Book · Ch 1\]\(chrome-extension:\/\/x\/reader\.html\?item=b1&p=2&c=4\) · #tricolon\n$/);
  assert.equal(C.swipeAdd(r.text, a, "Tricolon").added, false);
  const edited = r.text.replace("Phrases, structures", "My own intro. Phrases, structures");
  r = C.swipeAdd(edited, { ...a, type: "powerVerb", quote: "seized", note: "Vivid." }, "Power verb");
  assert.match(r.text, /My own intro\./);
  r = C.swipeAdd(r.text, { ...a, quote: "I came, I saw, I conquered", note: "Classic." }, "Tricolon");
  const entries = C.parseSwipe(r.text);
  assert.deepEqual(entries.map((e) => [e.heading, e.quote, e.tag]), [["Tricolon", "faster, cheaper, and better", "tricolon"], ["Tricolon", "I came, I saw, I conquered", "tricolon"], ["Power verb", "seized", "power-verb"]]);
  assert.equal(entries[0].note, "Three beats.");
  assert.equal(entries[0].source, "The Book · Ch 1");
  assert.deepEqual(C.parseLink(entries[0].link), { itemId: "b1", index: 2, charIndex: 4 });
  // Without a link, the source is the last part.
  const plain = C.parseSwipe(C.swipeAdd("", { type: "phrase", quote: "x y z", note: "Nice · really", source: "Somewhere" }, "Striking phrase").text);
  assert.deepEqual([plain[0].note, plain[0].source, plain[0].link], ["Nice · really", "Somewhere", ""]);
});

test("journal: streak (alive until today ends), passages with writing, words, time, today", () => {
  const day = (d) => C.dayKey(new Date(2026, 9, d, 10).getTime());
  const now = new Date(2026, 9, 24, 20).getTime();
  const sessions = [
    { writing: "a b c", days: [day(22), day(23)], timeMs: 60000 },
    { writing: "", hints: ["d"], days: [day(24)], timeMs: 30000 },
    { writing: "e f", days: [day(20)], timeMs: 0 },
  ];
  const j = C.journal(sessions, now);
  assert.deepEqual(j, { streak: 3, passages: 2, words: 6, timeMs: 90000, today: 1, sessions: 3 });
  // Nothing yet today: yesterday's streak still counts.
  assert.equal(C.journal(sessions.slice(0, 1), now).streak, 2);
  assert.equal(C.journal([{ days: [day(20)] }], now).streak, 0);
  assert.equal(C.todayLabel(j), "Copywork 1 passage");
  assert.equal(C.todayLabel({ today: 0 }), "");
  assert.deepEqual([C.timeLabel(20000), C.timeLabel(12 * 60000), C.timeLabel(65 * 60000)], ["under a minute", "12 min", "1 h 5 min"]);
});

// ── The frame library (Nov 2026) ──
// A swipe file written before frames existed, exactly as the old swipeAdd wrote it (with a user's edit).
const OLD_SWIPE = `# Swipe file

My own intro. Phrases, structures and word choices saved from Copywork, by type.

## Tricolon

> faster, cheaper, and better
Three beats. · [The Book · Ch 1](chrome-extension://x/reader.html?item=b1&p=2&c=4) · #tricolon

> I came, I saw, I conquered
Classic. · Somewhere · #tricolon

## Power verb

> seized
Vivid. · [The Book](chrome-extension://x/reader.html?item=b1&p=3) · #power-verb
`;

test("frame library: a swipe file in the old format parses exactly as before (no frame, no lines)", () => {
  const e = C.parseSwipe(OLD_SWIPE);
  assert.deepEqual(e.map(({ heading, quote, note, source, link, tag }) => ({ heading, quote, note, source, link, tag })), [
    { heading: "Tricolon", quote: "faster, cheaper, and better", note: "Three beats.", source: "The Book · Ch 1", link: "chrome-extension://x/reader.html?item=b1&p=2&c=4", tag: "tricolon" },
    { heading: "Tricolon", quote: "I came, I saw, I conquered", note: "Classic.", source: "Somewhere", link: "", tag: "tricolon" },
    { heading: "Power verb", quote: "seized", note: "Vivid.", source: "The Book", link: "chrome-extension://x/reader.html?item=b1&p=3", tag: "power-verb" },
  ]);
  assert.ok(e.every((x) => x.frame === "" && x.lines.length === 0));
  // Adding an old-style entry (no frame) writes what it always wrote.
  const r = C.swipeAdd(OLD_SWIPE, { type: "tricolon", quote: "veni", note: "Short.", source: "S" }, "Tricolon");
  assert.match(r.text, /> I came, I saw, I conquered\nClassic\. · Somewhere · #tricolon\n\n> veni\nShort\. · S · #tricolon\n\n## Power verb/);
});

test("frame library: an entry with a frame and a device; My lines added under it; read back; old entries untouched", () => {
  const link = "chrome-extension://x/reader.html?item=b2&p=0";
  const e = { type: "antithesis", device: "antithesis", quote: "It was the best of times, it was the worst of times.", frame: "It was the [extreme] of [thing], it was the [opposite] of [thing].", note: "Opposites side by side.", source: "Dickens", link };
  let r = C.swipeAdd(OLD_SWIPE, e, "Antithesis");
  assert.equal(r.added, true);
  assert.match(r.text, /## Antithesis\n\n> It was the best of times, it was the worst of times\.\nFrame: It was the \[extreme\] of \[thing\], it was the \[opposite\] of \[thing\]\.\nOpposites side by side\. · \[Dickens\]\(chrome-extension:\/\/x\/reader\.html\?item=b2&p=0\) · #antithesis\n$/);
  r = C.swipeAddLine(r.text, e, "It was the cheapest of tools, it was the dearest of habits.", "Antithesis");
  assert.equal(r.added, true);
  r = C.swipeAddLine(r.text, e, "It was the  cheapest of tools, it was the dearest of habits.", "Antithesis");
  assert.equal(r.added, false, "the same line isn't added twice");
  r = C.swipeAddLine(r.text, e, "It was the first of mornings, it was the last of excuses.");
  assert.match(r.text, /#antithesis\nMy lines:\n- It was the cheapest of tools, it was the dearest of habits\.\n- It was the first of mornings, it was the last of excuses\.\n$/);
  const all = C.parseSwipe(r.text);
  const mine = all.find((x) => x.tag === "antithesis");
  assert.equal(mine.frame, e.frame);
  assert.deepEqual(mine.lines, ["It was the cheapest of tools, it was the dearest of habits.", "It was the first of mornings, it was the last of excuses."]);
  assert.deepEqual(all.slice(0, 3), C.parseSwipe(OLD_SWIPE));
  // A line for an entry read back from the file (as the library and Today pass it) goes under that entry.
  const back = C.swipeAddLine(r.text, mine, "It was the last of drafts, it was the first of posts.");
  assert.equal(C.parseSwipe(back.text).length, all.length);
  assert.equal(C.parseSwipe(back.text).find((x) => x.tag === "antithesis").lines.length, 3);
  // A line for a frame not saved yet: the entry is added first, under its heading.
  const fresh = C.swipeAddLine("", { type: "phrase", device: "anaphora", quote: "We shall fight.", frame: "We shall [act].", source: "C" }, "We shall write.", "Anaphora");
  assert.deepEqual(C.parseSwipe(fresh.text).map((x) => [x.heading, x.frame, x.lines, x.tag]), [["Anaphora", "We shall [act].", ["We shall write."], "anaphora"]]);
  // Saving the frame onto an entry that was saved without one fills it in.
  const up = C.swipeAdd(OLD_SWIPE, { type: "tricolon", quote: "I came, I saw, I conquered", frame: "I [verb], I [verb], I [verb]", note: "x", source: "Somewhere" }, "Tricolon");
  assert.deepEqual([up.added, up.updated], [false, true]);
  assert.equal(C.parseSwipe(up.text)[1].frame, "I [verb], I [verb], I [verb]");
  assert.equal(C.parseSwipe(up.text)[1].note, "Classic.");
});

test("frames: parts and slots; the daily frame is stable all day, prefers unwritten, then least used", () => {
  assert.deepEqual(C.frameParts("Not [expected], but [surprise]."), [{ text: "Not ", slot: false }, { text: "expected", slot: true }, { text: ", but ", slot: false }, { text: "surprise", slot: true }, { text: ".", slot: false }]);
  assert.deepEqual(C.frameSlots("No slot here."), []);
  const a = { frame: "Not [x], but [y].", lines: ["Not this, but that."] }, b = { frame: "The [thing] is [verb]ing.", lines: [] }, c = { frame: "[Who] said [what].", lines: [] }, none = { frame: "", lines: [] };
  assert.equal(C.dailyFrame([none], "2026-11-10"), null);
  const day1 = C.dailyFrame([a, b, c, none], "2026-11-10", null, {});
  assert.ok(day1 === b || day1 === c, "an unwritten frame first");
  // Same day: the memo keeps it, even after another frame is saved.
  const memo = { day: "2026-11-10", key: C.frameKey(day1.frame) };
  assert.equal(C.dailyFrame([{ frame: "New [one].", lines: [] }, a, b, c], "2026-11-10", memo, {}), day1);
  // Next day: the least recently used unwritten one.
  const used = { [C.frameKey(b.frame)]: 5, [C.frameKey(c.frame)]: 9 };
  assert.equal(C.dailyFrame([a, b, c], "2026-11-11", memo, used), b);
  // All written: the least used of them.
  assert.equal(C.dailyFrame([a, { ...b, lines: ["x"] }], "2026-11-12", null, { [C.frameKey(a.frame)]: 1, [C.frameKey(b.frame)]: 0 }).frame, b.frame);
});

test("snapWords: a selection widened to whole words, spaces trimmed", () => {
  const t = "The quick brown fox.";
  assert.deepEqual(C.snapWords(t, 5, 12), [4, 15]);
  assert.deepEqual(C.snapWords(t, 3, 4), null);
  assert.equal(t.slice(...C.snapWords(t, 16, 19)), "fox");
});

test("the entry's Markdown lists filled frames; their words count as written", () => {
  const cw = { title: "T", text: "A b.", writing: "", frameLines: [{ k: 0, frame: "A [x].", text: "A cat." }] };
  assert.match(C.entryText(cw, "", 0), /### Fill the frame\n\n- A cat\. \(A \[x\]\.\)\n$/);
  assert.equal(C.wordsWritten(cw), 2);
});

test("frames over runs of sentences and parts of one: drawn beneath the last sentence, labelled by run; Vietnamese frames keep their slots", () => {
  const frames = [
    { sentence: 0, to: 1, start: 0, end: 40, frame: "Everyone called it a [wrong name]. It was a [real name]." },
    { sentence: 2, start: 41, end: 60, frame: "It was the [claim] of [setting]," },
    { sentence: 2, start: 61, end: 90, frame: "it was the [opposite] of [setting]." },
    { sentence: 3, frame: "Short [one]." },
  ];
  assert.deepEqual(C.frameRun(frames[0]), [0, 1]);
  assert.deepEqual(C.frameRun(frames[3]), [3, 3]);
  assert.deepEqual(C.frameRun({ sentence: 2, to: 1 }), [2, 2], "a to before its sentence is ignored");
  assert.deepEqual(C.framesEndingAt(frames, 0), []);
  assert.deepEqual(C.framesEndingAt(frames, 1).map((f) => f.start), [0]);
  assert.deepEqual(C.framesEndingAt(frames, 2).map((f) => f.start), [41, 61]);
  assert.deepEqual([C.frameRunLabel(frames[0]), C.frameRunLabel(frames[1])], ["Sentences 1–2", "Sentence 3"]);
  const viet = "[time] bạn muốn [want], [time] bạn muốn [want], còn cả đời bạn muốn [goal].";
  assert.deepEqual(C.frameSlots(viet), ["time", "want", "time", "want", "goal"]);
  const r = C.swipeAddLine("", { type: "tricolon", device: "tricolon", quote: "Hôm nay bạn muốn ngủ, tối nay bạn muốn xem phim, còn cả đời bạn muốn khỏe.", frame: viet, source: "Bài viết" }, "Sáng nay bạn muốn chạy, tối nay bạn muốn nghỉ, còn cả đời bạn muốn bền.", "Tricolon");
  const e = C.parseSwipe(r.text)[0];
  assert.equal(e.frame, viet);
  assert.deepEqual(e.lines, ["Sáng nay bạn muốn chạy, tối nay bạn muốn nghỉ, còn cả đời bạn muốn bền."]);
});
