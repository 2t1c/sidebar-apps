// The Reading dashboard: one compact view inside Listen (the "Reading" link beside My books, or ⌘K
// "Reading dashboard"). An achievement strip (the week's headline, change against last week and your
// four-week average, twelve weeks of totals, an estimate of how that compares with most readers),
// this week (days, bars, top items), milestones and personal bests, the latest weekly brief, a few
// highlights to revisit and things to come back to. Every Sunday from 6pm (or the first time the panel
// opens after) the week's brief is written as a note in the "Reading briefs" notebook.
// Logic is in reading-dashboard.js, reading-stats-model.js and reading-percentile-model.js (pure,
// tested); this file reads storage, draws and handles clicks. Loaded after panel/rhythm.js (uses
// listenView, listenSend, openClip, renderClip, openNoteEditor, toast, iconSvg; panel files share one scope).

const RD = ReadingDashboard, RS = ReadingStatsModel, RP = ReadingPercentileModel;
ICON_PATHS.chart = '<path d="M4 20h16"/><path d="M7 16v-5M12 16V6M17 16v-8"/>';
let readingLast = null;        // the last build(): { view, dash, … }
let readingTodayCache = "";    // Today's evening line, kept ready (renderTodayWrap is synchronous)
let readingBusy = null;

// ── Markup ───────────────────────────────────────────────────────────────────
const readingOpenBtn = document.createElement("button");
readingOpenBtn.type = "button";
readingOpenBtn.id = "reading-open";
readingOpenBtn.className = "reading-open";
readingOpenBtn.title = "Reading dashboard: this week, milestones, highlights to revisit";
readingOpenBtn.innerHTML = `${iconSvg("chart", 14)}<span>Reading</span><span id="reading-open-week" class="reading-open-week"></span>`;
// A small stats link beside the My books heading (panel/listen.js moves it to the "Open ebook or PDF…"
// line while there's no shelf).
$(".listen-file-row").append(readingOpenBtn);

const readingView = document.createElement("div");
readingView.id = "reading-view";
readingView.className = "listen-scroll reading-view";
readingView.hidden = true;
readingView.setAttribute("aria-label", "Reading dashboard");
readingView.innerHTML = `<div class="reading-top"><button type="button" id="reading-back" class="reading-back">${iconSvg("back", 14)}<span>Listen</span></button></div>
  <section class="reading-hero" aria-label="This week's progress">
    <p id="reading-headline" class="reading-headline"></p>
    <p id="reading-change" class="reading-sub"></p>
    <div class="reading-spark-row"><span id="reading-spark"></span><span id="reading-spark-label" class="reading-faint">12 weeks</span></div>
    <p id="reading-pct" class="reading-sub"><span id="reading-pct-text"></span> <button type="button" id="reading-pct-info" class="reading-info" aria-expanded="false" aria-controls="reading-sources" title="How this is estimated">${iconSvg("help", 13)}</button></p>
    <div id="reading-sources" class="reading-sources" hidden></div>
  </section>
  <section id="reading-week" class="reading-sec" aria-labelledby="reading-week-title">
    <h3 id="reading-week-title" class="reading-h">This week</h3>
    <div id="reading-bars"></div>
    <p id="reading-split" class="reading-sub"></p>
    <p id="reading-facts" class="reading-sub"></p>
    <ol id="reading-top" class="reading-list"></ol>
  </section>
  <section id="reading-miles" class="reading-sec" aria-labelledby="reading-miles-title" hidden>
    <h3 id="reading-miles-title" class="reading-h">Milestones</h3>
    <div class="reading-badges-row"><ul id="reading-badges" class="reading-badges"></ul><div id="reading-next" class="reading-next"></div></div>
    <p id="reading-bests" class="reading-sub"></p>
    <p id="reading-alltime" class="reading-faint"></p>
  </section>
  <section id="reading-brief" class="reading-sec reading-brief" aria-labelledby="reading-brief-title" hidden>
    <h3 id="reading-brief-title" class="reading-h">Weekly brief</h3>
    <p id="reading-brief-line" class="reading-sub"></p>
    <button type="button" id="reading-brief-open" class="reading-quiet">Open in Notes</button>
  </section>
  <section id="reading-revisit" class="reading-sec" aria-labelledby="reading-revisit-title" hidden>
    <h3 id="reading-revisit-title" class="reading-h">Revisit</h3>
    <ol id="reading-revisit-list" class="reading-cards"></ol>
  </section>
  <section id="reading-remind" class="reading-sec" aria-labelledby="reading-remind-title" hidden>
    <h3 id="reading-remind-title" class="reading-h">Come back to</h3>
    <ol id="reading-remind-list" class="reading-list"></ol>
  </section>
  <p id="reading-empty" class="listen-hint" hidden>Nothing yet. Time in the Reader and time listening show up here.</p>`;
listenView.append(readingView);

// ── Small hand-drawn SVGs (theme colours through currentColor and classes) ──
const svgEsc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const DAY_LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
// Seven stacked bars (reading under listening), day letters, and a dot per day you were active.
function readingBarsSvg(week) {
  const max = Math.max(30 * 60000, ...week.days.map((d) => d.ms));
  const W = 280, H = 60, slot = W / 7, bw = 18;
  const label = week.days.map((d, i) => `${DAY_NAMES[i]} ${d.ms >= 60000 ? RS.formatDuration(d.ms) : "none"}`).join(", ");
  const bars = week.days.map((d, i) => {
    const x = i * slot + (slot - bw) / 2;
    const hr = (d.readMs / max) * 40, hl = (d.listenMs / max) * 40;
    const tip = `${DAY_NAMES[i]}: ${RS.formatDuration(d.readMs)} reading, ${RS.formatDuration(d.listenMs)} listening`;
    return `<g><title>${svgEsc(tip)}</title>
      <rect x="${x}" y="2" width="${bw}" height="40" rx="3" class="rb-track"/>
      ${hr > 0 ? `<rect x="${x}" y="${42 - hr}" width="${bw}" height="${hr}" rx="3" class="rb-read"/>` : ""}
      ${hl > 0 ? `<rect x="${x}" y="${42 - hr - hl}" width="${bw}" height="${hl}" rx="3" class="rb-listen"/>` : ""}
      <circle cx="${x + bw / 2}" cy="47.5" r="2.6" class="${d.active ? "rb-dot on" : d.future ? "rb-dot future" : "rb-dot"}"/>
      <text x="${x + bw / 2}" y="59" class="rb-day" text-anchor="middle">${DAY_LETTERS[i]}</text></g>`;
  }).join("");
  return `<svg class="reading-bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="${svgEsc(`This week by day: ${label}`)}">${bars}</svg>`;
}
function readingSparkSvg(values) {
  const W = 120, H = 22, max = Math.max(1, ...values);
  const pts = values.map((v, i) => [2 + (i * (W - 4)) / (values.length - 1), H - 3 - (v / max) * (H - 6)]);
  const label = `Last 12 weeks, oldest first: ${values.map((v) => RS.shortDuration(v)).join(", ")}`;
  const [lx, ly] = pts[pts.length - 1];
  return `<svg class="reading-spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${svgEsc(label)}"><polyline points="${pts.map((p) => p.map((n) => n.toFixed(1)).join(",")).join(" ")}"/><circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="2.4"/></svg>`;
}
// A milestone badge: a ring with a small glyph for its kind.
const BADGE_GLYPHS = {
  book: '<path d="M12 8.5c-1.2-1-2.8-1.4-5-1.4v8.6c2.2 0 3.8.4 5 1.4 1.2-1 2.8-1.4 5-1.4V7.1c-2.2 0-3.8.4-5 1.4Z"/><path d="M12 8.5v8.6"/>',
  time: '<circle cx="12" cy="12" r="4.6"/><path d="M12 9.6V12l1.6 1.2"/>',
  streak: '<path d="M12 6.8c.4 2-1.9 3-1.9 5.3a1.9 1.9 0 0 0 3.8 0c0-.8-.3-1.3-.7-1.9 1.6.6 2.6 2 2.6 3.6a3.8 3.8 0 0 1-7.6 0c0-3 2.6-4.3 3.8-7Z"/>',
  highlight: '<path d="m8 15.5 6.8-6.8 1.6 1.6-6.8 6.8H8v-1.6Z"/><path d="M7 18.2h10"/>',
  project: '<circle cx="11" cy="11" r="3.8"/><path d="m13.8 13.8 3 3"/>',
  pen: '<path d="M8 16l1-3.2 5.6-5.6a1.6 1.6 0 0 1 2.2 2.2L11.2 15 8 16Z"/>',
};
function readingBadgeSvg(kind, fresh) {
  return `<svg class="reading-badge${fresh ? " fresh" : ""}" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" class="rb-ring"/><g class="rb-glyph">${BADGE_GLYPHS[kind] || BADGE_GLYPHS.book}</g></svg>`;
}
function readingRingSvg(pct) {
  const r = 9, c = 2 * Math.PI * r;
  return `<svg class="reading-ring" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="${r}" class="rr-track"/><circle cx="12" cy="12" r="${r}" class="rr-fill" stroke-dasharray="${(c * pct).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 12 12)"/></svg>`;
}

// ── Data ─────────────────────────────────────────────────────────────────────
async function readingData() {
  const keys = [RS.READ_KEY, RS.LISTEN_ITEMS_KEY, ListenModel.STATS_KEY, ListenModel.QUEUE_KEY, RD.DASH_KEY];
  const d = await chrome.storage.local.get(keys).catch(() => ({}));
  const highlights = await HighlightStore.all().catch(() => []);
  const notes = await ClipDB.all().catch(() => []);
  const copyworkNotes = notes.filter((n) => n.kind === "note" && n.copywork);
  const copywork = typeof CopyworkModel !== "undefined" ? CopyworkModel.journal(copyworkNotes.map((n) => n.copywork)) : { streak: 0, passages: 0 };
  // Research projects only when that feature is loaded here.
  const projects = typeof ProjectsStore !== "undefined" ? await ProjectsStore.list().catch(() => null) : null;
  return { read: d[RS.READ_KEY], items: d[RS.LISTEN_ITEMS_KEY], listen: d[ListenModel.STATS_KEY], queue: d[ListenModel.QUEUE_KEY] || [], dash: d[RD.DASH_KEY], highlights, copyworkNotes, copywork, projects, notes };
}
const readingSaveDash = (dash) => chrome.storage.local.set({ [RD.DASH_KEY]: dash }).catch(() => {});

// Build, save what changed (picks, roll-ups, records), announce new bests and milestones once.
async function readingRefresh({ announce = true } = {}) {
  if (readingBusy) return readingBusy;
  readingBusy = (async () => {
    const data = await readingData();
    const out = RD.build(data, Date.now());
    // The moment (a milestone earned, a record beaten) is said once, when you're looking: earned while
    // the dashboard is closed, it waits for the next time it opens.
    const names = { streak: "New longest streak", week: "New best week", session: "New longest session" };
    const moments = [...(out.dash.moments || []), ...out.events.newly.map((id) => `Milestone: ${RD.MILESTONES.find((m) => m.id === id).title}`),
      ...(out.events.broken.length ? [out.events.broken.map((k) => names[k]).join(" · ")] : [])];
    out.dash.moments = announce ? [] : moments.slice(-4);
    await readingSaveDash(out.dash);
    readingLast = { ...out, data };
    readingSetToday(out.view.todayLabel);
    $("#reading-open-week").textContent = out.view.week.ms >= RS.ACTIVE_DAY_MS ? RS.formatDuration(out.view.week.ms) : "";
    readingOpenBtn.title = `Reading dashboard${out.view.week.ms >= RS.ACTIVE_DAY_MS ? ` · ${RS.formatDuration(out.view.week.ms)} this week` : ""}: milestones, highlights to revisit`;
    if (announce && moments.length) toast(moments.join(" · "));
    if (out.brief) await readingWriteBrief(out.brief);
    return readingLast;
  })().finally(() => { readingBusy = null; });
  return readingBusy;
}

function readingSetToday(label) {
  if (label === readingTodayCache) return;
  readingTodayCache = label;
  if (typeof renderTodayWrap === "function") renderTodayWrap();
}
function readingTodayLabel() { return readingTodayCache; } // panel/rhythm.js: the evening wrap-up line

// ── The weekly brief → a note in "Reading briefs" (once per week, across panels) ──
async function readingNotebookId() {
  const wanted = RD.NOTEBOOK.toLocaleLowerCase();
  const find = async () => (await ClipDB.allNotebooks().catch(() => [])).find((n) => n.name.toLocaleLowerCase() === wanted) || null;
  const book = (await find()) || (await ClipDB.createNotebook(RD.NOTEBOOK).catch(() => null)) || (await find());
  return book ? book.id : null;
}
async function readingWriteBrief(brief) {
  const work = async () => {
    const dash = (await chrome.storage.local.get(RD.DASH_KEY).catch(() => ({})))[RD.DASH_KEY] || {};
    if ((dash.briefWeek || "") >= brief.week) return; // another panel wrote it meanwhile
    const saved = await ClipDB.addNote(brief.text, await readingNotebookId()).catch(() => null);
    if (!saved || !saved.item) return;
    ClipDB.notify();
    const next = { ...dash, briefWeek: brief.week, briefs: { ...(dash.briefs || {}), [brief.week]: { noteId: saved.item.id, headline: brief.headline } } };
    await readingSaveDash(next);
    if (readingLast) { readingLast.dash = next; readingLast.view.latestBrief = RD.latestBrief(next, Date.now()); }
  };
  return navigator.locks ? navigator.locks.request("reading-brief", work) : work();
}

// ── Drawing ──────────────────────────────────────────────────────────────────
function readingRow(cls, title, sub, onClick, actions = []) {
  const li = document.createElement("li");
  li.className = cls;
  const main = document.createElement("button");
  main.type = "button";
  main.className = "reading-row-main";
  const t = document.createElement("span"); t.className = "reading-row-title"; t.textContent = title;
  main.append(t);
  if (sub) { const s = document.createElement("span"); s.className = "reading-row-sub"; s.textContent = sub; main.append(s); }
  main.addEventListener("click", onClick);
  li.append(main);
  if (actions.length) {
    const bar = document.createElement("span");
    bar.className = "reading-row-actions";
    for (const a of actions) {
      const b = document.createElement("button");
      b.type = "button"; b.title = a.label; b.setAttribute("aria-label", a.label);
      b.innerHTML = iconSvg(a.icon, 14);
      b.addEventListener("click", (e) => { e.stopPropagation(); a.run(); });
      bar.append(b);
    }
    li.append(bar);
  }
  return li;
}

function renderReading() {
  if (!readingLast) return;
  const v = readingLast.view;
  const any = v.week.ms > 0 || v.totals.hours > 0 || v.revisit.length || v.reminders.length || v.totals.highlights;
  $("#reading-empty").hidden = !!any;
  readingView.querySelector(".reading-hero").hidden = !any;
  $("#reading-week").hidden = !any;
  // The strip.
  $("#reading-headline").textContent = v.headline;
  $("#reading-change").textContent = v.change;
  $("#reading-change").hidden = !v.change;
  const hasSpark = v.trend.spark.filter((x) => x > 0).length >= 2;
  $("#reading-spark").innerHTML = hasSpark ? readingSparkSvg(v.trend.spark) : "";
  readingView.querySelector(".reading-spark-row").hidden = !hasSpark;
  const pctText = [v.percentileLine, v.booksLine].filter(Boolean).join(" · ");
  $("#reading-pct-text").textContent = pctText;
  $("#reading-pct").hidden = !pctText;
  $("#reading-pct-info").title = RP.NOTE;
  // This week.
  $("#reading-bars").innerHTML = readingBarsSvg(v.week);
  $("#reading-split").textContent = `${RS.formatDuration(v.week.readMs)} reading · ${RS.formatDuration(v.week.listenMs)} listening`;
  const facts = [`${v.week.activeDays} of 7 days`];
  if (v.streak >= 2) facts.push(`${v.streak}-day streak`);
  if (v.week.finished.length) facts.push(`${v.week.finished.length} finished`);
  if (v.week.paragraphs) facts.push(`${v.week.paragraphs} paragraphs`);
  if (v.highlightsThisWeek) facts.push(`${v.highlightsThisWeek} highlight${v.highlightsThisWeek === 1 ? "" : "s"}`);
  $("#reading-facts").textContent = facts.join(" · ");
  const top = $("#reading-top");
  top.replaceChildren(...v.week.top.map((t) => readingRow("reading-row", t.title || "Untitled", RS.formatDuration(t.ms), () => listenSend({ type: "listenQueue", op: "reader", id: t.id }))));
  top.hidden = !v.week.top.length;
  renderReadingMiles(v);
  // The latest brief.
  const lb = v.latestBrief;
  $("#reading-brief").hidden = !lb;
  if (lb) $("#reading-brief-line").textContent = lb.headline || `Week of ${RD.weekLabel(lb.week)}`;
  renderReadingRevisit(v);
  renderReadingRemind(v);
}

function renderReadingMiles(v) {
  const m = v.milestones;
  const now = Date.now();
  const show = m.earned.length || m.next;
  $("#reading-miles").hidden = !show;
  if (!show) return;
  $("#reading-badges").replaceChildren(...m.earned.slice(0, 6).map((x) => {
    const li = document.createElement("li");
    const fresh = now - x.at < 7 * 86400000;
    li.className = "reading-badge-item" + (fresh ? " fresh" : "");
    const when = new Date(x.at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    li.title = `${x.title} · ${when}`;
    li.setAttribute("aria-label", `${x.title}, earned ${when}`);
    li.innerHTML = readingBadgeSvg(x.kind, fresh);
    return li;
  }));
  const next = $("#reading-next");
  next.hidden = !m.next;
  if (m.next) { next.innerHTML = readingRingSvg(m.next.pct); const s = document.createElement("span"); s.textContent = m.next.left; next.append(s); next.title = `Next: ${m.next.title}`; }
  // Personal bests, with a "New best" tag for a week after one is beaten.
  const b = v.best || {};
  const bests = $("#reading-bests");
  bests.replaceChildren();
  const parts = [];
  if (b.streak && b.streak.v >= 2) parts.push(["streak", `${b.streak.v}-day streak`]);
  if (b.week && b.week.v >= 60000) parts.push(["week", `${RS.shortDuration(b.week.v)} week`]);
  if (b.session && b.session.v >= 60000) parts.push(["session", `${RS.shortDuration(b.session.v)} session`]);
  if (parts.length) bests.append("Best: ");
  parts.forEach(([kind, text], i) => {
    if (i) bests.append(" · ");
    bests.append(text);
    if (v.newBest.includes(kind)) { const tag = document.createElement("span"); tag.className = "reading-new"; tag.textContent = "New best"; bests.append(" ", tag); }
  });
  bests.hidden = !parts.length;
  const t = v.totals;
  const all = [`${Math.floor(t.hours) >= 1 ? `${Math.round(t.hours)} h` : RS.formatDuration(t.hours * 3600000)}`];
  if (t.books) all.push(`${t.books} book${t.books === 1 ? "" : "s"}`);
  if (t.articles) all.push(`${t.articles} article${t.articles === 1 ? "" : "s"}`);
  if (t.highlights) all.push(`${t.highlights} highlights`);
  if (t.passages) all.push(`${t.passages} Copywork passage${t.passages === 1 ? "" : "s"}`);
  if (t.questions) all.push(`${t.questions} question${t.questions === 1 ? "" : "s"}`);
  const since = new Date(v.since).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  $("#reading-alltime").textContent = `Since ${since}: ${all.join(" · ")}`;
}

function renderReadingRevisit(v) {
  const list = $("#reading-revisit-list");
  const cards = v.revisit.map(({ highlight: h, title }) => {
    const li = document.createElement("li");
    li.className = "reading-card";
    li.dataset.id = h.id;
    const q = document.createElement("button");
    q.type = "button"; q.className = "reading-quote"; q.title = "Open in Reader at this passage";
    q.textContent = `“${HighlightModel.snippet(h.text, 240)}”`;
    q.addEventListener("click", () => readingOpenHighlight(h));
    li.append(q);
    if (h.note && h.note.trim()) { const n = document.createElement("p"); n.className = "reading-note"; n.textContent = h.note.trim(); li.append(n); }
    const foot = document.createElement("div");
    foot.className = "reading-card-foot";
    const src = document.createElement("span"); src.className = "reading-faint"; src.textContent = `${title} · ${RD.ago(h.createdAt, Date.now())}`;
    const kept = !!(readingLast.dash.hl && readingLast.dash.hl.seen[h.id] && readingLast.dash.hl.seen[h.id].keep);
    const acts = document.createElement("span"); acts.className = "reading-row-actions";
    for (const [label, icon, run] of [["Copy", "copy", () => readingCopy(h, title)], [kept ? "Showing often" : "Keep showing", "star", () => readingSlot("hl", (s) => RD.keep(s, h.id), kept ? "Already showing often" : "It'll come back often")], ["Don't show again", "close", () => readingSlot("hl", (s) => RD.hide(s, h.id), "Won't show again")]]) {
      const b = document.createElement("button"); b.type = "button"; b.title = label; b.setAttribute("aria-label", label); b.innerHTML = iconSvg(icon, 14);
      if (icon === "star" && kept) b.classList.add("on");
      b.addEventListener("click", run); acts.append(b);
    }
    foot.append(src, acts);
    li.append(foot);
    return li;
  });
  const bm = v.bookmark;
  if (bm) {
    cards.push(readingRow("reading-row reading-mark", bm.mark.label || bm.mark.snippet || "Bookmark", `Bookmark · ${bm.title || "Untitled"}`,
      () => listenSend({ type: "listenQueue", op: "reader", id: bm.itemId, index: bm.mark.index || 0, charIndex: bm.mark.charIndex || 0 }),
      [{ label: "Don't show again", icon: "close", run: () => readingSlot("bm", (s) => RD.hide(s, bm.id), "Won't show again") }]));
  }
  list.replaceChildren(...cards);
  $("#reading-revisit").hidden = !cards.length;
}

function renderReadingRemind(v) {
  const list = $("#reading-remind-list");
  list.replaceChildren(...v.reminders.map((r) => readingRow(`reading-row reading-${r.kind}`, r.title, r.sub, () => readingOpenReminder(r))));
  $("#reading-remind").hidden = !v.reminders.length;
}

// ── Actions ──────────────────────────────────────────────────────────────────
async function readingPatchDash(fn) {
  const dash = (await chrome.storage.local.get(RD.DASH_KEY).catch(() => ({})))[RD.DASH_KEY] || (readingLast && readingLast.dash) || {};
  const next = fn(dash);
  await readingSaveDash(next);
  if (readingLast) readingLast.dash = next;
  return next;
}
async function readingSlot(slot, fn, message) {
  await readingPatchDash((d) => ({ ...d, [slot]: fn(d[slot]) }));
  if (message) toast(message);
  await readingRefresh({ announce: false });
  renderReading();
}
function readingOpenHighlight(h) {
  readingPatchDash((d) => ({ ...d, opened: { ...(d.opened || {}), [h.id]: Date.now() } }));
  listenSend({ type: "listenQueue", op: "reader", id: h.itemId, index: h.index || 0, charIndex: h.start || 0 });
}
async function readingCopy(h, title) {
  const text = [`“${h.text}”`, `— ${title}`, ...(h.note && h.note.trim() ? ["", h.note.trim()] : [])].join("\n");
  try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Couldn't copy"); }
}
async function readingOpenNote(noteId) {
  const note = noteId && (await ClipDB.all().catch(() => [])).find((n) => n.id === noteId && n.kind === "note");
  if (!note) { toast("That note isn't there any more"); return false; }
  await openClip();
  await renderClip();
  openNoteEditor(note);
  return true;
}
async function readingOpenReminder(r) {
  if (r.kind === "note") { readingOpenHighlight(r.highlight); return; }
  if (r.kind === "copywork") {
    const note = (await ClipDB.all().catch(() => [])).find((n) => n.id === r.noteId);
    if (note && typeof openCopyworkEntry === "function") { await openCopyworkEntry(note); return; }
    readingOpenNote(r.noteId);
    return;
  }
  if (r.kind === "question") {
    if (typeof openProjectQuestion === "function") { openProjectQuestion(r.projectId, r.questionId); return; } // panel/projects.js, when present
    if (r.noteId) readingOpenNote(r.noteId); else toast("Open the project to answer it");
  }
}

// ── Opening and closing (a view inside Listen) ───────────────────────────────
async function openReadingDashboard() {
  if (listenView.hidden) openListen();
  listenView.querySelector(".listen-scroll:not(.reading-view)").hidden = true;
  readingView.hidden = false;
  title.textContent = "Reading";
  await readingRefresh();
  renderReading();
  readingView.focus();
}
function closeReadingDashboard() {
  if (readingView.hidden) return;
  readingView.hidden = true;
  listenView.querySelector(".listen-scroll:not(.reading-view)").hidden = false;
  $("#reading-sources").hidden = true;
  if (!listenView.hidden) title.textContent = "Listen";
}
readingView.tabIndex = -1;
readingOpenBtn.addEventListener("click", () => openReadingDashboard());
$("#reading-back").addEventListener("click", () => { closeReadingDashboard(); listenView.focus(); });
$("#reading-brief-open").addEventListener("click", () => { const lb = readingLast && readingLast.view.latestBrief; if (lb) readingOpenNote(lb.noteId); });
$("#reading-pct-info").addEventListener("click", () => {
  const box = $("#reading-sources");
  if (box.hidden && !box.childElementCount) {
    const p = document.createElement("p"); p.textContent = RP.NOTE; box.append(p);
    const ul = document.createElement("ul");
    for (const s of RP.SOURCES) {
      const li = document.createElement("li"); const a = document.createElement("a");
      a.href = s.url; a.textContent = s.label; a.addEventListener("click", (e) => { e.preventDefault(); chrome.tabs.create({ url: s.url }).catch(() => {}); });
      li.append(a); ul.append(li);
    }
    box.append(ul);
  }
  box.hidden = !box.hidden;
  $("#reading-pct-info").setAttribute("aria-expanded", String(!box.hidden));
});
// Esc goes back to Listen first (listen.js leaves an Esc that's already handled alone).
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !readingView.hidden && !listenView.hidden && !event.defaultPrevented) { event.preventDefault(); closeReadingDashboard(); listenView.focus(); }
}, true);
new MutationObserver(() => { if (listenView.hidden) closeReadingDashboard(); }).observe(listenView, { attributes: true, attributeFilter: ["hidden"] });

// Fresh numbers when something they're made of changes (debounced), and the brief check: a moment
// after the panel opens, then every half hour (Sunday 6pm can pass while it's open).
let readingSoon = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(changes[RS.READ_KEY] || changes[RS.LISTEN_ITEMS_KEY] || changes[ListenModel.STATS_KEY] || changes[ListenModel.QUEUE_KEY])) return;
  clearTimeout(readingSoon);
  readingSoon = setTimeout(async () => { const open = !readingView.hidden && !listenView.hidden; await readingRefresh({ announce: open }); if (open) renderReading(); }, 1500);
});
setTimeout(() => readingRefresh({ announce: false }), 2500);
setInterval(() => readingRefresh({ announce: false }), 30 * 60000);
