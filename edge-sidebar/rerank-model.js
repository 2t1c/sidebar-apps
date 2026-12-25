// Optional AI re-ranking for research mode (pure; syntopicon.js sends the request, tests mock it).
// Only the question and the local index's top candidate snippets are sent, to a cheap model through
// OpenRouter (the key saved for Listen's cloud voices and audio downloads). The model returns passage
// ids, most worth reading first, each with a pointer of at most 12 words to what the passage contains.
// It is told never to answer the question, summarise or compare: it re-orders, you read and judge.
// Results are cached per (model, question, candidates and their sources' text) in projects-store.js.
// `var`: see listen-model.js.
var RerankModel = (() => {
  const OR_CHAT = "https://openrouter.ai/api/v1/chat/completions";
  const OR_MODELS = "https://openrouter.ai/api/v1/models";
  const SETTINGS_KEY = "syntopicon_ai_v1";         // { on, model } in storage.local (the key itself stays in listen_openrouter_v1)
  const OPENROUTER_KEY = "listen_openrouter_v1";    // { key, … }, entered by the user in Listen's audio settings
  const DEFAULT_MODEL = "anthropic/claude-haiku-4.5";
  const FALLBACK_PRICE = { prompt: 0.000001, completion: 0.000005 }; // Claude Haiku 4.5: $1 / $5 per million tokens
  const MAX_CANDIDATES = 30;
  const MAX_SNIPPET = 600;
  const MAX_TOKENS = 900;
  const MAX_WHY = 12;

  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const clip = (t, max) => { const s = oneLine(t); return s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, "")}…` : s; };

  // candidates: [{ id, text, source }] (id: "p1", "p2"… as given). Snippets are cut to MAX_SNIPPET.
  function messages(question, candidates) {
    const system = [
      "You are an index for a researcher, not an author.",
      "Given a question and numbered passages from different books, list the passages most worth reading for the question, most relevant first.",
      `For each, give a pointer of at most ${MAX_WHY} words saying what the passage contains that bears on the question (for example: "gives a definition of talent", "reports a study of violin students").`,
      "Never answer the question. Never summarise, compare, evaluate or synthesise the passages, and add no facts or opinions of your own.",
      "Leave out passages that don't bear on the question.",
      'Reply with JSON only: {"ranked":[{"id":"p3","why":"…"}]}.',
    ].join(" ");
    const list = (candidates || []).slice(0, MAX_CANDIDATES).map((c) => `[${c.id}]${c.source ? ` (${clip(c.source, 80)})` : ""} ${clip(c.text, MAX_SNIPPET)}`);
    const user = [`Question: ${oneLine(question)}`, "", "Passages:", ...list].join("\n");
    return [{ role: "system", content: system }, { role: "user", content: user }];
  }
  function request(model, question, candidates) {
    return { model: model || DEFAULT_MODEL, messages: messages(question, candidates), temperature: 0, max_tokens: MAX_TOKENS, usage: { include: true } };
  }

  // The reply → [{ id, why }] in the model's order, only ids that were sent, each once; the pointer cut
  // to 12 words. Accepts JSON in a code fence or with text around it; anything unreadable gives [].
  function parse(content, ids) {
    const valid = new Set(ids || []);
    const raw = String(content || "");
    const a = raw.indexOf("{"), b = raw.lastIndexOf("}");
    let data = null;
    try { data = JSON.parse(a >= 0 && b > a ? raw.slice(a, b + 1) : raw); } catch { data = null; }
    const list = Array.isArray(data) ? data : data && Array.isArray(data.ranked) ? data.ranked : [];
    const out = [], seen = new Set();
    for (const it of list) {
      const id = typeof it === "string" ? it : it && String(it.id || "");
      if (!valid.has(id) || seen.has(id)) continue;
      seen.add(id);
      const words = oneLine(it && it.why).split(" ").filter(Boolean);
      out.push({ id, why: words.slice(0, MAX_WHY).join(" ") });
    }
    return out;
  }
  // The local ranking re-ordered: the model's picks first (in its order, with their pointers), then the
  // rest as they were (the model never hides a passage, it only moves it down).
  function apply(hits, ranked) {
    const byId = new Map((ranked || []).map((r, i) => [r.id, { ...r, at: i }]));
    const picked = hits.filter((h) => byId.has(h.cid)).sort((x, y) => byId.get(x.cid).at - byId.get(y.cid).at).map((h) => ({ ...h, why: byId.get(h.cid).why, ai: true }));
    return [...picked, ...hits.filter((h) => !byId.has(h.cid))];
  }

  // The cache key: the model, the question as typed (case and spaces ignored) and each candidate's
  // place with its source's text fingerprint.
  function cacheKey(model, question, candidates) {
    let h = 0x811c9dc5;
    const s = `${oneLine(question).toLowerCase()}|${(candidates || []).map((c) => `${c.itemId}:${c.index}:${c.hash || ""}`).join(",")}`;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return `${model || DEFAULT_MODEL}|${s.length}|${h.toString(16)}`;
  }

  // ── Models and prices ──
  function textModels(data) {
    return (Array.isArray(data) ? data : [])
      .filter((m) => m && typeof m.id === "string" && (!m.architecture || !Array.isArray(m.architecture.output_modalities) || m.architecture.output_modalities.includes("text")))
      .map((m) => ({ id: m.id, name: String(m.name || m.id), created: Number(m.created) || 0, price: { prompt: Number(m.pricing?.prompt) || 0, completion: Number(m.pricing?.completion) || 0 } }))
      .sort((a, b) => rank(b) - rank(a) || (rank(a) ? b.created - a.created : 0) || a.name.localeCompare(b.name));
  }
  const rank = (m) => (m.id === DEFAULT_MODEL ? 3 : /^anthropic\/claude.*haiku/i.test(m.id) ? 2 : /^anthropic\//.test(m.id) ? 1 : 0);
  const priceOf = (models, id) => { const m = (models || []).find((x) => x.id === id); return m && (m.price.prompt || m.price.completion) ? m.price : FALLBACK_PRICE; };
  // Before asking: about 4 characters a token in; a reply of ~20 tokens a passage.
  function estimate(question, candidates, price = FALLBACK_PRICE) {
    const chars = messages(question, candidates).reduce((a, m) => a + m.content.length, 0);
    const input = Math.ceil(chars / 4);
    const output = Math.min(MAX_TOKENS, 30 + 22 * Math.min(MAX_CANDIDATES, (candidates || []).length));
    return input * price.prompt + output * price.completion;
  }
  // After: OpenRouter's own cost when it reports one, else tokens × price.
  function cost(usage, price = FALLBACK_PRICE) {
    if (!usage) return null;
    if (usage.cost !== null && usage.cost !== undefined && Number.isFinite(Number(usage.cost))) return Number(usage.cost);
    return (Number(usage.prompt_tokens) || 0) * price.prompt + (Number(usage.completion_tokens) || 0) * price.completion;
  }
  function costLabel(usd) {
    const v = Number(usd);
    if (!Number.isFinite(v)) return "";
    if (v < 0.001) return "under $0.001";
    return `$${v < 0.01 ? v.toFixed(4) : v.toFixed(3)}`;
  }
  // Errors in plain words (the key is never shown or logged).
  function errorText(status) {
    if (status === 401 || status === 403) return "OpenRouter didn't accept the saved key.";
    if (status === 402) return "Your OpenRouter credits are used up.";
    if (status === 429) return "OpenRouter is busy right now. Try again in a minute.";
    if (status === 400 || status === 404) return "That model couldn't take this request. Pick another in AI settings.";
    if (status === 0) return "Couldn't reach OpenRouter.";
    return `OpenRouter returned an error (${status}).`;
  }

  // One request, with the fetch given (window.fetch, or a test's stand-in). → { ranked, cost } or
  // throws Error(errorText). The key goes only in the Authorization header.
  async function run(fetchFn, key, model, question, candidates, price = FALLBACK_PRICE) {
    if (!key) throw new Error("No OpenRouter key saved.");
    let res;
    try {
      res = await fetchFn(OR_CHAT, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-Title": "Sidebar Apps research" },
        body: JSON.stringify(request(model, question, candidates)) });
    } catch { throw new Error(errorText(0)); }
    if (!res.ok) throw new Error(errorText(res.status));
    const data = await res.json().catch(() => null);
    const content = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : "";
    return { ranked: parse(content, (candidates || []).map((c) => c.id)), cost: cost(data && data.usage, price) };
  }

  return { run, OR_CHAT, OR_MODELS, SETTINGS_KEY, OPENROUTER_KEY, DEFAULT_MODEL, FALLBACK_PRICE, MAX_CANDIDATES, MAX_WHY, messages, request, parse, apply, cacheKey,
    textModels, priceOf, estimate, cost, costLabel, errorText };
})();
if (typeof module !== "undefined") module.exports = RerankModel;
