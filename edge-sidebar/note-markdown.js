// A small, local Markdown renderer for Sidebar notes. User content is always
// inserted as text nodes; raw HTML is displayed literally.
(function (root) {
  "use strict";

  function safeUrl(value) {
    try {
      const url = new URL(String(value || "").trim());
      return /^(https?:|mailto:)$/i.test(url.protocol) ? url.href : null;
    } catch { return null; }
  }

  // Bold/italic come from the same parser the editor uses (WritingModel), so nesting like
  // ***both*** or **bold *and italic*** reads the same everywhere.
  // Looked up when used: in the panel, writing-model.js loads after this file.
  const required = typeof require === "function" ? (() => { try { return require("./writing-model.js"); } catch { return null; } })() : null;
  const writing = () => (typeof WritingModel !== "undefined" ? WritingModel : required);

  function parseInline(input) {
    const Writing = writing();
    if (Writing && Writing.parseInline) {
      const out = [];
      for (const seg of Writing.parseInline(String(input || ""))) {
        if (seg.kind === "marker") continue;
        let token;
        if (seg.kind === "text") token = { type: "text", value: seg.text };
        else if (seg.kind === "code") token = { type: "code", value: seg.inner };
        else {
          const href = safeUrl(seg.url);
          token = href ? { type: "link", value: seg.label, href } : { type: "text", value: seg.text };
        }
        if (seg.italic) token = { type: "em", children: [token] };
        if (seg.bold) token = { type: "strong", children: [token] };
        out.push(token);
      }
      return out;
    }
    return parseInlineLegacy(input);
  }

  function parseInlineLegacy(input) {
    const out = [];
    const source = String(input || "");
    let rest = source;
    while (rest) {
      let match = null;
      let kind = null;
      const candidates = [
        ["link", /\[([^\]\n]+)\]\(([^)\s]+)\)/],
        ["strong", /\*\*([^*\n]+)\*\*/],
        ["strong", /__([^_\n]+)__/],
        ["em", /\*([^*\n]+)\*/],
        ["em", /_([^_\n]+)_/],
        ["code", /`([^`\n]+)`/]
      ];
      for (const [type, re] of candidates) {
        const found = re.exec(rest);
        if (found && (!match || found.index < match.index)) { match = found; kind = type; }
      }
      if (!match) { out.push({ type: "text", value: rest }); break; }
      if (match.index) out.push({ type: "text", value: rest.slice(0, match.index) });
      if (kind === "link") {
        const href = safeUrl(match[2]);
        out.push(href ? { type: "link", value: match[1], href } : { type: "text", value: match[0] });
      } else if (kind === "code") out.push({ type: "code", value: match[1] });
      else out.push({ type: kind, children: parseInlineLegacy(match[1]) });
      rest = rest.slice(match.index + match[0].length);
    }
    return out;
  }

  function parse(markdown) {
    let source = String(markdown || "").replace(/\r\n?/g, "\n");
    const Writing = writing();
    if (Writing && Writing.repairMarkdown) source = Writing.repairMarkdown(source); // same line count
    const lines = source.split("\n");
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = /^\s*```/.exec(line);
      if (fence) {
        const code = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
        if (i < lines.length) i++;
        blocks.push({ type: "code", text: code.join("\n") });
        continue;
      }
      const heading = /^\s{0,3}(#{1,6})\s+(.+)$/.exec(line);
      if (heading) { blocks.push({ type: "heading", level: heading[1].length, content: parseInline(heading[2]) }); i++; continue; }
      if (/^\s{0,3}(?:---+|\*\*\*+|___+)\s*$/.test(line)) { blocks.push({ type: "rule" }); i++; continue; }
      if (/^\s{0,3}>\s?/.test(line)) {
        const quote = [];
        while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^\s{0,3}>\s?/, ""));
        blocks.push({ type: "quote", content: parseInline(quote.join(" ")) });
        continue;
      }
      const W = writing();
      if (W && W.isTableRow(line)) {
        const rows = [];
        let header = false;
        while (i < lines.length && (W.isTableRow(lines[i]) || W.isTableSep(lines[i]))) {
          if (W.isTableSep(lines[i])) { if (rows.length === 1) header = true; i++; continue; }
          rows.push(W.tableCells(lines[i]).map((cell) => parseInline(cell.text.trim())));
          i++;
        }
        blocks.push({ type: "table", header, rows });
        continue;
      }
      const listStart = /^\s{0,3}(?:([-*+])|\d+\.)\s+/.exec(line);
      if (listStart) {
        const ordered = !listStart[1];
        const items = [];
        while (i < lines.length) {
          const item = /^\s{0,3}(?:([-*+])|(\d+)\.)\s+(.*)$/.exec(lines[i]);
          if (!item || Boolean(item[2]) !== ordered) break;
          const task = /^\[([ xX])\]\s*(.*)$/.exec(item[3]);
          items.push({ line: i, task: Boolean(task), checked: task ? /[xX]/.test(task[1]) : false,
            content: parseInline(task ? task[2] : item[3]) });
          i++;
        }
        blocks.push({ type: ordered ? "ordered" : "list", items });
        continue;
      }
      const para = [line];
      i++;
      while (i < lines.length && lines[i].trim() &&
             !/^\s{0,3}(?:#{1,6}\s|>\s?|[-*+]\s|\d+\.\s|```|---+\s*$|\|)/.test(lines[i])) para.push(lines[i++]);
      blocks.push({ type: "paragraph", content: parseInline(para.join("\n")) });
    }
    return blocks;
  }

  function toggleTask(markdown, lineNumber, checked) {
    const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
    if (!Number.isInteger(lineNumber) || lineNumber < 0 || lineNumber >= lines.length) return markdown;
    const replaced = lines[lineNumber].replace(/^(\s{0,3}(?:[-*+]|\d+\.)\s+\[)[ xX](\])/, (_, before, after) => before + (checked ? "x" : " ") + after);
    if (replaced === lines[lineNumber]) return markdown;
    lines[lineNumber] = replaced;
    return lines.join("\n");
  }

  function inlineText(tokens) {
    return tokens.map((token) => token.children ? inlineText(token.children) : token.value).join("");
  }

  function inlineSnippets(tokens) {
    return inlineText(tokens).split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  }

  function taskAccessibleName(content, checked) {
    const text = inlineText(content).replace(/\s+/g, " ").trim().slice(0, 160) || "untitled task";
    return `Mark “${text}” ${checked ? "incomplete" : "complete"}`;
  }

  function summarize(markdown) {
    const source = String(markdown || "").replace(/\r\n?/g, "\n");
    const readable = source.replace(/!\[([^\]\n]*)\]\(note-image:[\w-]+\)/g, (_, alt) => alt || "Image");
    const snippets = [];
    // The card needs only the opening of a long note. Keep list rendering
    // cheap while still counting every task in the complete source below.
    for (const block of parse(readable.slice(0, 6000))) {
      if (block.rows) {
        for (const cells of block.rows) {
          const text = cells.map(inlineText).filter(Boolean).join(" · ");
          if (text) snippets.push(text);
          if (snippets.length >= 4) break;
        }
      } else if (block.content) {
        snippets.push(...inlineSnippets(block.content));
      } else if (block.items) {
        for (const item of block.items) {
          const text = inlineSnippets(item.content).join(" ");
          if (text) snippets.push(text);
          if (snippets.length >= 4) break;
        }
      }
      if (snippets.length >= 4) break;
    }
    let tasks = 0;
    let done = 0;
    let inCode = false;
    for (const line of source.split("\n")) {
      if (/^\s{0,3}```/.test(line)) { inCode = !inCode; continue; }
      if (inCode) continue;
      const task = /^\s{0,3}(?:[-*+]|\d+\.)\s+\[([ xX])\]/.exec(line);
      if (task) { tasks++; if (/[xX]/.test(task[1])) done++; }
    }
    return {
      title: (snippets[0] || "Untitled note").slice(0, 110),
      excerpt: snippets.slice(1, 4).join(" · ").slice(0, 220),
      tasks,
      done
    };
  }

  function render(markdown, doc, onToggle) {
    const frag = doc.createDocumentFragment();
    const addInline = (parent, tokens) => {
      for (const token of tokens) {
        if (token.type === "text") parent.appendChild(doc.createTextNode(token.value));
        else if (token.type === "link") {
          const link = doc.createElement("a");
          link.href = token.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = token.value;
          parent.appendChild(link);
        } else {
          const el = doc.createElement(token.type === "strong" ? "strong" : token.type === "em" ? "em" : "code");
          if (token.children) addInline(el, token.children);
          else el.textContent = token.value;
          parent.appendChild(el);
        }
      }
    };
    for (const block of parse(markdown)) {
      let el;
      if (block.type === "heading") el = doc.createElement("h" + block.level);
      else if (block.type === "paragraph") el = doc.createElement("p");
      else if (block.type === "quote") el = doc.createElement("blockquote");
      else if (block.type === "rule") el = doc.createElement("hr");
      else if (block.type === "table") {
        el = doc.createElement("table");
        block.rows.forEach((cells, r) => {
          const tr = doc.createElement("tr");
          for (const cell of cells) {
            const td = doc.createElement(block.header && r === 0 ? "th" : "td");
            addInline(td, cell);
            tr.appendChild(td);
          }
          el.appendChild(tr);
        });
      }
      else if (block.type === "code") { el = doc.createElement("pre"); const code = doc.createElement("code"); code.textContent = block.text; el.appendChild(code); }
      else if (block.type === "list" || block.type === "ordered") {
        el = doc.createElement(block.type === "list" ? "ul" : "ol");
        for (const item of block.items) {
          const li = doc.createElement("li");
          if (item.task) {
            li.className = "note-task";
            const checkbox = doc.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = item.checked;
            checkbox.setAttribute("aria-label", taskAccessibleName(item.content, item.checked));
            checkbox.addEventListener("change", () => onToggle?.(item.line, checkbox.checked, checkbox, item.content));
            li.appendChild(checkbox);
          }
          const content = doc.createElement("span");
          addInline(content, item.content);
          li.appendChild(content);
          el.appendChild(li);
        }
      }
      if (block.content) addInline(el, block.content);
      frag.appendChild(el);
    }
    return frag;
  }

  // Plain text for pasting where formatting can't go (X, chat): no Markdown symbols at all.
  function toPlain(markdown) {
    const lines = [];
    for (const block of parse(String(markdown || "").replace(/!\[[^\]\n]*\]\(note-image:[\w-]+\)\n?/g, ""))) {
      if (block.type === "code") lines.push(block.text);
      else if (block.type === "table") block.rows.forEach((cells) => lines.push(cells.map(inlineText).join("\t")));
      else if (block.type === "rule") lines.push("—");
      else if (block.items) block.items.forEach((item, i) => lines.push(`${item.task ? (item.checked ? "☑ " : "☐ ") : block.type === "ordered" ? `${i + 1}. ` : "• "}${inlineText(item.content)}`));
      else lines.push(inlineText(block.content || []));
      lines.push("");
    }
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  const api = { safeUrl, parseInline, parse, toggleTask, summarize, taskAccessibleName, render, toPlain };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.NoteMarkdown = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
