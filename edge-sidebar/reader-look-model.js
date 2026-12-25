// The Reader's look (Aa › theme, font, line width, line spacing) and the focus line's pure parts.
// reader-look.js applies a look to the page and draws the focus line; this file only decides.
// A look is { theme, font, width, spacing }, kept as JSON in localStorage[KEY].
var ReaderLookModel = (() => {
  const KEY = "sidebar-reader-look-v1";
  const FOCUS_KEY = "sidebar-reader-focus-line"; // "1" while the focus line is on
  // Auto follows the app's own theme (sidebar-theme-pref); the others are for the Reader only.
  const THEMES = [
    { id: "auto", label: "Same as the app" },
    { id: "light", label: "Light" },
    { id: "sepia", label: "Sepia" },
    { id: "dark", label: "Dark" },
  ];
  // Only fonts that ship with the extension (Spectral) or with the system: no downloads.
  const FONTS = [
    { id: "spectral", label: "Spectral", stack: '"Spectral", Georgia, serif' },
    { id: "iowan", label: "Iowan", stack: '"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif' },
    { id: "sans", label: "Sans", stack: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif' },
    { id: "easy", label: "Easy to read", stack: '"Atkinson Hyperlegible Next", "Atkinson Hyperlegible", Verdana, Tahoma, sans-serif' },
  ];
  // col: the scroll column's width; page: the widest a page may be in the pages layout (px).
  const WIDTHS = [
    { id: "narrow", label: "Narrow", col: "34rem", page: 520 },
    { id: "medium", label: "Medium", col: "40rem", page: 608 },
    { id: "wide", label: "Wide", col: "48rem", page: 720 },
  ];
  const SPACINGS = [
    { id: "tight", label: "Tight", leading: 1.5 },
    { id: "normal", label: "Normal", leading: 1.7 },
    { id: "loose", label: "Loose", leading: 1.95 },
  ];
  const FIELDS = { theme: THEMES, font: FONTS, width: WIDTHS, spacing: SPACINGS };
  const DEFAULT = Object.freeze({ theme: "auto", font: "spectral", width: "medium", spacing: "normal" });
  const find = (field, id) => (FIELDS[field] || []).find((o) => o.id === id) || null;

  // Anything stored (a JSON string, an object, nothing, junk) → a whole, valid look.
  function normalize(raw) {
    let v = raw;
    if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = null; } }
    const out = { ...DEFAULT };
    if (v && typeof v === "object") for (const f of Object.keys(FIELDS)) if (find(f, v[f])) out[f] = v[f];
    return out;
  }
  // One field changed; an unknown field or value leaves the look as it was.
  function set(look, field, value) {
    const base = normalize(look);
    return find(field, value) ? { ...base, [field]: value } : base;
  }
  // The CSS custom properties for a look (set on :root).
  function vars(look) {
    const l = normalize(look);
    return {
      "--font-read": find("font", l.font).stack,
      "--read-leading": String(find("spacing", l.spacing).leading),
      "--read-col": find("width", l.width).col,
      "--page-w": String(find("width", l.width).page),
    };
  }
  // The page's data-theme ("autumn" dark, "parchment" light) and paper ("sepia" or "") for a look,
  // given what the app's own theme says now. Sepia is the light theme with warmer paper.
  function theme(look, appTheme) {
    const t = normalize(look).theme;
    if (t === "dark") return { theme: "autumn", paper: "" };
    if (t === "light") return { theme: "parchment", paper: "" };
    if (t === "sepia") return { theme: "parchment", paper: "sepia" };
    return { theme: appTheme === "parchment" ? "parchment" : "autumn", paper: "" };
  }
  const same = (a, b) => { const x = normalize(a), y = normalize(b); return Object.keys(FIELDS).every((f) => x[f] === y[f]); };

  // ── Focus line ──
  // Lines of words (PeripheralModel.lines: [{ words: [{ start, end }] }]) → their text spans.
  function spans(lines) {
    return (lines || []).filter((l) => l.words && l.words.length).map((l) => ({ start: l.words[0].start, end: l.words[l.words.length - 1].end }));
  }
  // The line holding a character offset (spans in reading order): the last line starting at or
  // before it. Before the first line → the first; no lines → -1.
  function lineAt(list, charIndex) {
    if (!list || !list.length) return -1;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].start <= charIndex) return i;
    return 0;
  }
  // Which place the focus line shows: the line being spoken (while Listen plays), else the line you
  // last clicked, else the top line on screen; the first one that is on screen now.
  function pick({ spoken = null, pinned = null, top = null } = {}, onScreen = () => true) {
    for (const p of [spoken, pinned, top]) if (p && p.index >= 0 && onScreen(p)) return p;
    return null;
  }
  return { KEY, FOCUS_KEY, THEMES, FONTS, WIDTHS, SPACINGS, DEFAULT, normalize, set, vars, theme, same, spans, lineAt, pick };
})();
if (typeof module !== "undefined") module.exports = ReaderLookModel;
