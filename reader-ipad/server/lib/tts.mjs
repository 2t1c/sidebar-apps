// Chapter audio through OpenRouter's speech API. The key stays here; devices only ever get MP3s.
// Prices come from OpenRouter's public models list, so the cost is known (and capped) before any
// paid call is made. Every chapter made is logged in spend.json (in the store, lib/store.mjs).
// A chapter is a job in jobs.json, made a few text batches at a time, each batch kept as a part
// (audio-parts/<key>/<n>.mp3) until all are there and joined. Node runs a job straight through;
// a Worker makes one round per request (and per cron tick), so no request runs for minutes.
// Live narration asks for one short piece at a time (speech()): each is made once and kept in
// speech/ by hash(model, voice, text), so replays and the other device cost nothing; what the
// pieces cost is added up per day in speech-spend.json and counts against the same cap.
// No Node built-ins here: the Worker uses this file too.
import { AudioExportModel, CloudVoiceModel } from "./shared.mjs";
import { capCheck, dayKey } from "./guard.mjs";

const MAX_CHAPTER_CHARS = 150000; // about 2½ hours of audio, roughly $0.75 at $5 per million characters
export const MAX_PIECE_CHARS = 1500; // a live piece is ~600 characters (a lead piece ~160); this is the hard limit
const SPEND = "spend.json", LIVE_SPEND = "speech-spend.json", JOBS = "jobs.json";

export function createTts({ store, platform, library, apiKey, base = "https://openrouter.ai/api/v1", model = AudioExportModel.OR_DEFAULT.model,
  defaultVoice = AudioExportModel.OR_DEFAULT.voice, dailyCap = 5, requestCap = 2, fetchImpl = fetch, now = () => Date.now(), log = () => {},
  timeZone, runToEnd = true, concurrency = 3, leaseMs = 120e3, chapterRetries = 3 }) {
  const making = new Map();   // live pieces being made: hash → promise (two asks for one piece share it)
  const driving = new Set();  // chapter jobs this process is working on
  let models = { at: 0, list: [] };
  const today = () => dayKey(now(), timeZone);

  // The speech model's voices and price per million characters (cached for 6 hours).
  async function modelInfo() {
    if (now() - models.at > 6 * 3600e3 || !models.list.length) {
      try {
        const res = await fetchImpl(`${base}/models?output_modalities=speech`);
        if (res.ok) models = { at: now(), list: AudioExportModel.speechModels((await res.json()).data) };
      } catch (error) { log(`models list: ${error.message}`); }
    }
    const m = models.list.find((x) => x.id === model);
    return { model, voices: m ? m.voices : [defaultVoice], perMillion: m ? m.perMillion : null };
  }

  // The book's chapters (top-level contents entries, back matter left out), with their text.
  async function chapters(id) {
    const [meta, book] = await Promise.all([library.meta(id), library.text(id)]);
    if (!meta || !book) return null;
    const lengths = book.paragraphs.map((p) => p.length);
    return chapterRanges(book, lengths).map((c) => {
      const paragraphs = [];
      for (let i = c.start; i < c.end; i++) if (!(book.skips || []).some(([a, b]) => i >= a && i < b)) paragraphs.push(book.paragraphs[i]);
      return { ...c, paragraphs, chars: paragraphs.reduce((n, p) => n + p.length, 0) };
    });
  }

  // Chapters of a size worth a download: the top level of the contents, unless its sections are
  // very long (Napoleon's "Part One" holds nine chapters), then the next level down. A part's own
  // title page (a few words) joins the chapter after it.
  function chapterRanges(book, lengths) {
    const n = book.paragraphs.length;
    const levels = [...new Set((book.toc || []).map((t) => t.level || 1))].sort((a, b) => a - b);
    const sizeOf = (c) => { let k = 0; for (let i = c.start; i < c.end; i++) if (!(book.skips || []).some(([a, b]) => i >= a && i < b)) k += lengths[i]; return k; };
    let ranges = [];
    for (const level of levels.length ? levels : [1]) {
      // A part and its first chapter often start at the same paragraph: name it after the chapter.
      const byIndex = new Map();
      for (const t of (book.toc || []).filter((x) => (x.level || 1) <= level)) if (!byIndex.has(t.index) || (t.level || 1) > (byIndex.get(t.index).level || 1)) byIndex.set(t.index, t);
      const flat = [...byIndex.values()].map((t) => ({ ...t, level: 1 }));
      ranges = AudioExportModel.chapterRanges(flat, n, book.skips, lengths);
      if (Math.max(0, ...ranges.map(sizeOf)) <= MAX_CHAPTER_CHARS) break;
    }
    const merged = [];
    for (let i = 0; i < ranges.length; i++) {
      const c = ranges[i], next = ranges[i + 1];
      const levelAt = (at) => Math.min(...(book.toc || []).filter((t) => t.index === at).map((t) => t.level || 1), 9);
      if (next && next.start === c.end && levelAt(c.start) < levelAt(next.start) && sizeOf(c) < 2000) { next.start = c.start; continue; }
      merged.push(c);
    }
    return merged.map((c, i) => ({ ...c, number: i + 1 }));
  }

  const keyOf = async (id, c, voice, speed) => (await platform.sha256Hex(JSON.stringify([id, c.start, c.end, model, voice, speed]))).slice(0, 24);
  const audioKey = (id, key) => `audio/${id}/${key}.mp3`;
  const partKey = (key, i) => `audio-parts/${key}/${i}.mp3`;
  const speedOf = (s) => { const n = Number(s); return Number.isFinite(n) && n >= 0.5 && n <= 2 ? Math.round(n * 100) / 100 : 1; };

  // ── Spending ──
  const spends = () => store.readJson(SPEND, []);
  const jobsAll = () => store.readJson(JOBS, {});
  // `jobs` and `live`: the copy an update is about to write back, so the check and the write are one.
  // Jobs are read before spend.json: a chapter is in spend.json before it leaves jobs.json, so one
  // finishing meanwhile is counted twice for a moment, never missed.
  async function spentOn(day, { jobs, live } = {}) {
    if (!jobs) jobs = await jobsAll();
    const [list, days] = await Promise.all([spends(), live || liveDays()]);
    let total = 0;
    for (const s of list) if (s.day === day) total += s.status === "failed" ? s.cost * (s.part || 0) : s.cost;
    for (const job of Object.values(jobs)) if (job.status === "working" && job.day === day) total += job.cost;
    total += (days[day] || {}).cost || 0;
    return Math.round(total * 1e6) / 1e6;  // live pieces cost fractions of a cent
  }
  // Live narration's share: { days: { "YYYY-MM-DD": { chars, cost, pieces } } }, the last 35 days.
  const liveDays = async () => (await store.readJson(LIVE_SPEND, { days: {} })).days || {};
  function addLive(days, day, chars, cost, pieces) {
    const d = days[day] || { chars: 0, cost: 0, pieces: 0 };
    days[day] = { chars: d.chars + chars, cost: Math.round((d.cost + cost) * 1e6) / 1e6, pieces: d.pieces + pieces };
    const oldest = dayKey(now() - 35 * 86400e3, timeZone);
    for (const k of Object.keys(days)) if (k < oldest) delete days[k];
  }
  // Written down before the paid call, if it still fits under the cap: pieces asked for at once (here or
  // in another isolate) can't all fit in what's left, and a piece is never paid for without being
  // counted. → null when it's reserved, else the answer to give.
  async function reserveLive(day, chars, cost, allow) {
    let refusal = null, allowed = null;
    await store.update(LIVE_SPEND, async (data) => {
      refusal = null;
      const days = data.days || (data.days = {});
      const spentToday = await spentOn(day, { live: days });
      const cap = capCheck({ cost, spentToday, dailyCap, requestCap });
      if (!cap.ok) {
        refusal = { status: "over-cap", message: cost === null ? cap.message : `Today's limit for cloud audio is reached: $${spentToday.toFixed(2)} of $${dailyCap.toFixed(2)} spent.` };
        return false;
      }
      if (allowed === null) allowed = allow();
      if (!allowed) { refusal = { status: "limited", message: "Too many cloud voice requests. Try again in a while." }; return false; }
      addLive(days, day, chars, cost, 1);
    }, { days: {} });
    return refusal && refusal.status === "over-cap" ? { ...refusal, ...(await spending()) } : refusal;
  }
  // OpenRouter refused the piece: it cost nothing. (Tried once: taken off twice, it would be missing.)
  const refundLive = (day, chars, cost) => store.update(LIVE_SPEND, (data) => { addLive(data.days || (data.days = {}), day, -chars, -cost, -1); }, { days: {} }, { retryRefused: false })
    .catch((error) => log(`live audio: a refused piece stays counted (${error.message})`));
  async function spending() {
    const day = today();
    const [spentToday, live, list] = await Promise.all([spentOn(day), liveDays(), spends()]);
    return { day, spentToday, liveToday: Math.round(((live[day] || {}).cost || 0) * 1e6) / 1e6, dailyCap, requestCap, recent: list.slice(-20).reverse() };
  }
  // One entry per job (entry.job), so recording it again after a refused write doesn't count it twice.
  const record = (entry) => store.update(SPEND, (list) => {
    const i = list.findIndex((s) => s.job === entry.job);
    if (i >= 0) list[i] = entry; else list.push(entry);
    return list.slice(-2000);
  }, []);
  const entryOf = (job, at) => ({ at, day: job.day, job: `${job.key}:${job.at}`, book: job.id, title: job.title, chapter: job.number, chapterTitle: job.chapterTitle, chars: job.chars, cost: job.cost, voice: job.voice, speed: job.speed });

  async function estimate(id, voiceAsked, speedAsked, { defer = () => {} } = {}) {
    const list = await chapters(id);
    if (!list) return null;
    const [info, meta, jobs, made, spent] = await Promise.all([modelInfo(), library.meta(id), jobsAll(), store.keys(`audio/${id}/`), spending()]);
    const ready = new Set(made);
    const voice = AudioExportModel.voiceForLang(info.voices, voiceAsked || defaultVoice, meta.lang);
    const speed = speedOf(speedAsked);
    const keys = await Promise.all(list.map((c) => keyOf(id, c, voice, speed)));
    // The app asks every few seconds while a chapter is being made: on a Worker that's what
    // moves the job along (one round each time), and anywhere it picks up a job left by a restart.
    for (const key of keys) if (jobs[key] && jobs[key].status === "working" && !driving.has(key)) defer(drive(key));
    return {
      enabled: !!apiKey, model, voice, voices: info.voices, perMillion: info.perMillion, speed, ...spent,
      chapters: list.map((c, i) => {
        const e = AudioExportModel.estimate(c.chars, info.perMillion, speed);
        const key = keys[i], job = jobs[key];
        return { number: c.number, title: c.title, start: c.start, end: c.end, chars: c.chars, cost: e.cost, seconds: e.seconds, bytes: e.bytes, key,
          ready: ready.has(audioKey(id, key)), working: !!job && job.status === "working", done: job ? job.done : 0, total: job ? job.total : 0,
          failed: job && job.status === "failed" ? job.message : "" };
      }),
    };
  }

  // Start (or report on) one chapter. Idempotent: asking again while it's being made returns progress.
  async function generate(id, number, voiceAsked, speedAsked, { defer = () => {} } = {}) {
    const list = await chapters(id);
    const c = list && list.find((x) => x.number === Number(number));
    if (!c) return { status: "missing", message: "That chapter isn't in this book." };
    const [info, meta] = await Promise.all([modelInfo(), library.meta(id)]);
    const voice = AudioExportModel.voiceForLang(info.voices, voiceAsked || defaultVoice, meta.lang);
    const speed = speedOf(speedAsked);
    const key = await keyOf(id, c, voice, speed);
    const made = await store.head(audioKey(id, key));
    if (made) return { status: "ready", key, bytes: made.size };
    const running = (await jobsAll())[key];
    if (running && running.status === "working") { if (!driving.has(key)) defer(drive(key)); return { status: "working", key, done: running.done, total: running.total }; }
    if (running && running.status === "failed") { await store.update(JOBS, (jobs) => { delete jobs[key]; }, {}); return { status: "failed", key, message: running.message }; }
    if (!apiKey) return { status: "disabled", message: "Cloud audio isn't set up on the server (no OpenRouter key)." };
    if (!info.voices.includes(voice)) return { status: "failed", message: "That voice isn't available." };
    const cost = AudioExportModel.estimate(c.chars, info.perMillion, speed).cost;
    const day = today();
    const total = AudioExportModel.textBatches(c.paragraphs).length;
    const job = { status: "working", key, id, number: c.number, start: c.start, end: c.end, voice, speed, cost, day, total, done: 0, parts: new Array(total).fill(0), claims: {},
      at: now(), title: meta.title, chapterTitle: c.title, chars: c.chars };
    // The cap is checked against the very jobs.json the job is added to (the jobs being made count), so
    // chapters asked for at the same moment can't all fit in what's left.
    let fresh = false, cap = null;
    await store.update(JOBS, async (jobs) => {
      fresh = !jobs[key]; cap = null;
      if (!fresh) return false;
      cap = capCheck({ cost, spentToday: await spentOn(day, { jobs }), dailyCap, requestCap });
      if (!cap.ok) { fresh = false; return false; }
      jobs[key] = job;
    }, {});
    if (cap && !cap.ok) return { status: "over-cap", message: cap.message, ...(await spending()) };
    if (fresh) defer(drive(key));
    return { status: "working", key, done: 0, total };
  }

  // Work on a job: round after round to the end (Node, the cron), or one round (a Worker request).
  // `until` stops starting new rounds after that time.
  function drive(key, { toEnd = runToEnd, until = Infinity } = {}) {
    driving.add(key);
    return (async () => {
      try { while ((await advance(key)) && toEnd && now() < until); }
      catch (error) { log(`audio job ${key}: ${error.message}`); }
      finally { driving.delete(key); }
    })();
  }

  // One round: claim up to `concurrency` batches nobody is making (a claim lapses after leaseMs,
  // e.g. a Worker cut off mid-call), make them, store each as a part. True if there's more to do.
  async function advance(key) {
    const t = now();
    let claimed = [];
    const jobs = await store.update(JOBS, (all) => {
      claimed = [];
      const j = all[key];
      if (!j || j.status !== "working") return false;
      const active = Object.values(j.claims).filter((at) => t - at < leaseMs).length;
      for (let i = 0; i < j.total && claimed.length < concurrency - active; i++) if (!j.parts[i] && !(t - (j.claims[i] || -Infinity) < leaseMs)) { j.claims[i] = t; claimed.push(i); }
      if (!claimed.length) return false;
    }, {});
    const job = jobs[key];
    if (!job || job.status !== "working") return false;
    if (!claimed.length) {
      if (job.parts.every(Boolean)) await finish(key);
      return false;
    }
    const c = ((await chapters(job.id)) || []).find((x) => x.start === job.start && x.end === job.end);
    const batches = c ? AudioExportModel.textBatches(c.paragraphs) : [];
    if (batches.length !== job.total) { await fail(key, new Error("The book's text changed while its audio was being made.")); return false; }
    // Settled, not raced: a failure waits for the other calls, so none of them writes a part
    // after the job is marked failed and tidied.
    // `paid`: batches paid for (or perhaps paid for) that won't be in job.done if the job fails now.
    let paid = 0;
    const results = await Promise.allSettled(claimed.map(async (i) => {
      // Made before, but noting it in jobs.json was refused: it's used, not paid for again.
      const have = await store.head(partKey(key, i));
      let size = have && have.uploaded && have.uploaded.getTime() >= job.at ? have.size : 0;
      if (!size) {
        let data;
        try { data = await speak({ model, input: batches[i], voice: job.voice, response_format: "mp3", speed: job.speed }, { retries: chapterRetries }); }
        catch (error) { if (!error.status || error.unanswered) paid++; throw error; } // no answer: it may have been billed
        try { await store.put(partKey(key, i), data); }
        catch (error) { paid++; throw error; }
        size = data.length;
      }
      try {
        await store.update(JOBS, (all) => {
          const j = all[key];
          if (!j || j.status !== "working") return false;
          j.parts[i] = size;
          j.done = j.parts.filter(Boolean).length;
          delete j.claims[i];
        }, {});
      } catch (error) { paid++; log(`audio job ${key}: part ${i} is stored, but not noted yet (${error.message})`); } // its claim lapses, then it's found above
    }));
    const failed = results.find((r) => r.status === "rejected");
    if (failed) { await fail(key, failed.reason, paid, claimed); return false; }
    const after = (await jobsAll())[key];
    if (after && after.status === "working" && after.parts.every(Boolean)) { await finish(key); return false; }
    return true;
  }

  // All parts made: join them (MP3 frames join end to end, streamed, never all in memory), log
  // the spend, tidy up. Claimed in jobs.json first so two isolates don't both do it.
  async function finish(key) {
    const t = now();
    let mine = false;
    const jobs = await store.update(JOBS, (all) => {
      const j = all[key];
      mine = !!j && j.status === "working" && !(t - (j.finishing || -Infinity) < leaseMs);
      if (!mine) return false;
      j.finishing = t;
    }, {});
    if (!mine) return;
    const job = jobs[key];
    const size = job.parts.reduce((n, b) => n + b, 0);
    let i = 0;
    const joined = new ReadableStream({
      async pull(out) {
        if (i >= job.total) return out.close();
        out.enqueue(await store.bytes(partKey(key, i++)));
      },
    });
    await store.put(audioKey(job.id, key), joined, { size });
    await record({ ...entryOf(job, t), status: "made", bytes: size });
    await store.update(JOBS, (all) => { delete all[key]; }, {});
    await store.removePrefix(`audio-parts/${key}/`);
  }

  // Recorded first: until jobs.json says it failed, a job counts in full. `paid`: batches paid for in this
  // round that couldn't be stored; `claimed`: this round's batches (others still claimed are another
  // isolate's, being made now).
  async function fail(key, error, paid = 0, claimed = []) {
    const job = (await jobsAll())[key];
    if (!job || job.status !== "working") return;
    // Parts already made were paid for; count that share against the cap.
    const t = now(), others = Object.keys(job.claims).filter((i) => !claimed.includes(Number(i)) && !job.parts[i] && t - job.claims[i] < leaseMs).length;
    await record({ ...entryOf(job, t), status: "failed", part: job.total ? Math.min(1, (job.done + paid + others) / job.total) : 0, message: error.message });
    await store.update(JOBS, (all) => {
      const j = all[key];
      if (!j || j.status !== "working") return false;
      Object.assign(j, { status: "failed", message: error.message, claims: {} });
    }, {});
    await store.removePrefix(`audio-parts/${key}/`);
    log(`audio failed for ${job.id} chapter ${job.number}: ${error.message}`);
  }

  // Jobs left working (the cron calls this): each driven to the end, or until `until`.
  async function resume({ until } = {}) {
    const jobs = await jobsAll();
    await Promise.all(Object.keys(jobs).filter((k) => jobs[k].status === "working" && !driving.has(k)).map((k) => drive(k, { toEnd: true, until })));
  }

  // One speech request. A chapter retries patiently (3 times, backing off to 15 s); a live piece
  // retries once, quickly, because someone is waiting for it. The error carries OpenRouter's status, and
  // `unanswered` when any of the tries got no answer.
  async function speak(body, { retries = 3, delay = (attempt) => Math.min(15000, 1000 * 2 ** attempt) } = {}) {
    let unanswered = false;
    for (let attempt = 0; ; attempt++) {
      let res = null;
      try {
        res = await fetchImpl(`${base}/audio/speech`, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      } catch {}
      const status = res ? res.status : 0;
      if (!res) unanswered = true;
      if (res && res.ok) return new Uint8Array(await res.arrayBuffer());
      if (!AudioExportModel.retryable(status) || attempt >= retries) {
        let detail = "";
        try { detail = (await res.json())?.error?.message || ""; } catch {}
        throw Object.assign(new Error(AudioExportModel.orErrorMessage(status, detail).replace("Check it in Audio downloads.", "Check OPENROUTER_API_KEY on the server.")), { status, unanswered });
      }
      await new Promise((r) => setTimeout(r, delay(attempt)));
    }
  }

  // ── Live narration: one piece of text → one MP3, at speed 1 (the app sets the speed) ──
  // What the app needs to offer the cloud voice: on or off, the voices, the price, today's spend.
  async function speechInfo() {
    const info = await modelInfo();
    const { recent, ...spent } = await spending();
    return { enabled: !!apiKey, model, voice: defaultVoice, voices: info.voices, perMillion: info.perMillion, maxChars: MAX_PIECE_CHARS, ...spent };
  }
  const pieceHash = (voice, text) => platform.sha256Hex(JSON.stringify([String(model), String(voice), String(text)]));
  const pieceKey = (hash) => `speech/${hash.slice(0, 2)}/${hash}.mp3`;

  // { status: "ready", data, cached } or { status: "invalid" | "disabled" | "over-cap" | "limited" |
  // "credits" | "key" | "busy" | "failed", message }. `allow()` is asked just before a paid call
  // (the per-address rate limit), so cached pieces never use it up.
  async function speech(text, voiceAsked, { allow = () => true } = {}) {
    if (typeof text !== "string" || !text.trim()) return { status: "invalid", message: "There's no text to read." };
    if (text.length > MAX_PIECE_CHARS) return { status: "invalid", message: `At most ${MAX_PIECE_CHARS} characters at a time.` };
    const voice = typeof voiceAsked === "string" && voiceAsked ? voiceAsked : defaultVoice;
    if (voice.length > 200) return { status: "invalid", message: "That voice isn't available." };
    const hash = await pieceHash(voice, text);
    const key = pieceKey(hash);
    if (making.has(hash)) return making.get(hash);
    const stored = await store.bytes(key);
    if (stored) return { status: "ready", data: stored, cached: true };
    if (!apiKey) return { status: "disabled", message: "Cloud audio isn't set up on the server (no OpenRouter key)." };
    if (making.has(hash)) return making.get(hash);
    const info = await modelInfo();
    if (making.has(hash)) return making.get(hash);
    if (!info.voices.includes(voice)) return { status: "invalid", message: "That voice isn't available." };
    const cost = info.perMillion === null ? null : CloudVoiceModel.costOf(text.length, info.perMillion);
    const day = today();
    const pending = (async () => {
      try {
        const refusal = await reserveLive(day, text.length, cost, allow);
        if (refusal) return refusal;
        let data;
        try { data = await speak(CloudVoiceModel.speechBody(model, voice, text), { retries: 1, delay: () => 600 }); }
        catch (error) { if (error.status && !error.unanswered) await refundLive(day, text.length, cost); throw error; } // no answer: it may have been billed, so it stays counted
        // Paid for: it's answered even if it can't be kept.
        try { await store.put(key, data); } catch (error) { log(`live audio: a piece couldn't be stored (${error.message})`); }
        return { status: "ready", data, cached: false };
      } catch (error) {
        log(`live audio failed: ${error.message}`);
        const status = error.status === 402 ? "credits" : error.status === 401 || error.status === 403 ? "key" : error.status === 429 ? "busy" : "failed";
        return { status, message: error.message, upstream: error.status || 0 };
      }
    })();
    const job = pending.finally(() => making.delete(hash));
    making.set(hash, job);
    return job;
  }

  const audioKeyOf = (id, key) => (/^[0-9a-f]{24}$/.test(key) ? audioKey(id, key) : null);
  async function removeAudio(id, key) {
    const k = audioKeyOf(id, key);
    if (!k || !(await store.head(k))) return false;
    await store.remove(k);
    return true;
  }

  return { estimate, generate, audioKey: audioKeyOf, removeAudio, spending, chapters, modelInfo, speech, speechInfo, resume, drive };
}
