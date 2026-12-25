// Copywork's Craft notes (CraftModel): the local rules, reading the model's reply into annotations,
// the request, picking a model from OpenRouter's list, and the cost.
const test = require("node:test");
const assert = require("node:assert/strict");
const K = require("./craft-model.js");

const types = (items) => items.map((a) => a.type);
const find = (items, type) => items.filter((a) => a.type === type).map((a) => a.quote);

test("local: lists of three, three short sentences, parallel openings", () => {
  const t = "It was faster, cheaper, and better. We shall fight on the beaches, we shall fight on the hills. I came. I saw. I conquered.";
  const items = K.local(t);
  assert.deepEqual(find(items, "tricolon"), ["It was faster, cheaper, and better", "I came. I saw. I conquered."]);
  assert.deepEqual(find(items, "parallelism"), ["We shall fight on the beaches, we shall fight on the hills"]);
  assert.match(items.find((a) => a.type === "parallelism").note, /“We shall”/);
  for (const a of items) assert.equal(t.slice(a.start, a.end), a.quote);
  assert.ok(items.every((a) => a.source === "local" && a.note));
});

test("local: antithesis, long–short rhythm, fragments, questions, open loops", () => {
  const t = "It was not luck but nerve. The engines roared all night while the crowd waited outside the gates for hours on end without any news at all. Then silence. Why does it matter? Here’s why: nobody expected it.";
  const items = K.local(t);
  assert.deepEqual(find(items, "antithesis"), ["not luck but nerve"]);
  assert.deepEqual(find(items, "rhythm"), ["Then silence."]);
  assert.deepEqual(find(items, "question"), ["Why does it matter?"]);
  assert.deepEqual(find(items, "openLoop"), ["Here’s why"]);
  assert.ok(types(items).includes("powerVerb"));
  assert.deepEqual(find(items, "tricolon"), []); // "Then silence. Why…? Here’s why: …" is no staccato
  // A fragment that isn't after a long sentence; "I came." has a subject, so it isn't one.
  assert.deepEqual(find(K.local("The door opened into the dark hall. Silence."), "fragment"), ["Silence."]);
  assert.deepEqual(find(K.local("It rained. I came."), "fragment"), []);
  // A staccato of three very short sentences is one tricolon (not three fragments).
  const stac = K.local("He waited. Silence. Nothing.");
  assert.deepEqual([find(stac, "tricolon"), find(stac, "fragment")], [["He waited. Silence. Nothing."], []]);
});

test("local: specific numbers, sensory words, strong verbs (their forms), talking to “you”", () => {
  const t = "She paid $4.5 million in 1997 and 40% more later. The cold, damp air stung. He seized it, gripped it, and hurled it. You know the rest.";
  const items = K.local(t);
  assert.deepEqual(find(items, "specificity"), ["$4.5 million", "1997", "40%"]);
  assert.ok(find(items, "sensory").includes("cold"));
  assert.deepEqual(find(items, "powerVerb"), ["stung", "seized", "gripped"]); // two a sentence at most
  assert.deepEqual(find(items, "wordChoice"), ["You"]);
  assert.deepEqual(K.forms("grip").sort(), ["grip", "griped", "griping", "gripped", "gripping", "grips"].sort());
  assert.ok(K.forms("seize").includes("seizing") && K.forms("seize").includes("seized"));
});

test("local: nothing for an empty passage, at most MAX_ITEMS, in reading order", () => {
  assert.deepEqual(K.local(""), []);
  const long = Array(40).fill("He seized 1,200 gold coins? Not luck but nerve.").join(" ");
  const items = K.local(long);
  assert.ok(items.length <= K.MAX_ITEMS);
  for (let i = 1; i < items.length; i++) assert.ok(items[i].start >= items[i - 1].start);
});

test("parse: the model's JSON (in a fence, with text around it) placed in the passage; bad quotes dropped; types normalised", () => {
  const passage = "We shall fight on the beaches.\nThey’re “never” giving up — ever.";
  const reply = "Here you go:\n```json\n" + JSON.stringify({ items: [
    { type: "parallelism", quote: "We shall fight", note: "Repetition builds  momentum.\n" },
    { type: "Power Verb", quote: "fight", note: "Active." },
    { type: "alliteration", quote: "they're \"never\" giving up - ever", note: "Defiant." },
    { type: "phrase", quote: "not in the passage", note: "x" },
    { type: "question", note: "no quote" },
  ] }) + "\n```";
  const items = K.parse(reply, passage).items;
  assert.deepEqual(items.map((a) => [a.type, a.quote]), [["parallelism", "We shall fight"], ["powerVerb", "fight"], ["phrase", "They’re “never” giving up — ever"]]);
  assert.deepEqual(items.map((a) => a.device), ["parallelism", "powerVerb", "alliteration"]); // a version 1 reply: "type" read as the device
  assert.equal(items[0].note, "Repetition builds momentum.");
  for (const a of items) { assert.equal(passage.slice(a.start, a.end), a.quote); assert.equal(a.source, "model"); }
  assert.deepEqual(K.parse("not json", passage).items, []);
  assert.deepEqual(K.parse(JSON.stringify([{ type: "tricolon", quote: "beaches" }]), passage).items.map((a) => a.type), ["tricolon"]);
  assert.equal(K.typeOf("Long-short rhythm"), "rhythm");
  assert.equal(K.typeOf("open_loop"), "openLoop");
});

test("request: the chosen model, a JSON-only instruction with the passage and the allowed types; no grading", () => {
  const r = K.request("anthropic/claude-haiku-4.5", "Call me Ishmael.", { title: "Moby-Dick", author: "Melville" });
  assert.equal(r.model, "anthropic/claude-haiku-4.5");
  assert.equal(r.messages.length, 2);
  assert.match(r.messages[1].content, /Call me Ishmael\./);
  assert.match(r.messages[1].content, /Moby-Dick/);
  assert.match(r.messages[1].content, /anaphora \(.*tricolon .*powerVerb \(/s);
  assert.match(r.messages[1].content, /\[1\] Call me Ishmael\./);
  assert.match(r.messages[1].content, /"marks".*"frames".*"arc"/s);
  assert.match(r.messages[1].content, /Do not grade/);
  assert.ok(r.max_tokens <= 2000);
});

test("models: Claude Haiku first (newest first), the default when listed; prices; cost before and after", () => {
  const data = [
    { id: "openai/gpt-x", name: "GPT X", pricing: { prompt: "0.000002", completion: "0.000008" }, architecture: { output_modalities: ["text"] } },
    { id: "anthropic/claude-3.5-haiku", name: "Claude 3.5 Haiku", created: 100, pricing: { prompt: "0.0000008", completion: "0.000004" } },
    { id: "anthropic/claude-haiku-5", name: "Claude Haiku 5", created: 300, pricing: { prompt: "0.000001", completion: "0.000005" } },
    { id: "some/image-model", name: "Img", architecture: { output_modalities: ["image"] } },
  ];
  const list = K.textModels(data);
  assert.deepEqual(list.map((m) => m.id), ["anthropic/claude-haiku-5", "anthropic/claude-3.5-haiku", "openai/gpt-x"]);
  assert.equal(K.pick(list, ""), "anthropic/claude-haiku-5"); // the default isn't listed: the newest Haiku
  assert.equal(K.pick(list, "openai/gpt-x"), "openai/gpt-x");
  assert.equal(K.pick(list, "gone/model"), "anthropic/claude-haiku-5");
  assert.equal(K.pick([], "my/model"), "my/model");
  assert.equal(K.pick([{ id: K.DEFAULT_MODEL, created: 200 }, ...list], ""), "anthropic/claude-haiku-5"); // the newest Haiku, even when the pinned one is listed
  assert.equal(K.pick([], ""), K.DEFAULT_MODEL); // the list couldn't be read: the pinned id
  assert.deepEqual(K.priceOf(list, "openai/gpt-x"), { prompt: 0.000002, completion: 0.000008 });
  assert.deepEqual(K.priceOf(list, "nope"), K.FALLBACK_PRICE);
  const est = K.estimate("x".repeat(1200));
  assert.ok(est > 0.0005 && est < 0.01, String(est));
  assert.equal(K.cost({ prompt_tokens: 1000, completion_tokens: 200 }), 1000 * 0.000001 + 200 * 0.000005);
  assert.equal(K.cost({ cost: 0.0042, prompt_tokens: 1 }), 0.0042);
  assert.equal(K.cost(null), null);
  assert.deepEqual([K.costLabel(0.0004), K.costLabel(0.0034), K.costLabel(0.021)], ["under $0.001", "$0.0034", "$0.021"]);
  assert.match(K.errorText(401), /key/);
});

test("local: similes, contrast with “while”, and the sentence-length note (always something to show)", () => {
  const t = "Familiar words travel a fast and direct route, while rare words take a slower path that sounds them out first, much like a child who is still learning phonics at school.";
  const items = K.local(t);
  assert.deepEqual(find(items, "phrase"), ["much like a child who is still learning"]);
  assert.equal(items.find((a) => a.type === "phrase").device, "simile");
  assert.equal(find(items, "antithesis")[0].startsWith("Familiar words travel"), true);
  assert.match(items.find((a) => a.type === "rhythm").note, /^One 31-word sentence with 2 pauses/);
  assert.deepEqual(types(K.local("Plain words sit here.")), ["rhythm"]); // nothing else found: still one note
  assert.equal(K.modelLabel("anthropic/claude-haiku-4.5"), "Claude Haiku 4.5");
  assert.equal(K.modelLabel("openai/gpt-x"), "GPT X");
});

test("cacheKey differs by model and passage; legend counts types in order", () => {
  assert.notEqual(K.cacheKey("abc", "m1"), K.cacheKey("abc", "m2"));
  assert.notEqual(K.cacheKey("abc", "m1"), K.cacheKey("abd", "m1"));
  assert.equal(K.cacheKey("abc", "m1"), K.cacheKey("abc", "m1"));
  assert.deepEqual(K.legend([{ type: "powerVerb" }, { type: "tricolon" }, { type: "powerVerb" }]).map((g) => [g.type, g.count, g.group]), [["tricolon", 1, "structure"], ["powerVerb", 2, "word"]]);
});

// ── Version 2: devices, layers, frames, the arc, the rhythm ──
test("devices: every one has a label, a layer, a one-line hint and a legacy type; the 12 types are devices too", () => {
  assert.deepEqual(K.LAYERS.map((l) => l.key), ["structure", "sound", "figures", "word"]);
  for (const [k, d] of Object.entries(K.DEVICES)) {
    assert.ok(d.label && d.hint && !/\n/.test(d.hint) && d.hint.split(" ").length <= 16, k);
    assert.ok(K.LAYER_KEYS.includes(d.layer), k);
    assert.ok(K.TYPES[d.type], k);
  }
  for (const t of K.TYPE_KEYS) assert.ok(K.DEVICES[t], t);
  for (const l of K.LAYER_KEYS) assert.ok(K.DEVICE_KEYS.some((k) => K.DEVICES[k].layer === l), l);
  assert.deepEqual(["Rhetorical question", "anaphora", "Long-short rhythm", "rule of three", "litotes", "Symbolism"].map(K.deviceOf), ["question", "anaphora", "rhythm", "tricolon", "understatement", "phrase"]);
  assert.equal(K.typeOf("metaphor"), "phrase");
  assert.equal(K.typeOf("Anaphora"), "parallelism");
});

test("local: anaphora, epistrophe, polysyndeton, asyndeton, alliteration, each with its device and layer", () => {
  const t = "Government of the people, by the people, for the people. She sang and danced and laughed. We shall fight on the beaches, we shall fight on the hills. Bold brave builders break ground.";
  const items = K.local(t);
  const dev = (d) => items.filter((a) => a.device === d).map((a) => a.quote);
  assert.deepEqual(dev("epistrophe"), ["Government of the people, by the people, for the people"]);
  assert.deepEqual(dev("polysyndeton"), ["She sang and danced and laughed"]);
  assert.deepEqual(dev("anaphora"), ["We shall fight on the beaches, we shall fight on the hills"]);
  assert.deepEqual(dev("alliteration"), ["Bold brave builders break"]);
  assert.deepEqual(K.local("I came, I saw, I conquered.").filter((a) => a.device === "asyndeton").map((a) => a.quote), ["I came, I saw, I conquered"]);
  assert.deepEqual(K.local("It was faster, cheaper, and better.").filter((a) => a.device === "asyndeton"), []); // it has an "and"
  for (const a of items) { assert.equal(t.slice(a.start, a.end), a.quote); assert.equal(a.layer, K.DEVICES[a.device].layer); assert.equal(a.type, K.DEVICES[a.device].type); }
  assert.equal(items.find((a) => a.device === "alliteration").layer, "sound");
});

test("local frames: the small words and punctuation stay, the rest becomes slots by role; echoes share a slot", () => {
  const a = K.analyse("It was the best of times, it was the worst of times. It was not luck but nerve. It was faster, cheaper, and better. Plain words sit here.");
  assert.deepEqual(a.frames.map((f) => [f.sentence, f.frame, f.device]), [
    [0, "It was the [thing] of [detail], it was the [other thing] of [detail].", "epistrophe"],
    [1, "It was not [expected] but [surprise].", "antithesis"],
    [2, "It was [first], [second], and [third].", "tricolon"],
  ]);
  assert.deepEqual(a.frames[0].slots, ["thing", "detail", "other thing", "detail"]);
  assert.ok(a.frames.every((f) => f.source === "local"));
  assert.deepEqual(a.arc, []); // the arc needs the model
  assert.deepEqual(a.rhythm, [12, 6, 6, 4]);
  assert.equal(a.version, 2);
  assert.equal(K.localFrame("Paris Berlin London.", []), null); // nothing kept: not a frame
  assert.deepEqual(K.slots("Not [expected], but [surprise]."), ["expected", "surprise"]);
  assert.deepEqual(K.slots("no slot here"), []);
});

const PASSAGE = "It was the best of times, it was the worst of times. Nobody saw it coming. Then the money ran out, and the town went quiet.";
const full = {
  marks: [
    { d: "anaphora", s: 1, q: "it was the best of times, it was the worst", n: "Repeating the opening makes both halves land." },
    { d: "antithesis", s: 1, q: "best of times", n: "Opposites side by side." },
    { d: "metaphor", s: 3, q: "the town went quiet", n: "A town falling silent stands for its decline." },
    { d: "made-up device", s: 2, q: "Nobody saw it coming", n: "Odd device name." },
  ],
  frames: [
    { s: 1, f: "It was the [extreme] of [period], it was the [opposite extreme] of [period].", d: "antithesis" },
    { s: 3, f: "Then the [resource] ran out, and the [place] went [state].", d: "rhythm" },
  ],
  arc: [{ from: 1, to: 1, r: "hook", l: "the paradox" }, { from: 2, to: 2, r: "turn", l: "the surprise" }, { from: 3, to: 3, r: "payoff", l: "what it cost" }],
};

test("parse v2: marks with devices and layers, frames per sentence, the arc in passage offsets, the rhythm", () => {
  const a = K.parse(JSON.stringify(full), PASSAGE);
  assert.equal(a.version, 2);
  assert.equal(a.source, "model");
  assert.deepEqual(a.items.map((m) => [m.device, m.layer, m.quote]), [
    ["anaphora", "structure", "It was the best of times, it was the worst"],
    ["antithesis", "structure", "best of times"],
    ["phrase", "word", "Nobody saw it coming"],
    ["metaphor", "figures", "the town went quiet"],
  ]);
  for (const m of a.items) assert.equal(PASSAGE.slice(m.start, m.end), m.quote);
  assert.deepEqual(a.frames.map((f) => [f.sentence, f.slots, f.device]), [[0, ["extreme", "period", "opposite extreme", "period"], "antithesis"], [2, ["resource", "place", "state"], "rhythm"]]);
  assert.equal(PASSAGE.slice(a.frames[1].start, a.frames[1].end), "Then the money ran out, and the town went quiet.");
  assert.deepEqual(a.arc.map((p) => [p.role, p.label, PASSAGE.slice(p.start, p.end)]), [
    ["hook", "the paradox", "It was the best of times, it was the worst of times."], ["turn", "the surprise", "Nobody saw it coming."], ["payoff", "what it cost", "Then the money ran out, and the town went quiet."]]);
  assert.deepEqual(a.rhythm, [12, 4, 10]);
});

test("parse v2, bad replies: prose around the JSON, missing fields, frames that don't match, odd brackets", () => {
  const reply = "Sure! Here is the analysis:\n" + JSON.stringify({
    marks: [{ d: "anaphora" }, { q: "the worst of times" }, { d: "tricolon", q: "not in the passage" }, null, "text"],
    frames: [
      { s: 1, f: "It was the {extreme} of <period>, it was the [[opposite]] of [period]." },     // brackets mended
      { s: 2, f: "Everyone knew [it] was [coming]." },                                       // "Everyone knew" isn't in the sentence
      { s: 3, f: "[resource] [place] [state]" },                                              // no fixed word
      { s: 3, f: "Then the [ ] [Resource_Kind!] ran out, and the [place] went [state]]" }, // an empty slot and a stray bracket dropped
      { s: 3, f: "Then the [money] ran out, and the [place] went [state" },                 // the broken slot's word isn't in the sentence
      { s: 9, f: "No [such] sentence." },
      { f: "Missing [sentence]." },
    ],
  }) + "\nHope this helps.";
  const a = K.parse(reply, PASSAGE);
  assert.deepEqual(a.items.map((m) => [m.device, m.quote]), [["phrase", "the worst of times"]]); // no quote: dropped; no device: Striking phrase
  assert.deepEqual(a.frames.map((f) => [f.sentence, f.frame]), [
    [0, "It was the [extreme] of [period], it was the [opposite] of [period]."],
    [2, "Then the [resource kind] ran out, and the [place] went [state]"],
  ]);
  assert.deepEqual(a.arc, []); // none given
  assert.deepEqual(K.parse("", PASSAGE).items, []);
  assert.deepEqual(K.parse("{\"marks\": \"nope\", \"frames\": {}, \"arc\": 3}", PASSAGE), { version: 2, source: "model", items: [], frames: [], arc: [], rhythm: [12, 4, 10] });
});

test("parse v2, a reply cut off at the token limit: the complete entries are kept", () => {
  const whole = JSON.stringify(full);
  const cut = whole.slice(0, whole.indexOf('"metaphor"') + 30); // inside the third mark
  const a = K.parse("```json\n" + cut, PASSAGE);
  assert.deepEqual(a.items.map((m) => m.device), ["anaphora", "antithesis"]);
  assert.deepEqual(a.frames, []);
  const cut2 = whole.slice(0, whole.indexOf('"arc"') + 40); // inside the arc's first part
  const b = K.parse(cut2, PASSAGE);
  assert.equal(b.items.length, 4);
  assert.equal(b.frames.length, 2);
  assert.deepEqual(b.arc, []); // its first part wasn't complete
});

test("arc: overlaps and gaps are made to cover the passage once, in order; unknown roles dropped, synonyms read", () => {
  const spans = [[0, 10], [11, 20], [21, 30], [31, 40], [41, 50]];
  const arc = K.cleanArc([
    { from: 2, to: 3, r: "Claim", l: "the point" },
    { from: 3, to: 4, r: "evidence" },            // overlaps the claim: starts after it
    { from: 1, to: 1, r: "hook" },
    { from: 2, to: 2, r: "dance" },               // unknown role
    { s: [5, 5], role: "conclusion", l: "x".repeat(80) },
  ], spans);
  assert.deepEqual(arc.map((p) => [p.role, p.from, p.to, p.start, p.end]), [["hook", 0, 0, 0, 10], ["claim", 1, 2, 11, 30], ["proof", 3, 3, 31, 40], ["close", 4, 4, 41, 50]]);
  assert.equal(arc[2].label, "Proof"); // no label: the role's name
  assert.equal(arc[3].label.length, 40);
  // A gap is given to the part before it; the first part starts at the first sentence, the last ends at the last.
  assert.deepEqual(K.cleanArc([{ from: 2, to: 2, r: "hook" }, { from: 4, to: 4, r: "payoff" }], spans).map((p) => [p.from, p.to]), [[0, 2], [3, 4]]);
  assert.deepEqual(K.cleanArc([], spans), []);
  assert.deepEqual(K.cleanArc("nope", spans), []);
});

test("upgrade: a result cached before version 2 still loads, as version 1 (devices from types, no frames or arc)", () => {
  const old = { key: "k", model: "m", at: 1, cost: 0.002, items: [{ type: "parallelism", start: 0, end: 6, quote: "It was", note: "n", source: "model" }, { type: "powerVerb", start: 60, end: 64, quote: "went", note: "v", source: "model" }] };
  const a = K.upgrade(old, PASSAGE);
  assert.equal(a.version, 1);
  assert.deepEqual(a.items.map((m) => [m.type, m.device, m.layer]), [["parallelism", "parallelism", "structure"], ["powerVerb", "powerVerb", "word"]]);
  assert.deepEqual([a.frames, a.arc, a.rhythm], [[], [], [12, 4, 10]]);
  const v2 = K.upgrade({ version: 2, items: [{ type: "phrase", device: "metaphor", start: 0, end: 2 }], frames: [{ sentence: 0 }], arc: [] }, PASSAGE);
  assert.equal(v2.version, 2);
  assert.equal(v2.items[0].layer, "figures");
  assert.deepEqual(K.layerCounts(a.items).map((l) => [l.key, l.count]), [["structure", 1], ["sound", 0], ["figures", 0], ["word", 1]]);
});

test("the prompt: two frame examples, role-named slots, short notes, no grading; the estimate fits a 300-word passage", () => {
  const user = K.messages(PASSAGE)[1].content;
  assert.equal((user.match(/^Example: /gm) || []).length, 2);
  assert.match(user, /named by role/);
  assert.match(user, /at most 14 words/);
  assert.match(user, /Do not grade or rewrite the student's writing\./);
  assert.match(user, /\[3\] Then the money ran out/);
  const est = K.estimate("word ".repeat(300).trim() + ".");
  assert.ok(est > 0.003 && est < 0.009, String(est));
  assert.ok(K.request("", PASSAGE).max_tokens <= 2000);
});

test("frames over a run of sentences (to) and over parts of a long sentence (q); the strict fallbacks", () => {
  const P = "It was a pricing trick. Everyone called it a pricing trick. It was a time trick. He was not looking for genius. He was looking for the markup.";
  const run = K.parse(JSON.stringify({ frames: [
    { s: 2, to: 3, f: "Everyone called it a [surface] trick. It was a [real] trick.", d: "antithesis" },
    { s: 4, to: 5, f: "He was not looking for [expected thing]. He was looking for [real thing]." },
  ] }), P).frames;
  assert.deepEqual(run.map((f) => [f.sentence, f.to, P.slice(f.start, f.end)]), [
    [1, 2, "Everyone called it a pricing trick. It was a time trick."], [3, 4, "He was not looking for genius. He was looking for the markup."]]);
  // A `to` before `s`: read as one sentence. A run of more than three sentences: cut to three.
  const back = K.parse(JSON.stringify({ frames: [{ s: 5, to: 4, f: "He was looking for the [thing]." }] }), P).frames;
  assert.deepEqual(back.map((f) => [f.sentence, f.to, P.slice(f.start, f.end)]), [[4, undefined, "He was looking for the markup."]]);
  const long = K.parse(JSON.stringify({ frames: [{ s: 1, to: 9, f: "It was a [x] trick. Everyone called it a [x] trick. It was a [y] trick." }] }), P).frames;
  assert.deepEqual(long.map((f) => [f.sentence, f.to]), [[0, 2]]);
  // Overlapping: the second frame over sentence 3 is dropped (3 is already in the run 2–3). A sentence is in at most one run.
  const over = K.parse(JSON.stringify({ frames: [{ s: 2, to: 3, f: "Everyone called it a [surface] trick. It was a [real] trick." }, { s: 3, f: "It was a [real] trick." }, { s: 3, to: 4, f: "It was a [x] trick. He was not looking for [y]." }] }), P).frames;
  assert.equal(over.length, 1);
  // Parts of a long sentence by q; a q that isn't in the sentence is ignored (the whole sentence).
  const S = "We had everything before us, we had nothing before us, we were all going direct to Heaven, we were all going direct the other way.";
  const parts = K.parse(JSON.stringify({ frames: [
    { s: 1, q: "we had everything before us, we had nothing before us", f: "We had [claim] before us, we had [opposite] before us" },
    { s: 1, q: "we were all going direct to Heaven, we were all going direct the other way", f: "we were all going [direction] to [goal], we were all going [direction] the [opposite way]" },
    { s: 1, q: "we had everything", f: "we had [x]" },                               // overlaps the first: dropped
  ] }), S).frames;
  assert.deepEqual(parts.map((f) => S.slice(f.start, f.end)), ["We had everything before us, we had nothing before us", "we were all going direct to Heaven, we were all going direct the other way"]);
  const noQ = K.parse(JSON.stringify({ frames: [{ s: 1, q: "not in it", f: "We had [claim] before us, we had [opposite] before us, we were all going [a] to [b], we were all going [a] the [c]." }] }), S).frames;
  assert.deepEqual(noQ.map((f) => [f.start, f.end]), [[0, S.length]]);
  // Never more than MAX_FRAMES in all.
  const many = "A one. B one. C one. D one. E one. F one. G one. H one.";
  const lots = K.parse(JSON.stringify({ frames: Array.from({ length: 8 }, (_, i) => ({ s: i + 1, f: `${"ABCDEFGH"[i]} [n].` })) }), many).frames;
  assert.equal(lots.length, K.MAX_FRAMES);
  assert.equal(K.MAX_FRAMES, 6);
  // The prompt says so.
  const user = K.messages(P)[1].content;
  assert.match(user, /"to":<last sentence number>/);
  assert.match(user, /"q":"<the exact words that part frames>"/);
  assert.match(user, /Example over two sentences \("s":4,"to":5\)/);
});

test("model strings never index a table's prototype: constructor, toString, __proto__ are Striking phrase, and the reading can be saved (round 2 fix L1)", () => {
  const text = "It was the best of times. It was the worst of times.";
  const bad = ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"];
  for (const d of bad) {
    assert.equal(K.deviceOf(d), "phrase", d);
    assert.equal(K.typeOf(d), "phrase", d);
    assert.equal(K.layerOf(d), "word", d);
    assert.equal(K.mark({ type: d, device: d, start: 0, end: 2, quote: "It" }, "model").device, "phrase", d);
  }
  const r = K.parse(JSON.stringify({ marks: bad.map((d, k) => ({ d, s: 1 + (k % 2), q: k % 2 ? "worst of times" : "best of times" })), frames: [{ s: 1, f: "It was the [extreme] of [period].", d: "constructor" }], arc: [{ from: 1, to: 2, r: "constructor" }] }), text);
  assert.ok(r.items.length >= 2 && r.items.every((a) => a.device === "phrase" && a.type === "phrase" && a.layer === "word"));
  assert.equal(r.frames[0].device, "phrase");
  assert.deepEqual(r.arc, []);
  structuredClone(r); // what IndexedDB does: a function in the record would throw DataCloneError
  const old = K.upgrade({ items: [{ type: "constructor", start: 0, end: 2, quote: "It" }] }, text);
  assert.equal(old.items[0].device, "phrase");
  assert.deepEqual(K.legend([{ type: "constructor" }]), []);
  assert.equal(K.layerCounts([{ layer: "__proto__" }, { device: "toString" }]).find((l) => l.key === "word").count, 1);
  assert.equal(K.DEVICES.constructor, undefined);
  assert.equal(K.ROLE_LABELS.toString, undefined);
  assert.deepEqual(Object.keys(K.DEVICES), K.DEVICE_KEYS);
});
