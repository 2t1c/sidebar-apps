// Listen view: now playing, controls, speed and voice, and the Listen-later queue.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

const listenView = $("#listen-view");
const listenBtn = $("#listen-btn");
const listenPlayer = $("#listen-player");
const listenToggle = $("#listen-toggle");
const listenRate = $("#listen-rate");
const listenVoice = $("#listen-voice");
const listenSleep = $("#listen-sleep");
const LISTEN_ICONS = {
  play: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
  pause: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5h3v14h-3zM13.5 5h3v14h-3z" fill="currentColor"/></svg>',
};
let listenState = null;
let listenVoices = [];
let listenVoicesLang = "";

function listenSend(message) { chrome.runtime.sendMessage(message).catch(() => {}); }

// The text of a queue item: web articles carry it, books and PDFs keep it in IndexedDB.
// A book's skipped back matter (notes, index…) is left out. Used by Save as audio
// (panel/audio-export.js) too.
// Note: the result is re-indexed. With skipped parts removed, position i here is NOT paragraph i
// of the book, so never use it with contents, bookmarks, skips or saved places (those use the
// book's own paragraph numbers). A finished web article has no text left in the queue (prune drops
// it): its saved copy in IndexedDB has it (ListenModel.textOf).
async function listenItemParagraphs(item) {
  if (!item) return [];
  if (item.source !== "file") {
    if (Array.isArray(item.paragraphs) && item.paragraphs.length) return item.paragraphs;
    return ListenModel.textOf(item, await BookStore.get(item.id).catch(() => null));
  }
  const book = await BookStore.get(item.id).catch(() => null);
  if (!book || !Array.isArray(book.paragraphs)) return [];
  return book.paragraphs.filter((_, i) => !ListenModel.skipAt(item.skips, i));
}

// A book's cover for its row, loaded once from IndexedDB.
const listenCovers = new Map();
const listenCoversReady = new Map(); // key → URL once loaded, so a rebuilt row shows its cover at once
function listenCoverUrl(item) {
  const key = `${item.id}|${item.cover}`;
  if (!listenCovers.has(key)) listenCovers.set(key, BookStore.image(item.id, item.cover).then((blob) => (blob ? URL.createObjectURL(blob) : "")).catch(() => "").then((url) => { listenCoversReady.set(key, url); return url; }));
  return listenCovers.get(key);
}
function listenCoverNow(item) { return listenCoversReady.get(`${item.id}|${item.cover}`); }

// The queue item that is playing (for its contents and bookmarks); refreshed with the queue.
let listenCurrentItem = null;

let listenPendingTimer = null;
let listenWorkerReady = true;

// Say what's happening right away, and say so if nothing comes back.
async function listenToCurrentTab(mode) {
  if (!listenWorkerReady) { showListenNotice(); return; }
  let windowId;
  try { windowId = (await chrome.windows.getCurrent()).id; } catch {}
  const hint = $("#listen-empty");
  if (mode === "page" && !listenState) { hint.textContent = "Reading this page…"; hint.hidden = false; }
  clearTimeout(listenPendingTimer);
  if (mode === "page") listenPendingTimer = setTimeout(() => {
    hint.textContent = "Couldn't start reading. Reload Sidebar Apps at edge://extensions, refresh the page, and try again.";
    hint.hidden = false;
  }, 8000);
  listenSend({ type: "listenActiveTab", mode, windowId });
}

// The sidebar loads new files when it opens, but the background only updates when the
// extension reloads. Until then Listen can't work, so say how to fix it.
function showListenNotice() {
  const hint = $("#listen-empty");
  hint.textContent = "Listen needs one more step: open edge://extensions and reload Sidebar Apps (turn it off and on), then refresh your tabs.";
  hint.hidden = false;
  hint.classList.add("listen-warning");
}

function openListen() {
  if (!listenView.hidden) return;
  closeClip();
  if (typeof closeWorkspaces === "function") closeWorkspaces();
  closeFocus();
  closeCalendar();
  if (!manageView.hidden) {
    if (!commitManageEdits()) return;
    manageView.hidden = true;
    manageView.style.display = "none";
    framesEl.hidden = false;
    updateEmptyState();
  }
  setMenuOpen(false);
  hideLoadHelper();
  listenView.hidden = false;
  listenBtn.classList.add("on");
  title.textContent = "Listen";
  domainEl.textContent = "";
  renderTower();
  updateAccent();
  renderListen();
  listenSyncCardView();
  renderListenQueue();
  listenView.focus();
}

function closeListen() {
  if (listenView.hidden) return;
  listenView.hidden = true;
  listenBtn.classList.remove("on");
  listenBookStatus = null;
  closeListenSort(false);
  listenSyncCardView(); // the bar comes back at once in the next view
  restoreTitle();
  renderTower();
  updateAccent();
}

// The voice menu: with an OpenRouter key, its cloud voices (with the price of an hour) above the
// device's own; without one, the device voices and a hint where to add a key. Built once per
// language (and again when the key changes); renders that come meanwhile wait for the same build.
let listenVoicesBuild = null;
function ensureListenVoices(lang) {
  if (listenVoicesLang === lang && listenVoicesBuild) return listenVoicesBuild;
  listenVoicesLang = lang;
  listenVoicesBuild = buildListenVoices(lang);
  return listenVoicesBuild;
}
async function buildListenVoices(lang) {
  if (!listenVoices.length) listenVoices = await new Promise((resolve) => chrome.tts.getVoices((list) => resolve(list || [])));
  let cloud = null;
  try { cloud = (await chrome.runtime.sendMessage({ type: "listenCloudVoices", lang }))?.cloud || null; } catch {}
  if (listenVoicesLang !== lang) return;
  const option = (value, label) => { const o = document.createElement("option"); o.value = value; o.textContent = label; return o; };
  const device = ListenModel.voiceOptions(listenVoices, lang).map((voice) => option(voice.voiceName, ListenModel.voiceLabel(voice.voiceName)));
  if (cloud && cloud.voices && cloud.voices.length) {
    const group = (label, options) => { const g = document.createElement("optgroup"); g.label = label; g.append(...options); return g; };
    listenVoice.replaceChildren(
      group(`Cloud voices · ${cloud.perHour}`, cloud.voices.map((v) => option(CloudVoiceModel.valueOf(v), AudioExportModel.orVoiceLabel(v)))),
      group("This device", device));
  } else {
    const hint = option("", "Cloud voices: add a key in Audio downloads");
    hint.disabled = true;
    listenVoice.replaceChildren(...device, hint);
  }
}

// The now-playing bar under the Focus strip: visible in every view while an article is loaded, except
// while the Listen card's own controls are on screen (one player at a time).
let listenCardInView = false;
function renderListenBar() {
  const s = listenState;
  const bar = $("#listen-bar");
  const hasText = !!(s && s.total > 0 && !(s.error && !s.paragraph));
  bar.hidden = !hasText || (!listenView.hidden && listenCardInView);
  if (!hasText) return; // kept current while the card stands in for it
  const toggle = $("#listen-bar-toggle");
  if (toggle.dataset.shown !== (s.playing ? "pause" : "play")) { toggle.dataset.shown = s.playing ? "pause" : "play"; toggle.innerHTML = LISTEN_ICONS[toggle.dataset.shown]; }
  toggle.setAttribute("aria-label", s.playing ? "Pause" : "Play");
  $("#listen-bar-title").textContent = s.title;
  const timed = Number.isFinite(s.elapsed) && Number.isFinite(s.duration) && s.duration > 0;
  const where = timed ? `${ListenModel.formatTime(s.elapsed)} / ${ListenModel.formatTime(s.duration)}` : `${s.index + 1} of ${s.total}`;
  $("#listen-bar-time").textContent = `${where}${s.rate !== 1 ? ` · ${s.rateLabel || `${s.rate}×`}` : ""}`;
  $("#listen-bar-fill").style.transform = `translateX(${(timed ? Math.min(100, (s.elapsed / s.duration) * 100) : (s.index / s.total) * 100) - 100}%)`;
  $("#listen-bar-mark").hidden = !s.id; // a selection isn't saved, so it can't hold bookmarks
  $("#listen-bar-return").hidden = !listenNeedsReturn(s);
}
// The card's transport row scrolling out of (or back into) view swaps in the bar. The scroll position
// moves by the bar's height at the same moment, so nothing on screen jumps.
const listenScrollEl = listenView.querySelector(".listen-scroll");
new IntersectionObserver((entries) => {
  const inView = entries[entries.length - 1].isIntersecting;
  if (inView === listenCardInView) return;
  const bar = $("#listen-bar");
  const before = bar.hidden ? 0 : bar.offsetHeight;
  listenCardInView = inView;
  renderListenBar();
  const after = bar.hidden ? 0 : bar.offsetHeight;
  if (!listenView.hidden && !listenScrollEl.hidden && after !== before) listenScrollEl.scrollTop += after - before;
}, { root: listenScrollEl, threshold: 0 }).observe(listenView.querySelector(".listen-controls"));
// Opening Listen, or the card appearing, decides at once (no flash of the bar before the observer reports).
function listenSyncCardView() {
  const controls = listenView.querySelector(".listen-controls");
  const r = controls.getBoundingClientRect(), root = listenScrollEl.getBoundingClientRect();
  listenCardInView = !listenView.hidden && !listenScrollEl.hidden && r.height > 0 && r.bottom > root.top && r.top < root.bottom;
  renderListenBar();
}

// The tab being read isn't in front, or you scrolled away from the passage in it.
let listenActiveTab = null;
let listenWindowId = null;
function listenNeedsReturn(s) {
  if (!s || !(s.total > 0)) return false;
  // A web article whose page isn't linked (closed, or the extension reloaded): the button reopens it there.
  if (s.tabId === null || s.tabId === undefined) return s.source !== "file" && /^https?:/.test(s.url || "");
  return s.following === false || (listenActiveTab !== null && s.tabId !== listenActiveTab);
}
chrome.windows.getCurrent().then((win) => {
  listenWindowId = win.id;
  return chrome.tabs.query({ active: true, windowId: win.id });
}).then(([tab] = []) => { listenActiveTab = tab ? tab.id : null; renderListen(); }).catch(() => {});
chrome.tabs.onActivated.addListener((info) => {
  if (listenWindowId !== null && info.windowId !== listenWindowId) return;
  listenActiveTab = info.tabId;
  renderListen();
});

async function renderListen() {
  const s = listenState;
  renderListenBar();
  const playingHere = !!(s && s.playing);
  listenBtn.classList.toggle("playing", playingHere);
  listenBtn.title = playingHere ? `Listening: ${s.title}` : "Listen";
  if (listenView.hidden) return;
  const cardWas = !listenPlayer.hidden && !$(".listen-controls").hidden;
  listenPlayer.hidden = !s;
  renderListenEmpty();
  renderListenResume();
  // One accent at a time: "Listen to this tab" leads only while there's nothing to play or resume.
  $("#listen-tab").classList.toggle("listen-primary", !s && !listenResumeItem);
  if (!s) { if (cardWas) listenSyncCardView(); return; }
  $("#listen-title").textContent = s.title;
  const hasText = s.total > 0 && !(s.error && !s.paragraph);
  const timed = Number.isFinite(s.elapsed) && Number.isFinite(s.duration) && s.duration > 0;
  const item = listenCurrentItem && listenCurrentItem.id === s.id ? listenCurrentItem : null;
  const section = item ? ListenModel.sectionAt(item.toc, s.index) : null;
  // Where you are: the chapter when there are contents, the paragraph otherwise. Time left lives on the
  // bar's right end ("−12:05"); only an untimed item says it here.
  const where = section && s.total > 40 ? section.title : `${s.index + 1} of ${s.total}`;
  $("#listen-meta").textContent = hasText ? [s.site, where, timed ? "" : `${s.minutesLeft} min left`].filter(Boolean).join(" · ") : s.site;
  renderListenArt(s, item);
  const pct = timed ? Math.min(100, (s.elapsed / s.duration) * 100) : s.total ? (s.index / s.total) * 100 : 0;
  $(".listen-times").hidden = !timed;
  if (!listenSeeking) $("#listen-progress-fill").style.transform = `translateX(${pct - 100}%)`;
  $("#listen-seek").setAttribute("aria-valuenow", String(Math.round(pct)));
  $("#listen-seek").setAttribute("aria-valuetext", timed ? `${ListenModel.formatTime(s.elapsed)} of ${ListenModel.formatTime(s.duration)}` : `Paragraph ${s.index + 1} of ${s.total}`);
  $("#listen-elapsed").textContent = ListenModel.formatTime(s.elapsed);
  $("#listen-remaining").textContent = `−${ListenModel.formatTime(Math.max(0, s.duration - s.elapsed))}`;
  $("#listen-return").hidden = !listenNeedsReturn(s);
  $("#listen-restart").hidden = !(s.resumed && hasText);
  $("#listen-mark").hidden = !(hasText && s.id);
  $("#listen-reader").hidden = !(hasText && s.id && s.source !== "file");
  const bySection = !!s.hasToc;
  $("#listen-prev").title = bySection ? "Previous section" : "Previous paragraph";
  $("#listen-next").title = bySection ? "Next section" : "Next paragraph";
  $("#listen-prev").setAttribute("aria-label", $("#listen-prev").title);
  $("#listen-next").setAttribute("aria-label", $("#listen-next").title);
  renderListenSentence(s);
  if (listenToggle.dataset.shown !== (s.playing ? "pause" : "play")) { listenToggle.dataset.shown = s.playing ? "pause" : "play"; listenToggle.innerHTML = LISTEN_ICONS[listenToggle.dataset.shown].replace(/"18"/g, '"22"'); }
  listenToggle.setAttribute("aria-label", s.playing ? "Pause" : "Play");
  listenToggle.title = `${s.playing ? "Pause" : "Play"} (Space)`;
  listenToggle.disabled = !hasText;
  const error = $("#listen-error");
  error.textContent = s.error;
  error.hidden = !s.error;
  listenRate.value = String(s.rate);
  listenRate.title = s.rateLabel && s.rateLabel !== `${s.rate}×` ? `This voice reads at most ${s.effectiveRate}× (cloud and Mac voices go to 4×)` : "Speed";
  if (!listenRate.value) listenRate.value = "1";
  $(".listen-settings").hidden = !hasText;
  $(".listen-controls").hidden = !hasText;
  if (!cardWas) listenSyncCardView();
  renderListenSleep(s);
  renderListenStats(s);
  renderListenDownload();
  if (hasText) {
    await ensureListenVoices(s.lang);
    if (s.voiceName) listenVoice.value = s.voiceName;
    listenVoice.title = listenVoice.selectedOptions[0] ? `Voice: ${listenVoice.selectedOptions[0].textContent}` : "Voice";
  }
}

// The sentence being read leads, in full colour; the rest of its paragraph follows, quieter.
let listenSentenceKey = "";
function renderListenSentence(s) {
  const el = $("#listen-paragraph");
  el.hidden = !s.paragraph;
  const text = s.paragraph || "";
  const [a, b] = text ? ListenModel.sentenceBounds(text, s.charIndex || 0) : [0, 0];
  const key = `${s.id}|${s.index}|${a}|${b}|${text.length}`;
  if (key === listenSentenceKey) return;
  listenSentenceKey = key;
  const now = document.createElement("span");
  now.className = "listen-now";
  now.textContent = text.slice(a, b) || text;
  const rest = text.slice(b).trim();
  if (rest && b > a) {
    const after = document.createElement("span");
    after.className = "listen-after";
    after.textContent = ` ${rest}`;
    el.replaceChildren(now, after);
  } else el.replaceChildren(now);
}

// The book's cover (or a drawn one) beside the title; articles show none.
let listenArtKey = "";
function renderListenArt(s, item) {
  const art = $("#listen-art");
  const book = s.source === "file" && item;
  const key = book ? `${item.id}|${item.cover || ""}` : "";
  art.hidden = !book;
  listenPlayer.classList.toggle("is-book", Boolean(book));
  if (key === listenArtKey) return;
  listenArtKey = key;
  art.replaceChildren();
  if (book) art.append(listenMiniCover(item));
}
function listenMiniCover(item) {
  const drawn = () => { const d = document.createElement("span"); d.className = `listen-art-drawn tone-${ListenModel.coverTone(item.title)}`; d.innerHTML = iconSvg("book", 16); return d; };
  if (!item.cover) return drawn();
  const img = document.createElement("img");
  img.alt = "";
  const ready = listenCoverNow(item);
  if (ready) img.src = ready;
  else listenCoverUrl(item).then((url) => { if (url) img.src = url; else img.replaceWith(drawn()); });
  return img;
}
// A site's icon (the browser's favicon cache), with a globe when there is none.
function listenSiteIcon(url, size = 16) {
  const wrap = document.createElement("span");
  wrap.className = "listen-site-icon";
  let src = "";
  try { src = /^https?:/.test(url || "") ? chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`) : ""; } catch {}
  if (!src) { wrap.innerHTML = iconSvg("globe", size - 2); return wrap; }
  const img = document.createElement("img");
  img.alt = "";
  img.width = img.height = size;
  img.addEventListener("error", () => { wrap.innerHTML = iconSvg("globe", size - 2); }, { once: true });
  img.src = src;
  wrap.append(img);
  return wrap;
}

// The one-line hints go once Listen has been used: the first while nothing was ever listened to or
// saved, Saved's while no article was ever saved.
let listenLibraryEmpty = true;
function renderListenEmpty() {
  const hint = $("#listen-empty");
  const status = hint.textContent !== LISTEN_HINT; // "Reading this page…", or how to fix Listen
  hint.hidden = !!listenState || (!status && !listenLibraryEmpty);
}

// Nothing loaded: the last thing you were listening to, with one big Resume.
let listenResumeItem = null, listenResumeKey = "";
function renderListenResume() {
  const card = $("#listen-resume");
  const item = !listenState ? listenResumeItem : null;
  card.hidden = !item;
  if (!item) { listenResumeKey = ""; return; }
  const p = ListenModel.progress(item);
  const book = item.source === "file";
  const section = book ? ListenModel.sectionAt((item.toc || []).filter((t) => !t.skip), item.index || 0) : null;
  const key = JSON.stringify([item.id, item.title, item.cover, p.pct, p.left, section && section.title]);
  if (key === listenResumeKey) return;
  listenResumeKey = key;
  const art = $("#listen-resume-art");
  art.classList.toggle("site", !book);
  card.classList.toggle("is-book", book);
  art.replaceChildren(book ? listenMiniCover(item) : listenSiteIcon(item.url, 20));
  $("#listen-resume-title").textContent = item.title;
  $("#listen-resume-meta").textContent = [book ? item.author : item.site, section && section.title].filter(Boolean).join(" · ");
  $("#listen-resume-fill").style.width = `${p.pct}%`;
  $("#listen-resume-left").textContent = `${p.pct}% · ${ListenModel.formatLeft(p.left)} left`;
  const play = $("#listen-resume-play");
  play.innerHTML = `${LISTEN_ICONS.play.replace(/"18"/g, '"14"')}<span>Continue</span>`;
  play.setAttribute("aria-label", `Continue ${item.title}`);
  play.title = "Resume where you left off";
}
$("#listen-resume-play").addEventListener("click", () => { if (listenResumeItem) listenSend({ type: "listenQueue", op: "play", id: listenResumeItem.id }); });
$("#listen-resume-title").addEventListener("click", () => { if (listenResumeItem) listenSend({ type: "listenQueue", op: "open", id: listenResumeItem.id }); });

// Sleep timer: the choice, and quietly how long until it pauses.
function renderListenSleep(s) {
  listenSleep.querySelector('option[value="chapter"]').hidden = !s.hasToc;
  const choice = s.sleep ? String(s.sleep.choice) : "0";
  if (document.activeElement !== listenSleep) listenSleep.value = choice;
  const left = $("#listen-sleep-left");
  left.hidden = !s.sleep;
  if (s.sleep) left.textContent = s.sleep.kind === "chapter" ? "Pauses at the end of this chapter" : `Pauses in ${ListenModel.formatTime(s.sleep.left)}`;
}

// One quiet line: time left in this chapter, and time listened today and this week (zero parts hidden).
function listenStatsText(s) {
  const parts = [];
  if (Number.isFinite(s.chapterLeft) && s.chapterLeft >= 30) parts.push(`${ListenModel.formatLeft(s.chapterLeft)} left in this chapter`);
  if (s.listenedToday >= 60) parts.push(`Today ${ListenModel.formatLeft(s.listenedToday)}`);
  if (s.listenedWeek >= 60 && Math.round(s.listenedWeek / 60) > Math.round((s.listenedToday || 0) / 60)) parts.push(`This week ${ListenModel.formatLeft(s.listenedWeek)}`);
  if (s.cloud) parts.push(CloudVoiceModel.usageText(s.cloud.today)); // what the cloud voice cost today (an estimate)
  return parts.join(" · ");
}
function renderListenStats(s) {
  const text = listenStatsText(s);
  const el = $("#listen-stats");
  el.hidden = !text;
  // Each item stays whole; a narrow card breaks the line between items, never inside one.
  const parts = text ? text.split(" · ") : [];
  el.replaceChildren(...parts.flatMap((part, i) => { const s = document.createElement("span"); s.textContent = part; return i ? [" · ", s] : [s]; }));
}

// ── My books: the shelf of ebooks and PDFs, and Recently removed ──
// A cover tile opens the Reader at the saved place; its play button resumes; ✕ moves the book to
// Recently removed (Undo in the toast, Restore / Delete now in the list under the shelf). Dragging a
// cover puts the shelf in your own order.
function listenBookTile(item, rate) {
  const li = document.createElement("li");
  const done = item.status === "done";
  const current = !!(listenState && listenState.id === item.id);
  li.className = "listen-book" + (current ? " current" : "") + (done ? " done" : "");
  li.dataset.id = item.id;
  li.draggable = true;
  const meta = ListenModel.shelfMeta(item, rate);
  const open = document.createElement("button");
  open.type = "button";
  open.className = "listen-book-open";
  open.title = "Open in Reader";
  open.setAttribute("aria-label", `${item.title}${item.author ? `, ${item.author}` : ""}. ${meta}. Open in Reader`);
  const cover = document.createElement("span");
  cover.className = "listen-book-cover";
  const drawn = () => {
    const gen = document.createElement("span");
    gen.className = `listen-book-gen tone-${ListenModel.coverTone(item.title)}`;
    const t = document.createElement("span");
    t.className = "listen-book-gen-title";
    t.textContent = item.title;
    gen.append(t);
    if (item.author) { const a = document.createElement("span"); a.className = "listen-book-gen-author"; a.textContent = item.author; gen.append(a); }
    return gen;
  };
  if (item.cover) {
    const img = document.createElement("img");
    img.alt = "";
    cover.append(img);
    const ready = listenCoverNow(item);
    if (ready) img.src = ready;
    else listenCoverUrl(item).then((url) => { if (url) img.src = url; else img.replaceWith(drawn()); });
  } else cover.append(drawn());
  const bar = document.createElement("span");
  bar.className = "listen-book-progress";
  const p = ListenModel.progress(item, rate);
  bar.hidden = done || !p.started;
  const fill = document.createElement("i");
  fill.style.width = `${p.pct}%`;
  bar.append(fill);
  const name = document.createElement("span");
  name.className = "listen-book-title";
  name.textContent = item.title;
  // The book playing says so under its cover (its ring and pause button mark the cover itself).
  const line = document.createElement("span");
  line.className = "listen-book-meta" + (current && listenState.playing ? " playing" : "");
  line.textContent = current && listenState.playing ? "Playing" : meta;
  open.append(cover, bar, name, line);
  // iPad sync's line (panel/ipad-sync.js keeps it up to date).
  const ipad = typeof ipadBookBadge === "function" ? ipadBookBadge(item.id) : "";
  if (ipad) { const sync = document.createElement("span"); sync.className = "listen-book-sync"; sync.textContent = ipad; open.append(sync); }
  open.addEventListener("click", () => listenSend({ type: "listenQueue", op: "open", id: item.id }));
  const playingNow = current && listenState.playing;
  const play = document.createElement("button");
  play.type = "button";
  play.className = "listen-book-play";
  const playLabel = playingNow ? "Pause" : done ? "Listen again" : p.started ? "Resume" : "Play";
  play.title = playLabel;
  play.setAttribute("aria-label", `${playLabel} ${item.title}`);
  play.innerHTML = LISTEN_ICONS[playingNow ? "pause" : "play"].replace(/width="18" height="18"/, 'width="14" height="14"');
  play.addEventListener("click", () => listenSend(playingNow ? { type: "listenCommand", cmd: "toggle" } : { type: "listenQueue", op: "play", id: item.id }));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "listen-book-remove";
  remove.title = "Remove";
  remove.setAttribute("aria-label", `Remove ${item.title}`);
  remove.innerHTML = iconSvg("close", 12);
  remove.addEventListener("click", () => removeListenBook(item));
  // Archive: off the shelf into Archived, nothing lost.
  const archive = document.createElement("button");
  archive.type = "button";
  archive.className = "listen-book-archive";
  archive.title = done ? "Finished · Archive" : "Archive";
  archive.setAttribute("aria-label", `Archive ${item.title}`);
  if (done) archive.textContent = "Archive";
  else archive.innerHTML = iconSvg("archive", 12);
  archive.addEventListener("click", () => archiveListenBook(item));
  const tools = document.createElement("span");
  tools.className = "listen-book-tools"; // laid over the cover
  tools.append(play, remove);
  li.append(open, tools);
  // Finished: Archive is a plain link under the book, so nothing covers its artwork.
  if (done) li.append(archive);
  else tools.append(archive); // after remove: the tab order keeps play, remove first
  return li;
}

// Safe remove: the book moves to Recently removed; Undo puts it back exactly as it was.
function removeListenBook(item) {
  listenSend({ type: "listenQueue", op: "remove", id: item.id });
  toast(`Removed ${item.title}`, [{ label: "Undo", run: () => listenSend({ type: "listenQueue", op: "restore", id: item.id }) }], 8000);
}

// Archive: the book leaves My books for the Archived list under it; Undo brings it straight back.
function archiveListenBook(item) {
  listenSend({ type: "listenQueue", op: "archive", id: item.id });
  toast(`Archived: ${item.title}`, [{ label: "Undo", run: () => listenSend({ type: "listenQueue", op: "unarchive", id: item.id }) }], 8000);
}

// An Archived row: cover, title, "Finished" or how far you got; Open reads it (it stays archived),
// Unarchive puts it back on the shelf.
function listenArchivedRow(item) {
  const li = document.createElement("li");
  li.className = "listen-removed-item listen-archived-item";
  li.dataset.id = item.id;
  const art = document.createElement("span");
  art.className = "listen-archived-art";
  art.append(listenMiniCover(item));
  const text = document.createElement("span");
  text.className = "listen-removed-text";
  const name = document.createElement("span");
  name.className = "listen-item-title";
  name.textContent = item.title || "Untitled";
  const meta = document.createElement("span");
  meta.className = "listen-item-meta";
  meta.textContent = [item.author, ListenModel.archivedMeta(item)].filter(Boolean).join(" · ");
  text.append(name, meta);
  const open = document.createElement("button");
  open.type = "button";
  open.className = "listen-archived-open";
  open.textContent = "Open";
  open.title = "Open in Reader";
  open.setAttribute("aria-label", `Open ${item.title} in Reader`);
  open.addEventListener("click", () => listenSend({ type: "listenQueue", op: "open", id: item.id }));
  const back = document.createElement("button");
  back.type = "button";
  back.className = "listen-item-resume listen-archived-unarchive";
  back.textContent = "Unarchive";
  back.setAttribute("aria-label", `Unarchive ${item.title}`);
  back.addEventListener("click", () => listenSend({ type: "listenQueue", op: "unarchive", id: item.id }));
  li.append(art, text, open, back);
  return li;
}

function listenRemovedRow(entry) {
  const item = entry.item || {};
  const li = document.createElement("li");
  li.className = "listen-removed-item";
  const text = document.createElement("span");
  text.className = "listen-removed-text";
  const name = document.createElement("span");
  name.className = "listen-item-title";
  name.textContent = item.title || "Untitled";
  const meta = document.createElement("span");
  meta.className = "listen-item-meta";
  const days = ListenModel.binDaysLeft(entry);
  meta.textContent = `Deleted in ${days} ${days === 1 ? "day" : "days"}`;
  text.append(name, meta);
  const restore = document.createElement("button");
  restore.type = "button";
  restore.className = "listen-item-resume listen-removed-restore";
  restore.textContent = "Restore";
  restore.setAttribute("aria-label", `Restore ${item.title}`);
  restore.addEventListener("click", () => listenSend({ type: "listenQueue", op: "restore", id: entry.id }));
  const del = document.createElement("button");
  del.type = "button";
  del.className = "listen-removed-delete";
  del.textContent = "Delete now";
  del.setAttribute("aria-label", `Delete ${item.title} now`);
  del.addEventListener("click", () => listenSend({ type: "listenQueue", op: "deleteRemoved", id: entry.id }));
  li.append(text, restore, del);
  return li;
}

// Rebuilt only when what it shows changes, so hover and keyboard focus survive the once-a-second state.
let listenShelfKey = "";
// The shelf can be folded away (remembered): it's not needed every time Listen is open.
// Books | Articles | Bookmarks | More: one part of the library at a time, remembered.
const LISTEN_TABS = ["books", "articles", "bookmarks", "more"];
const listenTabButton = (name) => $(`#listen-tab-${name}`);
let listenTabName = (() => { try { const saved = localStorage.getItem("sidebar-listen-tab"); return LISTEN_TABS.includes(saved) ? saved : "books"; } catch { return "books"; } })();
function showListenTab(name, { focus = false, remember = true } = {}) {
  if (!LISTEN_TABS.includes(name)) return;
  listenTabName = name;
  for (const tab of LISTEN_TABS) {
    const on = tab === name, button = listenTabButton(tab);
    button.setAttribute("aria-selected", String(on));
    button.tabIndex = on ? 0 : -1;
    $(`#listen-pane-${tab}`).hidden = !on;
  }
  if (remember) try { localStorage.setItem("sidebar-listen-tab", name); } catch {}
  if (focus) listenTabButton(name).focus({ preventScroll: true });
}
$(".listen-tabs").addEventListener("click", (event) => { const tab = event.target.closest("[data-pane]"); if (tab) showListenTab(tab.dataset.pane); });
$(".listen-tabs").addEventListener("keydown", (event) => {
  const at = LISTEN_TABS.indexOf(event.target.dataset?.pane);
  const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: LISTEN_TABS.length - 1 }[event.key];
  if (at < 0 || to === undefined || event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  event.stopPropagation(); // ← and → skip 15 seconds elsewhere in Listen
  showListenTab(LISTEN_TABS[(to + LISTEN_TABS.length) % LISTEN_TABS.length], { focus: true });
});
showListenTab(listenTabName, { remember: false });

// Sort: My order (your drag order; the default), Recently read, Title, Author, Progress, Date added
// (ListenModel.sortShelf). Remembered in localStorage. Dragging a cover in another sort switches to My
// order, keeping the order you see as your own, then the drag goes on as usual.
let listenShelfSort = (() => { try { return ListenModel.shelfSortOf(localStorage.getItem("sidebar-shelf-sort")); } catch { return "mine"; } })();
const listenSortBtn = $("#listen-shelf-sort");
const listenSortPop = $("#listen-sort-pop");
listenSortBtn.insertAdjacentHTML("afterbegin", iconSvg("sort", 14));
function setListenShelfSort(sort) {
  listenShelfSort = ListenModel.shelfSortOf(sort);
  try { localStorage.setItem("sidebar-shelf-sort", listenShelfSort); } catch {}
  applyListenShelfSort();
  listenShelfKey = "";
  renderListenQueue();
}
function applyListenShelfSort() {
  const label = ListenModel.SHELF_SORT_LABELS[listenShelfSort];
  $("#listen-shelf-sort-value").textContent = listenShelfSort === "mine" ? "" : label;
  listenSortBtn.setAttribute("aria-label", `Sort books: ${label}`);
  listenSortBtn.title = listenShelfSort === "mine" ? "Sort books" : `Sorted by ${label}`;
}
function closeListenSort(restore = true) {
  if (listenSortPop.hidden) return;
  const had = listenSortPop.contains(document.activeElement);
  listenSortPop.hidden = true;
  listenSortBtn.setAttribute("aria-expanded", "false");
  removeEventListener("pointerdown", listenSortOutside, true);
  if (restore && had) listenSortBtn.focus({ preventScroll: true });
}
function listenSortOutside(event) { if (!listenSortPop.contains(event.target) && !listenSortBtn.contains(event.target)) closeListenSort(false); }
function openListenSort() {
  listenSortPop.replaceChildren(...ListenModel.SHELF_SORTS.map((sort) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "listen-sort-option";
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(sort === listenShelfSort));
    b.dataset.sort = sort;
    b.innerHTML = iconSvg("check", 14);
    b.append(ListenModel.SHELF_SORT_LABELS[sort]);
    b.addEventListener("click", () => { closeListenSort(); setListenShelfSort(sort); });
    return b;
  }));
  listenSortPop.hidden = false;
  listenSortBtn.setAttribute("aria-expanded", "true");
  const r = listenSortBtn.getBoundingClientRect();
  const w = listenSortPop.offsetWidth, h = listenSortPop.offsetHeight;
  listenSortPop.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - w - 8, r.right - w)))}px`;
  listenSortPop.style.top = `${Math.round(r.bottom + 6 + h <= innerHeight - 8 ? r.bottom + 6 : Math.max(8, r.top - 6 - h))}px`;
  addEventListener("pointerdown", listenSortOutside, true);
  listenSortPop.querySelector('[aria-checked="true"]').focus({ preventScroll: true });
}
listenSortBtn.addEventListener("click", () => { if (listenSortPop.hidden) openListenSort(); else closeListenSort(); });
listenSortPop.addEventListener("keydown", (event) => {
  const options = [...listenSortPop.querySelectorAll(".listen-sort-option")];
  const at = options.indexOf(document.activeElement);
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeListenSort(); }
  else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); event.stopPropagation(); options[(at + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length].focus(); }
});
applyListenShelfSort();

// Dragging a cover: the book lands before or after the tile under the pointer, by which half of it (the
// + tile means the end). The order is saved, so opening or playing a book no longer moves it.
const listenShelfList = $("#listen-shelf-list");
let listenShelfDrag = null; // the book being dragged; the shelf isn't rebuilt under it
let listenShelfOrder = null; // the saved order as last read (archived books keep their place in it)
function clearShelfMarks() {
  for (const el of listenShelfList.querySelectorAll(".drop-before, .drop-after")) el.classList.remove("drop-before", "drop-after");
}
const shelfTileUnder = (event) => (listenShelfDrag && event.target.closest ? event.target.closest(".listen-book") : null);
const shelfDropsAfter = (li, event) => { const r = li.getBoundingClientRect(); return !!li.dataset.id && event.clientX >= r.left + r.width / 2; };
// A press on a cover's button (play, ✕, Archive…) is a click, never a drag: dragstart's target is the tile
// itself, so it can't tell, and a hand that moves a few pixels while clicking would lose the click.
let listenShelfPressOnTool = false;
listenShelfList.addEventListener("pointerdown", (event) => { listenShelfPressOnTool = !!event.target.closest(".listen-book-tools button, .listen-book-archive"); }, true);
listenShelfList.addEventListener("dragstart", (event) => {
  const li = event.target.closest(".listen-book[data-id]");
  if (!li) return;
  if (listenShelfPressOnTool || event.target.closest(".listen-book-tools, .listen-book-archive")) { event.preventDefault(); return; }
  if (listenShelfSort !== "mine") {
    // Arranging by hand starts from what you see: that becomes My order.
    const shown = [...listenShelfList.querySelectorAll(".listen-book[data-id]")].map((el) => el.dataset.id);
    listenShelfOrder = ListenModel.keepHidden(shown, listenShelfOrder);
    chrome.storage.local.set({ [ListenModel.SHELF_ORDER_KEY]: listenShelfOrder }).catch(() => {});
    listenShelfSort = "mine";
    try { localStorage.setItem("sidebar-shelf-sort", "mine"); } catch {}
    applyListenShelfSort();
    toast("Sorted by My order now");
  }
  listenShelfDrag = li.dataset.id;
  li.classList.add("dragging");
  event.dataTransfer.effectAllowed = "move";
  try { event.dataTransfer.setData("text/plain", ""); } catch {}
});
listenShelfList.addEventListener("dragover", (event) => {
  const li = shelfTileUnder(event);
  clearShelfMarks();
  if (!li || li.dataset.id === listenShelfDrag) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  li.classList.add(shelfDropsAfter(li, event) ? "drop-after" : "drop-before");
});
listenShelfList.addEventListener("drop", (event) => {
  const li = shelfTileUnder(event);
  if (!li || li.dataset.id === listenShelfDrag) return;
  event.preventDefault();
  const ids = [...listenShelfList.querySelectorAll(".listen-book[data-id]")].map((el) => el.dataset.id);
  const next = shelfDropsAfter(li, event) ? li.nextElementSibling : li;
  const order = ListenModel.keepHidden(ListenModel.moveOnShelf(ids, listenShelfDrag, (next && next.dataset.id) || null), listenShelfOrder);
  chrome.storage.local.set({ [ListenModel.SHELF_ORDER_KEY]: order }).catch(() => {});
});
listenShelfList.addEventListener("dragend", () => {
  for (const el of listenShelfList.querySelectorAll(".dragging")) el.classList.remove("dragging");
  clearShelfMarks();
  listenShelfDrag = null;
  listenShelfKey = "";
  renderListenQueue();
});

// Tiles are kept while what they show is the same, so a queue write during playback (every sentence)
// redraws only the playing book's tile, and that tile keeps its loaded cover: covers never blink.
const listenTileCache = new Map(); // id → { sig, cover, node }
// What the tile's "N min" and % are made of: a book's length data can arrive after its first draw.
const listenBookWeight = (item) => ListenModel.weightTotal(ListenModel.weightsOf(item));
function listenShelfTile(item, rate) {
  const current = !!(listenState && listenState.id === item.id);
  const ipad = typeof ipadBookBadge === "function" ? ipadBookBadge(item.id) : "";
  const sig = JSON.stringify([current, current && listenState.playing, rate, item.index, item.charIndex, item.status, item.title, item.author, item.cover, ipad, listenFileButton.disabled, listenBookWeight(item)]);
  const prev = listenTileCache.get(item.id);
  if (prev && prev.sig === sig) return prev.node;
  const node = listenBookTile(item, rate);
  const cover = `${item.title}|${item.author || ""}|${item.cover || ""}`;
  const oldCover = prev && prev.cover === cover && prev.node.querySelector(".listen-book-cover");
  if (oldCover) node.querySelector(".listen-book-cover").replaceWith(oldCover);
  listenTileCache.set(item.id, { sig, cover, node });
  return node;
}

function renderListenShelf(books, removed, archived, rate) {
  $("#listen-shelf-count").textContent = books.length ? String(books.length) : "";
  const playing = listenState ? `${listenState.id}:${listenState.playing}` : "";
  const key = JSON.stringify([playing, rate, books.map((b) => [b.id, b.index, b.charIndex, b.status, b.title, b.cover, listenBookWeight(b)]), removed.map((r) => [r.id, ListenModel.binDaysLeft(r)]),
    archived.map((b) => [b.id, b.title, b.author, b.cover, ListenModel.archivedMeta(b)])]);
  const show = books.length > 0 || removed.length > 0 || archived.length > 0;
  listenSortBtn.hidden = books.length < 2; // nothing to sort yet
  $("#listen-shelf").hidden = !show;
  listenFileButton.hidden = show; // the shelf's last tile opens files instead
  // The Reading stats link (panel/reading.js) sits beside the My books heading, or on the file line without a shelf.
  const reading = $("#reading-open");
  const readingHome = show ? $("#listen-shelf .listen-shelf-head") : $(".listen-file-row");
  if (reading && reading.parentElement !== readingHome) readingHome.append(reading);
  if (listenShelfDrag || key === listenShelfKey) return;
  listenShelfKey = key;
  const add = document.createElement("li");
  add.className = "listen-book listen-book-add";
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "listen-book-open";
  addBtn.disabled = listenFileButton.disabled;
  addBtn.innerHTML = `<span class="listen-book-cover listen-book-new">${iconSvg("plus", 18)}</span><span class="listen-book-title">Open ebook or PDF…</span>`;
  addBtn.addEventListener("click", () => listenFileInput.click());
  add.append(addBtn);
  $("#listen-shelf-list").replaceChildren(...books.map((item) => listenShelfTile(item, rate)), add);
  const onShelf = new Set(books.map((b) => b.id));
  for (const id of listenTileCache.keys()) if (!onShelf.has(id)) listenTileCache.delete(id); // removed books
  const shelved = $("#listen-archived");
  shelved.hidden = !archived.length;
  $("#listen-archived-summary").textContent = `Archived · ${archived.length}`;
  $("#listen-archived-list").replaceChildren(...archived.map(listenArchivedRow));
  const details = $("#listen-removed");
  details.hidden = !removed.length;
  $("#listen-removed-summary").textContent = `Recently removed (${removed.length})`;
  $("#listen-removed-list").replaceChildren(...removed.map(listenRemovedRow));
}

// A book finished while Listen is open (listened to the end, or marked as read): the toast offers
// Archive. Never archived by itself. The statuses are forgotten when Listen closes, so opening it
// later doesn't toast books finished meanwhile (their tiles show Archive).
let listenBookStatus = null;
function listenOfferArchive(queue) {
  for (const item of ListenModel.newlyFinished(listenBookStatus, queue)) {
    toast(`Finished: ${item.title}`, [{ label: "Archive", run: () => archiveListenBook(item) }], 8000);
  }
  listenBookStatus = new Map(queue.filter((item) => item.source === "file").map((item) => [item.id, item.status]));
}

// Renders run one at a time (the newest wins), and the article lists are rebuilt only when
// something they show changes, so playback updates don't wipe hover states, covers or the
// Save-as-audio chooser.
let listenQueueRendering = null, listenQueueAgain = false, listenListsKey = "";
async function renderListenQueue() {
  if (listenQueueRendering) { listenQueueAgain = true; return listenQueueRendering; }
  listenQueueRendering = (async () => {
    do { listenQueueAgain = false; await renderListenQueueNow(); } while (listenQueueAgain);
  })().finally(() => { listenQueueRendering = null; });
  return listenQueueRendering;
}
async function renderListenQueueNow() {
  if (listenView.hidden) return;
  let queue = [], removed = [], shelfOrder = null;
  try {
    const data = await chrome.storage.local.get([ListenModel.QUEUE_KEY, ListenModel.REMOVED_KEY, ListenModel.SHELF_ORDER_KEY]);
    queue = data[ListenModel.QUEUE_KEY] || [];
    removed = data[ListenModel.REMOVED_KEY] || [];
    shelfOrder = data[ListenModel.SHELF_ORDER_KEY] || null;
  } catch {}
  const row = (item, done) => {
    const li = document.createElement("li");
    li.className = "listen-item" + (listenState && listenState.id === item.id ? " current" : "");
    const play = document.createElement("button");
    play.type = "button";
    play.className = "listen-item-main";
    const name = document.createElement("span");
    name.className = "listen-item-title";
    name.textContent = item.title;
    const meta = document.createElement("span");
    meta.className = "listen-item-meta";
    const p = ListenModel.progress(item, rate);
    const marked = item.highlights > 0 ? `${item.highlights} ${item.highlights === 1 ? "highlight" : "highlights"}` : "";
    meta.textContent = [item.site, done || !p.started ? ListenModel.formatLeft(p.duration) : `${p.pct}% · ${ListenModel.formatLeft(p.left)} left`, marked].filter(Boolean).join(" · ");
    play.append(name, meta);
    play.title = done ? "Listen again" : p.started ? "Resume" : "Play";
    if (item.source === "file" && item.cover) {
      const cover = document.createElement("img");
      cover.className = "listen-item-cover";
      cover.alt = "";
      const ready = listenCoverNow(item);
      if (ready) cover.src = ready;
      else listenCoverUrl(item).then((url) => { if (url) cover.src = url; else cover.remove(); });
      li.append(cover);
    } else if (item.source !== "file") li.append(listenSiteIcon(item.url));
    play.addEventListener("click", () => listenSend({ type: "listenQueue", op: "play", id: item.id }));
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "listen-item-remove listen-item-open" + (item.source === "file" ? "" : " listen-item-page");
    openBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`;
    openBtn.title = item.source === "file" ? "Open in Reader" : "Open page";
    openBtn.setAttribute("aria-label", item.source === "file" ? `Open ${item.title} in Reader` : `Open the page of ${item.title}`);
    openBtn.addEventListener("click", () => listenSend({ type: "listenQueue", op: "open", id: item.id }));
    // A web article also opens as a clean page in the Reader, from its saved copy (works offline too).
    const readerBtn = item.source === "file" ? null : document.createElement("button");
    if (readerBtn) {
      readerBtn.type = "button";
      readerBtn.className = "listen-item-remove listen-item-open listen-item-reader";
      readerBtn.innerHTML = iconSvg("book", 15);
      readerBtn.title = "Open in Reader";
      readerBtn.setAttribute("aria-label", `Open ${item.title} in Reader`);
      readerBtn.addEventListener("click", () => listenSend({ type: "listenQueue", op: "reader", id: item.id }));
    }
    const opens = readerBtn ? [readerBtn, openBtn] : [openBtn];
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "listen-item-remove";
    remove.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
    remove.title = "Remove";
    remove.setAttribute("aria-label", `Remove ${item.title}`);
    remove.addEventListener("click", () => listenSend({ type: "listenQueue", op: "remove", id: item.id }));
    // One click back to the saved sentence (the page or Reader, if open, scrolls there).
    const playingNow = listenState && listenState.id === item.id && listenState.playing;
    if (!done && p.started && !playingNow) {
      const resume = document.createElement("button");
      resume.type = "button";
      resume.className = "listen-item-resume";
      resume.textContent = "Resume";
      resume.title = "Resume where you left off";
      resume.addEventListener("click", () => listenSend({ type: "listenQueue", op: "play", id: item.id }));
      li.append(play, resume, audioDownloadButton(item), ...opens, remove);
    } else li.append(play, audioDownloadButton(item), ...opens, remove);
    return li;
  };
  const rate = (listenState && (listenState.effectiveRate || listenState.rate)) || 1;
  listenShelfOrder = shelfOrder;
  renderListenShelf(ListenModel.sortShelf(ListenModel.shelf(queue, shelfOrder), listenShelfSort), removed, ListenModel.archived(queue), rate);
  listenOfferArchive(queue);
  listenLibraryEmpty = !queue.length && !removed.length;
  listenResumeItem = ListenModel.resumeCandidate(queue);
  renderListenEmpty();
  renderListenResume();
  $("#listen-tab").classList.toggle("listen-primary", !listenState && !listenResumeItem);
  // Books live on the shelf; the lists below are for web articles.
  const articles = ListenModel.articles(queue);
  const pending = ListenModel.upNext(articles);
  // Started items (and the one playing) sit under Continue listening, most recent first; the one the
  // Resume card offers isn't listed twice.
  const started = (item) => (listenState && listenState.id === item.id) || ListenModel.progress(item).started;
  const resumeId = !listenState && listenResumeItem ? listenResumeItem.id : null;
  const going = pending.filter((item) => started(item) && item.id !== resumeId).sort((a, b) => b.updatedAt - a.updatedAt);
  // Saved: every article not started and not finished, newest saved first (what Up next and Read later were).
  const saved = ListenModel.savedList(articles, listenState && listenState.id);
  const offline = new Set(saved.length ? await BookStore.ids().catch(() => []) : []);
  const done = ListenModel.finished(articles);
  const exportsKey = (item) => { const run = audioExports.get(item.id); return [run ? Math.round((run.done / run.total) * 100) : -1, exportConfirm.get(item.id) > Date.now()]; };
  const playingKey = listenState ? `${listenState.id}:${listenState.playing}` : "";
  const listsKey = JSON.stringify([playingKey, rate, [going, done].map((list) => list.map((item) => [item.id, item.title, item.site, item.index, item.charIndex, item.status, item.cover, item.highlights, ...exportsKey(item)])),
    saved.map((item) => [item.id, item.title, item.site, ListenModel.savedAt(item), item.highlights, offline.has(item.id), ListenModel.savedLabel(ListenModel.savedAt(item)), ...exportsKey(item)])]);
  if (listsKey !== listenListsKey) {
  listenListsKey = listsKey;
  $("#listen-continue-list").replaceChildren(...going.map((item) => row(item, false)));
  $("#listen-continue").hidden = !going.length;
  $("#listen-saved-list").replaceChildren(...saved.map((item) => listenSavedRow(item, rate, offline.has(item.id))));
  // Saved's one-line hint shows until an article has been saved or listened to; then an empty Saved goes.
  $("#listen-saved").hidden = !saved.length && articles.length > 0;
  $("#listen-saved-empty").hidden = articles.length > 0;
  $("#listen-done-list").replaceChildren(...done.map((item) => row(item, true)));
  $("#listen-finished").hidden = !done.length;
  }
  const hadItem = listenCurrentItem;
  listenCurrentItem = listenState && listenState.id ? queue.find((item) => item.id === listenState.id) || null : null;
  // The card's cover and chapter need the queue item: draw it again once that item arrives or changes.
  if (listenCurrentItem && (!hadItem || hadItem.id !== listenCurrentItem.id || hadItem.cover !== listenCurrentItem.cover)) renderListen();
  renderListenDetails();
  renderListenHighlights();
}

// A Saved row: the title (or Read) opens it in the Reader, offline too, from its copy; Listen plays it.
// Save as audio, Mark as read (finished, like an article listened to the end) and Remove are small icons.
function listenSavedRow(item, rate, offline) {
  const li = document.createElement("li");
  li.className = "listen-item listen-saved-item";
  li.dataset.id = item.id;
  const open = document.createElement("button");
  open.type = "button";
  open.className = "listen-item-main";
  open.title = "Open in Reader";
  const name = document.createElement("span");
  name.className = "listen-item-title";
  name.textContent = item.title;
  const meta = document.createElement("span");
  meta.className = "listen-item-meta";
  meta.textContent = ListenModel.savedMeta(item, rate);
  if (offline) {
    const badge = document.createElement("span");
    badge.className = "listen-offline";
    badge.textContent = "Offline";
    badge.title = "Saved here: opens in the Reader without a connection";
    meta.append(" · ", badge);
  }
  if (item.highlights > 0) meta.append(` · ${item.highlights} ${item.highlights === 1 ? "highlight" : "highlights"}`);
  open.append(name, meta);
  const read = () => listenSend({ type: "listenQueue", op: "reader", id: item.id });
  const listen = () => listenSend({ type: "listenQueue", op: "play", id: item.id });
  open.addEventListener("click", read);
  const pill = (cls, icon, label, title, run) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.innerHTML = icon;
    b.append(label);
    b.title = title;
    b.setAttribute("aria-label", `${label}: ${item.title}`);
    b.addEventListener("click", run);
    return b;
  };
  const tool = (cls, icon, label, run) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `listen-item-remove ${cls}`;
    b.innerHTML = icon;
    b.title = label;
    b.setAttribute("aria-label", `${label}: ${item.title}`);
    b.addEventListener("click", run);
    return b;
  };
  const actions = document.createElement("span");
  actions.className = "listen-saved-actions";
  const gap = document.createElement("span");
  gap.className = "listen-saved-gap";
  actions.append(
    pill("listen-saved-read", iconSvg("book", 13), "Read", "Open in Reader", read),
    pill("listen-saved-listen", LISTEN_ICONS.play.replace(/width="18" height="18"/, 'width="12" height="12"'), "Listen", "Listen to it", listen),
    gap,
    audioDownloadButton(item),
    tool("listen-item-open listen-saved-done", iconSvg("check", 15), "Mark as read", () => { listenSend({ type: "listenQueue", op: "markRead", id: item.id }); toast(`Marked as read: ${item.title}`, [{ label: "Undo", run: () => listenSend({ type: "listenQueue", op: "markUnread", id: item.id }) }], 6000); }),
    tool("listen-saved-remove", iconSvg("close", 15), "Remove", () => listenSend({ type: "listenQueue", op: "remove", id: item.id })));
  li.append(open, actions);
  return li;
}

// Highlights of the item that is playing (made in the Reader): each opens the Reader there; Send to
// Notes writes them into one note. Read from IndexedDB when the item or its highlights change.
let listenHlKey = "", listenHlFor = "";
async function renderListenHighlights(force = false) {
  const item = listenCurrentItem;
  const section = $("#listen-highlights");
  if (!item) { section.hidden = true; listenHlFor = ""; return; }
  if (!force && listenHlFor === item.id) return;
  listenHlFor = item.id;
  const list = await HighlightStore.list(item.id).catch(() => []);
  if (!listenCurrentItem || listenCurrentItem.id !== item.id) return;
  section.hidden = !list.length;
  $("#listen-hl-count").textContent = list.length || "";
  const key = JSON.stringify([item.id, list.map((h) => [h.id, h.color, h.note, h.index, h.start])]);
  if (key === listenHlKey) return;
  listenHlKey = key;
  $("#listen-hl-list").replaceChildren(...list.map((h) => {
    const li = document.createElement("li");
    li.className = `listen-mark listen-hl c-${h.color}`;
    const go = document.createElement("button");
    go.type = "button";
    go.className = "listen-mark-main";
    go.title = "Open in Reader at this passage";
    const text = document.createElement("span");
    text.className = "listen-mark-text";
    text.textContent = HighlightModel.snippet(h.text, 140);
    go.append(text);
    if (h.note) { const note = document.createElement("span"); note.className = "listen-hl-note"; note.textContent = h.note; go.append(note); }
    go.addEventListener("click", () => listenSend({ type: "listenQueue", op: "reader", id: item.id, index: h.index, charIndex: h.start }));
    li.append(go);
    return li;
  }));
}
$("#listen-hl-send").addEventListener("click", async () => {
  const item = listenCurrentItem;
  if (!item) return;
  try {
    const r = await HighlightStore.sendToNotes(item, item.toc || []);
    toast(r.created ? `Sent ${r.count} ${r.count === 1 ? "highlight" : "highlights"} to Notes` : "Updated the note in Notes");
  } catch { toast("Couldn't send to Notes"); }
});

// Contents of the item that is playing, and chapter ticks on its seek bar (its bookmarks are in All
// bookmarks, first). Lists are rebuilt only when they change, so hover states survive the once-a-second updates.
let listenDetailsKey = "";
function renderListenDetails() {
  const item = listenCurrentItem;
  const s = listenState;
  const rate = (s && (s.effectiveRate || s.rate)) || 1;
  const lengths = ListenModel.weightsOf(item);
  const toc = item && Array.isArray(item.toc) ? ListenModel.tocTimes(lengths, item.toc, rate) : [];
  $("#listen-contents").hidden = toc.length < 2;
  if (typeof renderAllBookmarks === "function") renderAllBookmarks();
  const key = item ? JSON.stringify([item.id, rate, toc.length, lengths.length]) : "";
  if (key !== listenDetailsKey) {
    listenDetailsKey = key;
    $("#listen-toc").replaceChildren(...toc.map((entry) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = `listen-toc-item level-${entry.level || 1}${entry.skip ? " skipped" : ""}`;
      button.dataset.index = String(entry.index);
      button.title = entry.skip ? "Skipped while listening. Play it anyway" : "Play from here";
      const name = document.createElement("span");
      name.textContent = entry.title;
      const time = document.createElement("span");
      time.className = "listen-toc-time";
      time.textContent = entry.skip ? "Skipped" : ListenModel.formatTime(entry.at);
      button.append(name, time);
      button.addEventListener("click", () => listenSend({ type: "listenQueue", op: "playAt", id: item.id, index: entry.index, charIndex: 0 }));
      li.append(button);
      return li;
    }));
    const seek = $("#listen-seek");
    seek.querySelectorAll(".listen-tick").forEach((tick) => tick.remove());
    for (const at of item ? ListenModel.tocTicks(lengths, item.toc) : []) {
      const tick = document.createElement("i");
      tick.className = "listen-tick";
      tick.style.left = `${at * 100}%`;
      seek.append(tick);
    }
  }
  const here = s && item ? ListenModel.sectionAt(item.toc, s.index) : null;
  for (const button of $("#listen-toc").querySelectorAll(".listen-toc-item")) button.classList.toggle("current", !!here && Number(button.dataset.index) === here.index);
}

listenBtn.addEventListener("click", () => { if (listenView.hidden) openListen(); else closeListen(); });
$("#listen-tab").addEventListener("click", () => listenToCurrentTab("page"));
$("#listen-save").addEventListener("click", () => listenToCurrentTab("save"));
listenToggle.addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "toggle" }));
$("#listen-prev").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "prev" }));
$("#listen-next").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "next" }));
$("#listen-stop").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "stop" }));
$("#listen-back").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "skip", value: -15 }));
$("#listen-fwd").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "skip", value: 15 }));
$("#listen-bar-toggle").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "toggle" }));
$("#listen-bar-back").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "skip", value: -15 }));
$("#listen-bar-fwd").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "skip", value: 15 }));
$("#listen-bar-open").addEventListener("click", () => openListen());
$("#listen-bar-return").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "follow" }));
$("#listen-return").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "follow" }));
$("#listen-restart").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "restart" }));
$("#listen-reader").addEventListener("click", () => { if (listenState && listenState.id) listenSend({ type: "listenQueue", op: "reader", id: listenState.id }); });
$("#listen-bar-mark").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "bookmark" }));
$("#listen-mark").addEventListener("click", () => listenSend({ type: "listenCommand", cmd: "bookmark" }));
$("#listen-title").addEventListener("click", () => { if (listenState) listenSend({ type: "listenQueue", op: "open", id: listenState.id }); });
// Click or drag along the bar to jump; arrow keys move 15 seconds. Pointing at the bar shows the time
// there, and the chapter when the item has contents.
const listenSeek = $("#listen-seek");
const listenSeekTip = $("#listen-seek-tip");
let listenSeeking = false;
function seekFraction(clientX) {
  const r = listenSeek.getBoundingClientRect();
  return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
}
function seekAt(clientX) {
  const fraction = seekFraction(clientX);
  $("#listen-progress-fill").style.transform = `translateX(${fraction * 100 - 100}%)`;
  return fraction;
}
function showSeekTip(clientX) {
  const s = listenState;
  if (!s || !(s.duration > 0)) { listenSeekTip.hidden = true; return; }
  const fraction = seekFraction(clientX);
  const item = listenCurrentItem && listenCurrentItem.id === s.id ? listenCurrentItem : null;
  const section = item && s.hasToc ? ListenModel.sectionAtFraction(ListenModel.weightsOf(item), item.toc, fraction) : null;
  listenSeekTip.textContent = [ListenModel.formatTime(fraction * s.duration), section && section.title].filter(Boolean).join(" · ");
  listenSeekTip.hidden = false;
  // Centred on the pointer, kept inside the bar's width.
  const w = listenSeek.offsetWidth, tw = listenSeekTip.offsetWidth;
  listenSeekTip.style.left = `${Math.max(0, Math.min(w - tw, fraction * w - tw / 2))}px`;
}
listenSeek.addEventListener("pointermove", (event) => showSeekTip(event.clientX));
listenSeek.addEventListener("pointerleave", () => { if (!listenSeeking) listenSeekTip.hidden = true; });
listenSeek.addEventListener("pointerdown", (event) => {
  listenSeek.setPointerCapture(event.pointerId);
  listenSeeking = true;
  listenSeek.classList.add("seeking");
  let fraction = seekAt(event.clientX);
  showSeekTip(event.clientX);
  const move = (e) => { fraction = seekAt(e.clientX); };
  // Ends on release, or if the browser takes the pointer away mid-drag.
  const finish = () => {
    listenSeek.removeEventListener("pointermove", move);
    listenSeek.removeEventListener("pointerup", finish);
    listenSeek.removeEventListener("lostpointercapture", finish);
    listenSeeking = false;
    listenSeek.classList.remove("seeking");
    listenSeekTip.hidden = true;
    listenSend({ type: "listenCommand", cmd: "seek", value: fraction });
  };
  listenSeek.addEventListener("pointermove", move);
  listenSeek.addEventListener("pointerup", finish, { once: true });
  listenSeek.addEventListener("lostpointercapture", finish, { once: true });
});
listenSeek.addEventListener("keydown", (event) => {
  const step = { ArrowRight: 15, ArrowLeft: -15, ArrowUp: 15, ArrowDown: -15 }[event.key];
  if (!step) return;
  event.preventDefault();
  event.stopPropagation();
  listenSend({ type: "listenCommand", cmd: "skip", value: step });
});
listenRate.addEventListener("change", () => listenSend({ type: "listenCommand", cmd: "rate", value: Number(listenRate.value) }));
listenVoice.addEventListener("change", () => listenSend({ type: "listenCommand", cmd: "voice", value: listenVoice.value }));
listenSleep.addEventListener("change", () => { listenSend({ type: "listenCommand", cmd: "sleep", value: listenSleep.value === "chapter" ? "chapter" : Number(listenSleep.value) }); listenSleep.blur(); });
// Keys while Listen is open (never while typing in a field): Space plays or pauses; ← and → skip 15
// seconds, unless focus is in a list that scrolls sideways (the shelf) or on the seek bar (it has its own).
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !listenView.hidden && !event.defaultPrevented) { event.preventDefault(); closeListen(); }
  const t = event.target;
  if (listenView.hidden || !listenState || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.keyCode === 229) return;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable) return;
  if (typeof readingView !== "undefined" && !readingView.hidden) return;
  if (event.key === " " && t.tagName !== "BUTTON") {
    event.preventDefault();
    listenSend({ type: "listenCommand", cmd: "toggle" });
  }
  const step = { ArrowLeft: -15, ArrowRight: 15 }[event.key];
  if (step && !event.shiftKey && !t.closest?.(".listen-shelf-list, #listen-seek, .export-chooser")) {
    event.preventDefault();
    listenSend({ type: "listenCommand", cmd: "skip", value: step });
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg) return;
  if (msg.type === "listenState") {
    clearTimeout(listenPendingTimer);
    const hint = $("#listen-empty");
    if (!hint.classList.contains("listen-warning")) hint.textContent = LISTEN_HINT;
    listenState = msg.state; renderListen(); renderListenQueue();
  }
  if (msg.type === "listenToast" && msg.text) toast(msg.text);
  if (msg.type === "highlightsChanged" && listenCurrentItem && msg.itemId === listenCurrentItem.id) renderListenHighlights(true);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes[ListenModel.QUEUE_KEY] || changes[ListenModel.REMOVED_KEY] || changes[ListenModel.SHELF_ORDER_KEY])) renderListenQueue();
  if (area === "local" && changes.sidebar_open_listen?.newValue) consumeListenRequest();
  // An OpenRouter key added, removed or set to another model: the voice menu is built again.
  if (area === "local" && changes[AudioExportModel.OPENROUTER_KEY]) { listenVoicesLang = ""; listenVoicesBuild = null; renderListen(); }
});

// The page ribbon's headphones (while something is playing) land here.
async function consumeListenRequest() {
  let data = {};
  try { data = await chrome.storage.local.get(["sidebar_open_listen"]); } catch {}
  const at = data && data.sidebar_open_listen;
  if (!at) return;
  chrome.storage.local.remove("sidebar_open_listen").catch(() => {});
  if (Date.now() - at < 15000) openListen();
}
// A Reader that closed while the worker slept left its last place behind: pass it on.
ReadingPlaceModel.postLate();
window.addEventListener("storage", (event) => { if (event.newValue && (event.key || "").startsWith(ReadingPlaceModel.LATE)) setTimeout(ReadingPlaceModel.postLate, 1000); });
const LISTEN_HINT = $("#listen-empty").textContent;
chrome.runtime.sendMessage({ type: "listenGetState" })
  .then((reply) => {
    listenWorkerReady = !!reply && "state" in reply;
    listenState = listenWorkerReady ? reply.state : null;
    renderListen();
    if (!listenWorkerReady) showListenNotice();
  })
  .catch(() => { listenWorkerReady = false; showListenNotice(); });
