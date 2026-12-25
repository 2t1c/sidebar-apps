// Download for offline, in the sidebar: each book on My books gets a small download button (bottom
// left of the cover, beside Reading plan) that opens a chooser like Save as audio's: from here to the
// end, the whole book, or picked chapters, each with its price, time and size before anything starts.
// The worker (offline-audio.js) does the fetching; this file only draws from listen_offline_v1:
// a line under the cover ("Downloading… 34%", "Offline · Harper · ch. 1–3"), Cancel / Resume and
// Remove download in the chooser, and the space all downloads take. Loaded after panel/audio-export.js.

const OAM = OfflineAudioModel;
let offlineNow = { books: {}, job: null };
let offlineChooser = null; // { box, id, host, status }

const offlineSend = (message) => chrome.runtime.sendMessage({ type: "listenOffline", ...message }).catch(() => ({ error: "failed" }));
async function offlineLoad() {
  try { offlineNow = OAM.normalize((await chrome.storage.local.get(OAM.KEY))[OAM.KEY]); } catch {}
  decorateOfflineTiles();
}
async function offlineQueueItem(id) {
  try { return ((await chrome.storage.local.get(ListenModel.QUEUE_KEY))[ListenModel.QUEUE_KEY] || []).find((q) => q.id === id) || null; } catch { return null; }
}

// ── My books: the button and the line on each tile (drawn by panel/listen.js; this only adds to them) ──
const offlineChapterCache = new Map(); // id → chapters, for the line's "ch. 1–3"
function decorateOfflineTiles() {
  for (const li of document.querySelectorAll("#listen-shelf-list .listen-book[data-id]")) {
    const id = li.dataset.id;
    const tools = li.querySelector(".listen-book-tools");
    const open = li.querySelector(".listen-book-open");
    if (!tools || !open) continue;
    const record = offlineNow.books[id];
    const job = offlineNow.job && offlineNow.job.id === id ? offlineNow.job : null;
    let b = tools.querySelector(".listen-book-dl");
    if (!b) {
      b = document.createElement("button");
      b.type = "button";
      b.className = "listen-book-dl";
      b.innerHTML = iconSvg("download", 12);
      b.addEventListener("click", (event) => { event.stopPropagation(); openOfflineChooser(id, b); });
      tools.append(b);
    }
    const title = li.querySelector(".listen-book-title")?.textContent || "this book";
    const chapters = offlineChapterCache.get(id) || [];
    const text = job ? OAM.jobText(job) : record ? OAM.markText(record, chapters) : "";
    const label = text ? `${text}. Download for offline: ${title}` : `Download ${title} for offline`;
    if (b.getAttribute("aria-label") !== label) { b.title = text || "Download for offline…"; b.setAttribute("aria-label", label); }
    li.classList.toggle("has-offline", !!(record || job));
    let line = open.querySelector(".listen-book-offline");
    if (!text) { line?.remove(); continue; }
    if (!line) { line = document.createElement("span"); line.className = "listen-book-offline"; open.append(line); }
    if (line.textContent !== text) line.textContent = text;
    line.title = text;
    line.classList.toggle("busy", !!(job && job.status === "running"));
    if (record && !offlineChapterCache.has(id)) {
      offlineQueueItem(id).then((item) => { if (item) { offlineChapterCache.set(id, OAM.chapters(item)); decorateOfflineTiles(); } });
    }
  }
}
new MutationObserver(() => decorateOfflineTiles()).observe($("#listen-shelf-list"), { childList: true });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[OAM.KEY]) return;
  const before = offlineNow;
  offlineNow = OAM.normalize(changes[OAM.KEY].newValue);
  decorateOfflineTiles();
  if (!offlineChooser) return;
  const id = offlineChooser.id;
  const was = before.job && before.job.id === id ? before.job.status : "";
  const now = offlineNow.job && offlineNow.job.id === id ? offlineNow.job.status : "";
  // A tick only moves the percentage; a change of state draws the chooser again.
  if (was !== now || !!before.books[id] !== !!offlineNow.books[id] || (before.books[id] || {}).bytes !== (offlineNow.books[id] || {}).bytes) openOfflineChooser(id, null, offlineChooser.host);
  else if (now) { const p = offlineChooser.box.querySelector(".offline-chooser-progress"); if (p) p.textContent = OAM.jobText(offlineNow.job); }
});
offlineLoad();

// ── The chooser ──
function closeOfflineChooser() { offlineChooser?.box.remove(); offlineChooser = null; }
document.addEventListener("pointerdown", (event) => { if (offlineChooser && !offlineChooser.box.contains(event.target) && !event.target.closest?.(".listen-book-dl")) closeOfflineChooser(); }, true);
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && offlineChooser) { event.stopPropagation(); closeOfflineChooser(); } }, true);

function offlineOption(title, note, run, extra = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "export-chooser-option" + (extra ? ` ${extra}` : "");
  button.innerHTML = "<span></span><small></small>";
  button.firstChild.textContent = title;
  button.lastChild.textContent = note;
  button.addEventListener("click", run);
  return button;
}

async function openOfflineChooser(id, anchor, host = null) {
  if (!host && offlineChooser && offlineChooser.id === id) { closeOfflineChooser(); return; } // the button again closes it
  const [item, info] = await Promise.all([offlineQueueItem(id), offlineSend({ op: "info", id })]);
  closeOfflineChooser();
  if (!item) return;
  const chapters = OAM.chapters(item);
  offlineChapterCache.set(id, chapters);
  const label = (c) => (/^\d+$/.test(c.title) ? `Chapter ${c.title}` : c.title);
  const box = document.createElement("div");
  box.className = "export-chooser offline-chooser";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Download for offline");
  const head = document.createElement("div");
  head.className = "export-chooser-head";
  head.innerHTML = "<strong>Download for offline</strong><span></span>";
  box.append(head);
  const sub = head.lastChild;
  const total = OAM.sizeText((info && info.total) || 0);

  if (!info || !info.hasKey || !info.voice) {
    sub.textContent = "Plays the cloud voice with no internet";
    box.append(offlineOption("Add an OpenRouter key first", "Audio downloads", async () => {
      closeOfflineChooser();
      if (listenView.hidden) await openListen();
      showListenTab("more", { remember: false });
      audioSetup.open = true;
      audioSetup.scrollIntoView({ block: "nearest" });
    }));
  } else {
    const voice = info.voice;
    const record = info.record;
    const same = record && record.voice === voice.value && record.model === voice.model && record.spoken === voice.spoken;
    const job = info.job && info.job.id === id ? info.job : null;
    const busy = info.job && info.job.id !== id && info.job.status === "running" ? info.job : null;
    const have = same ? record.ranges : [];
    const chars = (list) => OAM.rangeChars(item.lengths || [], list.map((c) => [c.start, c.end]), item.skips, have);
    const price = (list) => { const n = chars(list); return n ? OAM.describe(n, info.perMillion) : "Downloaded"; };
    // Another voice can't extend this download: say plainly what a new one would delete when it finishes.
    const replaced = record && !same ? OAM.chaptersLabel(OAM.covered(record.ranges, chapters), chapters.length) || "what's downloaded" : "";
    sub.textContent = record && !same ? `${OAM.voiceName(voice.value)} voice · replaces the ${OAM.voiceName(record.voice)} download (${replaced})` : `${OAM.voiceName(voice.value)} voice · plays with no internet`;
    // One press starts it: every option waits for the reply (a double-click can't pay twice).
    const start = async (list) => {
      const buttons = [...box.querySelectorAll("button:not(:disabled)")];
      if (box.dataset.starting) return;
      box.dataset.starting = "1";
      for (const b of buttons) b.disabled = true;
      const reply = await offlineSend({ op: "start", id, ranges: list.map((c) => [c.start, c.end]) });
      delete box.dataset.starting;
      for (const b of buttons) b.disabled = false;
      if (reply && reply.error === "busy") toast("Another download is running");
      else if (reply && reply.error === "key") toast("Add an OpenRouter key in Audio downloads");
      else if (reply && reply.error === "models") toast("Couldn't get OpenRouter's voice list. Try again when online.");
      else if (reply && reply.error && reply.error !== "running" && reply.error !== "cancelled") toast("Couldn't start the download");
    };
    if (record) {
      const status = document.createElement("p");
      status.className = "offline-chooser-note";
      status.textContent = `${OAM.markText(record, chapters)} · ${OAM.sizeText(record.bytes)}`;
      box.append(status);
    }
    if (job && job.status === "running") {
      const cancel = offlineOption("Cancel", OAM.jobText(job), () => offlineSend({ op: "cancel" }));
      cancel.lastChild.classList.add("offline-chooser-progress");
      box.append(cancel);
    } else if (busy) {
      const note = document.createElement("p");
      note.className = "offline-chooser-note";
      note.textContent = `Downloading “${busy.title}”… ${OAM.pct(busy)}%. One at a time.`;
      box.append(note);
    } else {
      if (job) {
        if (job.error) { const why = document.createElement("p"); why.className = "offline-chooser-note"; why.textContent = job.error; box.append(why); }
        const left = chapters.filter((c) => job.ranges.some(([a, b]) => c.start >= a && c.end <= b));
        box.append(offlineOption("Resume", `${OAM.pct(job)}% · ${price(left.length ? left : chapters)}`, () => start(left.length ? left : chapters)));
      }
      const place = ListenModel.progress(item).started ? item.index || 0 : 0;
      const here = OAM.fromHere(chapters, place);
      const options = [];
      if (chapters.length > 1 && here.length && here.length < chapters.length) options.push(["From here to the end", here]);
      options.push(["Whole book", chapters]);
      for (const [title, list] of options) {
        const note = price(list);
        const option = offlineOption(title, note, () => start(list));
        if (note === "Downloaded") option.disabled = true;
        box.append(option);
      }
      if (chapters.length > 1) {
        const pick = document.createElement("details");
        pick.className = "export-chooser-pick";
        pick.innerHTML = `<summary>Pick chapters…</summary><div class="export-chooser-list"></div><button type="button" class="export-chooser-go" disabled>Download 0 chapters</button>`;
        const listEl = pick.querySelector(".export-chooser-list");
        const go = pick.querySelector(".export-chooser-go");
        const chosen = new Set();
        const refresh = () => {
          const list = chapters.filter((c) => chosen.has(c.number));
          go.disabled = !list.length;
          go.textContent = list.length ? `Download ${list.length} chapter${list.length === 1 ? "" : "s"} · ${price(list)}` : "Download 0 chapters";
        };
        for (const c of chapters) {
          const row = document.createElement("label");
          row.className = "export-chooser-row";
          const tick = Object.assign(document.createElement("input"), { type: "checkbox" });
          const done = !chars([c]);
          if (done) { tick.checked = true; tick.disabled = true; }
          tick.addEventListener("change", () => { tick.checked ? chosen.add(c.number) : chosen.delete(c.number); refresh(); });
          const name = document.createElement("span");
          name.textContent = label(c);
          const meta = document.createElement("small");
          meta.textContent = price([c]);
          row.append(tick, name, meta);
          listEl.append(row);
        }
        go.addEventListener("click", () => start(chapters.filter((c) => chosen.has(c.number))));
        box.append(pick);
      }
    }
    if (record || job) {
      box.append(offlineOption("Remove download", record ? OAM.sizeText(record.bytes) : "", async () => {
        await offlineSend({ op: "remove", id });
        toast(`Removed the download of ${item.title}`);
      }, "offline-chooser-remove"));
    }
  }
  if (info && info.total > 0) {
    const foot = document.createElement("p");
    foot.className = "offline-chooser-note";
    foot.textContent = `All downloads · ${total}`;
    box.append(foot);
  }
  // Placed after the shelf, not inside it, so a shelf redraw can't sweep it away.
  const where = host || anchor?.closest?.("ul, ol") || $("#listen-shelf-list");
  where.after(box);
  offlineChooser = { box, id, host: where };
  if (!host) { box.querySelector("button:not(:disabled), summary")?.focus({ preventScroll: true }); box.scrollIntoView({ block: "nearest" }); }
}
