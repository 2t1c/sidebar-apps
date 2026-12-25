// Copied from edge-sidebar/audio-export-model.js by scripts/sync-shared.mjs. Don't edit here.
// Pure helpers for saving Listen articles as MP3, through OpenRouter's speech API or Azure AI
// Speech: voices, request batching, file names, error text. Used by panel/audio-export.js and tests.
const AudioExportModel = (() => {
  const AZURE_KEY = "listen_azure_v1";       // { key, region } in storage.local, entered by the user
  const OUTPUT_FORMAT = "audio-24khz-96kbitrate-mono-mp3";
  const BATCH_CHARS = 3000;                   // text per request; well under Azure's 10-minute audio limit
  const DEFAULT_VOICE = { en: "en-US-AvaMultilingualNeural", vi: "vi-VN-HoaiMyNeural" };

  const OPENROUTER_KEY = "listen_openrouter_v1";  // { key, model, voice } in storage.local, entered by the user
  const PROVIDER_KEY = "listen_audio_provider_v1"; // "openrouter" | "azure"
  const OR_SPEECH = "https://openrouter.ai/api/v1/audio/speech";
  const OR_MODELS = "https://openrouter.ai/api/v1/models?output_modalities=speech";
  const OR_KEY_INFO = "https://openrouter.ai/api/v1/key";
  const OR_DEFAULT = { model: "microsoft/mai-voice-2.1-flash", voice: "en-US-Harper:MAI-Voice-2.1-Flash" };
  const LOCALE = { en: "en-US", vi: "vi-VN" };

  // OpenRouter's speech models that list their voices, the default first, then by name.
  function speechModels(data) {
    return (Array.isArray(data) ? data : [])
      .filter((m) => m && typeof m.id === "string" && Array.isArray(m.supported_voices) && m.supported_voices.length)
      .map((m) => ({ id: m.id, name: String(m.name || m.id), voices: m.supported_voices.filter((v) => typeof v === "string"),
        perMillion: Number(m.pricing?.prompt) > 0 ? Math.round(Number(m.pricing.prompt) * 1e6 * 100) / 100 : null }))
      .sort((a, b) => (b.id === OR_DEFAULT.model) - (a.id === OR_DEFAULT.model) || a.name.localeCompare(b.name));
  }

  // "en-US-Harper:MAI-Voice-2.1-Flash" → "Harper · en-US"; plain names stay as they are.
  function orVoiceLabel(voice) {
    const m = /^([a-z]{2,3}-[A-Z]{2})-([^:]+)/.exec(String(voice || ""));
    return m ? `${m[2]} · ${m[1]}` : String(voice || "");
  }

  // The chosen voice, switched to the article's language when the model has the same speaker in
  // it (Harper in English → Harper in Vietnamese).
  function voiceForLang(voices, chosen, lang = "en") {
    const list = Array.isArray(voices) ? voices : [];
    if (!list.length) return chosen || "";
    const pick = list.includes(chosen) ? chosen : list[0];
    const locale = LOCALE[lang];
    const m = /^([a-z]{2,3}-[A-Z]{2})-(.*)$/.exec(pick);
    if (!locale || !m || m[1] === locale) return pick;
    const same = `${locale}-${m[2]}`;
    if (list.includes(same)) return same;
    return list.find((v) => v.startsWith(`${locale}-`)) || pick;
  }

  // Plain-text requests (OpenRouter takes text, not SSML): paragraphs joined by a blank line.
  const textBatches = (paragraphs, max = BATCH_CHARS) => batches(paragraphs, max).map((group) => group.join("\n\n"));

  function orErrorMessage(status, detail = "") {
    if (status === 401 || status === 403) return "OpenRouter didn't accept the key. Check it in Audio downloads.";
    if (status === 402) return "Your OpenRouter credits are used up. Add credits at openrouter.ai, then try again.";
    if (status === 429) return "OpenRouter is limiting requests right now. Try again in a minute.";
    if (status === 400) return `OpenRouter couldn't read this request${detail ? `: ${String(detail).slice(0, 160)}` : "."}`;
    if (status >= 500) return "The speech service is having trouble. Try again shortly.";
    if (status === 0) return "Couldn't reach OpenRouter. Check your connection.";
    return `OpenRouter returned an error (${status}).`;
  }

  const validRegion = (region) => /^[a-z0-9]{3,30}$/.test(String(region || "").trim());
  const endpoint = (region) => `https://${String(region).trim()}.tts.speech.microsoft.com/cognitiveservices/v1`;
  const voicesEndpoint = (region) => `https://${String(region).trim()}.tts.speech.microsoft.com/cognitiveservices/voices/list`;

  const fold = (text) => String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[đĐ]/g, "d");

  // Edge's "Microsoft AvaMultilingual Online (Natural) - English (United States)" (lang en-US)
  // is Azure's "en-US-AvaMultilingualNeural"; "Microsoft HoaiMy Online (Natural)" → "vi-VN-HoaiMyNeural".
  function azureVoice(voiceName, voiceLang, articleLang = "en") {
    const name = /^Microsoft\s+(.+?)\s+Online\b/.exec(String(voiceName || ""));
    const locale = /^[a-z]{2,3}-[A-Z]{2}$/.test(voiceLang || "") ? voiceLang : null;
    if (name && locale) return `${locale}-${fold(name[1]).replace(/[^A-Za-z]/g, "")}Neural`;
    return DEFAULT_VOICE[articleLang] || DEFAULT_VOICE.en;
  }
  const localeOf = (voice) => (/^([a-z]{2,3}-[A-Z]{2})-/.exec(voice) || [])[1] || "en-US";

  const escapeXml = (text) => String(text).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));

  // Speed 1.25× → "+25%".
  const ratePercent = (rate = 1) => { const p = Math.round(((Number(rate) || 1) - 1) * 100); return `${p >= 0 ? "+" : ""}${p}%`; };

  function ssml(paragraphs, voice, rate = 1) {
    const body = paragraphs.map((p) => `<p>${escapeXml(p)}</p>`).join("");
    return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${localeOf(voice)}">` +
      `<voice name="${escapeXml(voice)}"><prosody rate="${ratePercent(rate)}">${body}</prosody></voice></speak>`;
  }

  // Split a long paragraph at sentence ends, then at spaces, so no piece exceeds `max`.
  function splitLong(text, max) {
    if (text.length <= max) return [text];
    const out = [];
    let rest = text;
    while (rest.length > max) {
      const window = rest.slice(0, max);
      let cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "), window.lastIndexOf("! "));
      cut = cut > max * 0.4 ? cut + 1 : window.lastIndexOf(" ");
      if (cut <= 0) cut = max;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
    return out;
  }

  // Group paragraphs into requests of at most `max` characters, in order.
  function batches(paragraphs, max = BATCH_CHARS) {
    const groups = [];
    let current = [], size = 0;
    for (const paragraph of (paragraphs || []).map((p) => String(p || "").trim()).filter(Boolean)) {
      for (const piece of splitLong(paragraph, max)) {
        if (size + piece.length > max && current.length) { groups.push(current); current = []; size = 0; }
        current.push(piece);
        size += piece.length;
      }
    }
    if (current.length) groups.push(current);
    return groups;
  }

  function fileName(title, date = new Date()) {
    const clean = String(title || "Article").normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 90).trim() || "Article";
    const day = date.toISOString().slice(0, 10);
    return `${clean} (${day}).mp3`;
  }

  // A book saved chapter by chapter: the top-level sections of its contents, each a paragraph
  // range [start, end), leaving out skipped back matter (notes, index…). Text before the first
  // chapter (a preface without a heading) becomes "Opening" when there's enough of it.
  function chapterRanges(toc, total, skips = [], lengths = null) {
    const skipped = (i) => (skips || []).some(([a, b]) => i >= a && i < b);
    const list = (toc || []).filter((t) => t && Number.isInteger(t.index) && t.index >= 0 && t.index < total)
      .sort((a, b) => a.index - b.index);
    if (!list.length) return [];
    const top = Math.min(...list.map((t) => t.level || 1));
    const heads = list.filter((t) => (t.level || 1) === top).filter((t, i, all) => i === 0 || t.index !== all[i - 1].index);
    const out = [];
    const size = (a, b) => { let n = 0; for (let i = a; i < b; i++) if (!skipped(i)) n += lengths ? lengths[i] || 0 : 1; return n; };
    if (heads[0].index > 0 && size(0, heads[0].index) >= (lengths ? 2000 : 3)) out.push({ title: "Opening", start: 0, end: heads[0].index });
    heads.forEach((t, i) => {
      const end = i + 1 < heads.length ? heads[i + 1].index : total;
      if (t.skip || skipped(t.index) || !size(t.index, end)) return;
      out.push({ title: String(t.title || `Chapter ${out.length + 1}`).trim(), start: t.index, end });
    });
    return out.map((c, i) => ({ ...c, number: i + 1 }));
  }

  // "Napoleon – 05 – The Retreat from Moscow.mp3": sorts in order in Downloads.
  function chapterFileName(book, number, title, count = 99) {
    const clean = (text, max) => String(text || "").normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, max).trim();
    const width = String(Math.max(count, number)).length < 2 ? 2 : String(Math.max(count, number)).length;
    const name = clean(title, 70);
    const bare = /^\d+$/.test(name) || !name;
    return `${clean(book, 60) || "Book"} – ${String(number).padStart(width, "0")}${bare ? "" : ` – ${name}`}.mp3`;
  }

  function errorMessage(status) {
    if (status === 401 || status === 403) return "Azure didn't accept the key. Check the key and region in Audio downloads.";
    if (status === 404) return "That Azure region wasn't found. Check the region (for example eastus).";
    if (status === 429) return "Azure is limiting requests right now. Try again in a minute.";
    if (status === 400) return "Azure couldn't read this text with the chosen voice.";
    if (status >= 500) return "Azure Speech is having trouble. Try again shortly.";
    if (status === 0) return "Couldn't reach Azure. Check your connection.";
    return `Azure returned an error (${status}).`;
  }
  const retryable = (status) => status === 429 || status >= 500 || status === 0;

  // What a download will cost and how big it'll be, before it starts. The voice speaks ~16.5
  // characters a second at 1× (measured: a 195k-character book became 3 h 12 min); files are
  // mono 48 kb/s (6 kB a second).
  function estimate(chars, perMillion, rate = 1, bytesPerSecond = 6000) {
    const seconds = chars / (16.5 * (rate || 1));
    return { cost: perMillion ? chars * perMillion / 1e6 : null, seconds, bytes: seconds * bytesPerSecond };
  }
  function describeEstimate(e) {
    const mins = Math.round(e.seconds / 60);
    const length = mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${Math.max(1, mins)} min`;
    const size = e.bytes >= 1e9 ? `${(e.bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(e.bytes / 1e6))} MB`;
    const cost = e.cost === null ? "" : e.cost < 0.01 ? "<$0.01" : `$${e.cost < 10 ? e.cost.toFixed(2) : Math.round(e.cost)}`;
    return [cost, length, size].filter(Boolean).join(" · ");
  }

  return { chapterRanges, chapterFileName, estimate, describeEstimate, OPENROUTER_KEY, PROVIDER_KEY, OR_SPEECH, OR_MODELS, OR_KEY_INFO, OR_DEFAULT, speechModels, orVoiceLabel,
    voiceForLang, textBatches, orErrorMessage, AZURE_KEY, OUTPUT_FORMAT, BATCH_CHARS, DEFAULT_VOICE, validRegion, endpoint, voicesEndpoint, azureVoice,
    localeOf, escapeXml, ratePercent, ssml, batches, splitLong, fileName, errorMessage, retryable };
})();
if (typeof module !== "undefined") module.exports = AudioExportModel;
