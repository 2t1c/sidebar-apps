// Optional AI re-ranking (RerankModel): what is sent (the question and snippets only, with the rule
// against answering), reading the reply, re-ordering, the cache key, prices — with a mocked fetch
// (no real request, nothing spent).
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("./rerank-model.js");

const cands = [
  { id: "p1", text: "Deliberate practice separates experts.", source: "Peak", itemId: "e", index: 4, hash: "h1" },
  { id: "p2", text: "Talent is a myth, say some.", source: "Outliers", itemId: "g", index: 9, hash: "h2" },
  { id: "p3", text: "x".repeat(2000), source: "Code", itemId: "c", index: 1, hash: "h3" },
];

test("messages: the question and numbered snippets, cut short; the model is told never to answer", () => {
  const [sys, user] = R.messages("How are practice and talent connected?", cands);
  assert.match(sys.content, /Never answer the question/);
  assert.match(sys.content, /Never summarise, compare, evaluate or synthesise/);
  assert.match(sys.content, /at most 12 words/);
  assert.ok(user.content.startsWith("Question: How are practice and talent connected?"));
  assert.ok(user.content.includes("[p1] (Peak) Deliberate practice separates experts."));
  assert.ok(user.content.length < 1500, "long snippets are cut");
  const body = R.request(null, "Q?", cands);
  assert.equal(body.model, R.DEFAULT_MODEL);
  assert.equal(body.temperature, 0);
  assert.equal(R.request(null, "Q?", Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, text: "t" }))).messages[1].content.split("\n").length, 3 + R.MAX_CANDIDATES);
});

test("parse: ids that were sent, once each, pointers cut to 12 words; junk gives nothing", () => {
  const reply = 'Sure:\n```json\n{"ranked":[{"id":"p2","why":"says talent is a myth according to some people quoted in the chapter here today"},{"id":"p9","why":"x"},{"id":"p2","why":"again"},{"id":"p1","why":"defines deliberate practice"}]}\n```';
  const r = R.parse(reply, ["p1", "p2", "p3"]);
  assert.deepEqual(r.map((x) => x.id), ["p2", "p1"]);
  assert.equal(r[0].why.split(" ").length, 12);
  assert.deepEqual(R.parse("no json here", ["p1"]), []);
  assert.deepEqual(R.parse('["p3","p1"]', ["p1", "p3"]).map((x) => x.id), ["p3", "p1"]);
});

test("apply: the model's picks first in its order, the rest kept after (nothing hidden)", () => {
  const hits = [{ cid: "p1" }, { cid: "p2" }, { cid: "p3" }];
  const out = R.apply(hits, [{ id: "p3", why: "w3" }, { id: "p1", why: "w1" }]);
  assert.deepEqual(out.map((h) => [h.cid, h.why || "", !!h.ai]), [["p3", "w3", true], ["p1", "w1", true], ["p2", "", false]]);
});

test("cacheKey: same question and candidates give the same key; new text or model gives another", () => {
  const k = R.cacheKey("m", "How?  ", cands);
  assert.equal(k, R.cacheKey("m", "how?", cands));
  assert.notEqual(k, R.cacheKey("m", "how?", [{ ...cands[0], hash: "changed" }, ...cands.slice(1)]));
  assert.notEqual(k, R.cacheKey("other", "how?", cands));
});

test("prices: before (estimate) and after (OpenRouter's cost, else tokens × price); tiny", () => {
  const est = R.estimate("Q?", cands);
  assert.ok(est > 0 && est < 0.01, String(est));
  assert.equal(R.cost({ cost: 0.00042 }), 0.00042);
  assert.equal(R.cost({ prompt_tokens: 1000, completion_tokens: 100 }), 1000 * 0.000001 + 100 * 0.000005);
  assert.equal(R.cost(null), null);
  assert.equal(R.costLabel(0.0004), "under $0.001");
  assert.equal(R.costLabel(0.0042), "$0.0042");
  const models = R.textModels([{ id: "openai/x", name: "X" }, { id: "anthropic/claude-3-haiku", name: "H3", created: 1 }, { id: R.DEFAULT_MODEL, name: "H45", pricing: { prompt: "0.000002", completion: "0.00001" } }]);
  assert.deepEqual(models.map((m) => m.id), [R.DEFAULT_MODEL, "anthropic/claude-3-haiku", "openai/x"]);
  assert.deepEqual(R.priceOf(models, R.DEFAULT_MODEL), { prompt: 0.000002, completion: 0.00001 });
  assert.deepEqual(R.priceOf(models, "openai/x"), R.FALLBACK_PRICE);
});

test("run: one request with a mocked fetch; the key only in the header; errors in plain words", async () => {
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ranked":[{"id":"p2","why":"names talent as a myth"}]}' } }], usage: { cost: 0.0003 } }) };
  };
  const out = await R.run(fake, "sk-or-secret", R.DEFAULT_MODEL, "How?", cands);
  assert.deepEqual(out, { ranked: [{ id: "p2", why: "names talent as a myth" }], cost: 0.0003 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, R.OR_CHAT);
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk-or-secret");
  assert.ok(!calls[0].init.body.includes("sk-or-secret"));
  await assert.rejects(R.run(fake, "", null, "How?", cands), /No OpenRouter key/);
  await assert.rejects(R.run(async () => ({ ok: false, status: 402 }), "k", null, "How?", cands), /credits are used up/);
  await assert.rejects(R.run(async () => { throw new Error("offline"); }, "k", null, "How?", cands), /Couldn't reach OpenRouter/);
});
