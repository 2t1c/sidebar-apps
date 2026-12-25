const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("./listen-model.js");

test("chunks stay under the limit, split at sentence ends, and keep their offsets", () => {
  const text = "First sentence is here. " .repeat(60) + "Tail without a full stop";
  const chunks = L.splitChunks(text, 200);
  assert.ok(chunks.length > 5);
  for (const c of chunks) {
    assert.ok(c.text.length <= 200, c.text.length);
    assert.equal(text.slice(c.start, c.start + c.text.length), c.text);
  }
  assert.ok(chunks.slice(0, -1).every((c) => /\.$/.test(c.text)));
  assert.equal(chunks.map((c) => c.text).join(" ").replace(/\s+/g, " "), text.trim().replace(/\s+/g, " "));
});

test("a word longer than the limit still gets spoken", () => {
  const chunks = L.splitChunks("x".repeat(450), 200);
  assert.equal(chunks.map((c) => c.text).join(""), "x".repeat(450));
});

test("resume starts at the sentence that was playing", () => {
  const text = "One two. Three four five. Six seven.";
  assert.equal(L.resumeOffset(text, text.indexOf("five")), text.indexOf("Three"));
  assert.equal(L.resumeOffset(text, 3), 0);
});

test("Vietnamese is detected from the text; otherwise the page language wins", () => {
  assert.equal(L.detectLang("Hôm nay trời đẹp quá, chúng ta đi dạo nhé."), "vi");
  assert.equal(L.detectLang("Plain English text here.", "en-GB"), "en");
  assert.equal(L.detectLang("Bonjour tout le monde", "fr"), "fr");
  assert.equal(L.detectLang("No hint at all"), "en");
});

const voices = [
  { voiceName: "Google US English", lang: "en-US" },
  { voiceName: "Microsoft Jenny Online (Natural) - English (United States)", lang: "en-US" },
  { voiceName: "Microsoft Ava Online (Natural) - English (United States)", lang: "en-US" },
  { voiceName: "Microsoft HoaiMy Online (Natural) - Vietnamese (Vietnam)", lang: "vi-VN" },
  { voiceName: "Microsoft Denise Online (Natural) - French (France)", lang: "fr-FR" },
];

test("voice choice: saved voice, then preferred natural voice for the language", () => {
  assert.match(L.pickVoice(voices, "en", null), /^Microsoft Ava/);
  assert.match(L.pickVoice(voices, "vi", null), /HoaiMy/);
  assert.equal(L.pickVoice(voices, "en", "Google US English"), "Google US English");
  assert.match(L.pickVoice(voices, "en", "Microsoft HoaiMy Online (Natural) - Vietnamese (Vietnam)"), /^Microsoft Ava/);
  assert.match(L.pickVoice(voices, "fr", null), /Denise/);
  assert.match(L.pickVoice(voices, "de", null), /^Microsoft Ava/);
  assert.equal(L.pickVoice([], "en", null), null);
});

test("voice options put the text's language and natural voices first", () => {
  const options = L.voiceOptions(voices, "vi").map((v) => v.voiceName);
  assert.match(options[0], /HoaiMy/);
  assert.ok(!options.some((n) => /Denise/.test(n)));
  assert.equal(L.voiceLabel("Microsoft Ava Online (Natural) - English (United States)"), "Ava · English (United States)");
});

test("queue keeps progress for the same article and restarts a changed one", () => {
  const article = { url: "https://x.com/a/status/1?utm_source=x#top", title: "A", paragraphs: ["p1", "p2", "p3"] };
  let { queue, item } = L.upsert([], article, 1);
  queue = L.update(queue, item.id, { index: 2 }, 2);
  let again = L.upsert(queue, { ...article, url: "https://x.com/a/status/1" }, 3);
  assert.equal(again.queue.length, 1);
  assert.equal(again.item.index, 2);
  again = L.upsert(again.queue, { ...article, paragraphs: ["new", "p2", "p3"] }, 4);
  assert.equal(again.item.index, 0);
});

test("finished items are pruned to the most recent; next item skips the current one", () => {
  let queue = [];
  for (let i = 0; i < 40; i++) queue = L.upsert(queue, { url: `https://a.com/${i}`, paragraphs: ["x"] }, i).queue;
  queue = queue.map((item, i) => (i < 35 ? { ...item, status: "done", updatedAt: i } : item));
  queue = L.prune(queue);
  assert.equal(L.finished(queue).length, 30);
  assert.equal(L.upNext(queue).length, 5);
  const [a, b] = L.savedList(queue); // newest saved first
  assert.equal(L.nextAfter(queue, a.id).id, b.id);
});

test("speed cycles through the presets", () => {
  assert.equal(L.nextRate(1), 1.25);
  assert.equal(L.nextRate(2), 2.5);
  assert.equal(L.nextRate(3.5), 4);
  assert.equal(L.nextRate(4), 0.75);
  assert.deepEqual(L.RATES, [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4]);
  assert.equal(L.minutesLeft(["one two three"], 0, 1), 1);
});

test("fast speeds: up to 4×, natural Edge voices stop at 2× and say so", () => {
  const ava = "Microsoft Ava Online (Natural) - English (United States)";
  assert.equal(L.clampRate(9), 4);
  assert.equal(L.clampRate(0.1), 0.5);
  assert.equal(L.clampRate("x"), 1);
  assert.equal(L.effectiveRate(4, ava), 2);
  assert.equal(L.effectiveRate(1.5, ava), 1.5);
  assert.equal(L.effectiveRate(4, "Samantha"), 4);            // a Mac voice: Chromium maps 4× to its fastest
  assert.equal(L.effectiveRate(4, "openrouter:en-US-Harper:x", true), 4); // cloud MP3, pitch kept
  assert.equal(L.rateLabel(4, ava), "4× (voice max 2×)");
  assert.equal(L.rateLabel(3, "Samantha"), "3×");
  assert.equal(L.rateLabel(2, ava), "2×");
});

test("time estimates at 4×", () => {
  const ps = Array.from({ length: 10 }, () => "x".repeat(899)); // 9,000 characters with separators
  assert.equal(L.minutesLeft(ps, 0, 4), 3);                       // 600 s at 1× → 150 s → 3 min (rounded up)
  assert.equal(L.secondsFor(9000, 4), 150);
  assert.equal(L.charsFor(15, 4), 900);                           // a 15 s skip covers 4× the text
  const text = "word ".repeat(200);
  assert.equal(L.estimateWord(text, 0, 1000, 4), 60);             // 60 characters a second at 4×
  assert.equal(L.estimateWord(text, 0, 1000, 4), 4 * L.estimateWord(text, 0, 1000, 1));
});

test("selected text keeps one paragraph per line and drops empty ones", () => {
  assert.deepEqual(L.paragraphsFromText("First line\n\n  second   line \n---\n"), ["First line", "second line"]);
});

test("ad and share labels are not read", () => {
  assert.ok(L.isBoilerplate("ADVERTISEMENT"));
  assert.ok(L.isBoilerplate("Share this post"));
  assert.ok(!L.isBoilerplate("Advertisement spending rose 20% last year."));
});

test("positions map between paragraphs and one timeline", () => {
  const ps = ["abcde", "fghij", "klm"];
  assert.equal(L.offsetOf(ps, 1, 2), 8);
  assert.deepEqual(L.locate(ps, 8), { index: 1, charIndex: 2 });
  assert.deepEqual(L.locate(ps, 0), { index: 0, charIndex: 0 });
  assert.deepEqual(L.locate(ps, 999), { index: 2, charIndex: 2 });
  assert.deepEqual(L.locate(ps, -5), { index: 0, charIndex: 0 });
  for (let o = 0; o < L.totalChars(ps) - 1; o++) { const p = L.locate(ps, o); assert.equal(L.offsetOf(ps, p.index, p.charIndex), o); }
});

test("time estimates and labels", () => {
  assert.equal(L.secondsFor(150, 1), 10);
  assert.equal(L.secondsFor(150, 2), 5);
  assert.equal(L.charsFor(15, 1), 225);
  assert.equal(L.formatTime(75), "1:15");
  assert.equal(L.formatTime(3725), "1:02:05");
  assert.equal(L.formatTime(NaN), "0:00");
});

test("sentence and word spans for the reading highlight", () => {
  const p = "First one. Second “quoted” one! Third";
  assert.deepEqual(L.sentenceBounds(p, 3), [0, 10]);
  assert.equal(p.slice(...L.sentenceBounds(p, 14)), "Second “quoted” one!");
  assert.equal(p.slice(...L.sentenceBounds(p, p.length - 1)), "Third");
  assert.equal(p.slice(...L.wordBounds(p, 11)), "Second");
  assert.equal(p.slice(...L.wordBounds(p, 11, 3)), "Sec");
  const q = "No end mark here";
  assert.equal(q.slice(...L.sentenceBounds(q, 5)), q);
});

// ── Audiobook features: resume, bookmarks, contents, books ──

test("upsert keeps the exact place, the contents and the bookmarks of an unchanged article", () => {
  const article = { url: "https://a.com/x", title: "X", paragraphs: ["One.", "Two."], toc: [{ title: "Two", index: 1, level: 2 }] };
  const first = L.upsert([], article, 1000);
  const marked = L.update(first.queue, first.item.id, { index: 1, charIndex: 3, bookmarks: [{ id: "b1", index: 1, charIndex: 0, snippet: "Two." }] });
  const again = L.upsert(marked, { ...article, url: "https://a.com/x?utm_source=t" }, 2000);
  assert.equal(again.item.index, 1);
  assert.equal(again.item.charIndex, 3);
  assert.equal(again.item.bookmarks.length, 1);
  assert.deepEqual(again.item.toc, article.toc);
  const changed = L.upsert(again.queue, { ...article, paragraphs: ["New.", "Text.", "Here."] }, 3000);
  assert.equal(changed.item.index, 0);
  assert.equal(changed.item.charIndex, 0);
  assert.equal(changed.item.bookmarks.length, 1, "bookmarks survive an edited page");
});

test("books join the queue without their text, and the same file keeps its place", () => {
  const book = { id: "lbook", kind: "epub", fileKey: "a.epub|10|1", title: "Napoleon", author: "Andrew Roberts", paragraphs: ["abc", "defgh"], toc: [{ title: "1", index: 0 }] };
  const { queue, item, existing } = L.addBook([], book, 5);
  assert.equal(existing, false);
  assert.equal(item.source, "file");
  assert.equal(item.paragraphs, undefined);
  assert.deepEqual(item.lengths, [3, 5]);
  assert.equal(item.site, "Andrew Roberts");
  const again = L.addBook(L.update(queue, "lbook", { index: 1 }), { ...book, id: "other" }, 6);
  assert.equal(again.existing, true);
  assert.equal(again.item.id, "lbook");
  assert.equal(again.item.index, 1);
  assert.deepEqual(L.lengthsOf({ lengths: [4, 2] }), [4, 2]);
  assert.deepEqual(L.lengthsOf({ paragraphs: ["ab", "c"] }), [2, 1]);
  assert.deepEqual(L.addBook([], { ...book, lengths: [9, 9], paragraphs: undefined }).item.lengths, [9, 9]);
});

test("progress gives percent done and time left, counting the character inside the paragraph", () => {
  const item = { lengths: [149, 149], index: 1, charIndex: 0, status: "next" };
  const p = L.progress(item, 1);
  assert.equal(p.pct, 50);
  assert.equal(Math.round(p.left), 10);
  assert.equal(p.started, true);
  assert.equal(L.progress({ ...item, index: 0 }).started, false);
  assert.equal(L.progress({ ...item, index: 0, charIndex: 30 }).started, true);
  assert.equal(L.progress({ ...item, status: "done" }).pct, 0);
  assert.equal(Math.round(L.progress(item, 2).left), 5);
  assert.equal(L.formatLeft(20), "under a minute");
  assert.equal(L.formatLeft(12 * 60), "12 min");
  assert.equal(L.formatLeft(65 * 60), "1 h 5 min");
});

test("contents get start times; ticks mark where sections start; the section for a paragraph", () => {
  const lengths = [149, 149, 299];
  const toc = [{ title: "A", index: 0, level: 1 }, { title: "B", index: 1, level: 1 }, { title: "C", index: 2, level: 2 }];
  assert.deepEqual(L.tocTimes(lengths, toc, 1).map((t) => t.at), [0, 10, 20]);
  assert.deepEqual(L.tocTimes(lengths, toc, 2).map((t) => t.at), [0, 5, 10]);
  assert.deepEqual(L.tocTicks(lengths, toc).map((f) => Math.round(f * 100)), [25, 50]);
  assert.equal(L.sectionAt(toc, 1).title, "B");
  assert.equal(L.sectionAt(toc, 2).title, "C");
  assert.equal(L.sectionAt([], 2), null);
  const many = Array.from({ length: 300 }, (_, i) => ({ title: String(i), index: i, level: i % 5 ? 2 : 1 }));
  assert.ok(L.tocTicks(Array(300).fill(10), many, 80).length <= 80);
});

test("previous / next section: back restarts the section, or goes one further at its start", () => {
  const lengths = [100, 100, 100, 100];
  const toc = [{ title: "A", index: 0 }, { title: "B", index: 2 }];
  assert.equal(L.sectionTarget(toc, lengths, 0, 10, 1), 2);
  assert.equal(L.sectionTarget(toc, lengths, 2, 5, 1), null);
  assert.equal(L.sectionTarget(toc, lengths, 3, 50, -1), 2, "well into B → start of B");
  assert.equal(L.sectionTarget(toc, lengths, 2, 5, -1), 0, "just started B → A");
  assert.equal(L.sectionTarget([], lengths, 2, 5, -1), null);
});

test("a bookmark starts at the sentence being read and keeps its words", () => {
  const paragraphs = ["Intro here.", "First sentence. The second one is longer. Third."];
  const mark = L.makeBookmark(paragraphs, 1, paragraphs[1].indexOf("longer"), 1000);
  assert.equal(mark.index, 1);
  assert.equal(mark.charIndex, paragraphs[1].indexOf("The second"));
  assert.equal(mark.snippet, "The second one is longer.");
  assert.ok(mark.at > 0);
  let queue = [{ id: "a", bookmarks: [] }];
  queue = L.addBookmark(queue, "a", { ...mark, id: "b2", index: 1 });
  queue = L.addBookmark(queue, "a", { ...mark, id: "b1", index: 0, charIndex: 0 });
  queue = L.addBookmark(queue, "a", { ...mark, id: "dup" });
  assert.deepEqual(queue[0].bookmarks.map((b) => b.id), ["b1", "b2"], "in reading order, no duplicates");
  assert.deepEqual(L.removeBookmark(queue, "a", "b1")[0].bookmarks.map((b) => b.id), ["b2"]);
});

test("copy link: a text fragment for the start of the sentence, safely encoded", () => {
  assert.equal(L.textFragmentUrl("https://a.com/post?x=1#top", "Well-known, rock & roll: it starts here and goes on for a while."),
    "https://a.com/post?x=1#:~:text=Well%2Dknown%2C%20rock%20%26%20roll%3A%20it%20starts%20here%20and");
  assert.equal(L.textFragmentUrl("https://a.com/", "Short one."), "https://a.com/#:~:text=Short%20one");
  assert.equal(L.textFragmentUrl("https://a.com/", "Tiếng Việt có dấu."), "https://a.com/#:~:text=Ti%E1%BA%BFng%20Vi%E1%BB%87t%20c%C3%B3%20d%E1%BA%A5u");
});

test("without word events, the word is estimated from time and speed, at a word start, inside the chunk", () => {
  const text = "alpha beta gamma delta epsilon zeta eta theta";
  assert.equal(L.estimateWord(text, 0, 0, 1), 0);
  const at = L.estimateWord(text, 0, 1000, 1); // 15 characters in
  assert.ok(at <= 15 && at > 0 && text[at - 1] === " ", String(at));
  assert.ok(L.estimateWord(text, 0, 1000, 2) > at, "faster speech moves further");
  assert.ok(L.estimateWord(text, 0, 60000, 1, 20) <= 20, "never past the chunk");
  assert.equal(L.estimateWord(text, 11, 0, 1), 11, "re-syncs from the last real word");
});

test("text alignment survives <br>, collapsed spaces, soft hyphens and extra page text", () => {
  const page = (s) => s.replace(/[\s­]/g, "").toLowerCase();
  const para = "Line one ends. Line two starts here.";
  // The page has no space at a <br>, a hidden label in the middle, and different case.
  const dom = page("Line one ends.Line two (opens in new window) starts HERE.");
  const map = L.alignText(para, dom);
  assert.ok(map);
  const [a, b] = L.alignedSpan(map, para.indexOf("starts"), para.indexOf("starts") + 6);
  assert.equal(dom.slice(a, b), "starts");
  const [c, d] = L.alignedSpan(map, 0, para.indexOf(".") + 1);
  assert.equal(dom.slice(c, d), "lineoneends.");
  assert.ok(L.alignText("Hy­phen­ated word.", page("Hyphenated word.")));
  assert.equal(L.alignText("Completely different.", page("Nothing alike at all")), null);
});

test("skipped back matter takes no time and playback steps over it", () => {
  const item = { lengths: [99, 99, 99, 99], skips: [[2, 4]], index: 1, charIndex: 0 };
  assert.deepEqual(L.weightsOf(item), [99, 99, 0, 0]);
  assert.equal(L.progress(item).pct, 50);
  assert.equal(Math.round(L.progress({ ...item, index: 0 }).duration), 13);
  assert.equal(L.nextReadable(item.skips, 2, 4), 4, "past the end means finished");
  assert.equal(L.nextReadable(item.skips, 2, 4, [2, 4]), 2, "unless you chose to play it");
  assert.equal(L.nextReadable([[0, 1]], 0, 4), 1);
  assert.deepEqual(L.locateIn([10, 0, 10], 15), { index: 2, charIndex: 4 });
  assert.equal(L.tocTimes([10, 0], [{ title: "Notes", index: 1, skip: true }])[0].at, null);
  assert.deepEqual(L.tocTicks([10, 10, 0], [{ title: "A", index: 1 }, { title: "Notes", index: 2, skip: true }]).length, 1);
  assert.equal(L.sectionTarget([{ title: "A", index: 0 }, { title: "Notes", index: 2, skip: true }], [10, 10, 10], 0, 0, 1), null);
});

test("minutes left is counted from characters without joining the text", () => {
  const ps = Array.from({ length: 10 }, () => "x".repeat(899));
  assert.equal(L.minutesLeft(ps, 0, 1), 10);          // 9,000 characters at 15 a second
  assert.equal(L.minutesLeft(ps, 5, 1), 5);
  assert.equal(L.minutesLeft(ps, 0, 2), 5);
  assert.equal(L.minutesLeft(ps, 10, 1), 0);
  assert.equal(L.minutesLeft(ps, 9, 1, 899), 1);      // one character left still rounds up
  // About the same as the old word count (165 words a minute) for ordinary prose.
  const prose = Array.from({ length: 40 }, () => "The quick brown fox jumps over the lazy dog near the river bank today. ".repeat(4).trim());
  const words = prose.join(" ").split(/\s+/).length / 165;
  assert.ok(Math.abs(L.minutesLeft(prose, 0, 1) - words) <= 2, `${L.minutesLeft(prose, 0, 1)} vs ${words}`);
  // A 2.3-million-character book stays fast.
  const big = Array.from({ length: 5000 }, () => "y".repeat(460));
  const t0 = Date.now();
  for (let i = 0; i < 50; i++) L.minutesLeft(big, 100, 1);
  assert.ok(Date.now() - t0 < 200);
});

test("finished web articles drop their text but keep their lengths; books are untouched", () => {
  const web = { id: "w", url: "https://a.com", paragraphs: ["abc", "defgh"], status: "done", updatedAt: 1 };
  const open = { id: "o", url: "https://b.com", paragraphs: ["x"], status: "next", updatedAt: 1 };
  const book = { id: "b", source: "file", lengths: [4, 5], status: "done", updatedAt: 1 };
  const [w, o, b] = L.prune([web, open, book]);
  assert.equal(w.paragraphs, undefined);
  assert.deepEqual(w.lengths, [3, 5]);
  assert.deepEqual(L.lengthsOf(w), [3, 5]);
  assert.equal(L.progress(w).duration, L.secondsFor(10));
  assert.deepEqual(o.paragraphs, ["x"]);
  assert.equal(b, book);
  // Reading it again brings the text back (and restarts it).
  const again = L.upsert([w], { url: "https://a.com", paragraphs: ["abc", "defgh"] }, 5);
  assert.deepEqual(again.item.paragraphs, ["abc", "defgh"]);
  assert.equal(again.item.status, "next");
});

test("each item keeps its own speed and voice, falling back to the global ones", () => {
  const prefs = { rate: 1.25, voices: { en: "Ava", vi: "HoaiMy" } };
  assert.deepEqual(L.itemPrefs(null, prefs, "en"), { rate: 1.25, voice: "Ava" });
  assert.deepEqual(L.itemPrefs({ rate: 2 }, prefs, "vi"), { rate: 2, voice: "HoaiMy" });
  assert.deepEqual(L.itemPrefs({ voice: "Andrew" }, prefs, "en"), { rate: 1.25, voice: "Andrew" });
  assert.deepEqual(L.itemPrefs({}, {}, "en"), { rate: 1, voice: null });
});

test("sleep timer counts down only while playing", () => {
  assert.equal(L.sleepTimer(0), null);
  assert.deepEqual(L.sleepTimer("chapter"), { kind: "chapter" });
  let t = L.sleepTimer(10, true, 1000);
  assert.equal(L.sleepLeft(t, 1000), 600000);
  assert.equal(L.sleepLeft(t, 61000), 540000);
  t = L.sleepRun(t, false, 61000);                 // paused after a minute
  assert.equal(L.sleepLeft(t, 999999), 540000);    // the clock stands still
  t = L.sleepRun(t, true, 1000000);
  assert.equal(L.sleepLeft(t, 1060000), 480000);
  assert.equal(L.sleepLeft(t, 99999999), 0);
  assert.equal(L.sleepLeft({ kind: "chapter" }), null);
  assert.deepEqual(L.SLEEP_CHOICES, [0, 10, 15, 30, 45, 60, "chapter"]);
});

test("a chapter ends at the next top-level contents entry", () => {
  const toc = [{ index: 0, level: 1 }, { index: 3, level: 2 }, { index: 5, level: 1 }, { index: 8, level: 1 }];
  assert.equal(L.chapterEnd(toc, 0, 10), 5);       // the sub-heading at 3 doesn't end chapter one
  assert.equal(L.chapterEnd(toc, 5, 10), 8);
  assert.equal(L.chapterEnd(toc, 9, 10), 10);
  assert.equal(L.chapterEnd([], 2, 10), 10);
  // Parts above chapters: inside a chapter, the next chapter ends it (not the next Part).
  const parts = [{ index: 0, level: 1 }, { index: 1, level: 2 }, { index: 4, level: 2 }, { index: 7, level: 1 }, { index: 8, level: 2 }];
  assert.equal(L.chapterEnd(parts, 2, 10), 4);
  assert.equal(L.chapterEnd(parts, 5, 10), 7);
  const weights = Array(10).fill(14);              // 15 characters each with the space: 1 s
  assert.equal(L.chapterLeft(weights, toc, 0, 0, 1), 5);
  assert.equal(L.chapterLeft(weights, toc, 6, 0, 2), 1);
  assert.equal(L.chapterLeft(weights, [{ index: 0 }], 0, 0, 1), null);
  assert.equal(L.chapterLeft([14, 14, 0, 14], [{ index: 0 }, { index: 3 }], 0, 0, 1), 2); // skipped parts take no time
});

test("listening time is counted per local day and per week from Monday", () => {
  const at = (d, h, m = 0) => new Date(2026, 9, d, h, m).getTime(); // October 2026; the 19th is a Monday
  let s = L.addListened(null, at(19, 10), at(19, 10, 30));
  s = L.addListened(s, at(20, 23, 50), at(21, 0, 10));             // across midnight
  s = L.addListened(s, at(18, 9), at(18, 10));                       // last Sunday: not this week
  assert.equal(s.days["2026-10-20"], 10 * 60000);
  assert.equal(s.days["2026-10-21"], 10 * 60000);
  const l = L.listened(s, at(21, 12));
  assert.equal(l.today, 600);
  assert.equal(l.week, 3000);
  assert.equal(L.listened(s, at(25, 20)).week, 3000);               // Sunday still counts Monday's
  assert.equal(L.listened(s, at(26, 8)).week, 0);                    // a new week
  const old = L.addListened(s, at(30, 9) + 40 * 86400000, at(30, 9) + 40 * 86400000 + 1000);
  assert.equal(old.days["2026-10-19"], undefined);                  // five weeks on, old days go
  assert.equal(L.dayKey(at(5, 1)), "2026-10-05");
});

test("Reader shortcuts", () => {
  const k = (key, mods = {}) => L.readerShortcut({ key, ...mods }, mods.paged ?? true);
  assert.equal(k("ArrowRight"), "nextPage");
  assert.equal(k("ArrowLeft"), "prevPage");
  assert.equal(k("ArrowRight", { paged: false }), null);
  assert.equal(k("ArrowLeft", { shiftKey: true }), "back");
  assert.equal(k("ArrowRight", { shiftKey: true, paged: false }), "forward");
  assert.equal(k("ArrowRight", { altKey: true }), "nextChapter");
  assert.equal(k("ArrowLeft", { altKey: true }), "prevChapter");
  assert.equal(k(" "), "toggle");
  assert.equal(k("b"), "bookmark");
  assert.equal(k("C"), "contents");
  assert.equal(k("c", { metaKey: true }), null);   // ⌘C still copies
  assert.equal(k("b", { ctrlKey: true }), null);
  assert.equal(k("?"), "help");
  assert.equal(k("Escape"), "close");
  assert.equal(k("x"), null);
});

test("an article read again keeps its own speed and voice", () => {
  let { queue, item } = L.upsert([], { url: "https://a.com/x", paragraphs: ["p"] }, 1);
  queue = L.update(queue, item.id, { rate: 1.5, voice: "Andrew" }, 2);
  const again = L.upsert(queue, { url: "https://a.com/x", paragraphs: ["p"] }, 3);
  assert.equal(again.item.rate, 1.5);
  assert.equal(again.item.voice, "Andrew");
  assert.equal(L.upsert([], { url: "https://b.com", paragraphs: ["p"] }).item.rate, undefined);
});

test("prune keeps every finished book; only finished articles are trimmed", () => {
  const items = [];
  for (let i = 0; i < 40; i++) items.push({ id: "a" + i, status: "done", updatedAt: i, paragraphs: ["x"] });
  for (let i = 0; i < 5; i++) items.push({ id: "b" + i, status: "done", source: "file", updatedAt: i, lengths: [1] });
  const kept = L.prune(items);
  assert.equal(kept.filter((q) => q.source === "file").length, 5);
  assert.equal(kept.filter((q) => q.source !== "file").length, 30);
});

// ── My books shelf and Recently removed ──
const shelfBook = (id, extra = {}) => ({ id, source: "file", kind: "epub", fileKey: `${id}.epub|10|1`, title: `Book ${id}`, author: "A", lengths: [100, 100, 100, 100], toc: [], skips: [],
  index: 0, charIndex: 0, bookmarks: [], status: "next", addedAt: 1, updatedAt: 1, ...extra });
const shelfWeb = (id, extra = {}) => ({ id, url: `https://e.com/${id}`, title: id, paragraphs: ["One.", "Two."], index: 0, status: "next", addedAt: 1, updatedAt: 1, ...extra });

test("shelf: books only, most recently used first, finished ones included; articles are the rest", () => {
  const q = [shelfWeb("w1"), shelfBook("a", { updatedAt: 5 }), shelfBook("b", { updatedAt: 9, status: "done" }), shelfWeb("w2", { status: "done" }), shelfBook("c", { updatedAt: 7 })];
  assert.deepEqual(L.shelf(q).map((i) => i.id), ["b", "c", "a"]);
  assert.deepEqual(L.articles(q).map((i) => i.id), ["w1", "w2"]);
  assert.deepEqual(L.shelf(null), []);
  assert.deepEqual(L.articles(undefined), []);
});

test("shelf: your own order wins over recent use; a book not in it comes first; unknown ids are ignored", () => {
  const q = [shelfBook("a", { updatedAt: 5 }), shelfBook("b", { updatedAt: 9 }), shelfBook("c", { updatedAt: 7 }), shelfWeb("w1")];
  assert.deepEqual(L.shelf(q, ["a", "b", "c"]).map((i) => i.id), ["a", "b", "c"]);
  assert.deepEqual(L.shelf(q, ["c", "gone", "a"]).map((i) => i.id), ["b", "c", "a"]);
  assert.deepEqual(L.shelf(q, []).map((i) => i.id), ["b", "c", "a"]);
  assert.deepEqual(L.shelf(q, null).map((i) => i.id), ["b", "c", "a"]);
});

test("moveOnShelf: in front of another book, to the end, or nowhere", () => {
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(L.moveOnShelf(ids, "d", "a"), ["d", "a", "b", "c"]);
  assert.deepEqual(L.moveOnShelf(ids, "a", "c"), ["b", "a", "c", "d"]);
  assert.deepEqual(L.moveOnShelf(ids, "a", null), ["b", "c", "d", "a"]);
  assert.deepEqual(L.moveOnShelf(ids, "b", "b"), ids);
  assert.deepEqual(L.moveOnShelf(ids, "x", "a"), ids);
  assert.deepEqual(ids, ["a", "b", "c", "d"]);
});

test("shelfMeta: Finished, % and time left, or the length when not started", () => {
  assert.equal(L.shelfMeta(shelfBook("a", { status: "done", index: 3 })), "Finished");
  assert.equal(L.shelfMeta(shelfBook("a", { lengths: Array(100).fill(900), index: 50 })), "50% · 50 min left");
  assert.equal(L.shelfMeta(shelfBook("a", { lengths: Array(100).fill(900) })), "1 h 40 min");
  assert.equal(L.shelfMeta(shelfBook("a", { lengths: Array(100).fill(900), index: 50 }), 2), "50% · 25 min left");
});

test("coverTone is stable per title and within range", () => {
  assert.equal(L.coverTone("Napoleon"), L.coverTone("Napoleon"));
  for (const t of ["", "A", "Napoleon", "Sách tiếng Việt", "x".repeat(500)]) { const n = L.coverTone(t); assert.ok(Number.isInteger(n) && n >= 0 && n < 6, `${t}: ${n}`); }
  assert.ok(new Set(["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"].map((t) => L.coverTone(t))).size > 1);
});

test("removeToBin moves a book with everything it had; articles aren't binned", () => {
  const book = shelfBook("a", { index: 2, charIndex: 17, bookmarks: [{ id: "b1", index: 1, charIndex: 0, snippet: "x" }], rate: 1.5, voice: "Ava" });
  const q = [shelfWeb("w"), book, shelfBook("c")];
  const r = L.removeToBin(q, [], "a", 1000);
  assert.deepEqual(r.queue.map((i) => i.id), ["w", "c"]);
  assert.deepEqual(r.removed, [{ id: "a", item: book, at: 1, removedAt: 1000 }]);
  assert.equal(L.removeToBin(q, [], "w", 1000), null);
  assert.equal(L.removeToBin(q, [], "missing", 1000), null);
  // Newest first; the same id is never listed twice.
  const r2 = L.removeToBin(r.queue, r.removed, "c", 2000);
  assert.deepEqual(r2.removed.map((e) => e.id), ["c", "a"]);
  assert.deepEqual(L.removeToBin([book], [{ id: "a", item: book, at: 0, removedAt: 1 }], "a", 5).removed.length, 1);
});

test("restoreFromBin puts the item back exactly, at its old place", () => {
  const book = shelfBook("a", { index: 2, charIndex: 17, bookmarks: [{ id: "b1" }], rate: 1.5, voice: "Ava", updatedAt: 42 });
  const q = [shelfWeb("w"), book, shelfBook("c")];
  const { queue, removed } = L.removeToBin(q, [], "a", 1000);
  const back = L.restoreFromBin(queue, removed, "a");
  assert.deepEqual(back.queue, q);
  assert.deepEqual(back.removed, []);
  assert.equal(back.item, book);
  assert.equal(back.duplicate, false);
  // The queue shrank meanwhile: it goes at the end.
  assert.deepEqual(L.restoreFromBin([], removed, "a").queue.map((i) => i.id), ["a"]);
  assert.equal(L.restoreFromBin(queue, removed, "nope"), null);
  assert.equal(L.restoreFromBin(queue, null, "a"), null);
});

test("restoreFromBin: a copy of the same file already on the shelf wins", () => {
  const old = shelfBook("a");
  const again = { ...shelfBook("new"), fileKey: old.fileKey };
  const back = L.restoreFromBin([again], [{ id: "a", item: old, at: 0, removedAt: 1 }], "a");
  assert.equal(back.duplicate, true);
  assert.equal(back.item, again);
  assert.deepEqual(back.queue, [again]);
  assert.deepEqual(back.removed, []);
});

test("purgeBin drops entries older than 30 days; binDaysLeft counts down", () => {
  const day = 86400000, now = 100 * day;
  const removed = [{ id: "new", removedAt: now - day }, { id: "edge", removedAt: now - 30 * day }, { id: "old", removedAt: now - 45 * day }, { id: "recent", removedAt: now - 29.9 * day }];
  const { keep, expired } = L.purgeBin(removed, now);
  assert.deepEqual(keep.map((r) => r.id), ["new", "recent"]);
  assert.deepEqual(expired.map((r) => r.id), ["edge", "old"]);
  assert.deepEqual(L.purgeBin(null, now), { keep: [], expired: [] });
  assert.equal(L.REMOVED_DAYS, 30);
  assert.equal(L.binDaysLeft({ removedAt: now }, now), 30);
  assert.equal(L.binDaysLeft({ removedAt: now - day }, now), 29);
  assert.equal(L.binDaysLeft({ removedAt: now - 29.5 * day }, now), 1);
  assert.equal(L.binDaysLeft({ removedAt: now - 40 * day }, now), 1);
});

test("binEntryFor finds a removed book by its file", () => {
  const removed = [{ id: "a", item: shelfBook("a"), at: 0, removedAt: 1 }];
  assert.equal(L.binEntryFor(removed, "a.epub|10|1").id, "a");
  assert.equal(L.binEntryFor(removed, "b.epub|10|1"), null);
  assert.equal(L.binEntryFor(removed, ""), null);
  assert.equal(L.binEntryFor(null, "a.epub|10|1"), null);
});

test("finished books stay in the queue through prune, and on the shelf as Finished", () => {
  const books = Array.from({ length: 40 }, (_, i) => shelfBook(`b${i}`, { status: "done", updatedAt: i }));
  const kept = L.prune(books);
  assert.equal(kept.length, 40);
  assert.equal(L.shelf(kept).length, 40);
  assert.ok(L.shelf(kept).every((b) => L.shelfMeta(b) === "Finished"));
});

test("re-opening a book that has no cover yet adds it, keeping the place", () => {
  const queue = [{ id: "b1", source: "file", fileKey: "nap|1|2", title: "Napoleon", cover: "", index: 120, charIndex: 40, bookmarks: [{ index: 3 }] }];
  const r = L.addBook(queue, { fileKey: "nap|1|2", cover: "OEBPS/cover.jpg" });
  assert.equal(r.existing, true);
  assert.equal(r.changed, true);
  assert.equal(r.item.cover, "OEBPS/cover.jpg");
  assert.equal(r.item.index, 120);
  assert.equal(r.item.bookmarks.length, 1);
  // Already has a cover: nothing changes.
  assert.equal(L.addBook(r.queue, { fileKey: "nap|1|2", cover: "other.jpg" }).changed, undefined);
});

test("the seek bar's hover label: the section at a point of the bar, skipped back matter left out", () => {
  const weights = [99, 99, 99, 99, 0, 0];
  const toc = [{ title: "One", index: 0 }, { title: "Two", index: 2 }, { title: "Notes", index: 4, skip: true }];
  assert.equal(L.sectionAtFraction(weights, toc, 0.1).title, "One");
  assert.equal(L.sectionAtFraction(weights, toc, 0.6).title, "Two");
  assert.equal(L.sectionAtFraction(weights, toc, 1).title, "Two");
  assert.equal(L.sectionAtFraction(weights, [], 0.5), null);
  assert.equal(L.sectionAtFraction([], toc, 0.5), null);
});

test("continue where you left off: the most recently used started, unfinished item", () => {
  const item = (id, index, updatedAt, status = "next") => ({ id, paragraphs: ["a".repeat(50), "b".repeat(50)], index, charIndex: 0, status, updatedAt });
  assert.equal(L.resumeCandidate([]), null);
  assert.equal(L.resumeCandidate([item("new", 0, 9)]), null); // not started
  assert.equal(L.resumeCandidate([item("a", 1, 3), item("b", 1, 7), item("done", 1, 9, "done")]).id, "b");
  const book = { id: "bk", source: "file", lengths: [100, 100], index: 1, charIndex: 0, status: "next", updatedAt: 8 };
  assert.equal(L.resumeCandidate([item("a", 1, 3), book]).id, "bk");
});

// ── Archived books ──
test("archive: only a book gains archivedAt; everything else on the item stays, updatedAt too", () => {
  const marks = [{ id: "b1", index: 2, charIndex: 0 }];
  const q = [shelfBook("a", { updatedAt: 5, index: 2, charIndex: 7, bookmarks: marks, rate: 1.5, voice: "V", highlights: 3 }), shelfWeb("w1")];
  const next = L.archive(q, "a", 1000);
  const a = next.find((i) => i.id === "a");
  assert.equal(a.archivedAt, 1000);
  assert.deepEqual({ ...a, archivedAt: undefined }, { ...q[0], archivedAt: undefined });
  assert.equal(L.archive(q, "w1"), null, "articles aren't archived");
  assert.equal(L.archive(next, "a"), null, "already archived");
  assert.equal(L.archive(q, "nope"), null);
  assert.equal(next.length, q.length, "nothing leaves the queue");
});

test("unarchive: the field goes, nothing else changes; null when not archived", () => {
  const q = L.archive([shelfBook("a", { updatedAt: 5, index: 3 })], "a", 9);
  const back = L.unarchive(q, "a");
  assert.equal("archivedAt" in back[0], false);
  assert.deepEqual(back[0], shelfBook("a", { updatedAt: 5, index: 3 }));
  assert.equal(L.unarchive(back, "a"), null);
});

test("archived books leave the shelf and the Resume card, and list newest archived first", () => {
  const q = [shelfBook("a", { updatedAt: 9, index: 2 }), shelfBook("b", { updatedAt: 5, archivedAt: 100, index: 2 }), shelfBook("c", { updatedAt: 7, archivedAt: 200, status: "done" })];
  assert.deepEqual(L.shelf(q).map((i) => i.id), ["a"]);
  assert.deepEqual(L.shelf(q, ["c", "b", "a"]).map((i) => i.id), ["a"]);
  assert.deepEqual(L.archived(q).map((i) => i.id), ["c", "b"]);
  assert.equal(L.resumeCandidate([shelfBook("b", { updatedAt: 5, archivedAt: 100, index: 2 })]), null);
  assert.equal(L.resumeCandidate(q).id, "a");
  assert.ok(L.isArchived(q[1]) && !L.isArchived(q[0]) && !L.isArchived(null));
});

test("archivedMeta: Finished, or how far you got", () => {
  assert.equal(L.archivedMeta(shelfBook("a", { status: "done" })), "Finished");
  assert.equal(L.archivedMeta(shelfBook("a", { index: 2 })), "50%");
  assert.equal(L.archivedMeta(shelfBook("a")), "0%");
});

test("keepHidden: a drag keeps archived books' places in the saved order", () => {
  // Order was a b c d; b is archived; the shelf (a c d) is dragged to d a c.
  assert.deepEqual(L.keepHidden(["d", "a", "c"], ["a", "b", "c", "d"]), ["d", "b", "a", "c"]);
  assert.deepEqual(L.keepHidden(["a", "c"], null), ["a", "c"]);
  assert.deepEqual(L.keepHidden(["a"], ["a", "x", "y"]), ["a", "x", "y"]);
  // Unarchived: back where it stood.
  const q = [shelfBook("a"), shelfBook("b"), shelfBook("c"), shelfBook("d")];
  assert.deepEqual(L.shelf(q, ["d", "b", "a", "c"]).map((i) => i.id), ["d", "b", "a", "c"]);
});

test("newlyFinished: books on the shelf whose status just turned done", () => {
  const before = new Map([["a", "next"], ["b", "done"], ["c", "next"], ["w", "next"]]);
  const q = [shelfBook("a", { status: "done" }), shelfBook("b", { status: "done" }), shelfBook("c", { status: "done", archivedAt: 1 }), shelfBook("n", { status: "done" }), shelfWeb("w", { status: "done" })];
  assert.deepEqual(L.newlyFinished(before, q).map((i) => i.id), ["a"]);
  assert.deepEqual(L.newlyFinished(null, q), []);
});

test("archived items survive prune, remove/restore keeps them archived", () => {
  const q = [shelfBook("a", { archivedAt: 5, status: "done" })];
  assert.equal(L.prune(q)[0].archivedAt, 5);
  const moved = L.removeToBin(q, [], "a", 10);
  const back = L.restoreFromBin(moved.queue, moved.removed, "a");
  assert.equal(back.queue[0].archivedAt, 5);
});

// ── Sorting My books ──
test("sortShelf: My order is the input; each sort orders a copy, ties keep the input order", () => {
  const q = [shelfBook("a", { title: "Zeta", author: "Bao", updatedAt: 3, addedAt: 10, index: 1 }), shelfBook("b", { title: "alpha", author: "", updatedAt: 9, addedAt: 30, status: "done" }),
    shelfBook("c", { title: "Mid", author: "an", updatedAt: 5, addedAt: 20, index: 3 }), shelfBook("d", { title: "", author: "Bao", updatedAt: 5, addedAt: 20 })];
  const ids = (sort) => L.sortShelf(q, sort).map((i) => i.id).join("");
  assert.equal(ids("mine"), "abcd");
  assert.equal(ids("nonsense"), "abcd");
  assert.equal(ids("recent"), "bcda", "c and d tie: input order");
  assert.equal(ids("title"), "bcad", "case-insensitive; no title last");
  assert.equal(ids("author"), "cadb", "same author → by title (Zeta before untitled); no author last");
  assert.equal(ids("progress"), "cadb", "most read first, not started after, Finished last");
  assert.equal(ids("added"), "bcda");
  assert.equal(q.map((i) => i.id).join(""), "abcd", "the input isn't changed");
  assert.equal(L.shelfSortOf("title"), "title");
  assert.equal(L.shelfSortOf(undefined), "mine");
  assert.equal(L.SHELF_SORT_LABELS.progress, "Progress");
});

test("sortShelf: accents and Vietnamese letters sort like a reader expects; numbers as numbers", () => {
  const titles = ["Đường xưa mây trắng", "Ánh sáng", "Book 10", "an toàn", "Book 2", "Dế mèn", "Bình minh"];
  const q = titles.map((t, i) => shelfBook(`t${i}`, { title: t }));
  const got = L.sortShelf(q, "title", "vi").map((i) => i.title);
  assert.deepEqual(got.slice(0, 2).map((t) => t.toLowerCase()).sort(), ["an toàn", "ánh sáng"]);
  assert.ok(got.indexOf("Book 2") < got.indexOf("Book 10"));
  assert.ok(got.indexOf("Dế mèn") < got.indexOf("Đường xưa mây trắng"), "Đ after D in Vietnamese");
  assert.ok(got.indexOf("Bình minh") < got.indexOf("Dế mèn"));
});

test("a place: one stored in the future doesn't block new ones; one read before the finish is dropped, rereading isn't", () => {
  const now = Date.now();
  const queue = (more) => [{ id: "a", status: "next", index: 3, charIndex: 0, lengths: Array(20).fill(50), updatedAt: 1, ...more }];
  const place = (q, at) => L.place(q, "a", { index: 9, charIndex: 2, at, count: 20 });
  assert.equal(place(queue({ placeAt: now + 3600e3 }), now)[0].index, 9);
  assert.equal(place(queue({ placeAt: now - 1000 }), now - 2000), null);
  const done = L.markRead(queue({}), "a", now - 1000);
  assert.equal(place(done, now - 1500), null);
  assert.deepEqual([place(done, now)[0].index, place(done, now)[0].status], [9, "done"]);
});

test("an article finished while the clock was ahead can be read again", () => {
  const now = Date.now();
  const done = L.markRead([{ id: "a", status: "next", index: 3, charIndex: 0, lengths: Array(20).fill(50), updatedAt: 1 }], "a", now + 3600e3);
  assert.equal(L.place(done, "a", { index: 2, charIndex: 0, at: now, count: 20 })[0].index, 2);
});
