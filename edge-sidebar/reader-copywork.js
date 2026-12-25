// Copywork in the Reader: start a session from a selection (or a highlight) in the popover, from a
// paragraph's Play from here, or from a contents entry (a whole section, offered trimmed when it's
// long). The session you're practising shows here as a marked passage, with a small card to play it
// (whole, or sentence by sentence: ⌘/Ctrl+Enter for the next sentence, R to hear it again), slow it
// down, loop it, hide it (blind mode: write from what you hear), and X-ray it.
// The X-ray (it was "Craft") works on any passage while reading, too: the selection's "X-ray", or the
// paragraph's chip beside Play from here. Each device is underlined on the page with its name above
// it in small type (an overlay drawn from the text's own boxes: nothing is added to the text, so
// reading positions, highlights, bookmarks and the page maths don't move). A sheet beside the page
// shows the passage sentence by sentence: the marks with their names, the frame beneath each sentence
// worth reusing (one tap saves quote + frame + device to the swipe file), the rhythm strip (a bar per
// sentence) and the arc (hook, claim, turn, payoff…). Layers: all, Structure, Sound, Figures, Word
// choice (keys 0–4 while the X-ray is on; X shows or hides the sheet). Tap a mark (or its name) for
// why it works, and save it. The writing itself happens in the sidebar's Notes (panel/copywork.js).
// Uses window.ReaderHost (reader.js).
(() => {
  const host = window.ReaderHost;
  // Research panes (syntopicon.html) are for finding and organising: no Copywork or X-ray there.
  if (new URLSearchParams(location.search).has("pane")) { const extra = document.querySelector("#reader-hl-copywork"); if (extra) extra.closest(".reader-hl-extra").remove(); return; }
  if (!host) return;
  const $ = (sel) => document.querySelector(sel);
  const HL = host.highlights;
  let windowId;
  try { chrome.tabs.getCurrent((tab) => { windowId = tab && tab.windowId; }); } catch {}

  let active = null;     // Copywork.active() when it is about this item
  let noteId = null;
  let cw = null;         // the session (note.copywork), with its passage placed in this text
  let orphan = false;    // its passage isn't in this version of the text
  let listening = false; // Listen is reading this item now
  let waiting = false;   // a sentence (or the passage) has just been heard
  let collapsed = false;
  // The X-ray shown: { subject (a passage: itemId, index, start, endIndex, end, text, title…), fromSession, result, asking }
  let xr = null;
  let sheetOpen = true;  // the sheet (its – hides it; the marks stay until the X-ray is off)
  let layer = "all";
  try { collapsed = localStorage.getItem("sidebar-copywork-collapsed") === "1"; } catch {}
  try { const l = localStorage.getItem("sidebar-xray-layer"); if (l === "all" || CraftModel.LAYER_KEYS.includes(l)) layer = l; } catch {}

  // ── Building the UI ──
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const btn = (cls, text, title, fn) => { const b = el("button", cls, text); b.type = "button"; if (title) { b.title = title; b.setAttribute("aria-label", title); } b.addEventListener("click", fn); return b; };

  const bar = el("section", "reader-cw-bar"); bar.id = "reader-cw-bar"; bar.hidden = true; bar.setAttribute("aria-label", "Copywork");
  const barHead = el("div", "reader-cw-head");
  const barTitle = el("button", "reader-cw-title", "Copywork"); barTitle.type = "button"; barTitle.title = "Show the passage"; barTitle.addEventListener("click", () => { if (cw && !orphan) host.show(cw.index, cw.start); setCollapsed(false); });
  const barStatus = el("span", "reader-cw-status");
  const fold = btn("reader-cw-icon", "–", "Make the card smaller", () => setCollapsed(!collapsed));
  const close = btn("reader-cw-icon", "×", "Close Copywork here (the entry stays in Notes)", async () => { await Copywork.pause(host.itemId); await Copywork.setActive(null); });
  barHead.append(barTitle, barStatus, fold, close);
  const rowPlay = el("div", "reader-cw-row");
  const playWhole = btn("reader-cw-btn", "▶ Passage", "Play the whole passage", () => play("passage"));
  const playSent = btn("reader-cw-btn", "▶ Sentences", "Sentence by sentence: plays one, then waits", () => play("sentence"));
  const nextBtn = btn("reader-cw-btn", "Next ⌘↵", "Next sentence (⌘/Ctrl+Enter)", () => nextSentence());
  const repeatBtn = btn("reader-cw-btn", "↻ R", "Hear this sentence again (R)", () => repeatSentence());
  const stopBtn = btn("reader-cw-btn", "❚❚", "Pause", () => Copywork.pause(host.itemId));
  rowPlay.append(playWhole, playSent, nextBtn, repeatBtn, stopBtn);
  const rowOpts = el("div", "reader-cw-row");
  const rate = el("select", "reader-cw-rate"); rate.title = "Speed"; rate.setAttribute("aria-label", "Copywork speed");
  for (const r of CopyworkModel.RATES) { const o = el("option", "", `${r}×`); o.value = String(r); rate.append(o); }
  rate.addEventListener("change", () => setOpt({ rate: Number(rate.value) }, true));
  const loopBtn = btn("reader-cw-toggle", "Loop", "Play it again and again", () => setOpt({ loop: !(active && active.loop) }, true));
  const blindBtn = btn("reader-cw-toggle", "Blind", "Hide the text: write only from what you hear", () => setOpt({ blind: !(active && active.blind) }));
  const craftBtn = btn("reader-cw-toggle", "X-ray", "X-ray the passage: its devices, frames, rhythm and arc", () => {
    if (active && active.craft && !sheetOpen) { sheetOpen = true; render(); return; } // the sheet was hidden: show it again
    setCraft(!(active && active.craft));
  });
  const notesBtn = btn("reader-cw-btn", "Notes ↗", "Open the entry in the sidebar's Notes", () => { Copywork.openSidebar(windowId); if (noteId) Copywork.requestOpen(noteId); });
  rowOpts.append(rate, loopBtn, blindBtn, craftBtn, notesBtn);
  const reveal = btn("reader-cw-reveal", "Reveal the passage", "Show the text again", () => revealNow());
  const orphanLine = el("p", "reader-cw-orphan", "This passage isn't in this version of the text. Your entry is still in Notes.");
  bar.append(barHead, rowPlay, rowOpts, reveal, orphanLine);
  document.body.append(bar);

  // The X-ray sheet: what it is from, the layers, the rhythm strip with the arc, then each sentence
  // with its marks and its frame.
  const sheet = el("aside", "reader-xr-sheet"); sheet.id = "reader-xray"; sheet.hidden = true; sheet.setAttribute("aria-label", "X-ray");
  const sheetHead = el("div", "reader-xr-head");
  const sheetTitle = el("h2", "", "X-ray");
  const sheetHide = btn("reader-cw-icon reader-xr-hide", "–", "Hide this sheet (the marks stay on the page; X shows it again)", () => { sheetOpen = false; render(); });
  const sheetOff = btn("reader-cw-icon reader-xr-off", "×", "Turn the X-ray off", () => xrayOff());
  sheetHead.append(sheetTitle, sheetHide, sheetOff);
  const sheetSource = el("p", "reader-xr-source");
  const askBtn = btn("reader-cw-btn primary reader-xr-ask", "Ask", "", () => askModel());
  const sheetNote = el("p", "reader-xr-note");
  const layersEl = el("div", "reader-xr-layers"); layersEl.setAttribute("role", "radiogroup"); layersEl.setAttribute("aria-label", "Layers (keys 0–4)");
  const strip = el("div", "reader-xr-strip"); strip.setAttribute("aria-label", "Rhythm: one bar per sentence, its length in words");
  const sentsEl = el("ol", "reader-xr-sents");
  const covered = el("p", "reader-xr-covered", "The passage is covered (Blind). Reveal it to see its X-ray.");
  sheet.append(sheetHead, sheetSource, askBtn, sheetNote, layersEl, strip, sentsEl, covered);
  document.body.append(sheet);
  // With the sheet hidden and no session card: a small way back to it (or off).
  const reopen = el("div", "reader-xr-reopen"); reopen.id = "reader-xr-reopen"; reopen.hidden = true;
  reopen.append(btn("reader-cw-btn", "X-ray", "Show the X-ray sheet (X)", () => { sheetOpen = true; render(); }), btn("reader-cw-icon", "×", "Turn the X-ray off", () => xrayOff()));
  document.body.append(reopen);

  // The marks and their names on the page: drawn over the text, never in it.
  const layerEl = el("div", "reader-xr-layer"); layerEl.id = "reader-xr-layer"; layerEl.setAttribute("aria-label", "X-ray marks");
  document.body.append(layerEl);

  // A mark you tapped.
  const pop = el("div", "reader-cw-pop reader-floating"); pop.id = "reader-cw-pop"; pop.hidden = true; pop.setAttribute("role", "dialog"); pop.setAttribute("aria-label", "X-ray mark");
  document.body.append(pop);
  document.addEventListener("click", (event) => { if (!event.target.closest("#reader-cw-pop, #reader-text, #reader-pdf, .reader-xr-name, .reader-xr-sheet")) pop.hidden = true; });

  // A long passage: trim it, or take it all.
  const trim = el("div", "reader-cw-trim reader-floating"); trim.id = "reader-cw-trim"; trim.hidden = true; trim.setAttribute("role", "dialog"); trim.setAttribute("aria-label", "Long passage");
  document.body.append(trim);

  // Copywork and X-ray from Play from here: chips beside it, for that paragraph.
  const playHere = $("#reader-play-here");
  const fromHere = (fn) => () => {
    const at = host.playHereAt();
    if (playHere) playHere.hidden = true;
    here.hidden = true; xrHere.hidden = true;
    if (at) fn(CopyworkModel.paragraphSel(host.paragraphs, at.index));
  };
  const here = btn("reader-cw-here", "✎ Copywork", "Copywork this paragraph", fromHere((sel) => begin(sel)));
  here.id = "reader-cw-here"; here.hidden = true;
  const xrHere = btn("reader-cw-here reader-xr-here", "X-ray", "X-ray this paragraph: its devices, frames, rhythm and arc", fromHere((sel) => xrayBegin(sel)));
  xrHere.id = "reader-xr-here"; xrHere.hidden = true;
  document.body.append(here, xrHere);
  if (playHere) new MutationObserver(placeHere).observe(playHere, { attributes: true, attributeFilter: ["hidden", "style"] });
  function placeHere() {
    if (!playHere || playHere.hidden || !host.paragraphs.length) { here.hidden = true; xrHere.hidden = true; return; }
    here.hidden = false; xrHere.hidden = false;
    const r = playHere.getBoundingClientRect();
    const w = here.offsetWidth + 6 + xrHere.offsetWidth;
    const left = r.right + 6 + w > innerWidth - 8 ? r.left - w - 6 : r.right + 6;
    here.style.top = xrHere.style.top = `${r.top}px`;
    here.style.left = `${Math.max(8, left)}px`;
    xrHere.style.left = `${Math.max(8, left) + here.offsetWidth + 6}px`;
  }

  // Copywork from the contents: a button over the entry you point at (kept out of the list itself).
  const toc = $("#reader-toc");
  const tocBtn = btn("reader-cw-toc", "✎", "Copywork this section", () => {
    const index = Number(tocBtn.dataset.index);
    tocBtn.hidden = true;
    const sel = CopyworkModel.sectionSel(host.paragraphs, (host.item && host.item.toc) || [], (host.book && host.book.levels) || [], index);
    if (sel) begin(sel); else host.showToast("This section has no text to copy");
  });
  tocBtn.id = "reader-cw-toc"; tocBtn.hidden = true;
  if (toc) {
    toc.append(tocBtn);
    const showFor = (item) => {
      if (!item || !item.dataset.index || !host.paragraphs.length) return;
      tocBtn.dataset.index = item.dataset.index;
      tocBtn.hidden = false;
      const r = item.getBoundingClientRect(), t = toc.getBoundingClientRect();
      tocBtn.style.top = `${r.top - t.top + toc.scrollTop + (r.height - 26) / 2}px`;
      tocBtn.style.left = `${r.right - t.left - 30}px`;
    };
    toc.addEventListener("mouseover", (event) => { const item = event.target.closest(".reader-toc-item[data-index]"); if (item) showFor(item); });
    toc.addEventListener("focusin", (event) => { const item = event.target.closest(".reader-toc-item[data-index]"); if (item) showFor(item); });
    toc.addEventListener("mouseleave", () => { tocBtn.hidden = true; });
  }

  // Copywork and X-ray from the selection (or a highlight) in the highlight popover.
  const popBtn = $("#reader-hl-copywork");
  const fromPop = (fn) => (event) => {
    if (event.type === "mousedown") { event.preventDefault(); return; } // keep the selection it's about
    const spot = host.popSpot();
    host.hidePopups();
    try { getSelection().removeAllRanges(); } catch {}
    if (spot) fn(spot);
  };
  if (popBtn) {
    popBtn.addEventListener("mousedown", fromPop(() => {}));
    popBtn.addEventListener("click", fromPop((spot) => begin(spot)));
    const xrPop = el("button", "reader-hl-act", "X-ray");
    xrPop.type = "button"; xrPop.id = "reader-hl-xray";
    xrPop.title = "X-ray this passage: its devices, a reusable frame per sentence, its rhythm and arc";
    xrPop.addEventListener("mousedown", fromPop(() => {}));
    xrPop.addEventListener("click", fromPop((spot) => xrayBegin(spot)));
    popBtn.after(xrPop);
  }

  // ── Starting a session ──
  // A long passage asks first; the sidebar opens on the click that decides (it needs the gesture).
  function offerTrim(sel, go) {
    if (!host.paragraphs.length) return;
    const m = CopyworkModel.measure(host.paragraphs, sel);
    if (!m.long) { go(sel); return; }
    trim.replaceChildren(
      el("p", "reader-cw-trim-title", `This passage is ${m.words.toLocaleString()} words`),
      el("p", "reader-cw-trim-text", `Copywork works best on a short passage (100–${CopyworkModel.MAX_WORDS} words) that you can copy in one sitting.`),
      (() => {
        const row = el("div", "reader-cw-trim-actions");
        row.append(
          btn("reader-cw-btn", "Cancel", "", () => { trim.hidden = true; }),
          btn("reader-cw-btn", `Use all ${m.words.toLocaleString()} words`, "", () => { trim.hidden = true; go(sel); }),
          btn("reader-cw-btn primary", `Use the first ${m.trimmedWords} words`, "", () => { trim.hidden = true; go(m.trimmed); }),
        );
        return row;
      })(),
    );
    trim.hidden = false;
    trim.querySelector(".primary").focus();
  }
  const begin = (sel) => offerTrim(sel, (s) => { Copywork.openSidebar(windowId); start(s); });
  function passageOf(sel) {
    const item = host.item;
    const section = ListenModel.sectionAt(item.toc || [], sel.index);
    const heading = section ? section.title : "";
    return { heading, passage: HighlightModel.make(host.paragraphs, item.id, sel, "yellow", Date.now(), heading) };
  }
  async function start(sel) {
    const item = host.item;
    const { heading, passage } = passageOf(sel);
    if (!passage) { host.showToast("Select some text to copy"); return; }
    let made;
    try { made = await Copywork.create(item, passage, heading); }
    catch { host.showToast("Couldn't start Copywork"); return; }
    Copywork.requestOpen(made.id);
    host.showToast("Copywork started · write it out in the sidebar's Notes");
  }

  // ── The X-ray on any passage ──
  const xrayBegin = (sel) => offerTrim(sel, (s) => xrayStart(s));
  async function xrayStart(sel) {
    const item = host.item;
    const { heading, passage } = passageOf(sel);
    if (!passage) { host.showToast("Select some text to X-ray"); return; }
    // The session's own passage: the session's X-ray.
    if (cw && !orphan && passage.text === cw.text) {
      sheetOpen = true;
      if (!(active && active.craft)) await setCraft(true);
      else if (xr && xr.fromSession && !xr.asking && wantsAsk(xr.result)) analyse(xr, "xray");
      else render();
      return;
    }
    if (active && active.craft) await Copywork.patchActive({ craft: false });
    const web = item.source !== "file";
    const subject = { itemId: item.id, kind: web ? "web" : item.kind === "pdf" ? "pdf" : "book", title: item.title || "", author: web ? "" : item.author || "", heading,
      index: passage.index, start: passage.start, endIndex: passage.endIndex, end: passage.end, text: passage.text };
    xr = { subject, fromSession: false, result: null, asking: false };
    sheetOpen = true;
    await analyse(xr, "xray");
    // A narrow window: the sheet sits at the bottom, so bring the passage up above it.
    if (innerWidth <= 700 && !document.body.classList.contains("pages") && !document.body.classList.contains("pdf-view")) {
      const r = rangesIn(subject, 0, Math.min(subject.text.length, 40))[0];
      const box = r && [...r.getClientRects()].find((x) => x.height);
      const top = $(".reader-top");
      if (box) scrollBy({ top: box.top - (top ? top.getBoundingClientRect().bottom : 0) - 28 });
    }
  }
  // What's saved (or the local rules) at once. The model is asked only as the direct result of a press
  // on this page: press "xray" (X-ray on a passage, or the session's X-ray toggle) asks when nothing
  // is saved or only an older reading is; press "ask" (Ask, Ask again, Try again, Ask <model>) asks.
  // Without a press (a page load, the X-ray turned on in another page, a redraw) nothing is sent: the
  // sheet shows what's saved with the Ask button. Another page asking now is waited for.
  // One request per passage and model, cached (copywork.js).
  async function analyse(target, press = "") {
    target.result = await Copywork.craft(target.subject).catch(() => null);
    const r = target.result;
    const ask = !!press && !!r && !r.nokey && !r.busy && (press === "ask" || r.pending || r.older);
    target.asking = ask;
    if (xr === target) render();
    if (r && r.busy) {
      const done = await Copywork.craft(target.subject, { wait: true }).catch(() => null);
      if (done) target.result = done;
      if (xr === target) render();
      return;
    }
    if (!ask) return;
    const got = await Copywork.craft(target.subject, { run: true }).catch(() => null);
    target.asking = false;
    if (got) target.result = got;
    if (xr === target) render();
  }
  const wantsAsk = (r) => !!r && !r.nokey && !r.busy && (r.pending || r.older);
  let askNext = null; // the note whose X-ray toggle was just pressed here (its X-ray may ask once)
  const askModel = () => { if (xr && !xr.asking) analyse(xr, "ask"); };
  async function xrayOff() {
    pop.hidden = true;
    if (xr && xr.fromSession) { await Copywork.patchActive({ craft: false }); return; }
    xr = null; render();
  }

  // ── The session shown here ──
  async function load(next) {
    active = next && next.itemId === host.itemId ? next : null;
    if (!active) { cw = null; noteId = null; if (xr && xr.fromSession) xr = null; render(); return; }
    const changedNote = active.noteId !== noteId;
    if (!changedNote && cw) { syncSessionXray(); render(); return; } // only options changed (blind, speed, the sentence, X-ray…)
    const note = await Copywork.note(active.noteId).catch(() => null);
    if (!note || !note.copywork) { cw = null; noteId = null; if (xr && xr.fromSession) xr = null; render(); return; }
    noteId = note.id;
    cw = note.copywork;
    // Found again in this text (its offsets are stored again when it moved).
    const at = HighlightModel.anchor(host.paragraphs, cw);
    orphan = !at;
    if (at && at.moved) { const place = { index: at.index, start: at.start, endIndex: at.endIndex, end: at.end }; cw = { ...cw, ...place }; Copywork.patch(noteId, place).catch(() => {}); }
    if (changedNote) { waiting = false; if (xr && xr.fromSession && xr.noteId !== noteId) xr = null; }
    syncSessionXray();
    render();
  }
  // The session's X-ray follows its X-ray toggle (stored as `craft` in the active session). It asks
  // the model only in the page whose toggle was just pressed (askNext); everywhere else (another
  // Reader tab, the sidebar's toggle, a reload with the X-ray left on) it shows what's saved.
  function syncSessionXray() {
    if (active && active.craft && cw && !orphan) {
      const press = askNext === noteId ? "xray" : "";
      askNext = null;
      if (!xr || !xr.fromSession || xr.noteId !== noteId) { xr = { subject: cw, fromSession: true, noteId, result: null, asking: false }; analyse(xr, press); }
      else xr.subject = cw;
    } else if (xr && xr.fromSession) xr = null;
  }

  function render() {
    const on = !!(active && cw);
    bar.hidden = !on;
    if (on) {
      bar.classList.toggle("collapsed", collapsed);
      fold.textContent = collapsed ? "+" : "–";
      fold.title = collapsed ? "Show the controls" : "Make the card smaller";
      barTitle.textContent = `Copywork · ${snippet(cw.text, 34)}`;
      const list = CopyworkModel.sentences(cw);
      const k = active.mode === "sentence" ? Math.min(active.cursor || 0, Math.max(0, list.length - 1)) : -1;
      barStatus.textContent = k >= 0 ? `Sentence ${k + 1} of ${list.length}${waiting && !listening ? (k + 1 < list.length ? " · ⌘↵ next, R again" : " · the last one") : listening ? " · playing" : ""}` : listening ? "Playing" : waiting ? "Heard · play again or go sentence by sentence" : `${list.length} ${list.length === 1 ? "sentence" : "sentences"}`;
      for (const [b, v] of [[loopBtn, active.loop], [blindBtn, active.blind], [craftBtn, active.craft]]) b.setAttribute("aria-pressed", String(!!v));
      rate.value = String(active.rate || 1);
      reveal.hidden = !active.blind;
      orphanLine.hidden = !orphan;
      for (const b of [playWhole, playSent, repeatBtn, blindBtn, craftBtn]) b.disabled = orphan;
      nextBtn.disabled = orphan || (active.mode === "sentence" && k + 1 >= list.length);
      stopBtn.hidden = !listening;
    }
    renderSheet();
    drawMarks();
  }
  function setCollapsed(on) { collapsed = on; try { localStorage.setItem("sidebar-copywork-collapsed", on ? "1" : "0"); } catch {} render(); }
  const blinded = () => !!(active && active.blind && cw);

  // ── The passage (or its blind cover), drawn with the Reader's highlights ──
  const rangesIn = (subject, from, to) => {
    const a = CopyworkModel.placeAt(subject, from), b = CopyworkModel.placeAt(subject, to);
    return host.rangesOf(a.index, a.charIndex, b.index, b.charIndex);
  };
  function drawMarks() {
    if (HL) {
      for (const name of ["reader-cw-passage", "reader-cw-blind"]) CSS.highlights.delete(name);
      if (active && cw && !orphan) {
        const whole = rangesIn(cw, 0, cw.text.length);
        if (whole.length) {
          if (active.blind) CSS.highlights.set("reader-cw-blind", host.withPriority(new Highlight(...whole), 6));
          else CSS.highlights.set("reader-cw-passage", host.withPriority(new Highlight(...whole), -1));
        }
      }
    }
    drawXray();
  }
  host.onRender(drawMarks);

  // ── The X-ray's marks and names on the page ──
  // Each mark is a line under its words (nested marks sit lower, so a tricolon inside an antithesis
  // shows two lines) in its layer's colour, and its name in small type just above where it starts.
  // Names on the same line never overlap: they line up one after another (and shift left at the
  // edge); none is hidden.
  const shownItems = () => (xr && xr.result ? xr.result.items.filter((a) => layer === "all" || a.layer === layer) : []);
  const clipRect = () => {
    if (document.body.classList.contains("pdf-view")) { const p = $("#reader-pdf"); if (p) return p.getBoundingClientRect(); }
    if (document.body.classList.contains("pages")) return $("#reader-pages").getBoundingClientRect();
    const top = $(".reader-top");
    const t = top ? Math.max(0, top.getBoundingClientRect().bottom) : 0;
    return new DOMRect(0, t, innerWidth, innerHeight - t);
  };
  function depths(items) {
    return items.map((a, i) => Math.min(2, items.filter((b, j) => j !== i && b.start < a.end && a.start < b.end && (b.end - b.start < a.end - a.start || (b.end - b.start === a.end - a.start && j < i))).length));
  }
  // entries: [{ a, rects }] in the container's coordinates → lines and names in `box`.
  function paint(box, entries, clip, onName) {
    const lines = document.createDocumentFragment();
    const names = [];
    const deep = depths(entries.map((e) => e.a));
    entries.forEach((e, i) => {
      const lay = e.a.layer || CraftModel.layerOf(e.a.device);
      for (const r of e.rects) {
        const line = el("div", `reader-xr-line l-${lay}`);
        line.dataset.n = String(e.n);
        line.style.cssText = `left:${r.left}px;top:${r.bottom - 2 + deep[i] * 3}px;width:${r.width}px`;
        lines.append(line);
      }
      if (!e.rects.length || e.noName) return;
      const d = CraftModel.DEVICES[e.a.device] || CraftModel.DEVICES.phrase;
      const name = el("button", `reader-xr-name l-${lay}`, d.label.toLowerCase());
      name.type = "button";
      name.dataset.n = String(e.n);
      name.setAttribute("aria-label", `${d.label}: “${snippet(e.a.quote, 60)}”. Why it works`);
      name.addEventListener("click", (event) => { event.stopPropagation(); onName(e.a, name); });
      name.addEventListener("pointerenter", () => hot(e.n, true));
      name.addEventListener("pointerleave", () => hot(e.n, false));
      name.addEventListener("focus", () => hot(e.n, true));
      name.addEventListener("blur", () => hot(e.n, false));
      const col = (e.cols && e.cols[0]) || clip;
      names.push({ name, r: e.rects[0], lo: Math.max(clip.left, col.left), hi: Math.min(clip.right, col.right) });
    });
    box.replaceChildren(lines);
    // Names: measured, then laid out row by row (a row = one line of text).
    for (const n of names) { n.name.style.visibility = "hidden"; box.append(n.name); }
    const rows = new Map();
    for (const n of names) {
      n.w = n.name.offsetWidth; n.h = n.name.offsetHeight;
      const key = `${Math.round(n.r.top / 4)}|${Math.round(n.hi)}`;
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(n);
    }
    const gap = 6;
    for (const row of rows.values()) {
      const clip = { left: row[0].lo, right: row[0].hi }; // the column (page) the line is in
      row.sort((x, y) => x.r.left - y.r.left);
      let x = -Infinity;
      for (const n of row) { n.x = Math.max(n.r.left, x); x = n.x + n.w + gap; }
      const total = row.reduce((t, n) => t + n.w, 0) + gap * (row.length - 1);
      if (total > clip.right - clip.left) {
        // More names than the line holds: they wrap onto a second tier above (none is hidden).
        let tx = clip.left, tier = 0;
        for (const n of row) { if (tx + n.w > clip.right && tx > clip.left) { tier++; tx = clip.left; } n.x = tx; n.tier = tier; tx += n.w + gap; }
      } else {
        // Past the right edge: shift the chain back left (each name keeps its order).
        let edge = clip.right;
        for (let k = row.length - 1; k >= 0; k--) { const n = row[k]; if (n.x + n.w > edge) n.x = edge - n.w; edge = n.x - gap; n.tier = 0; }
        const under = clip.left - row[0].x;
        if (under > 0) for (const n of row) n.x += under;
      }
      for (const n of row) {
        const top = n.r.top - n.h + 3 - n.tier * n.h;
        n.name.style.left = `${n.x}px`;
        n.name.style.top = `${top}px`;
        n.name.style.visibility = "";
      }
    }
  }
  function hot(n, on) { for (const x of document.querySelectorAll(`.reader-xr-line[data-n="${n}"], .reader-xr-name[data-n="${n}"]`)) x.classList.toggle("hot", on); }

  let drawQueued = false;
  function drawXray() {
    const on = !!(xr && xr.result && !blinded() && !(xr.fromSession && orphan));
    layerEl.hidden = !on;
    if (!on) { layerEl.replaceChildren(); return; }
    const clip = clipRect();
    layerEl.style.clipPath = `inset(${Math.max(0, clip.top - 20)}px ${Math.max(0, innerWidth - clip.right - 4)}px ${Math.max(0, innerHeight - clip.bottom - 8)}px ${Math.max(0, clip.left - 4)}px)`;
    const all = xr.result.items;
    const entries = [];
    shownItems().forEach((a) => {
      const rects = [], cols = [];
      for (const r of rangesIn(xr.subject, a.start, a.end)) {
        // The text block's own boxes (one per column in pages; the page in a PDF): names stay inside them.
        const host = r.startContainer.parentElement && r.startContainer.parentElement.closest("[data-i], .reader-pdf-page, .textLayer");
        const frags = host ? [...host.getClientRects()] : [];
        for (const b of r.getClientRects()) {
          if (!b.height || !b.width) continue;
          if (b.bottom < clip.top || b.top > clip.bottom || b.right < clip.left || b.left > clip.right) continue;
          rects.push(b);
          cols.push(frags.find((f) => b.left >= f.left - 2 && b.left <= f.right + 2) || clip);
        }
      }
      entries.push({ a, n: all.indexOf(a), rects, cols });
    });
    paint(layerEl, entries, clip, (a) => openPop(a));
  }
  const redraw = () => { if (drawQueued || !xr) return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; drawXray(); if (!sheet.hidden) paintSheet(); }); };
  document.addEventListener("scroll", redraw, { capture: true, passive: true });
  addEventListener("resize", redraw);
  try { new ResizeObserver(redraw).observe($("#reader-text")); } catch {}

  // ── The sheet ──
  const modelName = CraftModel.modelLabel;
  function sourceLine(r, asking) {
    if (asking) return `Asking ${modelName(r.chosen || r.model)} via OpenRouter · about ${CraftModel.costLabel(r.estimate)}…`;
    if (r.busy) return `Another page is asking ${modelName(r.chosen || r.model)} for this passage…`;
    if (r.source === "model") return `${modelName(r.model)} via OpenRouter · ${r.cost !== null && r.cost !== undefined ? `cost ${CraftModel.costLabel(r.cost)}` : `about ${CraftModel.costLabel(r.estimate)}`}${r.cached ? " · saved" : ""}${r.older ? " · an earlier reading, without frames or the arc" : ""}${r.error ? ` · ${r.error}` : ""}`;
    if (r.nokey) return "Local rules. Add an OpenRouter key (Listen › Audio downloads) for a closer reading.";
    if (r.error) return `${r.error} Showing the local rules.`;
    return `Local rules · asking ${modelName(r.model)} would cost about ${CraftModel.costLabel(r.estimate)}`;
  }
  // The sheet is one of the Reader's side panels (reader.js SIDE_PANELS): at 1100 px and wider the
  // page makes room for it (the place is kept), and it is one panel at a time with Highlights,
  // Bookmarks, Search and Inspect (reader.js closes the others; another opening hides the sheet,
  // the marks stay).
  if (host.sidePanel) host.sidePanel("#reader-xray", () => { sheetOpen = false; render(); });
  // After the page made room (or took it back): the X-rayed passage stays on screen, the marks follow.
  let settleTimer = null;
  function settle(opened) {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      if (opened && xr) {
        const clip = clipRect();
        const r = rangesIn(xr.subject, 0, Math.min(xr.subject.text.length, 24))[0];
        const box = r && [...r.getClientRects()].find((x) => x.height);
        if (!box || box.bottom < clip.top || box.top > clip.bottom || box.right < clip.left || box.left > clip.right) host.show(xr.subject.index, xr.subject.start);
      }
      redraw();
    }, 180);
  }
  function renderSheet() {
    const on = !!(xr && (!xr.fromSession || (active && active.craft && cw && !orphan)));
    const wasHidden = sheet.hidden;
    const show = on && sheetOpen;
    sheet.hidden = !show;
    if (show !== !wasHidden) settle(show);
    reopen.hidden = !(on && !sheetOpen && !xr.fromSession);
    if (!on) { pop.hidden = true; return; }
    if (sheet.hidden) return;
    const r = xr.result;
    sheetTitle.textContent = xr.fromSession ? "X-ray · this Copywork passage" : "X-ray";
    const hide = blinded();
    covered.hidden = !hide;
    for (const n of [layersEl, strip, sentsEl, sheetNote]) n.hidden = hide;
    if (!r) { sheetSource.textContent = "Looking at the passage…"; askBtn.hidden = true; layersEl.replaceChildren(); strip.replaceChildren(); sentsEl.replaceChildren(); return; }
    sheetSource.textContent = sourceLine(r, xr.asking);
    askBtn.hidden = xr.asking || r.nokey || r.busy || !(r.error || r.older || r.pending || r.otherModel);
    const asks = r.chosen || r.model; // the model a press would ask (the one chosen now)
    askBtn.textContent = `${r.error ? "Try again" : r.older ? "Ask again" : r.otherModel ? `Ask ${modelName(asks)}` : "Ask"} · about ${CraftModel.costLabel(r.estimate)}`;
    askBtn.title = `Ask ${modelName(asks)} for this passage's devices, frames and arc`;
    sheetNote.textContent = r.source === "local" ? "Local rules find the mechanical devices and rough frames. Names such as metaphor, and the arc, need the model." : "";
    sheetNote.hidden = hide || !sheetNote.textContent;
    if (hide) { layersEl.replaceChildren(); strip.replaceChildren(); sentsEl.replaceChildren(); sheetSents = []; return; }
    // Layers, with a count each.
    const counts = CraftModel.layerCounts(r.items);
    layersEl.replaceChildren(...[{ key: "all", label: "All", count: r.items.length }, ...counts].map((l, i) => {
      const b = btn(`reader-xr-layerbtn${l.key === "all" ? "" : ` l-${l.key}`}`, "", "", () => setLayer(l.key));
      b.removeAttribute("aria-label");
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(layer === l.key));
      b.tabIndex = layer === l.key ? 0 : -1;
      b.title = `${l.label} (${i})`;
      b.dataset.layer = l.key;
      b.append(el("span", "", l.label), el("span", "reader-xr-count", String(l.count)));
      return b;
    }));
    renderStrip(r);
    renderSentences(r);
  }
  // The rhythm strip: one bar per sentence (its height, its length in words), the arc beneath.
  function renderStrip(r) {
    const n = r.rhythm.length;
    const max = Math.max(1, ...r.rhythm);
    const bars = el("div", "reader-xr-bars");
    r.rhythm.forEach((w, k) => {
      const b = el("button", "reader-xr-bar");
      b.type = "button";
      b.dataset.k = String(k);
      b.style.setProperty("--h", String(Math.max(0.08, w / max)));
      b.title = `Sentence ${k + 1}: ${w} ${w === 1 ? "word" : "words"}`;
      b.setAttribute("aria-label", b.title);
      b.addEventListener("pointerenter", () => lightSentence(k, true));
      b.addEventListener("pointerleave", () => lightSentence(k, false));
      b.addEventListener("focus", () => lightSentence(k, true));
      b.addEventListener("blur", () => lightSentence(k, false));
      b.addEventListener("click", () => showSentence(k));
      bars.append(b);
    });
    const kids = [bars];
    if (r.arc.length) {
      const band = el("div", "reader-xr-arc");
      band.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
      for (const p of r.arc) {
        const part = el("span", `reader-xr-part r-${p.role}`, CraftModel.ROLE_LABELS[p.role]);
        part.style.gridColumn = `${p.from + 1} / ${p.to + 2}`;
        part.title = `${CraftModel.ROLE_LABELS[p.role]}: ${p.label} (sentences ${p.from + 1}${p.to > p.from ? `–${p.to + 1}` : ""})`;
        band.append(part);
      }
      kids.push(band);
    } else kids.push(el("p", "reader-xr-noarc", r.source === "local" ? "The arc needs the model." : "No arc for a passage this short."));
    bars.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
    strip.replaceChildren(...kids);
  }
  // Each sentence: its arc part (where one starts), the sentence with its marks, its frame.
  let sheetSents = [];
  function renderSentences(r) {
    const text = xr.subject.text;
    const spans = CopyworkModel.sentenceSpans(text);
    sheetSents = spans.map(([a, b], k) => {
      const li = el("li", "reader-xr-sent");
      li.dataset.k = String(k);
      const part = r.arc.find((p) => p.from === k);
      if (part) { const tag = el("p", `reader-xr-role r-${part.role}`); tag.append(el("b", "", CraftModel.ROLE_LABELS[part.role]), document.createTextNode(part.label && part.label !== CraftModel.ROLE_LABELS[part.role] ? ` · ${part.label}` : "")); li.append(tag); }
      const wrap = el("div", "reader-xr-textwrap");
      const t = el("span", "reader-xr-text", text.slice(a, b));
      t.title = "Show it on the page";
      t.addEventListener("click", () => showSentence(k));
      const marks = el("div", "reader-xr-marks");
      wrap.append(t, marks);
      li.append(wrap);
      // A run's frame (two or three sentences making one move) sits beneath its last sentence, its
      // rows tied by one rule down their side; parts of a long sentence are listed in reading order.
      const run = r.frames.find((x) => x.to !== undefined && k >= x.sentence && k <= x.to);
      if (run) { li.classList.add("in-run"); if (k === run.sentence) li.classList.add("run-first"); if (k === run.to) li.classList.add("run-last"); }
      for (const f of r.frames.filter((x) => (x.to !== undefined ? x.to : x.sentence) === k)) li.append(frameRow(f, text.slice(f.start, f.end)));
      li.addEventListener("pointerenter", () => lightBar(k, true));
      li.addEventListener("pointerleave", () => lightBar(k, false));
      return { li, a, b, t, marks };
    });
    sentsEl.replaceChildren(...sheetSents.map((s) => s.li));
    requestAnimationFrame(paintSheet);
  }
  function frameRow(f, sentence) {
    const row = el("div", "reader-xr-frame");
    const line = el("p", "reader-xr-frametext");
    for (const piece of f.frame.split(/(\[[^[\]]+\])/)) {
      if (!piece) continue;
      const slot = /^\[([^[\]]+)\]$/.exec(piece);
      line.append(slot ? el("span", "reader-xr-slot", slot[1]) : document.createTextNode(piece));
    }
    line.setAttribute("aria-label", `Frame: ${f.frame}`);
    const d = f.device && CraftModel.DEVICES[f.device];
    const sentences = CopyworkModel.sentenceSpans(xr.subject.text);
    const whole = f.to === undefined && sentences[f.sentence] && (f.start > sentences[f.sentence][0] || f.end < sentences[f.sentence][1]) ? " · part of the sentence" : "";
    const span = f.to !== undefined ? ` · sentences ${f.sentence + 1}–${f.to + 1}` : whole;
    const meta = el("p", "reader-xr-framemeta", `Frame${span}${d ? ` · ${d.label.toLowerCase()}` : ""}${f.source === "local" ? " · rough, from local rules" : ""}`);
    const save = btn("reader-xr-save", "Save frame", `Save ${f.to !== undefined ? "these sentences" : "the words"}, the frame${d ? ` and “${d.label}”` : ""} to the swipe file`, () => saveFrame(f, sentence));
    // Pointing at a frame lights its own words, in the sheet and on the page.
    row.addEventListener("pointerenter", () => lightRange(f.start, f.end, true));
    row.addEventListener("pointerleave", () => lightRange(f.start, f.end, false));
    const head = el("div", "reader-xr-framehead");
    head.append(meta, save);
    row.append(head, line);
    return row;
  }
  function paintSheet() {
    if (sheet.hidden || !xr || !xr.result || blinded()) return;
    const all = xr.result.items;
    const shown = shownItems();
    for (const s of sheetSents) {
      const node = s.t.firstChild;
      if (!node) continue;
      const origin = s.marks.getBoundingClientRect();
      const entries = [];
      for (const a of shown) {
        if (a.end <= s.a || a.start >= s.b) continue;
        const range = document.createRange();
        range.setStart(node, Math.max(0, a.start - s.a));
        range.setEnd(node, Math.min(node.length, a.end - s.a));
        const rects = [...range.getClientRects()].filter((x) => x.width && x.height).map((x) => new DOMRect(x.left - origin.left, x.top - origin.top, x.width, x.height));
        entries.push({ a, n: all.indexOf(a), rects, noName: a.start < s.a });
      }
      paint(s.marks, entries, new DOMRect(0, -1000, origin.width, 4000), (a) => openPop(a));
    }
  }
  try { new ResizeObserver(() => { if (!sheet.hidden) requestAnimationFrame(paintSheet); }).observe(sheet); } catch {}
  function setLayer(key) {
    layer = key;
    try { localStorage.setItem("sidebar-xray-layer", key); } catch {}
    pop.hidden = true;
    const had = document.activeElement && document.activeElement.closest && document.activeElement.closest(".reader-xr-layers");
    render();
    if (had) { const b = layersEl.querySelector(`[data-layer="${key}"]`); if (b) b.focus(); }
  }
  layersEl.addEventListener("keydown", (event) => {
    const keys = ["all", ...CraftModel.LAYER_KEYS];
    const at = keys.indexOf(layer);
    if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); setLayer(keys[(at + 1) % keys.length]); }
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); setLayer(keys[(at + keys.length - 1) % keys.length]); }
  });

  // Pointing at a sentence lights its bar (in the sheet and on the page), and the reverse.
  function lightBar(k, on) { const b = strip.querySelector(`.reader-xr-bar[data-k="${k}"]`); if (b) b.classList.toggle("lit", on); }
  function lightSentence(k, on) {
    lightBar(k, on);
    const s = sheetSents[k];
    if (s) s.li.classList.toggle("lit", on);
    if (!HL) return;
    CSS.highlights.delete("reader-xr-sentence");
    if (on && xr && s && !blinded()) { const rs = rangesIn(xr.subject, s.a, s.b); if (rs.length) CSS.highlights.set("reader-xr-sentence", host.withPriority(new Highlight(...rs), 0)); }
  }
  function lightRange(from, to, on) {
    if (!HL) return;
    CSS.highlights.delete("reader-xr-sentence");
    if (!on || !xr || blinded()) return;
    const rs = rangesIn(xr.subject, from, to);
    for (const sn of sheetSents) {
      const node = sn.t.firstChild;
      if (!node || to <= sn.a || from >= sn.b) continue;
      const r = document.createRange();
      r.setStart(node, Math.max(0, from - sn.a)); r.setEnd(node, Math.min(node.length, to - sn.a));
      rs.push(r);
    }
    if (rs.length) CSS.highlights.set("reader-xr-sentence", host.withPriority(new Highlight(...rs), 0));
  }
  function showSentence(k) {
    if (!xr) return;
    const span = CopyworkModel.sentenceSpans(xr.subject.text)[k];
    if (!span) return;
    const at = CopyworkModel.placeAt(xr.subject, span[0]);
    host.show(at.index, at.charIndex);
    setTimeout(() => flashRange(xr.subject, span[0], span[1]), 120);
  }
  let litPage = -1;
  document.addEventListener("pointermove", (event) => {
    if (!xr || !xr.result || sheet.hidden || blinded() || !host.spotAt || !event.target.closest || !event.target.closest("#reader-text")) { if (litPage >= 0) { lightSentence(litPage, false); litPage = -1; } return; }
    const off = offsetIn(xr.subject, host.spotAt(event.clientX, event.clientY));
    const k = off < 0 ? -1 : CopyworkModel.sentenceSpans(xr.subject.text).findIndex(([a, b]) => off >= a && off <= b);
    if (k === litPage) return;
    if (litPage >= 0) { lightBar(litPage, false); const s = sheetSents[litPage]; if (s) s.li.classList.remove("lit"); }
    litPage = k;
    if (k >= 0) { lightBar(k, true); const s = sheetSents[k]; if (s) s.li.classList.add("lit"); }
  }, { passive: true });

  const snippet = (t, max) => { const s = String(t || "").replace(/\s+/g, " ").trim(); return s.length > max ? s.slice(0, max).replace(/\s+\S*$/, "") + "…" : s; };

  async function saveSwipe(a) {
    try {
      const r = await Copywork.addToSwipe({ ...Copywork.swipeEntryFor(xr.subject, a), device: a.device });
      host.showToast(r.added ? "Saved to the swipe file" : "Already in the swipe file");
    } catch { host.showToast("Couldn't save to the swipe file"); }
  }
  async function saveFrame(f, sentence) {
    const device = f.device && CraftModel.DEVICES[f.device] ? f.device : "";
    const d = CraftModel.DEVICES[device || "phrase"];
    try {
      const entry = Copywork.swipeEntryFor(xr.subject, { type: d.type, start: f.start, quote: sentence, note: d.hint });
      const r = await Copywork.addToSwipe({ ...entry, ...(device ? { device } : {}), frame: f.frame });
      host.showToast(r.added ? "Frame saved to the swipe file" : "Already in the swipe file");
    } catch { host.showToast("Couldn't save to the swipe file"); }
  }

  // A passage offset from a tap or pointer place (or -1).
  function offsetIn(subject, spot) {
    if (!spot || !subject) return -1;
    const lines = subject.text.split("\n");
    const k = spot.index - subject.index;
    if (k < 0 || k >= lines.length) return -1;
    let off = 0;
    for (let j = 0; j < k; j++) off += lines[j].length + 1;
    off += k === 0 ? spot.charIndex - (subject.start || 0) : spot.charIndex;
    return off < 0 || off > subject.text.length ? -1 : off;
  }
  // A tap on a mark in the text opens it (instead of Play from here).
  host.onTap((spot) => {
    if (!xr || !xr.result || blinded() || layerEl.hidden) return false;
    const off = offsetIn(xr.subject, spot);
    if (off < 0) return false;
    const hits = shownItems().filter((a) => off >= a.start && off < a.end).sort((x, y) => (x.end - x.start) - (y.end - y.start));
    if (!hits.length) return false;
    openPop(hits[0]);
    return true;
  });
  function openPop(a) {
    const d = CraftModel.DEVICES[a.device] || CraftModel.DEVICES.phrase;
    const lay = CraftModel.LAYERS.find((l) => l.key === (a.layer || d.layer));
    const head = el("p", `reader-cw-type l-${d.layer}`);
    head.append(el("span", "", d.label), el("span", "reader-xr-poplayer", ` · ${lay ? lay.label : ""}`));
    const kids = [head, el("p", "reader-xr-popquote", `“${snippet(a.quote, 140)}”`), el("p", "reader-cw-note", a.note)];
    if (a.note !== d.hint) kids.push(el("p", "reader-xr-hint", `${d.label}: ${d.hint}.`));
    kids.push(btn("reader-cw-btn primary", "Save to swipe file", "", () => { pop.hidden = true; saveSwipe(a); }));
    pop.replaceChildren(...kids);
    pop.hidden = false;
    const r = rangesIn(xr.subject, a.start, a.end)[0];
    const clip = clipRect();
    const box = r ? [...r.getClientRects()].find((x) => x.height && x.bottom > clip.top && x.top < clip.bottom) : null;
    const rect = box || new DOMRect(innerWidth / 2, innerHeight / 2, 0, 0);
    pop.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - pop.offsetWidth - 8))}px`;
    pop.style.top = rect.bottom + pop.offsetHeight + 12 < innerHeight ? `${rect.bottom + 10}px` : `${Math.max(60, rect.top - pop.offsetHeight - 22)}px`;
    pop.querySelector(".primary").focus({ preventScroll: true });
  }

  // ── Playing and options ──
  async function play(mode) {
    if (!cw || orphan) return;
    waiting = false;
    if (mode === "sentence") await Copywork.playSentence(cw, active && active.mode === "sentence" ? active.cursor || 0 : 0);
    else await Copywork.playPassage(cw);
  }
  async function nextSentence() {
    if (!cw || orphan) return;
    waiting = false;
    if (!(await Copywork.next(cw))) host.showToast("That was the last sentence");
  }
  async function repeatSentence() { if (!cw || orphan) return; waiting = false; await Copywork.repeat(cw); }
  // replay: the speed or loop changed while it plays: start that sentence (or the passage) again with it.
  async function setOpt(patch, replay = false) {
    await Copywork.patchActive(patch);
    if (replay && listening && active) { if (active.mode === "sentence") await Copywork.repeat(cw); else await Copywork.playPassage(cw); }
  }
  async function setCraft(on) {
    sheetOpen = true;
    if (on && cw && !orphan) host.show(cw.index, cw.start); // the X-ray is drawn on the passage: bring it into view
    if (on && xr && !xr.fromSession) xr = null; // the session's X-ray takes over the page
    askNext = on ? noteId : null; // this press may ask (once), when the change comes back through storage
    await Copywork.patchActive({ craft: on });
  }
  async function revealNow() {
    await Copywork.patchActive({ blind: false });
    if (cw && noteId) { cw = { ...cw, revealed: true }; Copywork.patch(noteId, { revealed: true }).catch(() => {}); }
  }

  let flashTimer = null;
  function flashRange(subject, from, to) {
    if (!HL) return;
    const ranges = rangesIn(subject, from, to);
    if (!ranges.length) return;
    CSS.highlights.set("reader-cw-flash", host.withPriority(new Highlight(...ranges), 3));
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => CSS.highlights.delete("reader-cw-flash"), 1800);
  }
  function flashAt(index, charIndex) {
    if (!HL || !host.paragraphs[index]) return;
    const [a, b] = ListenModel.sentenceBounds(host.paragraphs[index], charIndex);
    const ranges = host.rangesOf(index, a, index, b);
    if (!ranges.length) return;
    CSS.highlights.set("reader-cw-flash", host.withPriority(new Highlight(...ranges), 3));
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => CSS.highlights.delete("reader-cw-flash"), 1800);
  }

  // ⌘/Ctrl+Enter: the next sentence; R: this one again (in a session). X: the X-ray sheet; 0–4: its
  // layers. Not while typing.
  addEventListener("keydown", (event) => {
    const t = event.target;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") { if (!pop.hidden || !trim.hidden) { pop.hidden = true; trim.hidden = true; } return; }
    if (xr && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (event.key === "x" || event.key === "X") { event.preventDefault(); sheetOpen = !sheetOpen; render(); return; }
      const digit = /^[0-4]$/.test(event.key) ? Number(event.key) : -1;
      if (digit >= 0) { event.preventDefault(); setLayer(digit === 0 ? "all" : CraftModel.LAYER_KEYS[digit - 1]); return; }
    }
    if (!active || !cw) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); nextSentence(); return; }
    if ((event.key === "r" || event.key === "R") && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); repeatSentence(); return; }
  }, true);

  // ── Messages: Listen's state, the passage heard, X-ray answers, the entry changed ──
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "listenState") {
      const now = !!(msg.state && msg.state.id === host.itemId && msg.state.playing);
      if (now !== listening) { listening = now; if (now) waiting = false; if (cw) render(); }
      return;
    }
    // Open passage, or a swipe file entry: the sentence it points to flashes (even while Listen holds another place).
    if (msg.type === "readerShow" && msg.id === host.itemId) { setTimeout(() => flashAt(msg.index, msg.charIndex || 0), 120); return; }
    if (msg.type === "listenPassageEnd" && msg.id === host.itemId) { waiting = !msg.loop; if (cw) render(); return; }
    if (msg.type === "copyworkCraftReady" && msg.itemId === host.itemId && xr && !xr.asking) { const target = xr; Copywork.craft(target.subject).then((r) => { if (xr === target && r) { target.result = r; render(); } }); return; }
  });
  Copywork.onActive((next) => load(next));

  (async () => {
    await host.ready;
    if (!host.paragraphs.length) return;
    const reply = await chrome.runtime.sendMessage({ type: "listenGetState" }).catch(() => null);
    listening = !!(reply && reply.state && reply.state.id === host.itemId && reply.state.playing);
    await load(await Copywork.active());
  })();
})();
