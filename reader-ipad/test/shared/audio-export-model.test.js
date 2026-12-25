// Copied from edge-sidebar/audio-export-model.test.js by scripts/sync-shared.mjs. Don't edit here.
const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("../../app/shared/audio-export-model.js");

test("Edge voices map to the same Azure voices", () => {
  assert.equal(A.azureVoice("Microsoft AvaMultilingual Online (Natural) - English (United States)", "en-US"), "en-US-AvaMultilingualNeural");
  assert.equal(A.azureVoice("Microsoft Andrew Online (Natural) - English (United States)", "en-US"), "en-US-AndrewNeural");
  assert.equal(A.azureVoice("Microsoft HoaiMy Online (Natural) - Vietnamese (Vietnam)", "vi-VN"), "vi-VN-HoaiMyNeural");
  assert.equal(A.azureVoice("Microsoft Hoài My Online (Natural) - Vietnamese (Vietnam)", "vi-VN"), "vi-VN-HoaiMyNeural");
  assert.equal(A.azureVoice("Samantha", "en-US", "en"), "en-US-AvaMultilingualNeural");
  assert.equal(A.azureVoice("", "", "vi"), "vi-VN-HoaiMyNeural");
});

test("SSML escapes text and carries voice, language and speed", () => {
  const xml = A.ssml(['Tom & Jerry said "hi" <now>'], "vi-VN-HoaiMyNeural", 1.25);
  assert.match(xml, /xml:lang="vi-VN"/);
  assert.match(xml, /<voice name="vi-VN-HoaiMyNeural">/);
  assert.match(xml, /<prosody rate="\+25%">/);
  assert.match(xml, /<p>Tom &amp; Jerry said &quot;hi&quot; &lt;now&gt;<\/p>/);
  assert.equal(A.ratePercent(0.75), "-25%");
  assert.equal(A.ratePercent(1), "+0%");
});

test("batches keep order and size; long paragraphs split at sentences", () => {
  const paragraphs = ["a".repeat(1000), "b".repeat(1500), "c".repeat(800), "", "d".repeat(200)];
  const groups = A.batches(paragraphs, 3000);
  assert.deepEqual(groups.map((g) => g.map((p) => p[0]).join("")), ["ab", "cd"]);
  const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} goes here.`).join(" ");
  const parts = A.splitLong(long, 300);
  assert.ok(parts.every((p) => p.length <= 300));
  assert.ok(parts.every((p) => p.endsWith(".")));
  assert.equal(parts.join(" "), long);
});

test("file names are safe and dated", () => {
  assert.equal(A.fileName('Why: "AI" / agents?', new Date("2026-10-17T10:00:00Z")), "Why AI agents (2026-10-17).mp3");
  assert.equal(A.fileName("...", new Date("2026-10-17T10:00:00Z")), "Article (2026-10-17).mp3");
});

test("regions are validated and errors are plain", () => {
  assert.ok(A.validRegion("eastus"));
  assert.ok(!A.validRegion("east us"));
  assert.ok(!A.validRegion("evil.com/x"));
  assert.equal(A.endpoint("eastus"), "https://eastus.tts.speech.microsoft.com/cognitiveservices/v1");
  assert.match(A.errorMessage(401), /key/);
  assert.ok(A.retryable(429) && A.retryable(503) && !A.retryable(401));
});

test("OpenRouter: speech models with voices, the default first", () => {
  const models = A.speechModels([
    { id: "fish-audio/s1", name: "S1", supported_voices: null },
    { id: "x-ai/grok-voice-tts-1.0", name: "Grok Voice", supported_voices: ["eve", "ara"], pricing: { prompt: "0.000015" } },
    { id: "microsoft/mai-voice-2.1-flash", name: "MAI Voice 2.1 Flash", supported_voices: ["en-US-Harper:MAI-Voice-2.1-Flash", "vi-VN-Harper:MAI-Voice-2.1-Flash"], pricing: { prompt: "0.000015" } },
  ]);
  assert.deepEqual(models.map((m) => m.id), ["microsoft/mai-voice-2.1-flash", "x-ai/grok-voice-tts-1.0"]);
  assert.equal(models[0].perMillion, 15);
  assert.equal(A.orVoiceLabel("en-US-Harper:MAI-Voice-2.1-Flash"), "Harper · en-US");
  assert.equal(A.orVoiceLabel("eve"), "eve");
});

test("OpenRouter: the voice follows the article's language when the speaker exists", () => {
  const voices = ["en-US-Harper:MAI-Voice-2.1-Flash", "en-US-Olivia:MAI-Voice-2.1-Flash", "vi-VN-Harper:MAI-Voice-2.1-Flash", "vi-VN-Grant:MAI-Voice-2.1-Flash"];
  assert.equal(A.voiceForLang(voices, "en-US-Harper:MAI-Voice-2.1-Flash", "vi"), "vi-VN-Harper:MAI-Voice-2.1-Flash");
  assert.equal(A.voiceForLang(voices, "en-US-Olivia:MAI-Voice-2.1-Flash", "vi"), "vi-VN-Harper:MAI-Voice-2.1-Flash");
  assert.equal(A.voiceForLang(voices, "en-US-Olivia:MAI-Voice-2.1-Flash", "en"), "en-US-Olivia:MAI-Voice-2.1-Flash");
  assert.equal(A.voiceForLang(["eve", "ara"], "ara", "vi"), "ara");
  assert.equal(A.voiceForLang(["eve"], "gone", "en"), "eve");
});

test("OpenRouter: text batches and errors", () => {
  assert.deepEqual(A.textBatches(["a".repeat(10), "b".repeat(10)], 3000), ["a".repeat(10) + "\n\n" + "b".repeat(10)]);
  assert.match(A.orErrorMessage(402), /credits/);
  assert.match(A.orErrorMessage(400, "voice not found"), /voice not found/);
});

test("estimate: cost, length and size before downloading", () => {
  // The Odyssey: ~195k characters, $15 per million → about $2.93 and 3 h 17 min at 1×.
  const e = A.estimate(195000, 15, 1);
  assert.ok(Math.abs(e.cost - 2.925) < 0.001);
  assert.ok(Math.abs(e.seconds / 3600 - 3.28) < 0.05);
  assert.equal(A.describeEstimate(e), "$2.92 · 3 h 17 min · 71 MB");
  // 1.3× is shorter (and smaller) for the same price.
  assert.equal(A.describeEstimate(A.estimate(195000, 15, 1.3)), "$2.92 · 2 h 32 min · 55 MB");
  assert.equal(A.describeEstimate(A.estimate(900, 15, 1)), "$0.01 · 1 min · 1 MB");
  assert.equal(A.describeEstimate(A.estimate(2100000, 15, 1.3)), "$32 · 27 h 12 min · 587 MB");
  assert.equal(A.describeEstimate(A.estimate(5000, null, 1)), "5 min · 2 MB");
});

test("chapters: top-level sections, back matter left out, an untitled opening kept", () => {
  const toc = [
    { title: "Introduction", index: 3, level: 1 }, { title: "1", index: 10, level: 1 }, { title: "A battle", index: 12, level: 2 },
    { title: "2", index: 20, level: 1 }, { title: "Notes", index: 30, level: 1, skip: true },
  ];
  const chapters = A.chapterRanges(toc, 40, [[30, 40]]);
  assert.deepEqual(chapters.map((c) => [c.title, c.start, c.end, c.number]),
    [["Opening", 0, 3, 1], ["Introduction", 3, 10, 2], ["1", 10, 20, 3], ["2", 20, 30, 4]]);
  assert.deepEqual(A.chapterRanges([], 10), []);
  // A short untitled start (a title page) isn't a chapter of its own.
  assert.equal(A.chapterRanges([{ title: "One", index: 2, level: 1 }], 10)[0].title, "One");
});

test("chapter file names sort in order", () => {
  assert.equal(A.chapterFileName("Napoleon", 5, "The Retreat: from Moscow", 33), "Napoleon – 05 – The Retreat from Moscow.mp3");
  assert.equal(A.chapterFileName("Napoleon", 5, "5", 33), "Napoleon – 05.mp3");
  assert.equal(A.chapterFileName("War and Peace", 7, "Book One", 365), "War and Peace – 007 – Book One.mp3");
});
