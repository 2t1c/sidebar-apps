// Pure helpers for Copywork's X-ray (it was "Craft"): what makes a passage work, as named devices
// (anaphora, tricolon, antithesis…), each with a one-line note on why; a reusable frame under each
// sentence worth reusing ("Not [expected], but [surprise]."); the passage's arc (hook, claim, turn,
// payoff…); and its rhythm (words per sentence). Two sources:
//   - a cheap, fast model through OpenRouter (the key saved for Listen's cloud voices and audio
//     downloads), asked once per passage when you ask; its answer is cached (copywork.js, IndexedDB);
//   - local rules, so there is always something (no key, offline, or the request failed): the
//     mechanical devices and rough frames. Names such as metaphor, and the arc, need the model.
// An analysis (version 2):
//   { version: 2, source: "model"|"local",
//     items:  [{ type, device, layer, start, end, quote, note, source }],   // marks, in reading order
//     frames: [{ sentence, start, end, frame, slots, device, source }],     // at most one per sentence
//     arc:    [{ start, end, role, label }],                                // [] when it can't be told
//     rhythm: [words per sentence] }
// Offsets are in the passage text (paragraphs joined by "\n"); sentences are
// CopyworkModel.sentenceSpans(text). Results cached before version 2 are { items } only: upgrade()
// reads them as version 1. No scoring of anyone's writing happens here (by design).
// `var`: see listen-model.js.
var CraftModel = (() => {
  const CW = typeof CopyworkModel !== "undefined" ? CopyworkModel : require("./copywork-model.js");
  const OR_CHAT = "https://openrouter.ai/api/v1/chat/completions";
  const OR_MODELS = "https://openrouter.ai/api/v1/models";
  const DEFAULT_MODEL = "anthropic/claude-haiku-4.5"; // when OpenRouter's list can't be read
  // When the live price list can't be read: Claude Haiku 4.5's price per token ($1 / $5 per million).
  const FALLBACK_PRICE = { prompt: 0.000001, completion: 0.000005 };
  const MAX_ITEMS = 30;
  const MAX_FRAMES = 6;      // frames in all
  const MAX_RUN = 3;         // a frame spans at most this many sentences
  const PARTS_PER_SENTENCE = 3; // frames for parts of one long sentence
  const MAX_TOKENS = 1800;

  // Lookup tables keyed by names a model (or a cached record) wrote: no prototype, so "constructor",
  // "toString" or "__proto__" find nothing and fall back like any unknown name.
  const table = (o) => Object.assign(Object.create(null), o);
  // ── The legacy types (version 1, and the swipe file's headings): 12 types in 3 groups ──
  const GROUPS = table({ structure: "Structure", phrase: "Phrase", word: "Word choice" });
  const TYPES = table({
    tricolon: { label: "Tricolon", group: "structure", hint: "lists or clauses in threes" },
    parallelism: { label: "Parallelism", group: "structure", hint: "repeated openings or grammar" },
    antithesis: { label: "Antithesis", group: "structure", hint: "opposites side by side" },
    rhythm: { label: "Long–short rhythm", group: "structure", hint: "a long sentence, then a short one" },
    fragment: { label: "Fragment", group: "structure", hint: "a sentence broken off for effect" },
    question: { label: "Question", group: "structure", hint: "a question that pulls the reader in" },
    openLoop: { label: "Open loop", group: "structure", hint: "a promise the reader reads on for" },
    specificity: { label: "Specificity", group: "phrase", hint: "numbers, names, exact detail" },
    sensory: { label: "Sensory detail", group: "phrase", hint: "what you see, hear, touch, taste" },
    phrase: { label: "Striking phrase", group: "phrase", hint: "a phrase worth stealing" },
    powerVerb: { label: "Power verb", group: "word", hint: "a vivid, muscular verb" },
    wordChoice: { label: "Word choice", group: "word", hint: "a word picked with care" },
  });
  const TYPE_KEYS = Object.keys(TYPES);

  // ── The named devices, by layer. `type` is the legacy type each one counts as. The 12 legacy keys
  // are devices too, with the same meaning, so old results and swipe entries keep working. ──
  const LAYERS = [
    { key: "structure", label: "Structure" },
    { key: "sound", label: "Sound" },
    { key: "figures", label: "Figures" },
    { key: "word", label: "Word choice" },
  ];
  const LAYER_KEYS = LAYERS.map((l) => l.key);
  const DEVICES = table({
    anaphora: { label: "Anaphora", layer: "structure", type: "parallelism", hint: "the same words open each line, so they build" },
    epistrophe: { label: "Epistrophe", layer: "structure", type: "parallelism", hint: "the same words close each line, so they ring" },
    tricolon: { label: "Tricolon", layer: "structure", type: "tricolon", hint: "three in a row: the ear hears it complete, the third lands hardest" },
    antithesis: { label: "Antithesis", layer: "structure", type: "antithesis", hint: "opposites side by side, each sharper for the other" },
    chiasmus: { label: "Chiasmus", layer: "structure", type: "antithesis", hint: "a phrase turned around: A then B, then B then A" },
    parallelism: { label: "Parallelism", layer: "structure", type: "parallelism", hint: "matching grammar makes ideas feel equal" },
    polysyndeton: { label: "Polysyndeton", layer: "structure", type: "rhythm", hint: "and… and… and: the list slows down and piles up" },
    asyndeton: { label: "Asyndeton", layer: "structure", type: "rhythm", hint: "a list with no “and”: quick and urgent" },
    question: { label: "Rhetorical question", layer: "structure", type: "question", hint: "a question the reader answers in their head" },
    fragment: { label: "Fragment", layer: "structure", type: "fragment", hint: "a sentence broken off for a beat of emphasis" },
    rhythm: { label: "Long–short rhythm", layer: "structure", type: "rhythm", hint: "a long sentence, then a short one that lands" },
    periodic: { label: "Periodic sentence", layer: "structure", type: "rhythm", hint: "the main point held back until the very end" },
    openLoop: { label: "Open loop", layer: "structure", type: "openLoop", hint: "a promise the reader reads on to see kept" },
    callback: { label: "Callback", layer: "structure", type: "openLoop", hint: "an earlier word or image comes back and closes the circle" },
    alliteration: { label: "Alliteration", layer: "sound", type: "phrase", hint: "words that start with the same sound stick" },
    assonance: { label: "Assonance", layer: "sound", type: "phrase", hint: "repeated vowel sounds give the line music" },
    rhyme: { label: "Rhyme", layer: "sound", type: "phrase", hint: "words that end alike, so the line is remembered" },
    metaphor: { label: "Metaphor", layer: "figures", type: "phrase", hint: "says one thing is another, so the idea becomes a picture" },
    simile: { label: "Simile", layer: "figures", type: "phrase", hint: "a comparison with like or as: the new made familiar" },
    personification: { label: "Personification", layer: "figures", type: "phrase", hint: "a thing given a person’s actions or feelings" },
    hyperbole: { label: "Hyperbole", layer: "figures", type: "phrase", hint: "an exaggeration that makes the feeling felt" },
    understatement: { label: "Understatement", layer: "figures", type: "phrase", hint: "saying less than you mean, so it hits harder" },
    specificity: { label: "Specificity", layer: "word", type: "specificity", hint: "numbers, names and exact detail make it believable" },
    sensory: { label: "Sensory detail", layer: "word", type: "sensory", hint: "what you see, hear, touch or taste puts you there" },
    powerVerb: { label: "Power verb", layer: "word", type: "powerVerb", hint: "a vivid verb doing the work an adverb would only weaken" },
    address: { label: "Direct address", layer: "word", type: "wordChoice", hint: "talks straight to the reader as “you”" },
    wordChoice: { label: "Word choice", layer: "word", type: "wordChoice", hint: "one word picked with care" },
    phrase: { label: "Striking phrase", layer: "word", type: "phrase", hint: "a phrase worth stealing" },
  });
  const DEVICE_KEYS = Object.keys(DEVICES);
  const ROLES = ["hook", "setup", "claim", "proof", "turn", "payoff", "close"];
  const ROLE_LABELS = table({ hook: "Hook", setup: "Setup", claim: "Claim", proof: "Proof", turn: "Turn", payoff: "Payoff", close: "Close" });

  // A device name from the model (or a legacy type) → a DEVICES key.
  const squash = (t) => String(t || "").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
  const SYNONYMS = table({
    rhetoricalquestion: "question", longshortrhythm: "rhythm", longshort: "rhythm", sentencerhythm: "rhythm", rhythmvariation: "rhythm",
    repetition: "anaphora", symploce: "anaphora", contrast: "antithesis", juxtaposition: "antithesis", listofthree: "tricolon", ruleofthree: "tricolon",
    triad: "tricolon", triplet: "tricolon", curiositygap: "openLoop", cliffhanger: "openLoop", hook: "openLoop", teaser: "openLoop",
    concretedetail: "specificity", numbers: "specificity", number: "specificity", detail: "specificity", imagery: "sensory",
    strongverb: "powerVerb", activeverb: "powerVerb", verb: "powerVerb", secondperson: "address", you: "address", directaddress: "address",
    consonance: "alliteration", litotes: "understatement", exaggeration: "hyperbole", analogy: "metaphor", comparison: "simile",
    periodicsentence: "periodic", echo: "callback", bookend: "callback", mirror: "chiasmus", inversion: "chiasmus",
  });
  function deviceOf(name) {
    const s = squash(name);
    if (!s) return "phrase";
    const hit = DEVICE_KEYS.find((k) => k.toLowerCase() === s || squash(DEVICES[k].label) === s) || SYNONYMS[s];
    if (hit) return hit;
    return /anaphora|parallel/.test(s) ? "parallelism" : /verb/.test(s) ? "powerVerb" : /rhythm/.test(s) ? "rhythm" : /number|specific/.test(s) ? "specificity"
      : /loop|curiosity/.test(s) ? "openLoop" : /sens/.test(s) ? "sensory" : /contrast|antithe/.test(s) ? "antithesis" : /question/.test(s) ? "question"
      : /metaphor/.test(s) ? "metaphor" : /simile/.test(s) ? "simile" : /allit/.test(s) ? "alliteration" : /word/.test(s) ? "wordChoice" : "phrase";
  }
  // The legacy type of a name (version 1 used these; unknown types became "Striking phrase").
  function typeOf(t) {
    const s = squash(t);
    const legacy = TYPE_KEYS.find((k) => k.toLowerCase() === s || squash(TYPES[k].label) === s);
    return legacy || DEVICES[deviceOf(t)].type;
  }
  const layerOf = (device) => (DEVICES[device] || DEVICES.phrase).layer;
  // A mark with its device, layer and legacy type filled in (for version 1 marks: device = type).
  function mark(a, source) {
    const device = DEVICES[a.device] ? a.device : deviceOf(a.device || a.type);
    const type = TYPES[a.type] ? a.type : DEVICES[device].type;
    return { type, device, layer: DEVICES[device].layer, start: a.start, end: a.end, quote: a.quote, note: a.note || DEVICES[device].hint, source: a.source || source };
  }

  // ── Local rules ──
  const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}'’-]|[.,](?=\d))*/gu;
  const PRONOUN = new Set(["i", "you", "he", "she", "it", "we", "they", "this", "that"]);
  const words = (s) => [...String(s).matchAll(WORD)];
  const STOP_OPEN = new Set(["the", "a", "an", "and", "but", "or", "it", "this", "that", "he", "she", "they", "i", "we", "you", "in", "of", "to", "so", "as", "there"]);
  const SENSORY = ["smell", "smelled", "scent", "stench", "stink", "taste", "tasted", "bitter", "sweet", "sour", "salty", "rough", "smooth", "icy", "freezing", "frozen", "warm", "hot", "damp", "wet", "soaked", "sticky", "greasy", "crunch", "crack", "cracked", "creak", "whisper", "whispered", "roar", "roared", "hiss", "hissed", "buzz", "hum", "hummed", "thud", "clang", "glow", "glowed", "glint", "flicker", "flickered", "shimmer", "gleam", "crimson", "scarlet", "golden", "gritty", "velvet", "silky", "burnt", "smoky", "fragrant", "musty", "sweat", "sweaty", "throb", "throbbed", "ache", "sting", "stung", "prickle", "blinding", "dazzling", "deafening", "silent", "silence", "shadow", "shadows", "bright", "dark", "darkness", "cold", "chill", "chilled", "soft", "sharp", "loud", "rumble", "rumbled", "sizzle", "sizzled", "aroma", "salt", "honey", "rust", "rusted", "mud", "dust", "dusty", "smoke"];
  const SENSORY_SET = new Set(SENSORY);
  const POWER = ["shatter", "slam", "seize", "grip", "hurl", "plunge", "crush", "devour", "ignite", "erupt", "explode", "smash", "snap", "rip", "tear", "slash", "storm", "surge", "soar", "skyrocket", "plummet", "crumble", "collapse", "unleash", "ambush", "annihilate", "blast", "blaze", "bolt", "burst", "charge", "claw", "clutch", "conquer", "dash", "demolish", "dominate", "drain", "drag", "dwarf", "electrify", "engulf", "flood", "forge", "fracture", "gnaw", "gobble", "grab", "grind", "gut", "hammer", "haunt", "hijack", "hunt", "jolt", "lash", "leap", "lunge", "lurch", "obliterate", "pounce", "pummel", "punch", "race", "rattle", "ravage", "reel", "rocket", "sabotage", "scorch", "scramble", "scrape", "seethe", "shove", "shriek", "sink", "skewer", "slaughter", "slice", "smolder", "snatch", "sneer", "spark", "spiral", "splinter", "sprint", "squeeze", "stagger", "stalk", "startle", "sting", "strangle", "strike", "strip", "stun", "swallow", "swarm", "sweep", "swell", "thrash", "thrust", "thunder", "topple", "torch", "transform", "trample", "tumble", "vanish", "wither", "wreck", "wrench", "yank", "gamble", "betray", "bleed", "bury", "chase", "choke", "conjure", "crave", "dazzle", "defy", "deliver", "dissect", "dodge", "elevate", "ensnare", "expose", "fuel", "galvanize", "harness", "ignore", "kindle", "launch", "master", "outsmart", "overhaul", "propel", "rescue", "revolutionize", "rewire", "scour", "shape", "slash", "spearhead", "steal", "supercharge", "triumph", "unlock", "unmask", "wield", "whisper", "crackle", "flicker", "howl", "roar", "growl", "gasp"];
  // "grip" → grip, grips, gripped, gripping; "seize" → seizes, seized, seizing; "rally" → rallied.
  function forms(verb) {
    const v = verb, out = new Set([v]);
    const cvc = /[^aeiou][aeiou][bdgklmnprt]$/.test(v) && v.length <= 5;
    if (v.endsWith("e")) { out.add(v + "s"); out.add(v + "d"); out.add(v.slice(0, -1) + "ing"); }
    else if (/[^aeiou]y$/.test(v)) { out.add(v.slice(0, -1) + "ies"); out.add(v.slice(0, -1) + "ied"); out.add(v + "ing"); }
    else if (/(s|sh|ch|x|z)$/.test(v)) { out.add(v + "es"); out.add(v + "ed"); out.add(v + "ing"); }
    else { out.add(v + "s"); out.add(v + (cvc ? v.slice(-1) : "") + "ed"); out.add(v + (cvc ? v.slice(-1) : "") + "ing"); out.add(v + "ed"); out.add(v + "ing"); }
    return [...out];
  }
  const IRREGULAR = { tear: ["tore", "torn"], strike: ["struck"], sink: ["sank", "sunk"], swing: ["swung"], steal: ["stole", "stolen"], swell: ["swollen"], leap: ["leapt"], sting: ["stung"], bleed: ["bled"], swallow: [], sweep: ["swept"], burst: [], thrust: [], forge: [], shake: ["shook"] };
  const POWER_SET = new Set(POWER.flatMap((v) => [...forms(v), ...(IRREGULAR[v] || [])]));
  // The small words a frame keeps (everything else becomes a slot).
  const FUNCTION = new Set(("a an the and or but nor so yet for of to in on at by with from into onto over under about after before between through during without within against among around up down out off as than like if then else when while where why how what who whom whose which that this these those there here " +
    "it its it's i me my mine you your yours he him his she her hers we us our ours they them their theirs be is am are was were been being have has had do does did done will would shall should can could may might must " +
    "not no never nothing none all every each some any more most less least much many few very just only even also too still again ever once now because though although unless until since whether both either neither " +
    "own same other such one let's don't can't won't isn't wasn't aren't didn't doesn't i'm you're we're they're that's there's what's here's it'll you'll we'll i've you've we've they've i'd you'd").split(" "));
  const fn = (w) => FUNCTION.has(String(w).toLowerCase().replace(/’/g, "'"));
  // The first sound of a word, roughly (for alliteration): th, sh, ch, ph→f, c/k/q→k; vowels don't count.
  function onset(w) {
    const s = String(w).toLowerCase();
    if (/^[aeiou]/.test(s) || s.length < 3) return "";
    if (/^(th|sh|ch|wh)/.test(s)) return s.slice(0, 2);
    if (/^ph/.test(s)) return "f";
    if (/^(c(?![eiy])|k|q)/.test(s)) return "k";
    if (/^c[eiy]/.test(s)) return "s";
    return s[0];
  }

  // Marks from rules alone, in reading order, at most MAX_ITEMS. Each is a full mark (type, device, layer).
  function local(text) {
    const src = String(text || "");
    const out = [];
    const add = (device, start, end, note) => {
      if (end <= start) return;
      if (out.some((a) => a.device === device && a.start < end && start < a.end)) return;
      out.push(mark({ device, start, end, quote: src.slice(start, end), note, source: "local" }, "local"));
    };
    const spans = CW.sentenceSpans(src);
    const sents = spans.map(([a, b]) => ({ a, b, text: src.slice(a, b), n: words(src.slice(a, b)).length }));

    for (const s of sents) {
      // Lists of three ("faster, cheaper, and better"): three short comma-separated parts in a row.
      const parts = [];
      const re = /[^,;:]+/g;
      let m;
      while ((m = re.exec(s.text))) parts.push({ a: s.a + m.index, b: s.a + m.index + m[0].length, t: m[0] });
      for (let i = 0; i + 2 < parts.length; i++) {
        const trio = parts.slice(i, i + 3);
        const sizes = trio.map((p) => words(p.t).length);
        if (sizes[1] < 1 || sizes[1] > 6 || sizes[2] < 1 || sizes[2] > 7) continue;
        if (!/^\s*(?:and|or)?\s*\S/i.test(trio[2].t)) continue;
        const after = src.slice(trio[2].b, trio[2].b + 1);
        if (after === "," && i + 3 < parts.length && words(parts[i + 3].t).length <= 6) continue; // four or more: a list, not a tricolon
        // The first part may be a whole clause: keep only its last few words.
        let a = trio[0].a;
        const first = words(trio[0].t);
        if (first.length > 4) a = trio[0].a + first[first.length - 3].index;
        while (/\s/.test(src[a])) a++;
        let b = trio[2].b; while (b > a && /[\s.!?…"'”’)]/.test(src[b - 1])) b--;
        add("tricolon", a, b, "Three items in a row: the ear hears completeness, and the third lands hardest.");
        break;
      }
      // Asyndeton: three or more short parts with no "and" or "or" at all ("I came, I saw, I conquered").
      if (parts.length >= 3) {
        for (let i = 0; i + 2 < parts.length; i++) {
          let j = i;
          while (j < parts.length && words(parts[j].t).length >= 1 && words(parts[j].t).length <= 4 && !/^\s*(?:and|or|nor)\b/i.test(parts[j].t)) j++;
          if (j - i >= 3 && src.slice(parts[i].b, parts[j - 1].a).replace(/[^,]/g, "").length === j - i - 1) {
            let b = parts[j - 1].b; while (b > parts[i].a && /[\s.!?…"'”’)]/.test(src[b - 1])) b--;
            let a = parts[i].a; while (/\s/.test(src[a])) a++;
            add("asyndeton", a, b, "A list with no “and”: each item comes fast, like a drumbeat.");
            break;
          }
        }
      }
      // Polysyndeton: "and … and … and" (the same joining word, at least twice).
      const W = "(?:(?!(?:and|or|nor)\\b)[\\p{L}\\p{N}'’-]+)";
      const RUN = `${W}(?:\\s+${W}){0,3}`;
      const poly = new RegExp(`${RUN},?\\s+(and|or|nor)\\s+${RUN}(?:,?\\s+\\1\\s+${RUN})+`, "iu").exec(s.text);
      if (poly) {
        const lead = words(poly[0]);
        const cut = lead.length > 2 && !/^(and|or|nor)$/i.test(lead[1][0]) ? lead[Math.max(0, lead.findIndex((w) => /^(and|or|nor)$/i.test(w[0])) - 2)].index : 0;
        add("polysyndeton", s.a + poly.index + Math.max(0, cut), s.a + poly.index + poly[0].length, `“${poly[1].toLowerCase()}” again and again: the list slows down and piles up.`);
      }
      // Antithesis: "not X but Y", "X, not Y", "less X, more Y".
      const anti = /\bnot\s+(?:only\s+)?[^.;!?\n]{1,60}?\bbut\b(?:\s+also)?(?:\s+[\p{L}\p{N}'’-]+){1,3}|\b(?:less|fewer)\s+[^.;!?\n]{1,40}?\bmore\s+\S+|\bmore\s+[^.;!?\n]{1,40}?\b(?:less|fewer)\s+\S+|[\p{L}'’-]+(?:\s+[\p{L}'’-]+){0,4},\s+not\s+[^.;!?,\n]{1,40}/iu.exec(s.text);
      if (anti) add("antithesis", s.a + anti.index, s.a + anti.index + anti[0].replace(/[\s,]+$/, "").length, "Two opposites side by side: the contrast makes each one sharper.");
      // Contrast within a sentence: "X, while Y" / "whereas".
      const contrast = /[^,.;:!?\n]{8,80},\s+(?:while|whereas)\s+[^,.;:!?\n]{8,80}/iu.exec(s.text);
      if (contrast && !anti) add("antithesis", s.a + contrast.index + (contrast[0].length - contrast[0].trimStart().length), s.a + contrast.index + contrast[0].length, "Two halves set against each other: the contrast makes both clearer.");
      // Comparisons (similes): the abstract made concrete.
      const simile = /\b(?:(?:much |just )?like (?:a|an|the) [\p{L}'’-]+(?: [\p{L}'’-]+){0,4}|as if [^,.;:!?\n]{3,40}|as though [^,.;:!?\n]{3,40}|as [\p{L}]+ as (?:a |an |the )?[\p{L}'’-]+)/iu.exec(s.text);
      if (simile) add("simile", s.a + simile.index, s.a + simile.index + simile[0].replace(/[\s,]+$/, "").length, "A comparison: it turns the idea into a picture the reader already knows.");
      // Questions, open loops, numbers.
      if (/\?["'”’)\]]*$/.test(s.text)) add("question", s.a, s.b, "A question makes the reader answer it in their head, so they lean in.");
      const loop = /\b(?:here['’]?s (?:why|how|what|the (?:thing|catch|twist))|but (?:there['’]?s|here['’]?s) (?:a|the|one) (?:catch|problem|twist)|the (?:secret|truth|reason|answer|real story) (?:is|was)|what happened next|little did|it turns out|turns out|it wasn['’]?t until|until (?:one day|that day|now)|nobody (?:knew|expected)|no one (?:knew|expected)|the problem\?)/i.exec(s.text);
      if (loop) add("openLoop", s.a + loop.index, s.a + loop.index + loop[0].length, "Opens a loop: it promises an answer, so the reader has to keep going.");
      else if (/(?::|…|\.\.\.)\s*$/.test(s.text)) add("openLoop", s.a, s.b, "Stops on a colon or an ellipsis: the reader is left wanting the next line.");
      for (const num of s.text.matchAll(/(?:[$€£¥]\s?)?\d[\d,.]*(?:\s?(?:%|percent|million|billion|thousand|hours?|minutes?|seconds?|days?|weeks?|months?|years?|miles?|pounds?|kg|km|times|people|dollars))?/gi)) {
        if (/^\d{1,2}$/.test(num[0]) && !/[$€£¥%]/.test(num[0])) continue; // a bare small number (a list marker, a date part)
        add("specificity", s.a + num.index, s.a + num.index + num[0].replace(/[.,]+$/, "").length, "A precise number makes the claim concrete, and easier to believe.");
      }
      // Words: strong verbs and sensory detail (at most two of each per sentence), and talking to "you".
      const ws = words(s.text);
      let verbs = 0, senses = 0;
      for (const w of ws) {
        const low = w[0].toLowerCase();
        if (verbs < 2 && POWER_SET.has(low)) { verbs++; add("powerVerb", s.a + w.index, s.a + w.index + w[0].length, `“${w[0]}” is a verb you can see: it does the work an adverb would only weaken.`); }
        else if (senses < 2 && SENSORY_SET.has(low)) { senses++; add("sensory", s.a + w.index, s.a + w.index + w[0].length, `“${w[0]}” puts the reader in the scene through the senses.`); }
      }
      const you = /\byou(?:r|rs|'re|’re|'ll|’ll)?\b/i.exec(s.text);
      if (you && !out.some((a) => a.device === "address")) add("address", s.a + you.index, s.a + you.index + you[0].length, "Talks straight to the reader as “you”: it reads like a conversation.");
      // Alliteration: three words (not small words) starting with the same sound within six words.
      for (let i = 0; i < ws.length; i++) {
        const o = !fn(ws[i][0]) && onset(ws[i][0]);
        if (!o) continue;
        const run = [i];
        for (let j = i + 1; j < ws.length && j <= i + 5; j++) if (!fn(ws[j][0]) && onset(ws[j][0]) === o) run.push(j);
        if (run.length >= 3) {
          const last = ws[run[run.length - 1]];
          add("alliteration", s.a + ws[i].index, s.a + last.index + last[0].length, `${run.length} words start with “${o}”: the sound ties them together and makes them stick.`);
          break;
        }
      }
    }

    // Three short sentences in a row ("I came. I saw. I conquered."): ones that open alike first.
    const short = (s) => s.n >= 1 && s.n <= 6;
    const opener = (s) => (words(s.text)[0] || [""])[0].toLowerCase();
    for (const alike of [true, false]) {
      for (let k = 0; k + 2 < sents.length; k++) {
        const trio = sents.slice(k, k + 3);
        if (!trio.every(short) || src.slice(trio[0].a, trio[2].b).includes("\n")) continue;
        // Without the same opening, only a true staccato: very short, no questions or colons.
        if (alike ? !trio.every((s) => opener(s) === opener(trio[0])) : !trio.every((s) => s.n <= 4 && !/[?:]/.test(s.text))) continue;
        if (out.some((a) => a.device === "tricolon" && a.start < trio[2].b && trio[0].a < a.end)) continue;
        add("tricolon", trio[0].a, trio[2].b, "Three short sentences in a row: a drumbeat the reader feels.");
        k += 2;
      }
    }
    // Rhythm and fragments: a short sentence after a long one; a very short one with no subject.
    const covered = (s) => out.some((a) => (a.device === "tricolon" || a.device === "rhythm") && a.start <= s.a && s.b <= a.end);
    sents.forEach((s, k) => {
      const prev = sents[k - 1];
      if (prev && prev.n >= 18 && s.n <= 6 && s.n >= 1) add("rhythm", s.a, s.b, `A ${prev.n}-word sentence, then ${s.n === 1 ? "one word" : `${s.n} words`}: the short line lands like a punch.`);
      else if (s.n >= 1 && s.n <= 3 && !/\?["'”’)\]]*$/.test(s.text) && !PRONOUN.has(opener(s)) && !covered(s)) add("fragment", s.a, s.b, "A fragment: breaking the rules for a beat of emphasis.");
    });
    // Anaphora: sentences (or clauses after ; or ,) that open the same way.
    const opens = [], closes = [];
    for (const s of sents) {
      for (const part of s.text.matchAll(/[^;,]+/g)) {
        const all = words(part[0]);
        const w = all.slice(0, 2).map((x) => x[0].toLowerCase());
        if (w.length) opens.push({ a: s.a + part.index, b: s.a + part.index + part[0].length, w });
        if (all.length) closes.push({ a: s.a + part.index, b: s.a + part.index + part[0].length, last: all[all.length - 1][0].toLowerCase() });
      }
    }
    for (let i = 0; i < opens.length; i++) {
      const same = (x, y) => (x.w.length > 1 && y.w.length > 1 && x.w[0] === y.w[0] && x.w[1] === y.w[1]) || (x.w[0] === y.w[0] && !STOP_OPEN.has(x.w[0]));
      let j = i;
      while (j + 1 < opens.length && same(opens[i], opens[j + 1])) j++;
      if (j > i) {
        let b = opens[j].b; while (b > opens[i].a && /[\s.!?…,;"'”’)]/.test(src[b - 1])) b--;
        const lead = src.slice(opens[i].a, opens[i].b).trim().split(/\s+/).slice(0, opens[i].w.length > 1 && opens[i].w[0] === opens[j].w[0] && opens[i].w[1] === opens[j].w[1] ? 2 : 1).join(" ");
        add("anaphora", opens[i].a + (src.slice(opens[i].a).length - src.slice(opens[i].a).trimStart().length), b, `${j - i + 1} times in a row it opens with “${lead.replace(/[.,;:!?]+$/, "")}”: the repetition builds momentum.`);
        i = j;
      }
    }
    // Epistrophe: clauses in a row that end on the same word (not a small word).
    for (let i = 0; i < closes.length; i++) {
      let j = i;
      while (j + 1 < closes.length && closes[j + 1].last === closes[i].last && !fn(closes[i].last)) j++;
      if (j > i) {
        let a = closes[i].a; while (/\s/.test(src[a])) a++;
        let b = closes[j].b; while (b > a && /[\s.!?…,;"'”’)]/.test(src[b - 1])) b--;
        add("epistrophe", a, b, `${j - i + 1} times it ends on “${closes[i].last}”: the echo makes it ring.`);
        i = j;
      }
    }
    // Sentence-length rhythm: the longest sentence, when it's long (or when nothing else was found).
    const longest = sents.slice().sort((x, y) => y.n - x.n)[0];
    if (longest && (longest.n >= 22 || !out.length) && !out.some((a) => a.device === "rhythm" && a.start === longest.a)) {
      const pauses = (longest.text.match(/[,;:—–]/g) || []).length;
      const lengths = sents.map((s) => s.n).join(", ");
      add("rhythm", longest.a, longest.b, sents.length > 1
        ? `The longest sentence (${longest.n} words${pauses ? `, ${pauses} ${pauses === 1 ? "pause" : "pauses"}` : ""}) carries the most; the lengths run ${lengths}. Varying them keeps the ear awake.`
        : `One ${longest.n}-word sentence${pauses ? ` with ${pauses} ${pauses === 1 ? "pause" : "pauses"}` : ""}: listen to where it breathes.`);
    }
    return out.sort((x, y) => x.start - y.start || x.end - y.end).slice(0, MAX_ITEMS);
  }

  // ── Frames ──
  // The slots of a frame, in order: "Not [expected], but [surprise]." → ["expected", "surprise"].
  const slots = (frame) => [...String(frame || "").matchAll(/\[([^[\]]+)\]/g)].map((m) => m[1]);
  // A rough frame from rules (no model): the small words and punctuation stay, each run of other
  // words becomes a slot. A run that comes back gets the same slot (the echo is the structure).
  function localFrame(sentence, marks = []) {
    const s = String(sentence || "");
    const toks = [];
    let at = 0;
    for (const w of words(s)) { if (w.index > at) toks.push({ gap: s.slice(at, w.index) }); toks.push({ w: w[0], i: w.index }); at = w.index + w[0].length; }
    if (at < s.length) toks.push({ gap: s.slice(at) });
    // Runs of content words joined only by spaces.
    const parts = [];
    for (const t of toks) {
      const last = parts[parts.length - 1];
      if (t.gap !== undefined) { if (last && last.run && /^[ \t]+$/.test(t.gap)) last.pending = t.gap; else { if (last && last.pending) { parts.push({ gap: last.pending }); last.pending = ""; } parts.push({ gap: t.gap }); } continue; }
      if (fn(t.w)) { if (last && last.pending) { parts.push({ gap: last.pending }); last.pending = ""; } parts.push({ keep: t.w }); continue; }
      if (last && last.run && last.pending) { last.run.push(t.w); last.end = t.i + t.w.length; last.pending = ""; continue; }
      parts.push({ run: [t.w], start: t.i, end: t.i + t.w.length, pending: "" });
    }
    const runs = parts.filter((p) => p.run);
    const kept = parts.filter((p) => p.keep).length;
    if (!runs.length || !kept || runs.length > 8) return null;
    const tri = marks.find((m) => m.device === "tricolon" || m.device === "asyndeton");
    const seen = new Map(), used = {};
    const prevKeep = (k) => { for (let j = k - 1; j >= 0; j--) { if (parts[j].keep) return parts[j].keep.toLowerCase(); if (parts[j].run) return ""; } return ""; };
    const hasNot = /\bnot\b|\bnever\b/i.test(s);
    // A list of three distinct runs gets [first], [second], [third].
    const inTri = tri ? runs.filter((p) => p.start >= tri.start && p.end <= tri.end) : [];
    const triOk = inTri.length === 3 && new Set(inTri.map((p) => p.run.join(" ").toLowerCase())).size === 3;
    let triN = 0;
    parts.forEach((p, k) => {
      if (!p.run) return;
      const key = p.run.join(" ").toLowerCase();
      if (seen.has(key)) { p.name = seen.get(key); return; }
      const before = prevKeep(k);
      const one = p.run.length === 1 ? p.run[0].toLowerCase() : "";
      let name;
      if (triOk && inTri.includes(p)) name = ["first", "second", "third"][triN++];
      else if (/\d/.test(key)) name = "number";
      else if (before === "not" || before === "never") name = "expected";
      else if (before === "but" && hasNot) name = "surprise";
      else if (/^(the|a|an|my|your|his|her|its|our|their|this|that|these|those|every|each|some|no)$/.test(before)) name = "thing";
      else if (one && /ly$/.test(one) && one.length > 4) name = "how";
      else if (one && (POWER_SET.has(one) || /(?:ed|ing)$/.test(one))) name = "action";
      else if (p.start > 0 && /^\p{Lu}/u.test(p.run[0])) name = "name";
      else name = "detail";
      used[name] = (used[name] || 0) + 1;
      if (used[name] === 2) name = `other ${name}`;
      else if (used[name] > 2) name = `${name} ${used[name]}`;
      seen.set(key, name);
      p.name = name;
    });
    let frame = "";
    for (const p of parts) frame += p.gap !== undefined ? p.gap : p.keep !== undefined ? p.keep : `[${p.name}]` + (p.pending || "");
    return { frame, slots: slots(frame) };
  }
  const FRAME_FIRST = ["antithesis", "chiasmus", "tricolon", "anaphora", "epistrophe", "parallelism", "polysyndeton", "asyndeton", "question", "openLoop", "periodic", "callback", "fragment"];
  // Local frames: sentences of 4–40 words that carry a structure device.
  function localFrames(text, items) {
    const src = String(text || "");
    const out = [];
    CW.sentenceSpans(src).forEach(([a, b], k) => {
      if (out.length >= MAX_FRAMES) return;
      const n = words(src.slice(a, b)).length;
      if (n < 4 || n > 40) return;
      const here = (items || []).filter((m) => m.layer === "structure" && m.start >= a && m.end <= b && m.device !== "rhythm")
        .sort((x, y) => FRAME_FIRST.indexOf(x.device) - FRAME_FIRST.indexOf(y.device));
      if (!here.length) return;
      const rel = here.map((m) => ({ ...m, start: m.start - a, end: m.end - a }));
      const f = localFrame(src.slice(a, b), rel);
      if (f) out.push({ sentence: k, start: a, end: b, frame: f.frame, slots: f.slots, device: here[0].device, source: "local" });
    });
    return out;
  }
  // A frame from the model, checked against its sentence: the slot brackets mended ({x}, <x>, [[x]]
  // → [x]), the slot names lower case and short, and the fixed words found in the sentence, in order.
  // → { frame, slots } or null (no slot, no fixed word, or words the sentence doesn't have).
  const normWord = (w) => String(w).toLowerCase().replace(/[‘’ʼ]/g, "'");
  function cleanFrame(raw, sentence) {
    let f = String(raw || "").replace(/\s+/g, " ").trim();
    if (!f) return null;
    f = f.replace(/\[\[([^[\]]+)\]\]/g, "[$1]").replace(/\{\{?([^{}]+)\}?\}/g, "[$1]").replace(/<([^<>]+)>/g, "[$1]").replace(/【([^【】]+)】/g, "[$1]");
    // Wrapped in quotes the sentence doesn't have.
    if (/^["“]/.test(f) && /["”]$/.test(f) && !/^["“]/.test(String(sentence).trim())) f = f.slice(1, -1).trim();
    // Keep well-formed [slots]; drop any stray bracket.
    const pieces = [];
    let rest = f;
    for (;;) {
      const m = /\[([^[\]]*)\]/.exec(rest);
      if (!m) { pieces.push({ t: rest.replace(/[[\]]/g, "") }); break; }
      pieces.push({ t: rest.slice(0, m.index).replace(/[[\]]/g, "") });
      const name = m[1].toLowerCase().replace(/[_]+/g, " ").replace(/[^\p{L}\p{N} '’-]+/gu, "").replace(/\s+/g, " ").trim().split(" ").slice(0, 4).join(" ").slice(0, 28).trim();
      pieces.push(name ? { slot: name } : { t: "" });
      rest = rest.slice(m.index + m[0].length);
    }
    const frame = pieces.map((p) => (p.slot ? `[${p.slot}]` : p.t)).join("").replace(/\s{2,}/g, " ").trim();
    const names = pieces.filter((p) => p.slot).map((p) => p.slot);
    if (!names.length || names.length > 10) return null;
    const fixed = words(pieces.filter((p) => !p.slot).map((p) => p.t).join(" ")).map((w) => normWord(w[0]));
    if (!fixed.length) return null;
    const have = words(sentence).map((w) => normWord(w[0]));
    let j = 0;
    for (const w of fixed) { while (j < have.length && have[j] !== w) j++; if (j >= have.length) return null; j++; }
    if (frame.length > String(sentence).length * 2 + 40) return null;
    return { frame, slots: names };
  }

  // ── Rhythm and arc ──
  const rhythm = (text) => CW.sentenceSpans(String(text || "")).map(([a, b]) => words(String(text).slice(a, b)).length);
  // Arc parts by sentence numbers (1-based, inclusive) → in order, covering the passage without
  // overlap or gaps (a gap goes to the part before it; the first part starts at the first sentence).
  function cleanArc(parts, spans) {
    const n = spans.length;
    if (!n || !Array.isArray(parts)) return [];
    const roleOf = (r) => {
      const s = squash(r);
      if (ROLES.includes(s)) return s;
      return /intro|open|hook|grab/.test(s) ? "hook" : /context|background|setup|scene/.test(s) ? "setup" : /thesis|point|claim|idea|argument/.test(s) ? "claim"
        : /evidence|example|proof|support|story|data/.test(s) ? "proof" : /pivot|twist|turn|but|shift/.test(s) ? "turn"
        : /resolution|punch|payoff|reveal|lesson/.test(s) ? "payoff" : /conclu|close|end|cta|call/.test(s) ? "close" : "";
    };
    const list = [];
    for (const p of parts) {
      if (!p || typeof p !== "object") continue;
      const range = Array.isArray(p.s) ? p.s : Array.isArray(p.sentences) ? p.sentences : null;
      let from = Number(range ? range[0] : p.from ?? p.start ?? p.s), to = Number(range ? range[range.length - 1] : p.to ?? p.end ?? from);
      const role = roleOf(p.r ?? p.role);
      if (!role || !Number.isFinite(from)) continue;
      if (!Number.isFinite(to)) to = from;
      from = Math.max(1, Math.min(n, Math.round(from))); to = Math.max(from, Math.min(n, Math.round(to)));
      list.push({ from, to, role, label: oneLine(p.l ?? p.label).slice(0, 40) });
    }
    list.sort((x, y) => x.from - y.from || y.to - y.from - (x.to - x.from));
    const out = [];
    for (const p of list) {
      const prev = out[out.length - 1];
      const from = prev ? Math.max(p.from, prev.to + 1) : 1;
      if (from > p.to) continue;
      if (prev && from > prev.to + 1) prev.to = from - 1;
      out.push({ ...p, from });
    }
    if (!out.length) return [];
    out[out.length - 1].to = n;
    return out.map((p) => ({ start: spans[p.from - 1][0], end: spans[p.to - 1][1], role: p.role, label: p.label || ROLE_LABELS[p.role], from: p.from - 1, to: p.to - 1 }));
  }

  // The local analysis (no model): marks, rough frames, no arc, the rhythm.
  function analyse(text) {
    const items = local(text);
    return { version: 2, source: "local", items, frames: localFrames(text, items), arc: [], rhythm: rhythm(text) };
  }
  // A result cached before version 2 ({ items } with types only) → read as version 1: each mark gets
  // its device (its type) and layer; no frames or arc (asking again upgrades it).
  function upgrade(record, text) {
    if (record && record.version === 2) return { version: 2, source: "model", items: (record.items || []).map((a) => mark(a, "model")), frames: record.frames || [], arc: record.arc || [], rhythm: rhythm(text) };
    const items = Array.isArray(record) ? record : (record && record.items) || [];
    return { version: 1, source: "model", items: items.filter((a) => a && Number.isFinite(a.start)).map((a) => mark(a, "model")), frames: [], arc: [], rhythm: rhythm(text) };
  }

  // ── The model: the exact prompt, in one place ──
  const SYSTEM = "You are a writing coach. Your student writes short posts and essays, and studies great prose to see how each sentence is built so they can build their own the same way. " +
    "Name the devices in the passage, give each sentence worth reusing a fill-in frame, and name the passage's parts. Reply with JSON only: no prose, no code fences.";
  function messages(passage, meta = {}) {
    const src = String(passage || "");
    const numbered = CW.sentenceSpans(src).map(([a, b], k) => `[${k + 1}] ${src.slice(a, b).replace(/\s+/g, " ")}`).join("\n");
    const devices = DEVICE_KEYS.map((k) => `${k} (${DEVICES[k].hint})`).join("; ");
    const user = [
      `Passage${meta.title ? ` (from “${meta.title}”${meta.author ? ` by ${meta.author}` : ""})` : ""}, sentence by sentence:`,
      numbered || src, "",
      `Device keys: ${devices}.`, "",
      'Return {"marks":[…],"frames":[…],"arc":[…]}.',
      'marks: 6 to 16 of the clearest devices, in reading order, overlapping where they do. Each {"d":"<device key>","s":<sentence number>,"q":"<exact words copied from that sentence, at most 120 characters>","n":"<why it works on the reader, at most 14 words>"}.',
      'frames: only builds worth reusing, at most 6 in all. Each {"s":<sentence number>,"f":"<frame>","d":"<the device it mainly shows>"}. A frame is the sentence with its content swapped for [slots] named by role (what goes there: [claim], [opposite], [proof], [number]), not by grammar. Keep the small words and the punctuation, so the frame still reads as a sentence.',
      'Two or three short sentences in a row that make one move together (a contrast pair, a setup and its punch, a question and its answer) get one frame over all of them: add "to":<last sentence number>.',
      'A sentence over about 40 words may get up to three frames, one for each part worth reusing: add "q":"<the exact words that part frames>".',
      'Example: "It was the best of times, it was the worst of times." → "It was the [extreme] of [period], it was the [opposite extreme] of [period]."',
      'Example: "I came, I saw, I conquered." → "I [action], I [action], I [final action]."',
      'Example over two sentences ("s":4,"to":5): "Everyone called it a pricing trick. It was a time trick." → "Everyone called it a [surface] trick. It was a [real] trick."',
      'arc: the passage\'s parts in order, covering every sentence once. Each {"from":<first sentence>,"to":<last sentence>,"r":"hook|setup|claim|proof|turn|payoff|close","l":"<2 to 5 words>"}. [] if it is too short to have parts.',
      "Copy quotes exactly. Do not grade or rewrite the student's writing.",
    ].join("\n");
    return [{ role: "system", content: SYSTEM }, { role: "user", content: user }];
  }
  function request(model, passage, meta) {
    return { model: model || DEFAULT_MODEL, messages: messages(passage, meta), temperature: 0.2, max_tokens: MAX_TOKENS };
  }

  // The model's reply → a version 2 analysis. Copes with JSON in a code fence or with text around it,
  // a reply cut off at the token limit (the complete entries are kept), the version 1 shape
  // ({ items: [{ type, quote, note }] }), quotes not in the passage (dropped), unknown devices
  // ("Striking phrase"), frames whose words don't match their sentence (dropped), odd slot
  // brackets (mended), and an arc that overlaps or leaves gaps (made to cover the passage once).
  function parse(content, passage) {
    const src = String(passage || "");
    const spans = CW.sentenceSpans(src);
    const raw = String(content || "").trim();
    const data = readJson(raw);
    const marksIn = Array.isArray(data) ? data : data && typeof data === "object" ? (Array.isArray(data.marks) ? data.marks : Array.isArray(data.items) ? data.items : Array.isArray(data.m) ? data.m : []) : [];
    const items = [];
    for (const it of marksIn) {
      if (!it || typeof it !== "object") continue;
      const quote = typeof it.q === "string" ? it.q : typeof it.quote === "string" ? it.quote : null;
      if (!quote) continue;
      const k = Number(it.s ?? it.sentence) - 1;
      const at = (spans[k] && find(src, quote, spans[k][0], spans[k][1])) || find(src, quote);
      if (!at) continue;
      const device = deviceOf(it.d ?? it.device ?? it.type);
      if (items.some((x) => x.device === device && x.start === at[0] && x.end === at[1])) continue;
      items.push(mark({ device, start: at[0], end: at[1], quote: src.slice(at[0], at[1]), note: oneLine(it.n ?? it.note).slice(0, 200), source: "model" }, "model"));
      if (items.length >= MAX_ITEMS) break;
    }
    items.sort((x, y) => x.start - y.start || x.end - y.end);
    const framesIn = data && typeof data === "object" && !Array.isArray(data) ? data.frames || data.f || [] : [];
    const frames = parseFrames(Array.isArray(framesIn) ? framesIn : [], src, spans);
    const arcIn = data && typeof data === "object" && !Array.isArray(data) ? data.arc || data.a : [];
    return { version: 2, source: "model", items, frames, arc: cleanArc(arcIn, spans), rhythm: rhythm(src) };
  }
  // The model's frames → placed frames, in reading order, none overlapping, at most MAX_FRAMES.
  //   { s, f, d }            one sentence (start/end = the sentence);
  //   { s, to, f, d }        a run of 2–3 sentences that make one move (to: last sentence, inclusive);
  //   { s, q, f, d }         part of a long sentence: q is the exact words it frames (its start/end).
  // Nearest valid reading: a `to` before `s` is ignored; a run over MAX_RUN sentences is cut to MAX_RUN;
  // a `q` not in the sentence is ignored; several frames for one sentence without `q` are placed by
  // their fixed words. A frame whose words aren't in its text, or that overlaps one already kept, is dropped.
  function parseFrames(list, src, spans) {
    const out = [];
    const perSentence = {};
    for (const f of list) if (f && typeof f === "object") { const k = Number(f.s ?? f.sentence) - 1; perSentence[k] = (perSentence[k] || 0) + 1; }
    const cursor = {}; // per sentence: where the last part frame ended (for placing frames without q)
    for (const f of list) {
      if (out.length >= MAX_FRAMES) break;
      if (!f || typeof f !== "object") continue;
      const k = Number(f.s ?? f.sentence) - 1;
      if (!spans[k]) continue;
      let to = Number(f.to ?? f.end_s ?? k + 1) - 1;
      if (!Number.isFinite(to) || to < k) to = k;
      to = Math.min(to, k + MAX_RUN - 1, spans.length - 1);
      const raw = f.f ?? f.frame;
      const d = f.d ?? f.device;
      let start = spans[k][0], end = spans[to][1], clean = null;
      const q = typeof (f.q ?? f.quote) === "string" ? f.q ?? f.quote : "";
      if (to === k && q) {
        const at = find(src, q, spans[k][0], spans[k][1]);
        if (at) { clean = cleanFrame(raw, src.slice(at[0], at[1])); if (clean) [start, end] = at; }
      }
      if (!clean && to === k && perSentence[k] > 1) {
        // Several frames for one sentence and no quote: the part its fixed words cover.
        const part = placeByWords(raw, src, Math.max(spans[k][0], cursor[k] || 0), spans[k][1]);
        if (part) { clean = cleanFrame(raw, src.slice(part[0], part[1])); if (clean) [start, end] = part; }
      }
      if (!clean) { start = spans[k][0]; end = spans[to][1]; clean = cleanFrame(raw, src.slice(start, end)); }
      if (!clean) continue;
      if (out.some((x) => x.start < end && start < x.end)) continue;
      if (to === k && out.filter((x) => x.sentence === k).length >= PARTS_PER_SENTENCE) continue;
      cursor[k] = end;
      const frame = { sentence: k, start, end, frame: clean.frame, slots: clean.slots, device: d ? deviceOf(d) : "", source: "model" };
      if (to > k) frame.to = to;
      out.push(frame);
    }
    return out.sort((x, y) => x.start - y.start);
  }
  // Where a frame's fixed words run in [from, to): from its first fixed word (or `from`, when it opens
  // with a slot) to the clause mark after its last fixed word (or `to`). → [start, end] or null.
  function placeByWords(raw, src, from, to) {
    const text = String(raw || "").replace(/\[[^[\]]*\]/g, " \u0000 ");
    const toks = text.split(/\s+/).filter(Boolean);
    const fixed = words(text.replace(/\u0000/g, " ")).map((w) => normWord(w[0]));
    if (!fixed.length) return null;
    const have = [...String(src).slice(from, to).matchAll(WORD)].map((m) => ({ w: normWord(m[0]), a: from + m.index, b: from + m.index + m[0].length }));
    let j = 0, first = null, last = null;
    for (const w of fixed) { while (j < have.length && have[j].w !== w) j++; if (j >= have.length) return null; if (!first) first = have[j]; last = have[j]; j++; }
    const opensWithSlot = toks[0] === "\u0000";
    const closesWithSlot = toks.filter((t) => /[\p{L}\p{N}\u0000]/u.test(t)).pop() === "\u0000";
    const start = opensWithSlot ? from : first.a;
    let end = last.b;
    if (closesWithSlot) {
      // The slot after the last fixed word runs to the next clause mark.
      const after = /[,;:.!?…—]/.exec(String(src).slice(last.b + 1, to));
      end = after ? last.b + 1 + after.index : to;
    }
    while (end > start && /\s/.test(src[end - 1])) end--;
    return end > start ? [start, end] : null;
  }
  // JSON from a reply: as it is, else between its outer braces, else repaired after a cut-off.
  function readJson(raw) {
    const attempt = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
    let data = attempt(raw);
    if (data !== undefined) return data;
    const fence = /```(?:json)?\s*([\s\S]*?)(?:```|$)/i.exec(raw);
    const body = fence ? fence[1].trim() : raw;
    data = attempt(body);
    if (data !== undefined) return data;
    const a = body.search(/[[{]/);
    if (a < 0) return undefined;
    const open = body[a], close = open === "{" ? "}" : "]";
    const b = body.lastIndexOf(close);
    if (b > a) { data = attempt(body.slice(a, b + 1)); if (data !== undefined) return data; }
    return repair(body.slice(a));
  }
  // A reply cut off mid-way: keep everything up to the last complete value, then close what's open.
  function repair(text) {
    const stack = [];
    let str = false, esc = false, cut = null;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (str) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') str = false; continue; }
      if (c === '"') { str = true; continue; }
      if (c === "{" || c === "[") stack.push(c);
      else if (c === "}" || c === "]") { stack.pop(); cut = { at: i + 1, stack: stack.slice() }; if (!stack.length) break; }
    }
    if (!cut) return undefined;
    const closers = cut.stack.slice().reverse().map((c) => (c === "{" ? "}" : "]")).join("");
    const body = text.slice(0, cut.at).replace(/,\s*$/, "");
    try { return JSON.parse(body + closers); } catch {}
    // The last complete value was a key's value inside an object that isn't closed: drop the dangling key.
    try { return JSON.parse(body.replace(/,\s*"[^"]*"\s*:\s*$/, "") + closers); } catch { return undefined; }
  }
  // A quote's place in the passage (within [from, to) when given): exactly, else ignoring case,
  // curly quotes and runs of spaces.
  function find(src, quote, from = 0, to = src.length) {
    const q = String(quote || "").trim();
    if (!q) return null;
    const part = src.slice(from, to);
    const exact = part.indexOf(q);
    if (exact >= 0) return [from + exact, from + exact + q.length];
    const norm = (c) => (/[‘’ʼ]/.test(c) ? "'" : /[“”]/.test(c) ? '"' : /[–—]/.test(c) ? "-" : c.toLowerCase());
    const map = [], flat = [];
    for (let i = 0; i < part.length; i++) {
      if (/\s/.test(part[i])) { if (flat[flat.length - 1] === " ") continue; flat.push(" "); map.push(i); continue; }
      flat.push(norm(part[i])); map.push(i);
    }
    const target = [...q.replace(/\s+/g, " ")].map((c) => (c === " " ? " " : norm(c))).join("");
    const at = flat.join("").indexOf(target);
    if (at < 0) return null;
    return [from + map[at], from + map[at + target.length - 1] + 1];
  }

  // ── Models, prices, cost ──
  // OpenRouter's text models (the public list), Claude Haiku models first (the newest first), then
  // other Claude models, then by name.
  function textModels(data) {
    return (Array.isArray(data) ? data : [])
      .filter((m) => m && typeof m.id === "string" && (!m.architecture || !Array.isArray(m.architecture.output_modalities) || m.architecture.output_modalities.includes("text")))
      .map((m) => ({ id: m.id, name: String(m.name || m.id), created: Number(m.created) || 0,
        price: { prompt: Number(m.pricing?.prompt) || 0, completion: Number(m.pricing?.completion) || 0 } }))
      .sort((a, b) => haikuRank(b) - haikuRank(a) || (haikuRank(a) ? b.created - a.created : 0) || a.name.localeCompare(b.name));
  }
  const haikuRank = (m) => (/^anthropic\/claude.*haiku/i.test(m.id) ? 2 : /^anthropic\//.test(m.id) ? 1 : 0);
  // The model to use: the one chosen (when listed), else the newest Claude Haiku listed, else the
  // pinned default (the list couldn't be read).
  function pick(models, chosen) {
    const list = models || [];
    if (chosen && (!list.length || list.some((m) => m.id === chosen))) return chosen;
    if (!list.length) return DEFAULT_MODEL;
    const haiku = list.filter((m) => /^anthropic\/claude.*haiku/i.test(m.id)).sort((a, b) => (b.created || 0) - (a.created || 0));
    return (haiku[0] || list.find((m) => m.id === DEFAULT_MODEL) || list[0]).id;
  }
  const priceOf = (models, id) => { const m = (models || []).find((x) => x.id === id); return m && (m.price.prompt || m.price.completion) ? m.price : FALLBACK_PRICE; };
  // Before asking: about 4 characters a token in (the prompt and the passage), and a reply of marks,
  // frames and the arc that grows with the passage.
  const PROMPT_CHARS = messages("").reduce((n, m) => n + m.content.length, 0);
  function estimate(passage, price = FALLBACK_PRICE) {
    const len = String(passage || "").length;
    const input = Math.ceil((PROMPT_CHARS + len * 1.05) / 4);
    const output = Math.min(MAX_TOKENS, 300 + Math.ceil(len / 3));
    return input * price.prompt + output * price.completion;
  }
  // After: OpenRouter's own cost when it reports one, else tokens × price.
  function cost(usage, price = FALLBACK_PRICE) {
    if (!usage) return null;
    if (Number.isFinite(Number(usage.cost)) && usage.cost !== null) return Number(usage.cost);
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
    if (status === 400 || status === 404) return "That model couldn't take this request. Pick another in Craft settings.";
    if (status === 0) return "Couldn't reach OpenRouter.";
    return `OpenRouter returned an error (${status}).`;
  }

  // The cache key: the model and the passage (its length and a hash). textKey: the passage part alone.
  function textKey(passage) {
    let h = 0x811c9dc5;
    const s = String(passage || "");
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return `${s.length}|${h.toString(16)}`;
  }
  const cacheKey = (passage, model) => `${model || DEFAULT_MODEL}|${textKey(passage)}`;

  // The legend: the types that occur, in TYPES order, with counts (version 1's groups).
  function legend(items) {
    const counts = Object.create(null);
    for (const it of items || []) counts[it.type] = (counts[it.type] || 0) + 1;
    return TYPE_KEYS.filter((k) => counts[k]).map((k) => ({ type: k, label: TYPES[k].label, group: TYPES[k].group, count: counts[k] }));
  }
  // Marks per layer, in LAYERS order: [{ key, label, count }].
  function layerCounts(items) {
    const counts = table(Object.fromEntries(LAYER_KEYS.map((k) => [k, 0])));
    for (const it of items || []) counts[it.layer || layerOf(it.device || deviceOf(it.type))]++;
    return LAYERS.map((l) => ({ ...l, count: counts[l.key] }));
  }
  // "anthropic/claude-haiku-4.5" → "Claude Haiku 4.5" (for the source line).
  const modelLabel = (id) => String(id || "").replace(/^[^/]+\//, "").replace(/[-_]+/g, " ").replace(/\b\p{Ll}/gu, (c) => c.toUpperCase()).replace(/\bGpt\b/g, "GPT");
  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();

  return { OR_CHAT, modelLabel, OR_MODELS, DEFAULT_MODEL, FALLBACK_PRICE, MAX_ITEMS, MAX_FRAMES, MAX_TOKENS, GROUPS, TYPES, TYPE_KEYS,
    LAYERS, LAYER_KEYS, DEVICES, DEVICE_KEYS, ROLES, ROLE_LABELS, deviceOf, typeOf, layerOf, mark, forms, local, slots, localFrame, localFrames, cleanFrame,
    rhythm, cleanArc, parseFrames, placeByWords, analyse, upgrade, SYSTEM, messages, request, parse, readJson, find,
    textModels, pick, priceOf, estimate, cost, costLabel, errorText, textKey, cacheKey, legend, layerCounts };
})();
if (typeof module !== "undefined") module.exports = CraftModel;
