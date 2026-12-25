// Listen, page side. Injected on demand (after vendor/Readability.js and listen-model.js) into the
// tab being read. It finds the article text, marks the paragraph being spoken, and shows a small
// floating player while the side panel is closed.
(() => {
  // A copy from before an extension reload can't hear the worker any more; a new copy takes over.
  try { if (window.__sidebarListen && window.__sidebarListen.alive && window.__sidebarListen.alive()) return; } catch {}

  const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, figcaption, dd, dt, [data-block='true']";
  const MARK = "data-sidebar-listen";
  let blocks = [];        // live element per paragraph, or null when it could not be matched
  let marked = null;
  let player = null;      // { host, root, els }
  let lastState = null;
  let texts = [];         // the paragraph strings being read, aligned with blocks
  let textMapCache = null; // { el, text, pos } for the paragraph on screen
  const HL = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";

  const clean = (t) => ListenModel.clean(t);
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== "hidden";

  // Innermost text blocks under root, in document order.
  function blocksIn(root, live) {
    const all = [...root.querySelectorAll(BLOCKS)].filter((el) => clean(el.textContent).length > 1);
    return all.filter((el) => !all.some((other) => other !== el && el.contains(other)) && (!live || visible(el)));
  }

  const keyOf = (text) => clean(text).toLowerCase().slice(0, 80);
  // h1–h3 start sections in the Listen view's Contents.
  const levelOf = (el) => { const m = /^H([1-3])$/.exec(el && el.tagName || ""); return m ? Number(m[1]) : 0; };
  // The article's own title: sites put the publication name in <title> or the first <h1>.
  const metaTitle = () => clean(document.querySelector('meta[property="og:title"], meta[name="twitter:title"]')?.content);

  // For the article's saved copy (the Reader): each paragraph's links, and the pictures with the
  // paragraph they come before (a picture inside a paragraph goes after it). `els` are in document order.
  function richOf(els, root) {
    const abs = (url) => { try { return url ? new URL(url, location.href).href : ""; } catch { return ""; } };
    const anchors = els.map((el) => [...el.querySelectorAll("a[href]")].map((a) => ({ text: a.textContent, href: abs(a.getAttribute("href")) })));
    const images = [];
    for (const img of root.querySelectorAll("img")) {
      let before = 0;
      while (before < els.length && (els[before] === img || els[before].compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING)) before++;
      const src = img.currentSrc || img.getAttribute("src") || img.getAttribute("data-src") || "";
      images.push({ src: /^data:/i.test(src) ? src : abs(src), alt: img.getAttribute("alt") || "", width: img.getAttribute("width") || "", height: img.getAttribute("height") || "", before });
    }
    return { anchors, images };
  }
  const metaContent = (sel) => clean(document.querySelector(sel)?.content);
  const pageByline = () => metaContent('meta[name="author"], meta[property="article:author"]');
  const pageDate = () => metaContent('meta[property="article:published_time"], meta[name="date"], meta[itemprop="datePublished"]') || clean(document.querySelector("article time[datetime], time[datetime]")?.getAttribute("datetime"));

  function fromRoot(root, title) {
    const els = blocksIn(root, true);
    const pairs = els.map((el) => [clean(el.innerText || el.textContent), el]).filter(([t]) => /[\p{L}\p{N}]/u.test(t));
    if (!pairs.length && clean(root.innerText)) return { title, paragraphs: ListenModel.paragraphsFromText(root.innerText), els: [] };
    const kept = pairs.map(([, el]) => el);
    return { title, paragraphs: pairs.map(([t]) => t), els: kept, levels: pairs.map(([, el]) => levelOf(el)), rich: richOf(kept, root) };
  }

  // X: a long-form Article, or a post plus the author's own replies below it (a thread).
  function extractX() {
    const article = document.querySelector('[data-testid="twitterArticleRichTextView"]');
    if (article) {
      const title = clean(document.querySelector('[data-testid="twitter-article-title"]')?.textContent) || document.title;
      return fromRoot(article, title);
    }
    if (!/\/status\/\d+/.test(location.pathname)) return null;
    const tweets = [...document.querySelectorAll('article[data-testid="tweet"]')];
    if (!tweets.length) return null;
    const statusId = location.pathname.match(/\/status\/(\d+)/)[1];
    const focal = tweets.find((t) => t.querySelector(`a[href*="/status/${statusId}"] time`)) || tweets[0];
    const authorOf = (t) => t.querySelector('[data-testid="User-Name"] a[href^="/"]')?.getAttribute("href") || "";
    const author = authorOf(focal);
    const thread = tweets.slice(tweets.indexOf(focal)).filter((t) => authorOf(t) === author);
    const paragraphs = [], els = [];
    for (const t of thread) {
      const textEl = t.querySelector('[data-testid="tweetText"]');
      if (!textEl) continue;
      for (const line of ListenModel.paragraphsFromText(textEl.innerText)) { paragraphs.push(line); els.push(textEl); }
    }
    const name = clean(focal.querySelector('[data-testid="User-Name"]')?.innerText.split("\n")[0]);
    return paragraphs.length ? { title: name ? `Post by ${name}` : document.title, paragraphs, els } : null;
  }

  function extractReadability() {
    if (typeof Readability !== "function") return null;
    let article = null;
    try { article = new Readability(document.cloneNode(true), { charThreshold: 250 }).parse(); } catch { return null; }
    if (!article || !article.content) return null;
    const parsed = new DOMParser().parseFromString(article.content, "text/html");
    const parsedPairs = blocksIn(parsed.body, false).map((el) => [clean(el.textContent), levelOf(el), el]).filter(([t]) => /[\p{L}\p{N}]/u.test(t));
    let paragraphs = parsedPairs.map(([t]) => t);
    let levels = parsedPairs.map(([, level]) => level);
    let rich = richOf(parsedPairs.map(([, , el]) => el), parsed.body);
    if (!paragraphs.length) { paragraphs = ListenModel.paragraphsFromText(article.textContent); levels = []; rich = null; }
    // Match each paragraph to its element on the live page, in order, for highlighting.
    const live = blocksIn(document.body, true);
    const keys = live.map((el) => keyOf(el.textContent));
    let cursor = 0;
    const els = paragraphs.map((text) => {
      const want = keyOf(text);
      for (let j = cursor; j < keys.length; j++) {
        if (keys[j] && (keys[j] === want || keys[j].startsWith(want.slice(0, 40)))) { cursor = j + 1; return live[j]; }
      }
      return null;
    });
    return { title: metaTitle() || clean(article.title) || document.title, paragraphs, els, levels, rich,
      byline: clean(article.byline) || pageByline(), published: clean(article.publishedTime) || pageDate() };
  }

  // The biggest block of paragraphs on the page, for pages Readability can't parse.
  function extractDensest() {
    let best = null, bestLen = 0;
    for (const root of document.querySelectorAll("article, main, [role='main'], section, div")) {
      const len = [...root.querySelectorAll(":scope > p, :scope > * > p")].reduce((n, p) => n + clean(p.textContent).length, 0);
      if (len > bestLen) { best = root; bestLen = len; }
    }
    return best && bestLen > 200 ? fromRoot(best, document.title) : null;
  }

  // Google Docs draws its text on a canvas, so the page holds no paragraphs (only the toolbar and the
  // account name). The document's own plain-text export has every paragraph; it is fetched from this
  // page, signed in as the reader already is. No highlighting on the page (there is nothing to mark).
  const googleDocId = () => location.hostname === "docs.google.com" && (/^\/document\/(?:u\/\d+\/)?d\/([\w-]+)/.exec(location.pathname) || [])[1];
  const googleDocFrom = (text) => {
    const paragraphs = ListenModel.paragraphsFromText(String(text || "").replace(/^\uFEFF/, ""));
    const title = clean(document.title.replace(/\s+-\s+Google (Docs|Tài liệu)\s*$/i, "")) || document.title;
    return paragraphs.length ? { title, paragraphs, els: [] } : null;
  };
  async function extractGoogleDoc(id) {
    try {
      const res = await fetch(`/document/d/${id}/export?format=txt`, { credentials: "include" });
      return res.ok ? googleDocFrom(await res.text()) : null;
    } catch { return null; }
  }
  // The worker's copy of the export, when the page couldn't fetch it itself.
  const fromGoogleDocText = (text, mode) => finish(googleDocFrom(text), mode);
  // A Markdown file shown as plain text: the worker reads its marks (BookModel.markdownBook) and
  // hands back paragraphs and heading levels. No highlighting (the page is one block of text).
  const fromParagraphs = (book, mode) => finish(book && book.paragraphs.length ? { title: book.title || document.title, paragraphs: book.paragraphs,
    els: [], levels: book.paragraphs.map((_, i) => ((book.levels || []).find(([at]) => at === i) || [0, 0])[1]) } : null, mode);

  function extract(mode) {
    const docId = mode !== "selection" && googleDocId();
    if (docId) return extractGoogleDoc(docId).then((found) => finish(found, mode));
    let found = null;
    if (mode === "selection") {
      const text = String(getSelection() || "");
      found = { title: clean(text).slice(0, 70) || document.title, paragraphs: ListenModel.paragraphsFromText(text), els: [] };
    } else {
      const host = location.hostname.replace(/^www\./, "");
      if (/^(x|twitter)\.com$/.test(host)) found = extractX();
      if (!found) {
        const substack = document.querySelector(".available-content .body, .body.markup");
        if (substack) found = fromRoot(substack, clean(document.querySelector("h1.post-title")?.textContent) || metaTitle() || document.title);
      }
      if (!found || !found.paragraphs.length) found = extractReadability();
      if (!found || !found.paragraphs.length) found = extractDensest();
    }
    return finish(found, mode);
  }

  function finish(found, mode) {
    const keep = found ? found.paragraphs.map((t, i) => (ListenModel.isBoilerplate(t) ? -1 : i)).filter((i) => i >= 0).slice(0, 2000) : [];
    blocks = keep.map((i) => (found.els[i] || null));
    const paragraphs = keep.map((i) => found.paragraphs[i]);
    const toc = [];
    keep.forEach((i, at) => {
      const level = found.levels ? found.levels[i] : 0;
      if (level) toc.push({ title: paragraphs[at].length > 90 ? paragraphs[at].slice(0, 90).replace(/\s+\S*$/, "") + "…" : paragraphs[at], index: at, level });
    });
    texts = paragraphs;
    textMapCache = null;
    // Links and pictures follow the paragraphs that were kept (ListenModel.articleCopy uses them).
    const rich = found && found.rich;
    return {
      url: location.href,
      title: found ? found.title : document.title,
      site: location.hostname.replace(/^www\./, ""),
      lang: ListenModel.detectLang(paragraphs.slice(0, 20).join(" "), document.documentElement.lang),
      paragraphs,
      toc,
      links: rich ? keep.map((i) => rich.anchors[i] || []) : [],
      images: rich ? rich.images.map((img) => ({ ...img, before: ListenModel.keptBefore(keep, img.before) })) : [],
      byline: mode === "selection" ? "" : (found && found.byline) || pageByline(),
      published: mode === "selection" ? "" : (found && found.published) || pageDate(),
    };
  }

  // "Listen from here": the paragraph that was right-clicked, or that holds the selection. A click
  // between paragraphs starts at the next one.
  function indexAt() {
    const sel = getSelection();
    let node = sel && sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).startContainer : window.__sidebarContextTarget;
    if (node && node.nodeType !== 1) node = node.parentElement;
    if (!node || !node.isConnected) return 0;
    const inside = blocks.findIndex((el) => el && (el === node || el.contains(node)));
    if (inside >= 0) return inside;
    const after = blocks.findIndex((el) => el && el.isConnected && (node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && !el.contains(node));
    return after >= 0 ? after : 0;
  }

  // ── Highlighting ──
  // The live element for a paragraph. Pages that re-render (React, lazy loading) replace elements,
  // so a detached one is looked up again by its text.
  function blockAt(index) {
    const el = blocks[index];
    if (el && el.isConnected) return el;
    const want = keyOf(texts[index] || "");
    if (!want) return null;
    const found = blocksIn(document.body, true).find((b) => { const k = keyOf(b.textContent); return k && (k === want || k.startsWith(want.slice(0, 40))); }) || null;
    if (found) blocks[index] = found;
    return found;
  }

  // Whole-paragraph highlight: used wherever the sentence and word can't be pinned to the page's text.
  function highlight(index) {
    if (marked) marked.removeAttribute(MARK);
    marked = null;
    clearTextHighlights();
    const el = index >= 0 ? blockAt(index) : null;
    if (!el) return;
    el.setAttribute(MARK, "current");
    marked = el;
  }

  function clearTextHighlights() {
    if (!HL) return;
    CSS.highlights.delete("sidebar-listen-sentence");
    CSS.highlights.delete("sidebar-listen-word");
  }

  // The element's visible characters (no whitespace) and their DOM positions, aligned with the
  // paragraph's text (ListenModel.alignText), so a spoken character offset becomes a Range.
  function textMap(index) {
    const el = blockAt(index), paragraph = texts[index];
    if (!el || !paragraph) return null;
    if (textMapCache && textMapCache.el === el && textMapCache.index === index && textMapCache.pos.every(([node]) => node.isConnected)) return textMapCache;
    const chars = [], pos = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const parent = node.parentElement;
      if (parent && parent.closest("script, style, [aria-hidden='true']")) continue;
      const data = node.data;
      for (let i = 0; i < data.length; i++) {
        if (/[\s\u00ad\u200b-\u200d\ufeff]/.test(data[i])) continue;
        chars.push(data[i].toLowerCase()); pos.push([node, i]);
      }
    }
    textMapCache = { el, index, pos, map: ListenModel.alignText(paragraph, chars.join("")) };
    return textMapCache;
  }

  function rangeFor(tm, from, to) {
    const span = tm && ListenModel.alignedSpan(tm.map, from, to);
    if (!span) return null;
    const range = document.createRange();
    const [startNode, startOffset] = tm.pos[span[0]];
    const [endNode, endOffset] = tm.pos[span[1] - 1];
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset + 1);
    return range;
  }

  // Soft highlight on the sentence being read, stronger highlight + underline on the word (when known).
  function paint(index, charIndex, length, withWord) {
    const paragraph = texts[index];
    const tm = HL && paragraph ? textMap(index) : null;
    const [s0, s1] = ListenModel.sentenceBounds(paragraph || "", charIndex);
    const sentence = tm && rangeFor(tm, s0, s1);
    if (!sentence) { if (!marked || marked !== blockAt(index)) highlight(index); return null; }
    if (marked) { marked.removeAttribute(MARK); marked = null; }
    CSS.highlights.set("sidebar-listen-sentence", new Highlight(sentence));
    const [w0, w1] = ListenModel.wordBounds(paragraph, charIndex, length);
    const word = withWord ? rangeFor(tm, w0, w1) : null;
    if (word) CSS.highlights.set("sidebar-listen-word", new Highlight(word));
    else CSS.highlights.delete("sidebar-listen-word");
    return sentence;
  }

  // ── Following the voice ──
  // The page scrolls along with the reading until you scroll it yourself or leave the tab; then a
  // "Back to reading" pill appears. A jump you make in Listen (skip, seek, contents, bookmark)
  // turns following back on and always scrolls there, and the last of quick repeated jumps wins.
  let here = false;          // the session's tab is this one
  let following = true;
  let current = { index: -1, charIndex: 0 };
  let lastSeek = null;
  let forcedAt = 0;
  let settleTimer = null;
  // Smooth unless motion is reduced, or the tab is in the background (where a smooth scroll may never run).
  const motion = () => (document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

  function reveal(index, charIndex, force) {
    const el = blockAt(index);
    if (!el) return;
    const target = HL ? rangeFor(textMap(index), ...ListenModel.sentenceBounds(texts[index] || "", charIndex)) : null;
    const box = el.getBoundingClientRect();
    const r = target && target.getBoundingClientRect().height ? target.getBoundingClientRect() : box;
    const inView = r.height > 0 && r.top >= 70 && r.bottom <= innerHeight - 110;
    // While an earlier jump is still scrolling, a new one always scrolls (or it would land on the old place).
    if (inView && !(force && Date.now() - forcedAt < 900)) return;
    if (force) forcedAt = Date.now();
    // Long jumps go straight there; a long smooth scroll can stall in a busy or background tab.
    const how = Math.abs(r.top - innerHeight * 0.4) > innerHeight * 2 ? "auto" : motion();
    if (box.height < innerHeight * 0.5) el.scrollIntoView({ block: "center", behavior: how });
    else {
      const before = scrollY;
      scrollBy({ top: r.top - innerHeight * 0.4, behavior: how });
      setTimeout(() => { if (scrollY === before) el.scrollIntoView({ block: "start", behavior: how }); }, 400);
    }
  }
  // After a jump, check once things have settled that the passage really is in view.
  function revealSoon() {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { if (here && following) reveal(current.index, current.charIndex, false); }, 900);
  }

  function setFollowing(on) {
    if (following === on) return;
    following = on;
    renderBack();
    if (alive()) { try { chrome.runtime.sendMessage({ type: "listenFollow", following: on }).catch(() => {}); } catch {} }
  }
  const stopFollowing = () => { if (here && following) setFollowing(false); };
  addEventListener("wheel", stopFollowing, { passive: true, capture: true });
  addEventListener("touchmove", stopFollowing, { passive: true, capture: true });
  addEventListener("keydown", (event) => {
    if (!/^(PageUp|PageDown|Home|End|ArrowUp|ArrowDown| )$/.test(event.key)) return;
    if (event.target && event.target.closest && event.target.closest("input, textarea, select, [contenteditable]")) return;
    stopFollowing();
  }, true);
  // Dragging the page's scrollbar.
  addEventListener("pointerdown", (event) => { if (event.target === document.documentElement && event.clientX >= document.documentElement.clientWidth) stopFollowing(); }, true);
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopFollowing(); });

  function backToReading() {
    following = true;
    renderBack();
    try { chrome.runtime.sendMessage({ type: "listenFollow", following: true }).catch(() => {}); } catch {}
    reveal(current.index, current.charIndex, true);
  }

  // "Open passage" on a page that isn't being read (or a bookmark of it): scroll there and mark it.
  function show(index, charIndex) {
    if (!blockAt(index)) return false;
    if (here && index !== current.index) setFollowing(false); // a bookmark elsewhere: stay there
    paint(index, charIndex || 0, 0, false);
    reveal(index, charIndex || 0, true);
    return true;
  }

  // ── Floating mini player (only while the side panel is closed) ──
  const ICONS = {
    play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" stroke="none"/>',
    back: '<path d="M3.5 12a8.5 8.5 0 1 0 8.5-8.5 9.2 9.2 0 0 0-6.36 2.59L3.5 8.2"/><path d="M3.5 3.5v4.7h4.7"/><text x="12" y="15.4" font-size="8" font-weight="600" text-anchor="middle" fill="currentColor" stroke="none" font-family="-apple-system, BlinkMacSystemFont, sans-serif">15</text>',
    fwd: '<path d="M20.5 12a8.5 8.5 0 1 1-8.5-8.5 9.2 9.2 0 0 1 6.36 2.59l2.14 2.11"/><path d="M20.5 3.5v4.7h-4.7"/><text x="12" y="15.4" font-size="8" font-weight="600" text-anchor="middle" fill="currentColor" stroke="none" font-family="-apple-system, BlinkMacSystemFont, sans-serif">15</text>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
  };
  const svg = (name, size = 16) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${name === "back" || name === "fwd" ? 1.7 : 2}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

  // After the extension reloads, this copy can no longer reach it. Its player would be stuck
  // showing an old article, so it removes itself instead.
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };
  function retire() {
    if (player) { player.host.remove(); player = null; }
    if (back) { back.remove(); back = null; }
    clearLeftOff();
    if (marked) { marked.removeAttribute(MARK); marked = null; }
    clearTextHighlights();
  }
  setInterval(() => { if ((player || marked) && !alive()) retire(); }, 3000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !alive()) retire(); });

  function command(cmd, value) {
    if (!alive()) { retire(); return; }
    try { chrome.runtime.sendMessage({ type: "listenCommand", cmd, value }).catch(() => {}); } catch { retire(); }
  }

  const THEME = `
      :host { --bg: rgba(20, 39, 30, .94); --text: #f7eedd; --dim: #cecbb6; --hover: rgba(244, 226, 180, .12); --accent: #f3c76f; --on-accent: #2a1d08; --border: rgba(244, 226, 180, .18); }
      :host([data-theme="light"]) { --bg: rgba(253, 254, 254, .96); --text: #15271f; --dim: #3e5348; --hover: rgba(29, 97, 69, .10); --accent: #1d6145; --on-accent: #f8fdfa; --border: rgba(21, 58, 42, .18); }`;

  function buildPlayer() {
    const host = document.createElement("div");
    host.style.cssText = "all: initial; position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 2147483646;";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <div class="bar" role="region" aria-label="Listening">
        <button class="play" type="button" aria-label="Pause">${svg("pause")}</button>
        <div class="text"><span class="title"></span><span class="meta"></span></div>
        <button class="prev" type="button" aria-label="Back 15 seconds" title="Back 15 seconds">${svg("back", 20)}</button>
        <button class="next" type="button" aria-label="Forward 15 seconds" title="Forward 15 seconds">${svg("fwd", 20)}</button>
        <button class="rate" type="button" aria-label="Speed">1×</button>
        <button class="stop" type="button" aria-label="Stop listening">${svg("close")}</button>
      </div>`;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`${THEME}
      .bar { display: flex; align-items: center; gap: 4px; width: min(420px, calc(100vw - 32px)); box-sizing: border-box; padding: 6px; border: 1px solid var(--border);
        border-radius: 999px; background: var(--bg); color: var(--text); box-shadow: 0 10px 28px rgba(0, 0, 0, .28);
        backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); font: 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      button { display: grid; place-items: center; flex: none; min-width: 30px; height: 30px; padding: 0 6px; border: 0; border-radius: 999px;
        background: transparent; color: var(--dim); font: inherit; font-weight: 600; cursor: pointer; }
      button:hover { background: var(--hover); color: var(--text); }
      button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
      .play { width: 34px; height: 34px; background: var(--accent); color: var(--on-accent); }
      .play:hover { background: var(--accent); color: var(--on-accent); filter: brightness(1.08); }
      .text { display: flex; flex: 1; flex-direction: column; min-width: 0; padding: 0 6px; }
      .title, .meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .title { font-weight: 600; }
      .meta { color: var(--dim); font-size: 11px; }
    `);
    root.adoptedStyleSheets = [sheet];
    const els = Object.fromEntries(["play", "title", "meta", "prev", "next", "rate", "stop"].map((k) => [k, root.querySelector(`.${k}`)]));
    els.play.addEventListener("click", () => command("toggle"));
    els.prev.addEventListener("click", () => command("skip", -15));
    els.next.addEventListener("click", () => command("skip", 15));
    els.rate.addEventListener("click", () => command("rate", ListenModel.nextRate(lastState ? lastState.rate : 1)));
    els.stop.addEventListener("click", () => command("stop"));
    (document.body || document.documentElement).appendChild(host);
    return { host, els };
  }

  function themeFor(host) {
    try {
      chrome.storage.local.get(["sidebar_theme_pref"]).then((d) => {
        const pref = d.sidebar_theme_pref || "system";
        const dark = pref === "autumn" || (pref !== "parchment" && matchMedia("(prefers-color-scheme: dark)").matches);
        host.dataset.theme = dark ? "dark" : "light";
      }).catch(() => {});
    } catch {}
  }

  function renderPlayer(state, panelOpen) {
    const show = state && !panelOpen;
    if (!show) { if (player) { player.host.remove(); player = null; } return; }
    if (!player) { player = buildPlayer(); themeFor(player.host); }
    const { els } = player;
    els.play.innerHTML = svg(state.playing ? "pause" : "play");
    els.play.setAttribute("aria-label", state.playing ? "Pause" : "Play");
    els.title.textContent = state.title || "Listening";
    const timed = Number.isFinite(state.elapsed) && Number.isFinite(state.duration) && state.duration > 0;
    els.meta.textContent = state.error || (timed ? `${ListenModel.formatTime(state.elapsed)} / ${ListenModel.formatTime(state.duration)}` : `${state.index + 1} of ${state.total}`);
    els.rate.textContent = state.rateLabel || `${state.rate}×`;
  }

  // ── You left off here ──
  // A saved article opened again (not being read): its saved sentence is marked, with Resume
  // beside it and at the bottom of the page.
  let leftOffAt = null;   // { id, index, charIndex }
  let leftChip = null;
  function leftOff(id, index, charIndex) {
    if (here || !blockAt(index)) return false;
    leftOffAt = { id, index, charIndex: charIndex || 0 };
    const range = HL ? rangeFor(textMap(index), ...ListenModel.sentenceBounds(texts[index] || "", leftOffAt.charIndex)) : null;
    if (range) CSS.highlights.set("sidebar-listen-leftoff", new Highlight(range));
    const box = (range && range.getBoundingClientRect().height ? range : blockAt(index)).getBoundingClientRect();
    if (leftChip) leftChip.remove();
    leftChip = document.createElement("div");
    leftChip.style.cssText = `all: initial; position: absolute; z-index: 2147483645; top: ${Math.max(0, box.top + scrollY - 34)}px; left: ${Math.max(4, box.left + scrollX)}px;`;
    const root = leftChip.attachShadow({ mode: "closed" });
    root.innerHTML = `<div class="chip"><span>You left off here</span><button type="button">Resume</button></div>`;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`${THEME}
      .chip { display: inline-flex; align-items: center; gap: 8px; height: 28px; padding: 0 4px 0 10px; border: 1px solid var(--border); border-radius: 999px;
        background: var(--bg); color: var(--dim); box-shadow: 0 4px 14px rgba(0, 0, 0, .18); font: 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      button { height: 22px; padding: 0 10px; border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent); font: 600 12px -apple-system, BlinkMacSystemFont, sans-serif; cursor: pointer; }
      button:hover { filter: brightness(1.08); }
      button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }`);
    root.adoptedStyleSheets = [sheet];
    root.querySelector("button").addEventListener("click", resumeLeftOff);
    themeFor(leftChip);
    (document.body || document.documentElement).appendChild(leftChip);
    renderBack();
    return true;
  }
  function clearLeftOff() {
    leftOffAt = null;
    if (HL) CSS.highlights.delete("sidebar-listen-leftoff");
    if (leftChip) { leftChip.remove(); leftChip = null; }
  }
  function resumeLeftOff() {
    const at = leftOffAt;
    clearLeftOff();
    renderBack();
    if (at && alive()) { try { chrome.runtime.sendMessage({ type: "listenQueue", op: "playAt", id: at.id, index: at.index, charIndex: at.charIndex }).catch(() => {}); } catch {} }
  }

  // One small pill above the player: "Back to reading" while following is off, "Start from the
  // beginning" just after resuming a saved article, "Resume where you left off" on a saved page.
  let back = null;
  let backMode = "";
  function renderBack() {
    const mode = here ? (!following && current.index >= 0 ? "back" : lastState && lastState.resumedRecently ? "restart" : "") : leftOffAt ? "resume" : "";
    if (!mode) { if (back) { back.remove(); back = null; backMode = ""; } return; }
    if (back && backMode !== mode) { back.remove(); back = null; }
    backMode = mode;
    if (!back) {
      back = document.createElement("div");
      back.style.cssText = "all: initial; position: fixed; left: 50%; transform: translateX(-50%); z-index: 2147483646;";
      const root = back.attachShadow({ mode: "closed" });
      const label = { back: "Back to reading", restart: "Start from the beginning", resume: "Resume where you left off" }[mode];
      root.innerHTML = `<button type="button" class="back">${label}</button>`;
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`${THEME}
        .back { height: 32px; padding: 0 14px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg); color: var(--text);
          box-shadow: 0 10px 28px rgba(0, 0, 0, .28); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
          font: 600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; cursor: pointer; }
        .back:hover { background: var(--bg); color: var(--accent); }
        .back:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }`);
      root.adoptedStyleSheets = [sheet];
      root.querySelector(".back").addEventListener("click", { back: backToReading, restart: () => command("restart"), resume: resumeLeftOff }[mode]);
      themeFor(back);
      (document.body || document.documentElement).appendChild(back);
    }
    back.style.bottom = player ? "76px" : "20px";
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "listenWord") {
      if (!here || msg.index !== current.index) return;
      current.charIndex = msg.charIndex;
      paint(msg.index, msg.charIndex, msg.length, true);
      if (following) reveal(msg.index, msg.charIndex, false);
      return;
    }
    if (!msg || msg.type !== "listenState") return;
    const state = msg.state;
    lastState = state;
    const wasHere = here;
    here = !!(state && msg.tabId !== undefined);
    if (!here) {
      if (wasHere || marked) highlight(-1);
      current = { index: -1, charIndex: 0 }; lastSeek = null; following = true;
      renderPlayer(null, msg.panelOpen); renderBack();
      return;
    }
    if (leftOffAt) clearLeftOff();
    const moved = state.seek !== lastSeek;      // an explicit jump (or this page just took over)
    const newParagraph = state.index !== current.index;
    lastSeek = state.seek;
    current = { index: state.index, charIndex: state.charIndex || 0 };
    if (moved) {
      following = true;
      paint(current.index, current.charIndex, 0, false);
      reveal(current.index, current.charIndex, true);
      revealSoon();
    } else if (newParagraph) {
      paint(current.index, current.charIndex, 0, false);
      if (following && state.playing && msg.follow !== false) reveal(current.index, current.charIndex, false);
    }
    renderPlayer(state, msg.panelOpen);
    renderBack();
  });

  window.__sidebarListen = { extract, fromGoogleDocText, fromParagraphs, indexAt, show, leftOff, alive };
})();
