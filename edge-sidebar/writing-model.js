// Pure helpers for the note editor's writing features: undo history, smart quotes, the "/" menu,
// block changes, and word/character counts. Shared by panel/writing.js and tests.
const WritingModel = (() => {
  const HISTORY_LIMIT = 300;
  const TYPING_GAP_MS = 1000;

  // ── Undo history ─────────────────────────────────────────────────────────
  // A list of note states with a cursor. A run of typing (or of deleting) is one step; it ends
  // after a space or newline, a pause, a switch between typing and deleting, or any other edit.
  // A space typed after a pause joins the word that follows it.
  function createHistory(value = "", selection = { start: 0, end: 0 }) {
    return { stack: [{ value, selection, kind: "init", time: 0, boundary: true }], index: 0 };
  }

  function record(history, value, kind = "edit", now = Date.now(), selection = null) {
    const top = history.stack[history.index];
    if (top && top.value === value) { if (selection) top.selection = selection; return history; }
    const span = changeSpan(top ? top.value : "", value);
    let inserted = value.slice(span.start, span.endNewer);
    const deleted = top ? top.value.slice(span.start, span.endOlder) : "";
    let dir = inserted && !deleted ? "ins" : deleted && !inserted ? "del" : "replace";
    // Typing on after bold moves its closing marker ("**Dear** " → "**Dear f**"): still typing.
    if (dir === "replace" && kind === "type") {
      const bare = (t) => t.replace(/[*_]/g, "");
      if (bare(inserted).startsWith(bare(deleted)) && bare(inserted).length > bare(deleted).length) { dir = "ins"; inserted = bare(inserted).slice(bare(deleted).length); }
    }
    const caret = selection ? selection.end : span.endNewer;
    const state = { value, selection: selection || { start: caret, end: caret }, kind, time: now, dir,
      boundary: /\s$/.test(inserted), spaceOnly: dir === "ins" && !inserted.trim() };
    const atTop = history.index === history.stack.length - 1 && history.index > 0;
    const sameRun = kind === "type" && top && top.kind === "type" && atTop && top.dir === dir && dir !== "replace"
      && (top.spaceOnly || (!top.boundary && now - top.time < TYPING_GAP_MS));
    if (sameRun) {
      state.spaceOnly = top.spaceOnly && state.spaceOnly;
      history.stack[history.index] = state;
      return history;
    }
    history.stack = history.stack.slice(0, history.index + 1);
    history.stack.push(state);
    if (history.stack.length > HISTORY_LIMIT) history.stack.shift();
    history.index = history.stack.length - 1;
    return history;
  }

  function setSelection(history, selection) {
    const top = history.stack[history.index];
    if (top && selection) top.selection = selection;
  }

  // Where two versions start to differ, and where the newer one's change ends.
  function changeSpan(older, newer) {
    let start = 0;
    while (start < older.length && start < newer.length && older[start] === newer[start]) start++;
    let tail = 0;
    while (tail < older.length - start && tail < newer.length - start &&
      older[older.length - 1 - tail] === newer[newer.length - 1 - tail]) tail++;
    return { start, endNewer: newer.length - tail, endOlder: older.length - tail };
  }

  // Undo and redo put the cursor at the end of the text they bring back.
  function undo(history) {
    if (history.index <= 0) return null;
    const undone = history.stack[history.index];
    history.index -= 1;
    const state = history.stack[history.index];
    // The cursor goes after whatever the undo brought back (or where removed text was).
    const { endOlder } = changeSpan(state.value, undone.value);
    return { value: state.value, selection: { start: endOlder, end: endOlder } };
  }

  function redo(history) {
    if (history.index >= history.stack.length - 1) return null;
    const before = history.stack[history.index];
    history.index += 1;
    const state = history.stack[history.index];
    const { endNewer } = changeSpan(before.value, state.value);
    return { value: state.value, selection: { start: endNewer, end: endNewer } };
  }

  const canUndo = (history) => history.index > 0;
  const canRedo = (history) => history.index < history.stack.length - 1;

  // ── Smart quotes ─────────────────────────────────────────────────────────
  // A straight quote just typed at `at - 1` becomes a curly one; apostrophes become ’.
  // Code spans and fenced code keep straight quotes.
  function smartQuote(value, at) {
    const ch = value.charAt(at - 1);
    if (ch !== "'" && ch !== '"') return null;
    const lineStart = value.lastIndexOf("\n", at - 2) + 1;
    const line = value.slice(lineStart, at);
    if (/^\s*```/.test(value.slice(lineStart))) return null;
    if (((line.match(/`/g) || []).length % 2) === 1) return null;
    if (insideFence(value, lineStart)) return null;
    const before = value.charAt(at - 2);
    const opening = !before || /[\s([{“‘—–\-/]/.test(before);
    if (ch === '"') return opening ? "“" : "”";
    return opening ? "‘" : "’";
  }

  // Arrows as you type: "->", "-->", "—>" or "–>" become →, "=>" becomes ⇒, "<->" becomes ↔, and
  // "<-" followed by a space becomes ←. Not inside code. Returns { from, text } or null.
  function smartArrow(value, at) {
    const lineStart = value.lastIndexOf("\n", at - 1) + 1;
    const line = value.slice(lineStart, at);
    if (/^\s*```/.test(value.slice(lineStart)) || ((line.match(/`/g) || []).length % 2) === 1 || insideFence(value, lineStart)) return null;
    const rules = [[/<->$/, "↔"], [/(?:--|—|–|-)>$/, "→"], [/=>$/, "⇒"], [/<- $/, "← "]];
    for (const [re, text] of rules) {
      const m = re.exec(line);
      if (m) return { from: lineStart + m.index, text };
    }
    return null;
  }

  function insideFence(value, upTo) {
    let open = false;
    for (const line of value.slice(0, upTo).split("\n")) if (/^\s*```/.test(line)) open = !open;
    return open;
  }

  // ── "/" menu ─────────────────────────────────────────────────────────────
  const COMMANDS = [
    { id: "h1", label: "Heading 1", hint: "#", keywords: "title big h1" },
    { id: "h2", label: "Heading 2", hint: "##", keywords: "subtitle h2" },
    { id: "h3", label: "Heading 3", hint: "###", keywords: "small h3" },
    { id: "task", label: "Checklist", hint: "[ ]", keywords: "todo task checkbox" },
    { id: "bullets", label: "Bulleted list", hint: "-", keywords: "list bullet ul" },
    { id: "numbers", label: "Numbered list", hint: "1.", keywords: "list ordered ol number" },
    { id: "quote", label: "Quote", hint: ">", keywords: "blockquote citation" },
    { id: "divider", label: "Divider", hint: "---", keywords: "line separator rule hr" },
    { id: "table", label: "Table", hint: "", keywords: "grid columns rows spreadsheet" },
    { id: "text", label: "Plain text", hint: "", keywords: "paragraph normal" },
    { id: "image", label: "Image", hint: "", keywords: "picture photo screenshot" },
    { id: "clip", label: "Saved clip", hint: "", keywords: "clipboard paste insert" },
    { id: "frame", label: "Frame", hint: "", keywords: "template swipe copywork slots" },
  ];
  const PREFIX = { h1: "# ", h2: "## ", h3: "### ", task: "- [ ] ", bullets: "- ", numbers: "1. ", quote: "> ", text: "" };

  // The "/word" right before the cursor on this line, if any.
  function slashQuery(lineBefore) {
    const m = /(?:^|\s)\/([\p{L}\p{N} ]{0,24})$/u.exec(lineBefore);
    if (!m || /\s{2}|^\s/.test(m[1])) return null;
    return { query: m[1], offset: lineBefore.length - m[1].length - 1 };
  }

  function filterCommands(query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return COMMANDS.slice();
    const score = (c) => {
      const label = c.label.toLowerCase();
      if (label.startsWith(q)) return 3;
      if (label.split(/\s+/).some((w) => w.startsWith(q))) return 2;
      if (c.keywords.split(/\s+/).some((w) => w.startsWith(q))) return 1;
      return 0;
    };
    return COMMANDS.map((c) => ({ c, s: score(c) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.c);
  }

  // Turn one Markdown line into another block type, keeping its text.
  // Returns the new line and how far its prefix moved the text.
  function changeBlock(line, id, parsedPrefix = "") {
    const content = line.slice(parsedPrefix.length);
    if (id === "table") {
      const table = newTable();
      return content.trim() ? { line: `${line}\n${table}`, shift: null, caretInBlock: line.length + 1 + 2 } : { line: table, shift: null, caretInBlock: 2 };
    }
    if (id === "divider") return { line: content.trim() ? `${line}\n---` : "---", shift: null };
    const prefix = PREFIX[id];
    if (prefix === undefined) return null;
    return { line: prefix + content, shift: prefix.length - parsedPrefix.length };
  }

  // ── Tables ─────────────────────────────────────────────────────────────
  // Stored as Markdown tables ("| a | b |" rows, a "| --- | --- |" line under the header) and
  // shown as a grid; the pipes stay hidden.
  const TABLE_ROW = /^\s{0,3}\|.*\|\s*$/;
  const TABLE_SEP = /^\s{0,3}\|(?:\s*:?-{3,}:?\s*\|)+\s*$/;
  const isTableRow = (line) => TABLE_ROW.test(line) && !TABLE_SEP.test(line);
  const isTableSep = (line) => TABLE_SEP.test(line);

  // Cell text ranges [start, end) between the pipes of one row (pipes inside `code` don't count).
  function tableCells(line) {
    const pipes = [];
    let code = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === "`") code = !code;
      else if (line[i] === "|" && !code && line[i - 1] !== "\\") pipes.push(i);
    }
    const cells = [];
    for (let k = 0; k + 1 < pipes.length; k++) cells.push({ start: pipes[k] + 1, end: pipes[k + 1], text: line.slice(pipes[k] + 1, pipes[k + 1]) });
    return cells;
  }

  const emptyRow = (cols) => `|${"  |".repeat(cols)}`;
  function newTable(cols = 3, rows = 2) {
    return [emptyRow(cols), `|${" --- |".repeat(cols)}`, ...Array.from({ length: rows }, () => emptyRow(cols))].join("\n");
  }

  // Where the cursor goes inside a cell: after the text, before the trailing space.
  const cellCaret = (lineStart, cell) => lineStart + cell.start + Math.max(1, cell.text.replace(/\s+$/, "").length || 1);

  // Tab / Shift+Tab: the next or previous cell, wrapping across rows (the header line under the
  // first row is skipped). Returns { caret } or { addRow: true } past the last cell, else null.
  function nextCell(value, pos, dir = 1) {
    const infos = lineInfo(value);
    const at = infos.findIndex((l) => pos >= l.start && pos <= l.end);
    if (at < 0 || !isTableRow(infos[at].line)) return null;
    const cells = tableCells(infos[at].line);
    const rel = pos - infos[at].start;
    let index = cells.findIndex((c) => rel >= c.start && rel <= c.end);
    if (index < 0) index = 0;
    const target = index + dir;
    if (target >= 0 && target < cells.length) return { caret: cellCaret(infos[at].start, cells[target]) };
    for (let j = at + dir; j >= 0 && j < infos.length; j += dir) {
      const line = infos[j].line;
      if (isTableSep(line)) continue;
      if (!isTableRow(line)) break;
      const row = tableCells(line);
      return { caret: cellCaret(infos[j].start, row[dir > 0 ? 0 : row.length - 1]) };
    }
    return dir > 0 ? { addRow: true } : null;
  }

  // Enter in a table: a new row below (same columns), cursor in its first cell. Enter on an empty
  // last row leaves the table: the row becomes an ordinary empty line.
  function tableEnter(value, pos) {
    const infos = lineInfo(value);
    const at = infos.findIndex((l) => pos >= l.start && pos <= l.end);
    if (at < 0 || !isTableRow(infos[at].line)) return null;
    const info = infos[at];
    const cells = tableCells(info.line);
    const last = !(infos[at + 1] && (isTableRow(infos[at + 1].line) || isTableSep(infos[at + 1].line)));
    if (last && cells.every((c) => !c.text.trim()) && at > 0) {
      return { value: value.slice(0, info.start) + value.slice(info.end), caret: info.start };
    }
    const row = emptyRow(cells.length);
    // Below the header, the new row goes after the "| --- |" line.
    const insertAt = infos[at + 1] && isTableSep(infos[at + 1].line) ? infos[at + 1].end : info.end;
    return { value: value.slice(0, insertAt) + "\n" + row + value.slice(insertAt), caret: insertAt + 1 + 2 };
  }

  // Backspace / Delete would remove a cell border: blocked so cells never merge by accident.
  function hitsTableBorder(value, start, end, forward) {
    if (start !== end) return false;
    const infos = lineInfo(value);
    const info = infos.find((l) => start >= l.start && start <= l.end);
    if (!info || !(isTableRow(info.line) || isTableSep(info.line))) return false;
    if (isTableSep(info.line)) return true;
    // On what shows: the border itself, or the padding space right next to it (a cell's ** don't count).
    const { chars, s2v } = tableMap(info.line);
    const v = s2v(start - info.start);
    const ch = chars[forward ? v : v - 1], beyond = chars[forward ? v + 1 : v - 2];
    return !ch || Boolean(ch.gap) || (ch.ch === " " && Boolean(beyond?.gap));
  }

  // ── Inline formatting (bold / italic) ───────────────────────────────────
  // A small CommonMark-style parser for one line's text: code spans and links are whole units;
  // runs of * or _ open and close emphasis. Each segment says whether it's a hidden marker or
  // visible text, and whether that text is bold and/or italic.
  function parseInline(src) {
    src = String(src || "");
    const tokens = [];
    const ws = (c) => !c || /\s/.test(c);
    const wordChar = (c) => !!c && /[\p{L}\p{N}]/u.test(c);
    for (let i = 0; i < src.length;) {
      const rest = src.slice(i);
      let m;
      if ((m = /^`([^`\n]+)`/.exec(rest))) { tokens.push({ type: "code", start: i, end: i + m[0].length, inner: m[1] }); i += m[0].length; continue; }
      if ((m = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(rest))) { tokens.push({ type: "link", start: i, end: i + m[0].length, label: m[1], url: m[2] }); i += m[0].length; continue; }
      if (src[i] === "*" || src[i] === "_") {
        let j = i;
        while (src[j] === src[i]) j++;
        const before = src[i - 1], after = src[j];
        let canOpen = !ws(after), canClose = !ws(before);
        if (src[i] === "_") { canOpen = canOpen && !wordChar(before); canClose = canClose && !wordChar(after); }
        tokens.push({ type: "delim", ch: src[i], start: i, end: j, len: j - i, remaining: j - i, canOpen, canClose });
        i = j;
        continue;
      }
      let j = i + 1;
      while (j < src.length && !/[`[*_]/.test(src[j])) j++;
      tokens.push({ type: "text", start: i, end: j });
      i = j;
    }
    const markers = new Set();
    const spans = []; // { from, to, kind }
    const stack = [];
    for (const tok of tokens) {
      if (tok.type !== "delim") continue;
      if (tok.canClose) {
        while (tok.remaining > 0) {
          let at = -1;
          for (let k = stack.length - 1; k >= 0; k--) {
            const opener = stack[k];
            if (opener.ch !== tok.ch || opener.remaining <= 0) continue;
            // Rule of 3: a run that can both open and close can't pair to a multiple of three.
            const both = (opener.canOpen && opener.canClose) || (tok.canOpen && tok.canClose);
            if (both && (opener.len + tok.len) % 3 === 0 && !(opener.len % 3 === 0 && tok.len % 3 === 0)) continue;
            at = k;
            break;
          }
          if (at < 0) break;
          const opener = stack[at];
          const use = opener.remaining >= 2 && tok.remaining >= 2 ? 2 : 1;
          // An opener gives up its innermost characters; a run that closed something first ("**a***b*")
          // has already given its leftmost ones.
          const openFrom = opener.start + (opener.closed || 0) + opener.remaining - use;
          const closeFrom = tok.start + (tok.len - tok.remaining);
          for (let p = openFrom; p < openFrom + use; p++) markers.add(p);
          for (let p = closeFrom; p < closeFrom + use; p++) markers.add(p);
          spans.push({ from: openFrom + use, to: closeFrom, kind: use === 2 ? "bold" : "italic" });
          opener.remaining -= use;
          tok.remaining -= use;
          tok.closed = (tok.closed || 0) + use;
          stack.splice(at + (opener.remaining > 0 ? 1 : 0)); // drop unmatched openers inside
        }
      }
      if (tok.remaining > 0 && tok.canOpen) stack.push(tok);
    }
    const flagsAt = (p) => ({
      bold: spans.some((s) => s.kind === "bold" && p >= s.from && p < s.to),
      italic: spans.some((s) => s.kind === "italic" && p >= s.from && p < s.to),
    });
    const out = [];
    const push = (seg) => {
      const last = out[out.length - 1];
      if (seg.kind === "text" && last && last.kind === "text" && last.end === seg.start && last.bold === seg.bold && last.italic === seg.italic) {
        last.text += seg.text; last.end = seg.end; return;
      }
      if (seg.kind === "marker" && last && last.kind === "marker" && last.end === seg.start) { last.text += seg.text; last.end = seg.end; return; }
      out.push(seg);
    };
    for (const tok of tokens) {
      if (tok.type === "code" || tok.type === "link") {
        out.push({ kind: tok.type, start: tok.start, end: tok.end, text: src.slice(tok.start, tok.end),
          inner: tok.inner, label: tok.label, url: tok.url, ...flagsAt(tok.start) });
        continue;
      }
      for (let p = tok.start; p < tok.end; p++) {
        if (markers.has(p)) push({ kind: "marker", start: p, end: p + 1, text: src[p] });
        else push({ kind: "text", start: p, end: p + 1, text: src[p], ...flagsAt(p) });
      }
    }
    out.spans = spans;
    return out;
  }

  const BLOCK_PREFIX = /^\s{0,3}(?:#{1,6}\s+|(?:[-*+]|\d+\.)\s+\[[ xX]\]\s*|[-*+]\s+|\d+\.\s+|>\s?)/;
  const isDivider = (line) => /^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(line);

  function lineInfo(value) {
    let offset = 0, fence = false;
    return value.split("\n").map((line) => {
      const boundary = /^\s*```/.test(line);
      const info = { line, start: offset, end: offset + line.length, code: fence || boundary || isDivider(line) };
      if (boundary) fence = !fence;
      offset += line.length + 1;
      return info;
    });
  }

  // The same lines with each table row as its cells (each cell's text is formatted on its own, the way
  // the page draws it); the "| --- |" line is left alone.
  function cellInfos(infos) {
    return infos.flatMap((info) => {
      if (info.code || !TABLE_ROW.test(info.line)) return [info];
      if (isTableSep(info.line)) return [{ ...info, code: true }];
      return tableCells(info.line).map((c) => ({ line: c.text, start: info.start + c.start, end: info.start + c.end, code: false, cell: true }));
    });
  }

  // Visible units of a line (characters, or a whole code span / link) with their formatting.
  function units(info) {
    const prefix = info.cell ? "" : (BLOCK_PREFIX.exec(info.line) || [""])[0];
    const base = info.start + prefix.length;
    const list = [];
    for (const seg of parseInline(info.line.slice(prefix.length))) {
      if (seg.kind === "marker") continue;
      if (seg.kind === "text") {
        for (let k = 0; k < seg.text.length; k++) list.push({ raw: seg.text[k], start: base + seg.start + k, end: base + seg.start + k + 1,
          bold: seg.bold, italic: seg.italic, space: /\s/.test(seg.text[k]) });
      } else list.push({ raw: seg.text, start: base + seg.start, end: base + seg.end, bold: seg.bold, italic: seg.italic, space: false });
    }
    return { prefix, list };
  }

  // Write units back as Markdown. Spaces take the formatting both neighbours share, so markers
  // never sit next to a space; bold opens outside italic.
  function serializeWith(list, prefer, italicChar = null) {
    const flags = list.map((u, i) => {
      if (!u.space) return { bold: u.bold, italic: u.italic };
      let l = i - 1, r = i + 1;
      while (l >= 0 && list[l].space) l--;
      while (r < list.length && list[r].space) r++;
      if (l < 0 || r >= list.length) return { bold: false, italic: false };
      return { bold: list[l].bold && list[r].bold, italic: list[l].italic && list[r].italic };
    });
    let out = "";
    const open = [];
    const isBold = (m) => m.length === 2;
    const closeTo = (want) => {
      while (open.length && open.some((m) => !want[isBold(m) ? "bold" : "italic"])) out += open.pop();
    };
    // A marker that opens right after another one closes uses the other character (* or _), so the
    // two never merge into one run of stars.
    const charFor = () => (out.endsWith(prefer) ? (prefer === "*" ? "_" : "*") : prefer);
    const letter = (c) => !!c && /[\p{L}\p{N}]/u.test(c);
    const pick = (kind, i) => {
      let j = i;
      while (j < list.length && flags[j][kind]) j++;
      const free = !letter(out.slice(-1)) && !letter(list[j] ? list[j].raw[0] : "");
      return out.endsWith("*") && free ? "_" : "*";
    };
    list.forEach((u, i) => {
      const want = flags[i];
      closeTo(want);
      // Markers only open right before a visible character, never before a space.
      if (u.space) { u.newStart = out.length; out += u.raw; u.newEnd = out.length; return; }
      // Open the format that lasts longer first, so it's the outer one and nothing has to be
      // closed and reopened (which would put markers like **** side by side).
      const lasts = (key) => { let j = i; while (j < list.length && flags[j][key]) j++; return j - i; };
      const toOpen = [];
      if (want.bold && !open.some(isBold)) toOpen.push(["bold", lasts("bold")]);
      if (want.italic && !open.some((m) => !isBold(m))) toOpen.push(["italic", lasts("italic")]);
      toOpen.sort((a, b) => b[1] - a[1]).forEach(([kind], k) => {
        // With italicChar, italics always use it and bold always uses `prefer` ("_a_**b**"); "auto" picks
        // per marker: _ where it can open and close (not against a letter), * elsewhere.
        const ch = k > 0 ? open[open.length - 1][0] : italicChar === "auto" ? pick(kind, i) : italicChar ? (kind === "italic" ? italicChar : prefer) : charFor();
        const mark = kind === "bold" ? ch + ch : ch;
        open.push(mark);
        out += mark;
      });
      u.newStart = out.length;
      out += u.raw;
      u.newEnd = out.length;
    });
    closeTo({ bold: false, italic: false });
    return out;
  }

  // Use * for italics unless the result reads back differently (an italic marker right against a
  // bold one); then try _ instead. The chosen version runs last so unit positions match it.
  function serialize(list) {
    const want = list.map((u) => (u.space ? "" : `${u.bold ? "B" : ""}${u.italic ? "I" : ""}${u.raw}`)).join("|");
    const reads = (md) => {
      const back = [];
      for (const seg of parseInline(md)) {
        if (seg.kind === "marker") continue;
        if (seg.kind === "text") for (const ch of seg.text) back.push(/\s/.test(ch) ? "" : `${seg.bold ? "B" : ""}${seg.italic ? "I" : ""}${ch}`);
        else back.push(`${seg.bold ? "B" : ""}${seg.italic ? "I" : ""}${seg.text}`);
      }
      return back.join("|") === want;
    };
    // Dense mixes can need italics and bold in different characters.
    for (const [prefer, italic] of [["*"], ["_"], ["*", "auto"], ["*", "_"], ["_", "*"]]) if (reads(serializeWith(list, prefer, italic))) return serializeWith(list, prefer, italic);
    return serializeWith(list, "*");
  }

  // A word's letters: letters (Vietnamese ones included, with their marks), digits, apostrophes, hyphens.
  const WORD = /[\p{L}\p{N}\p{M}'’-]/u;

  // Bold or italic on/off for the selection, like a word processor: if every selected character
  // already has it, it comes off; otherwise the whole selection gets it. With no selection, as in
  // Google Docs: a caret inside a word (letters on both sides) formats that whole word and stays where
  // it was; anywhere else (after a space, at a line's start or end, on an empty line, right after a
  // word's last letter) it switches the format for what you type next (returned as `pending`; the
  // text is unchanged). Returns { value, start, end, pending? } or null when nothing applies.
  function toggleInline(value, start, end, kind, pending = null) {
    const infos = cellInfos(lineInfo(value));
    let chosen = []; // { info, units, selected }
    let caretAfter = null; // with no selection: the letter right before the caret
    if (start === end) {
      const info = infos.find((l) => start >= l.start && start <= l.end);
      if (!info || info.code) return null;
      const { prefix, list } = units(info);
      const letter = (u) => Boolean(u) && u.end === u.start + 1 && WORD.test(u.raw);
      let i = list.findIndex((u) => u.start >= start);
      if (i < 0) i = list.length;
      if (letter(list[i - 1]) && list[i - 1].end <= start && letter(list[i])) {
        let a = i - 1, b = i;
        while (a > 0 && letter(list[a - 1])) a--;
        while (b < list.length && letter(list[b])) b++;
        chosen.push({ info, prefix, list, selected: list.slice(a, b) });
        caretAfter = list[i - 1];
      } else {
        const current = pending && pending.pos === start ? pending : formatAt(value, start);
        const next = { pos: start, bold: Boolean(current.bold), italic: Boolean(current.italic) };
        next[kind] = !next[kind];
        return { value, start, end, pending: next };
      }
    } else {
      for (const info of infos) {
        if (info.code || info.end < start || info.start > end || (info.start === end && end > start)) continue;
        const { prefix, list } = units(info);
        const selected = list.filter((u) => u.end > start && u.start < end);
        while (selected.length && selected[0].space) selected.shift();
        while (selected.length && selected[selected.length - 1].space) selected.pop();
        if (selected.length) chosen.push({ info, prefix, list, selected });
      }
    }
    const all = chosen.flatMap((c) => c.selected.filter((u) => !u.space));
    if (!all.length) return null;
    const on = !all.every((u) => u[kind]);
    for (const c of chosen) for (const u of c.selected) u[kind] = on;
    let result = "", cursor = 0;
    let firstUnit = chosen[0].selected[0], lastUnit = chosen[chosen.length - 1].selected.slice(-1)[0];
    const lineStarts = new Map();
    for (const c of chosen) {
      result += value.slice(cursor, c.info.start);
      lineStarts.set(c, result.length + c.prefix.length);
      const line = c.prefix + serialize(c.list);
      result += line;
      cursor = c.info.end;
    }
    result += value.slice(cursor);
    // Never change the words themselves: if some odd mix of formats can't be written so that it
    // reads back the same, leave the note as it was.
    const visible = (md) => cellInfos(lineInfo(md)).map((info) => units(info).list.map((u) => u.raw).join("")).join("\n");
    if (visible(result) !== visible(value)) return null;
    const first = chosen[0], last = chosen[chosen.length - 1];
    if (caretAfter) { const pos = lineStarts.get(first) + caretAfter.newEnd; return { value: result, start: pos, end: pos }; }
    return { value: result, start: lineStarts.get(first) + firstUnit.newStart, end: lineStarts.get(last) + lastUnit.newEnd };
  }

  // Notes saved before markers were kept tidy can hold "**Dear Sam **" (a space before the closing
  // marker), which shows literal stars. Move such spaces outside the markers.
  function repairMarkdown(value) {
    const infos = lineInfo(String(value || ""));
    // A line that is only a closing marker ("**") left behind by an older Enter goes back to the
    // end of the line above it.
    for (let i = 1; i < infos.length; i++) {
      const only = /^\s*(\*{1,3}|_{1,3})\s*$/.exec(infos[i].line);
      if (!only || infos[i].code || infos[i - 1].code) continue;
      const above = infos[i - 1].line;
      const run = only[1];
      const opens = above.split(run).length - 1;
      const startsWithRun = (above.slice((BLOCK_PREFIX.exec(above) || [""])[0].length).startsWith(run) &&
        /\S/.test(above.slice((BLOCK_PREFIX.exec(above) || [""])[0].length + run.length, (BLOCK_PREFIX.exec(above) || [""])[0].length + run.length + 1)));
      if (startsWithRun && opens % 2 === 1 && !above.trimEnd().endsWith(run)) { infos[i - 1].line = above.trimEnd() + run; infos[i].line = ""; }
    }
    return infos.map((info) => {
      if (info.code) return info.line;
      return info.line
        .replace(/(\*{1,3}|_{1,3})(?=\S)((?:(?!\1)[^\n])*?\S)(\s+)\1(?=\s|$|[.,;:!?)])/g, "$1$2$1$3")
        .replace(/(^|\s)(\*{1,3}|_{1,3})(\s+)(?=\S)((?:(?!\2)[^\n])*?\S)\2(?=\s|$|[.,;:!?)])/g, "$1$3$2$4$2");
    }).join("\n");
  }

  // The selected part of a note as valid Markdown (markers closed around exactly what's selected),
  // for copying.
  function sliceMarkdown(value, start, end) {
    const out = [];
    for (const info of lineInfo(value)) {
      if (info.end < start || info.start > end || (info.start === end && end > start)) continue;
      if (info.code) { out.push(info.line.slice(Math.max(0, start - info.start), Math.max(0, end - info.start))); continue; }
      const { prefix, list } = units(info);
      const picked = list.filter((u) => u.end > start && u.start < end);
      out.push((start <= info.start + prefix.length ? prefix : "") + serialize(picked));
    }
    return out.join("\n");
  }

  // Whether the selection (or the character before the cursor) is bold / italic.
  function inlineState(value, start, end) {
    const infos = cellInfos(lineInfo(value));
    const picked = [];
    for (const info of infos) {
      if (info.code || info.end < start || info.start > end) continue;
      const { list } = units(info);
      if (start === end) {
        const before = list.filter((u) => u.end <= start).pop() || list.find((u) => u.start >= start);
        if (before) picked.push(before);
        break;
      }
      picked.push(...list.filter((u) => !u.space && u.end > start && u.start < end));
    }
    return { bold: picked.length > 0 && picked.every((u) => u.bold), italic: picked.length > 0 && picked.every((u) => u.italic) };
  }

  // ── Editing on what the reader sees (Google Docs-style bold and italic) ──
  // The note stays Markdown, but every edit inside a line is made on its visible characters and the
  // line is written back once: no hidden * or _ to land in, delete into or step over. A character is
  // { ch, bold, italic, s, e } (s…e: where it sits in the line's text); a link's label and a code
  // span's text are characters too, with `gid` (their unit), `link` (the address) or `code`.
  const NOTHING = { bold: false, italic: false };
  const IMAGE_LINE = /^!\[[^\]\n]*\]\(note-image:[\w-]+\)$/;
  // Lines kept exactly as typed: code, dividers, images; and tables, whose cells are edited one by one
  // (tableEdit).
  const literalLine = (info) => info.code || TABLE_ROW.test(info.line) || IMAGE_LINE.test(info.line);
  const prefixOf = (line) => (BLOCK_PREFIX.exec(line) || [""])[0];
  const lineAt = (infos, pos) => { const i = infos.findIndex((l) => pos <= l.end); return i < 0 ? infos.length - 1 : i; };

  function inlineChars(text) {
    const chars = [];
    for (const seg of parseInline(text)) {
      if (seg.kind === "marker") continue;
      if (seg.kind === "text") {
        for (let k = 0; k < seg.text.length; k++) chars.push({ ch: seg.text[k], bold: seg.bold, italic: seg.italic, s: seg.start + k, e: seg.start + k + 1 });
        continue;
      }
      const inner = seg.kind === "code" ? seg.inner : seg.label;
      const unit = seg.kind === "code" ? { gid: seg.start, code: true } : { gid: seg.start, link: seg.url };
      for (let k = 0; k < inner.length; k++) chars.push({ ch: inner[k], bold: seg.bold, italic: seg.italic, s: seg.start + 1 + k, e: seg.start + 2 + k, ...unit });
    }
    return chars;
  }

  // One line's text (after its block prefix) ↔ what shows. → { vis, chars, s2v(s), v2s(v, side) }.
  // A source offset maps to the number of characters before it. A visible offset maps "before" (right
  // after the previous character, inside its closing markers) or "after" (right before the next one,
  // inside its opening markers); 0 is always 0 and the end is always the text's end. Literal lines
  // map one to one.
  // literal "table": a table row, whose cells read as formatted text and whose pipes (and anything outside
  // them) show one to one, as `gap` characters (tableMap).
  function inlineMap(text, literal = false) {
    text = String(text || "");
    const clamp = (n) => Math.max(0, Math.min(text.length, n));
    if (literal === "table") return tableMap(text);
    if (literal) return { vis: text, chars: null, literal: true, s2v: clamp, v2s: clamp };
    return charMap(text, inlineChars(text));
  }
  function tableMap(line) {
    line = String(line || "");
    const chars = [];
    const gap = (from, to) => { for (let k = from; k < to; k++) chars.push({ ch: line[k], bold: false, italic: false, s: k, e: k + 1, gap: true }); };
    let last = 0;
    for (const cell of tableCells(line)) {
      gap(last, cell.start);
      for (const c of inlineChars(cell.text)) chars.push({ ...c, s: c.s + cell.start, e: c.e + cell.start, ...(c.gid !== undefined ? { gid: c.gid + cell.start } : {}) });
      last = cell.end;
    }
    gap(last, line.length);
    return charMap(line, chars);
  }
  function charMap(text, chars) {
    const vis = chars.map((c) => c.ch).join("");
    const s2v = (s) => { let lo = 0, hi = chars.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (chars[mid].e <= s) lo = mid + 1; else hi = mid; } return lo; };
    const v2s = (v, side = "before") => (v <= 0 ? 0 : v >= chars.length ? text.length : side === "after" ? chars[v].s : chars[v - 1].e);
    return { vis, chars, s2v, v2s };
  }

  const flagsOf = (c) => (c ? { bold: Boolean(c.bold), italic: Boolean(c.italic) } : { ...NOTHING });

  // Characters back to Markdown: a link or code unit is written whole, the rest by `serialize`.
  function writeChars(chars) {
    const list = [];
    for (let i = 0; i < chars.length;) {
      const c = chars[i];
      if (c.gid === undefined) { list.push({ raw: c.ch, bold: Boolean(c.bold), italic: Boolean(c.italic), space: /\s/.test(c.ch) }); i++; continue; }
      let j = i;
      while (j < chars.length && chars[j].gid === c.gid && Boolean(chars[j].code) === Boolean(c.code)) j++;
      const inner = chars.slice(i, j).map((x) => x.ch).join("");
      list.push({ raw: c.code ? `\`${inner}\`` : `[${inner}](${c.link})`, bold: Boolean(c.bold), italic: Boolean(c.italic), space: false });
      i = j;
    }
    return serialize(list);
  }

  // The same characters, formats and units? Spaces carry no format of their own (see serializeWith).
  function sameChars(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i], y = b[i];
      if (x.ch !== y.ch || Boolean(x.code) !== Boolean(y.code) || (x.link || "") !== (y.link || "")) return false;
      const joinX = i > 0 && x.gid !== undefined && x.gid === a[i - 1].gid, joinY = i > 0 && y.gid !== undefined && y.gid === b[i - 1].gid;
      if (joinX !== joinY) return false;
      if ((!/\s/.test(x.ch) || x.gid !== undefined) && (Boolean(x.bold) !== Boolean(y.bold) || Boolean(x.italic) !== Boolean(y.italic))) return false;
    }
    return true;
  }

  // Text typed between `left` and `right`: it takes `format`, and joins a link's label or a code span
  // only from inside it (typing at a link's edge goes outside it).
  function typedChars(text, format, left, right) {
    const l = left[left.length - 1], r = right[0];
    const unit = l && r && l.gid !== undefined && l.gid === r.gid ? l : null;
    return String(text).split("").map((ch) => unit
      ? { ch, bold: unit.bold, italic: unit.italic, gid: unit.gid, ...(unit.code ? { code: true } : { link: unit.link }) }
      : { ch, ...flagsOf(format) });
  }

  // `wanted` as Markdown: the text spliced as it is when that already reads right (so the rest of the
  // line keeps its exact bytes), otherwise written afresh. Null when neither reads back right.
  function writeLine(candidate, wanted, from = 0, to = wanted.length) {
    if (candidate !== null && sameChars(inlineChars(candidate), wanted)) return candidate;
    const exact = (list) => { const text = writeChars(list); return sameChars(inlineChars(text), list) ? text : null; };
    // A few dense mixes inside one word (bold-italic, bold, bold-italic letter by letter) can't be
    // written so that this parser reads them back. Then the words still never change: the edited word
    // takes one format, and at last the line's italic, then its bold, give way.
    const space = (c) => c.gid === undefined && /\s/.test(c.ch);
    let a = Math.min(from, wanted.length), b = Math.max(a, Math.min(to, wanted.length));
    while (a > 0 && !space(wanted[a - 1])) a--;
    while (b < wanted.length && !space(wanted[b])) b++;
    const word = (keys) => wanted.map((c, i) => (i >= a && i < b && c.gid === undefined ? { ...c, ...Object.fromEntries(keys.map((k) => [k, wanted[a][k]])) } : c));
    const line = (keys) => wanted.map((c) => (c.gid === undefined ? { ...c, ...Object.fromEntries(keys.map((k) => [k, false])) } : c));
    return exact(wanted) ?? (a < b ? exact(word(["italic"])) ?? exact(word(["italic", "bold"])) : null)
      ?? exact(line(["italic"])) ?? exact(line(["italic", "bold"]));
  }

  // A typed *, _, ` or bracket goes into the Markdown as it is, so "**bold**" typed by hand turns bold.
  const MARKUP = /[*_`[\]]/;
  // The format a character typed at `p` of a line's text gets: inside a pair (up to its closing
  // marker) it has it; after the closing marker it doesn't.
  function formatInside(text, p) {
    const spans = parseInline(text).spans;
    return { bold: spans.some((s) => s.kind === "bold" && s.from <= p && p <= s.to), italic: spans.some((s) => s.kind === "italic" && s.from <= p && p <= s.to) };
  }

  // The two ends of an edit from `start` to `end`: the first line up to `start`, the last line from
  // `end`, in characters and in source. Null when either line is literal.
  function edges(value, start, end, bare = false) {
    const infos = bare ? [{ line: value, start: 0, end: value.length, code: false }] : lineInfo(value);
    const i = lineAt(infos, start), j = lineAt(infos, end);
    const first = infos[i], last = infos[j];
    if (!bare && (literalLine(first) || literalLine(last))) return null;
    const fp = bare ? "" : prefixOf(first.line), lp = bare ? "" : prefixOf(last.line);
    const fcs = first.start + fp.length, lcs = last.start + lp.length;
    const fm = inlineMap(first.line.slice(fp.length));
    const lm = i === j ? fm : inlineMap(last.line.slice(lp.length));
    const keep = start < fcs ? first.line.slice(0, start - first.start) : fp;
    const a = start < fcs ? 0 : fm.s2v(start - fcs);
    const leftSrc = start < fcs ? "" : first.line.slice(fp.length, start - first.start);
    let b, right, rightSrc;
    if (end <= lcs && (i !== j || start < fcs)) {
      // Ending in the last line's block prefix: what's left of it stays as text.
      b = 0;
      const rest = last.line.slice(end - last.start, lp.length);
      right = [...rest.split("").map((ch) => ({ ch, ...NOTHING })), ...lm.chars];
      rightSrc = last.line.slice(end - last.start);
    } else {
      b = lm.s2v(end - lcs);
      right = lm.chars.slice(b);
      rightSrc = last.line.slice(Math.max(lp.length, end - last.start));
    }
    const left = fm.chars.slice(0, a);
    const removed = i === j ? fm.chars.slice(a, b) : [...fm.chars.slice(a), ...lm.chars.slice(0, b)];
    return { first, last, keep, left, right, leftSrc, rightSrc, removed, prefixOnly: i === j && start < fcs && end <= fcs };
  }

  // The caret after `count` visible characters of a line's text, the way the editor maps it.
  const caretIn = (text, count) => inlineMap(text).v2s(count, "before");

  // An edit inside one table row, made in its cells: each cell's text is edited like a line of its own,
  // so its markers are never cut in half and the pipes stay. A range over several cells of the row empties
  // what it covers in each and puts `text` in the first. Null when the range isn't inside one row's cells.
  function tableEdit(value, start, end, text, format) {
    const infos = lineInfo(value);
    const info = infos[lineAt(infos, start)];
    if (!info || info.code || !isTableRow(info.line) || end > info.end) return null;
    const cells = tableCells(info.line).filter((c) => end - info.start >= c.start && start - info.start <= c.end);
    const first = cells[0];
    if (!first || start - info.start < first.start || end - info.start > cells[cells.length - 1].end) return null;
    let line = info.line, caret = 0, fmt = null;
    for (let k = cells.length - 1; k >= 0; k--) {
      const c = cells[k];
      const a = Math.max(start - info.start, c.start) - c.start, b = Math.min(end - info.start, c.end) - c.start;
      const r = editRange(c.text, a, b, k === 0 ? text : "", k === 0 ? format : null, true);
      line = line.slice(0, c.start) + r.value + line.slice(c.end);
      if (k === 0) { caret = c.start + r.caret; fmt = r.format; }
    }
    return { value: value.slice(0, info.start) + line + value.slice(info.end), caret: info.start + caret, format: fmt };
  }

  // Replace start…end with `text` (one line of it), like a word processor: characters go, the typed
  // text takes `format` (default: the first replaced character's, else the one before), markers are
  // never cut in half, and lines in between go with the last line's block prefix (Delete's rule).
  // → { value, caret, format }: `format` is what the next typed character should get (null: whatever
  // is at the caret). Code, tables, images and dividers are edited as plain text.
  function editRange(value, start, end, text = "", format = null, bare = false) {
    value = String(value || ""); text = String(text ?? "");
    if (start > end) [start, end] = [end, start];
    if (text.includes("\n") && !bare) return insertMarkdown(value, start, end, text, format);
    const raw = () => ({ value: value.slice(0, start) + text + value.slice(end), caret: start + text.length, format: null });
    const cells = bare ? null : tableEdit(value, start, end, text, format);
    if (cells) return cells;
    const e = edges(value, start, end, bare);
    if (!e || e.prefixOnly) return raw();
    const { first, last, keep, left, right, leftSrc, rightSrc, removed } = e;
    const put = (content, caret, fmt) => ({ value: value.slice(0, first.start) + keep + content + value.slice(last.end), caret: first.start + keep.length + caret, format: fmt });
    if (MARKUP.test(text) || (/^[()]/.test(text) && /\]$/.test(leftSrc))) {
      // Typed Markdown goes in as it is, after the characters around it are joined.
      let base = leftSrc + rightSrc, at = leftSrc.length;
      if (start !== end) {
        base = writeLine(leftSrc + rightSrc, [...left, ...right], left.length, left.length);
        if (base === null) return raw();
        at = left.length ? caretIn(base, left.length) : 0;
      }
      const content = base.slice(0, at) + text + base.slice(at);
      const after = at + text.length;
      return put(content, caretIn(content, inlineMap(content).s2v(after)), formatInside(content, after));
    }
    const fmt = format || flagsOf(removed[0] || left[left.length - 1] || right[0]);
    const added = typedChars(text, fmt, left, right);
    const wanted = [...left, ...added, ...right];
    const reads = (candidate) => (sameChars(inlineChars(candidate), wanted) ? candidate : null);
    let content = reads(leftSrc + text + rightSrc);
    // Typed between two formats: it may belong on the other side of the markers there.
    if (content === null && start === end && text && left.length && right.length) {
      const lineText = first.line.slice(keep.length);
      for (const at of [left[left.length - 1].e, right[0].s]) if (content === null) content = reads(lineText.slice(0, at) + text + lineText.slice(at));
    }
    if (content === null) content = writeLine(null, wanted, left.length, left.length + added.length);
    if (content === null) return raw();
    const nextFormat = text ? fmt : removed.length ? flagsOf(removed[0]) : null;
    return put(content, caretIn(content, left.length + added.length), nextFormat);
  }

  // Enter: the line splits at start…end, each half with its own closed markers; the new line starts with
  // `nextPrefix` (a list's next marker) and the format at the split. → { value, caret, format }.
  function splitLine(value, start, end, nextPrefix = "", format = null) {
    value = String(value || "");
    if (start > end) [start, end] = [end, start];
    const e = edges(value, start, end);
    if (!e) return { value: value.slice(0, start) + "\n" + nextPrefix + value.slice(end), caret: start + 1 + nextPrefix.length, format: null };
    const { first, last, keep, left, right, leftSrc, rightSrc, removed } = e;
    const one = writeLine(leftSrc, left, left.length, left.length), two = writeLine(rightSrc, right, 0, 0);
    if (one === null || two === null) return { value: value.slice(0, start) + "\n" + nextPrefix + value.slice(end), caret: start + 1 + nextPrefix.length, format: null };
    const head = value.slice(0, first.start) + keep + one + "\n" + nextPrefix;
    const fmt = format || flagsOf(left[left.length - 1] || removed[0] || right[0]);
    return { value: head + two + value.slice(last.end), caret: head.length, format: { bold: Boolean(fmt.bold), italic: Boolean(fmt.italic) } };
  }

  // Pasted Markdown (or a journal piece, a "/" command's text) in place of start…end: one line joins
  // the text around it and takes `format` when it has none of its own (plain text pasted into bold stays
  // bold); several lines split the line there, the first joining what's before, the last what's after,
  // the ones between going in as they are. → { value, caret, format }.
  function insertMarkdown(value, start, end, markdown, format = null) {
    value = String(value || "");
    const md = String(markdown ?? "").replace(/\r\n?/g, "\n");
    if (!md.includes("\n")) return editRange(value, start, end, md, format);
    const block = (line) => /^\s*```/.test(line) || TABLE_ROW.test(line) || isDivider(line) || IMAGE_LINE.test(line);
    const split = splitLine(value, start, end, "", NOTHING);
    let pieces = md.split("\n");
    let v = split.value, b = split.caret;
    const aEnd = b - 1;
    const aLine = v.slice(v.lastIndexOf("\n", aEnd - 1) + 1, aEnd);
    const bLineEnd = v.indexOf("\n", b) < 0 ? v.length : v.indexOf("\n", b);
    // A code fence, table or picture never runs into the text beside it.
    if (block(pieces[0]) && aLine.trim()) pieces = ["", ...pieces];
    if (block(pieces[pieces.length - 1]) && v.slice(b, bLineEnd).trim()) pieces = [...pieces, ""];
    const firstPiece = pieces[0], lastPiece = pieces[pieces.length - 1], middle = pieces.slice(1, -1);
    // The last piece joins the line after (kept whole when that line is empty).
    let caret = b;
    if (lastPiece) {
      if (!v.slice(b, bLineEnd)) { v = v.slice(0, b) + lastPiece + v.slice(b); caret = b + lastPiece.length; }
      else { const r = editRange(v, b, b, lastPiece, NOTHING); v = r.value; caret = r.caret; }
    }
    const between = middle.map((line) => `${line}\n`).join("");
    v = v.slice(0, b) + between + v.slice(b);
    caret += between.length;
    if (firstPiece) {
      const before = v.length;
      if (!aLine) v = v.slice(0, aEnd) + firstPiece + v.slice(aEnd);
      else v = editRange(v, aEnd, aEnd, firstPiece, NOTHING).value;
      caret += v.length - before;
    }
    return { value: v, caret, format: null };
  }

  // The format of the character before `pos` (at a line's start, of its first character), as typing
  // there would get it.
  function formatAt(value, pos) {
    value = String(value || "");
    const infos = lineInfo(value);
    const info = infos[lineAt(infos, pos)];
    if (info && !info.code && isTableRow(info.line)) {
      const map = tableMap(info.line);
      const c = map.chars[map.s2v(pos - info.start) - 1];
      return c && !c.gap ? flagsOf(c) : { ...NOTHING };
    }
    if (!info || literalLine(info)) return { ...NOTHING };
    const prefix = prefixOf(info.line);
    const map = inlineMap(info.line.slice(prefix.length));
    const v = map.s2v(pos - info.start - prefix.length);
    return flagsOf(map.chars[v > 0 ? v - 1 : 0]);
  }

  // The same edits on one line's text, in visible columns a…b (the editor, after the browser typed).
  // → { text, caret, format } with `caret` in the new text.
  function editLine(text, a, b, insert = "", format = null, literal = false) {
    text = String(text || "");
    const map = inlineMap(text, literal);
    if (literal === true) return { text: text.slice(0, a) + insert + text.slice(b), caret: a + insert.length, format: null };
    const start = map.v2s(a, a === b ? "before" : "after"), end = a === b ? start : map.v2s(b, "before");
    // A table row's edit is made in its cell (editRange → tableEdit).
    const r = editRange(text, start, end, insert, format, literal !== "table");
    return { text: r.value, caret: r.caret, format: r.format };
  }

  // ── Block formats as toggles (heading, lists, task, quote) ───────────────
  const BLOCKS = {
    heading: { test: /^\s{0,3}#{1,6}\s+/, prefix: () => "## " },
    task: { test: /^\s{0,3}(?:[-*+]|\d+\.)\s+\[[ xX]\]\s*/, prefix: () => "- [ ] " },
    bullets: { test: /^\s{0,3}[-*+]\s+(?!\[[ xX]\])/, prefix: () => "- " },
    numbers: { test: /^\s{0,3}\d+\.\s+(?!\[[ xX]\])/, prefix: (i) => `${i + 1}. ` },
    quote: { test: /^\s{0,3}>\s?/, prefix: () => "> " },
  };
  function blockKind(line) {
    for (const [kind, block] of Object.entries(BLOCKS)) if (block.test.test(line)) return kind;
    return null;
  }

  // Applying a block format to lines that all have it removes it; otherwise each line gets it,
  // replacing whatever block format it had (never "## ## Title").
  function toggleBlock(value, start, end, kind) {
    const block = BLOCKS[kind];
    if (!block) return null;
    const infos = lineInfo(value).filter((l) => l.end >= start && l.start <= end && !(l.start === end && end > start));
    const usable = infos.filter((l) => !/^\s*```/.test(l.line));
    if (!usable.length) return null;
    const filled = usable.filter((l) => l.line.trim());
    const remove = (filled.length ? filled : usable).every((l) => blockKind(l.line) === kind);
    let result = "", cursor = 0, delta = 0, startDelta = null, n = 0;
    let newStart = start;
    for (const info of usable) {
      const old = (BLOCK_PREFIX.exec(info.line) || [""])[0];
      const content = info.line.slice(old.length);
      // A nested list item stays nested when it turns into another kind of list item.
      const lead = /^(task|bullets|numbers)$/.test(kind) && isListLine(info.line) ? /^[ \t]*/.exec(info.line)[0] : "";
      const prefix = remove || (!info.line.trim() && usable.length > 1) ? "" : lead + block.prefix(n++);
      result += value.slice(cursor, info.start) + prefix + content;
      cursor = info.end;
      const shift = prefix.length - old.length;
      if (startDelta === null) {
        startDelta = shift;
        newStart = Math.max(info.start + prefix.length, start + shift);
      }
      delta += shift;
    }
    result += value.slice(cursor);
    return { value: result, start: newStart, end: Math.max(newStart, end + delta), removed: remove };
  }

  // ── Counts ───────────────────────────────────────────────────────────────
  // What a reader sees: no Markdown markers, list prefixes, or image references.
  function plainText(markdown) {
    return String(markdown || "").split("\n").map((line) => (isTableSep(line) ? "" : TABLE_ROW.test(line) ? tableCells(line).map((c) => c.text.trim()).join(" ") : line))
      .map((line) => line
      .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s*|[-*+]\s+|\d+\.\s+|>\s?)/, "")
      .replace(/^!\[[^\]\n]*\]\([^)]*\)$/, "")
      .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/, "")
      .replace(/^\s*```.*$/, "")
      .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
      .replace(/(\*\*|__)(.+?)\1/g, "$2")
      .replace(/(?<![\p{L}\p{N}])(\*|_)(?=\S)([^*_\n]*?\S)\1(?![\p{L}\p{N}])/gu, "$2")
      .replace(/`([^`\n]+)`/g, "$1")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function countWords(text) {
    const value = String(text || "");
    if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
      let n = 0;
      for (const part of new Intl.Segmenter(undefined, { granularity: "word" }).segment(value)) if (part.isWordLike) n++;
      return n;
    }
    return (value.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu) || []).length;
  }

  function stats(markdown, wordsPerMinute = 230) {
    const text = plainText(markdown);
    const words = countWords(text);
    return { words, characters: [...text].length, minutes: words ? Math.max(1, Math.round(words / wordsPerMinute)) : 0 };
  }

  // ── Lists: Tab / Shift+Tab, and moving an item out a level ────────────────
  // Two levels, as in most notes apps in a narrow column: an item, and items under it ("  - ").
  // Every parser of notes already reads both, so no stored note changes meaning.
  const LIST_LINE = /^([ \t]{0,3})((?:[-*+]|\d+\.)\s+)/;
  const NESTED = "  ";
  const isListLine = (line) => LIST_LINE.test(line) && !TABLE_ROW.test(line) && !isDivider(line);
  // dir 1 moves the list items in the selection one level in, -1 one level out.
  // → { value, start, end } or null when no list item there can move.
  function listIndent(value, start, end, dir) {
    value = String(value || "");
    const infos = lineInfo(value);
    const touched = infos.filter((l) => l.end >= start && l.start <= end && !(l.start === end && end > start));
    const changes = []; // { info, oldLead, newLine }
    for (const info of touched) {
      if (info.code || !isListLine(info.line)) continue;
      const [, lead, marker] = LIST_LINE.exec(info.line);
      const nested = lead.length > 0;
      if ((dir > 0 && nested) || (dir < 0 && !nested)) continue;
      const newLead = dir > 0 ? NESTED : "";
      let newMarker = marker;
      const number = /^(\d+)\./.exec(marker);
      if (number) {
        // A numbered item counts on from the item above it at its new level, or starts at 1.
        let n = 1;
        for (let k = infos.indexOf(info) - 1; k >= 0; k--) {
          const above = LIST_LINE.exec(infos[k].line);
          if (!above || infos[k].code) break;
          if (above[1].length > 0 === (dir > 0)) { const m = /^(\d+)\./.exec(above[2]); if (m) n = Number(m[1]) + 1; break; }
          if (dir > 0) break; // an item at the top level above: this is the first one under it
        }
        newMarker = marker.replace(/^\d+/, String(n));
      }
      changes.push({ info, oldLead: lead.length + marker.length, newLead: newLead.length + newMarker.length, line: newLead + newMarker + info.line.slice(lead.length + marker.length) });
    }
    if (!changes.length) return null;
    let result = "", cursor = 0;
    for (const c of changes) { result += value.slice(cursor, c.info.start) + c.line; cursor = c.info.end; }
    result += value.slice(cursor);
    // A position keeps its place in the text after it; one inside a removed indent goes to the text.
    const map = (p) => {
      let shift = 0;
      for (const c of changes) {
        if (p >= c.info.start + c.oldLead) shift += c.newLead - c.oldLead;
        else if (p > c.info.start) return c.info.start + shift + c.newLead;
      }
      return p + shift;
    };
    return { value: result, start: map(start), end: map(end) };
  }

  // ── "/frame": a saved frame inserted, its [slots] stepped through with Tab ──
  // A slot is "[role]" (two letters at least, not a link's "[text](" or a checkbox's "[x]").
  const SLOT = /\[(?=[^[\]\n]*\p{L}{2})[^[\]\n]{2,40}\](?!\()/gu;
  // The slots between from and to: [[start, end]], brackets included.
  function slotRanges(value, from = 0, to = String(value || "").length) {
    const src = String(value || "").slice(0, to);
    const out = [];
    SLOT.lastIndex = 0;
    for (const m of src.matchAll(SLOT)) if (m.index >= from) out.push([m.index, m.index + m[0].length]);
    return out;
  }
  // The inserted frame's region in the note: { start, end } (kept right by moveRegion as the note
  // changes), or { start, tail } for a box that holds only the frame (tail: how much text follows it).
  // → { start, end } now, or null once it no longer fits.
  function frameRegion(value, region) {
    if (!region) return null;
    const length = String(value || "").length;
    const end = Number.isFinite(region.end) ? region.end : length - region.tail;
    return end >= region.start && end <= length ? { start: region.start, end } : null;
  }
  // The region after the note changed from `before` to `after` (one edit, found by the common start
  // and end): typing above it moves it, typing inside it (or at either end, on the same line) grows or
  // shrinks it, typing below leaves it. A new line started at its end, or an edit across its edge,
  // ends it (null).
  function moveRegion(region, before, after) {
    if (!region || !Number.isFinite(region.end)) return null;
    before = String(before || ""); after = String(after || "");
    if (before === after) return region;
    let a = 0;
    const most = Math.min(before.length, after.length);
    while (a < most && before[a] === after[a]) a++;
    let s = 0;
    while (s < most - a && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
    const b = before.length - s, text = after.slice(a, after.length - s), delta = after.length - before.length;
    const { start, end } = region;
    const newline = text.includes("\n");
    if (b < start || (b === start && a < start) || (a === start && b === start && newline)) return { start: start + delta, end: end + delta };
    if (a === end && b === end && newline) return null;
    if (a > end || (a === end && b > end)) return region;
    if (a >= start && b <= end) return end + delta > start ? { start, end: end + delta } : null; // emptied: gone
    return null;
  }
  // Tab: the next slot after the caret inside the region (Shift+Tab the one before), wrapping round;
  // null when no slot remains (the frame is filled in) or the caret has left the region.
  function nextSlot(value, region, caret, back = false) {
    const r = frameRegion(value, region);
    if (!r || caret < r.start || caret > r.end) return null;
    const slots = slotRanges(value, r.start, r.end);
    if (!slots.length) return null;
    if (back) return slots.filter(([, b]) => b <= caret).pop() || slots[slots.length - 1];
    return slots.find(([a]) => a >= caret) || slots[0];
  }
  // Saved frames narrowed by what's typed after "/frame": every word in the frame or its device.
  // frames: [{ frame, device }] → the same, filtered (in their order), at most `limit`.
  function filterFrames(frames, query, limit = 8) {
    const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const plain = (s) => String(s || "").toLowerCase().replace(/[[\]]/g, "");
    return (frames || []).filter((f) => words.every((w) => plain(`${f.frame} ${f.device || ""}`).includes(w))).slice(0, limit);
  }
  // "/frame", "/frame not but": the frame list's query; null for other commands ("/fr" still shows the menu).
  function frameQuery(query) { const m = /^frames?(?:\s+(.*))?$/i.exec(String(query || "")); return m ? (m[1] || "") : null; }

  return { smartArrow, inlineChars, inlineMap, tableMap, editRange, editLine, splitLine, insertMarkdown, formatAt, isTableRow, isTableSep, tableCells, newTable, nextCell, tableEnter, hitsTableBorder, repairMarkdown, sliceMarkdown, parseInline, toggleInline, inlineState, toggleBlock, blockKind, createHistory, record, setSelection, changeSpan, undo, redo, canUndo, canRedo, smartQuote, COMMANDS, slashQuery,
    filterCommands, changeBlock, plainText, countWords, stats, listIndent, isListLine, slotRanges, frameRegion, moveRegion, nextSlot, filterFrames, frameQuery };
})();
if (typeof module !== "undefined") module.exports = WritingModel;
