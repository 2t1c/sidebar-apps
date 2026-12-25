// The word under a selection in the Reader, and its meaning from the free English dictionary
// (api.dictionaryapi.dev). Only a single word is looked up (a phrase or a sentence isn't), and only
// that word is sent. Pure helpers here; reader.js does the fetching and shows it in the highlight popup.
const DictionaryModel = (() => {
  const API = "https://api.dictionaryapi.dev/api/v2/entries/en/";
  // "Memory," → "memory"; "self-evident" stays; two words or a number → "".
  function wordOf(text) {
    const t = String(text || "").trim().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "").replace(/[’']s$/i, "");
    if (!t || t.length > 40 || !/^\p{L}+(?:[-’']\p{L}+)*$/u.test(t)) return "";
    return t.toLowerCase().replace(/’/g, "'");
  }
  // Simpler forms to try when the word itself isn't found: "studies" → "study", "walked" → "walk".
  function baseForms(word) {
    const w = String(word || ""), out = [];
    const add = (x) => { if (x && x.length > 1 && x !== w && !out.includes(x)) out.push(x); };
    if (/ies$/.test(w)) add(w.slice(0, -3) + "y");
    if (/(ss|sh|ch|x|z|o)es$/.test(w)) add(w.slice(0, -2));
    if (/s$/.test(w) && !/ss$/.test(w)) add(w.slice(0, -1));
    if (/ied$/.test(w)) add(w.slice(0, -3) + "y");
    if (/ed$/.test(w)) { add(w.slice(0, -2)); add(w.slice(0, -1)); if (/(\w)\1ed$/.test(w)) add(w.slice(0, -3)); }
    if (/ing$/.test(w)) { add(w.slice(0, -3)); add(w.slice(0, -3) + "e"); if (/(\w)\1ing$/.test(w)) add(w.slice(0, -4)); }
    if (/ly$/.test(w)) add(w.slice(0, -2));
    if (/er$/.test(w)) add(w.slice(0, -2));
    if (/est$/.test(w)) add(w.slice(0, -3));
    return out;
  }
  // The API's entries → { word, phonetic, senses: [{ part, text, example }] }, at most `max` senses,
  // one per part of speech first (noun, verb, …), then more of the first.
  function parse(json, max = 3) {
    const entries = Array.isArray(json) ? json : [];
    if (!entries.length) return null;
    const word = String(entries[0].word || "");
    const phonetic = entries.map((e) => e.phonetic || (e.phonetics || []).map((p) => p.text).find(Boolean)).find(Boolean) || "";
    const byPart = [];
    for (const e of entries) for (const m of e.meanings || []) {
      const defs = (m.definitions || []).filter((d) => d && d.definition);
      if (!defs.length) continue;
      const had = byPart.find((x) => x.part === m.partOfSpeech);
      if (had) had.defs.push(...defs); else byPart.push({ part: String(m.partOfSpeech || ""), defs: [...defs] });
    }
    const senses = [];
    for (const p of byPart) if (senses.length < max) senses.push({ part: p.part, text: p.defs[0].definition, example: p.defs[0].example || "" });
    for (const p of byPart) for (const d of p.defs.slice(1)) if (senses.length < max) senses.push({ part: p.part, text: d.definition, example: d.example || "" });
    return senses.length ? { word, phonetic, senses } : null;
  }
  const url = (word) => API + encodeURIComponent(word);
  return { API, wordOf, baseForms, parse, url };
})();
if (typeof module !== "undefined") module.exports = DictionaryModel;
