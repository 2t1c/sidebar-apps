// The word list: every word looked up with the Reader's dictionary, with the sentence it came from, the
// book and place, and a short meaning. Pure; reader-words.js stores it and draws the Words panel.
// Stored in storage.local "reader_words_v1" (made to be read by the Journal later):
//   [{ id, word, meaning, part, sentence, itemId, title, section, index, charIndex, at }], newest first.
//   word: as the dictionary gives it ("walk" for "walked"); meaning: its first sense, short; part: its
//   part of speech; index/charIndex: the paragraph and character of the word in the book; at: ms time.
// One entry per word per paragraph of a book: looking it up there again moves it to the top.
// `var`: see listen-model.js.
var ReaderWordsModel = (() => {
  const KEY = "reader_words_v1";
  const MAX = 3000;
  const MEANING_MAX = 160, SENTENCE_MAX = 280;

  // Cut at a word boundary with an ellipsis.
  function shorten(text, max) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    if (t.length <= max) return t;
    const cut = t.slice(0, max - 1), sp = cut.lastIndexOf(" ");
    return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.]+$/, "")}…`;
  }
  // The sentence around a character in a paragraph; a long one is cut to a window around the word.
  function sentenceAt(paragraph, charIndex, sentenceBounds) {
    const text = String(paragraph || "");
    if (!text) return "";
    const [a, b] = sentenceBounds ? sentenceBounds(text, Math.max(0, charIndex || 0)) : [0, text.length];
    let s = text.slice(a, b).trim();
    if (s.length <= SENTENCE_MAX) return s;
    const at = Math.max(0, (charIndex || 0) - a), half = Math.floor(SENTENCE_MAX / 2);
    let from = Math.max(0, at - half), to = Math.min(s.length, from + SENTENCE_MAX);
    from = Math.max(0, to - SENTENCE_MAX);
    if (from > 0) { const sp = s.indexOf(" ", from); if (sp > 0 && sp < at) from = sp + 1; }
    if (to < s.length) { const sp = s.lastIndexOf(" ", to); if (sp > at) to = sp; }
    return `${from > 0 ? "…" : ""}${s.slice(from, to).trim()}${to < s.length ? "…" : ""}`;
  }
  // An entry from a dictionary answer (DictionaryModel.parse) and where the word was.
  // place: { itemId, title, section, index, charIndex, paragraph }.
  function make(found, place, now = Date.now(), sentenceBounds = null) {
    if (!found || !found.word || !place || !place.itemId || !Number.isFinite(place.index)) return null;
    const sense = (found.senses || [])[0] || {};
    const word = String(found.word).toLowerCase();
    return {
      id: `w${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      word, meaning: shorten(sense.text, MEANING_MAX), part: String(sense.part || ""),
      sentence: sentenceAt(place.paragraph, place.charIndex, sentenceBounds),
      itemId: String(place.itemId), title: String(place.title || ""), section: String(place.section || ""),
      index: place.index, charIndex: Math.max(0, place.charIndex || 0), at: now,
    };
  }
  const valid = (e) => !!(e && typeof e.id === "string" && typeof e.word === "string" && e.word && typeof e.itemId === "string" && Number.isFinite(e.index));
  const clean = (list) => (Array.isArray(list) ? list.filter(valid) : []);
  const same = (a, b) => a.word === b.word && a.itemId === b.itemId && a.index === b.index;
  // Add (newest first); the same word in the same paragraph of a book is replaced, keeping its id.
  function add(list, entry, max = MAX) {
    const all = clean(list);
    if (!valid(entry)) return all;
    const had = all.find((e) => same(e, entry));
    const next = had ? { ...entry, id: had.id } : entry;
    return [next, ...all.filter((e) => !same(e, entry))].slice(0, max);
  }
  const remove = (list, id) => clean(list).filter((e) => e.id !== id);
  // Put a removed entry back in its place by time.
  function restore(list, entry) {
    const all = clean(list).filter((e) => e.id !== entry.id && !same(e, entry));
    if (!valid(entry)) return all;
    const k = all.findIndex((e) => e.at < entry.at);
    return k < 0 ? [...all, entry] : [...all.slice(0, k), entry, ...all.slice(k)];
  }
  // This book's words in reading order, or every book's, newest first.
  function view(list, itemId = null) {
    const all = clean(list);
    if (!itemId) return [...all].sort((a, b) => b.at - a.at);
    return all.filter((e) => e.itemId === itemId).sort((a, b) => a.index - b.index || a.charIndex - b.charIndex);
  }
  function formatDate(t, now = Date.now()) {
    const d = new Date(t), n = new Date(now);
    const sameYear = d.getFullYear() === n.getFullYear();
    return d.toLocaleDateString("en-GB", sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
  }
  return { KEY, MAX, shorten, sentenceAt, make, valid, clean, add, remove, restore, view, formatDate };
})();
if (typeof module !== "undefined") module.exports = ReaderWordsModel;
