// Reading plan: the stored plans and the small "Reading plan" popover, shared by the side panel
// (My books, Today: panel/reading-plan.js) and the Reader (⋯ › Reading plan…: reader-plan.js).
// The sums are ReadingPlanModel's (reading-plan-model.js, where the storage shape is described).
// Writes go through one Web Lock ("reading-plans") and read the record again inside it, so the panel
// and a Reader tab never overwrite each other. Needs ListenModel, ReadingStatsModel, ReaderPaceModel.
// `var`: see listen-model.js.
var ReadingPlanUI = (() => {
  const M = ReadingPlanModel;
  const KEYS = [M.KEY, ListenModel.QUEUE_KEY, ListenModel.REMOVED_KEY, ReadingStatsModel.READ_KEY, ReadingStatsModel.LISTEN_ITEMS_KEY, ListenModel.STATS_KEY];

  async function data() {
    const d = await chrome.storage.local.get(KEYS).catch(() => ({}));
    return { plans: M.normalize(d[M.KEY]), queue: d[ListenModel.QUEUE_KEY] || [], removed: d[ListenModel.REMOVED_KEY] || [],
      read: d[ReadingStatsModel.READ_KEY] || null, items: d[ReadingStatsModel.LISTEN_ITEMS_KEY] || null, listen: d[ListenModel.STATS_KEY] || null };
  }
  const locked = (fn) => (navigator.locks ? navigator.locks.request("reading-plans", fn) : fn());
  // fn(state) → the new state, or null to leave it as it is. Resolves to the state stored after.
  function mutate(fn) {
    return locked(async () => {
      const d = await chrome.storage.local.get(M.KEY).catch(() => ({}));
      const before = M.normalize(d[M.KEY]);
      const next = await fn(before);
      if (!next) return before;
      await chrome.storage.local.set({ [M.KEY]: M.normalize(next) });
      return M.normalize(next);
    });
  }

  // What a book's plan is worked out from, today.
  function facts(d, item, day = M.dayKey(Date.now())) {
    const weightsById = {};
    for (const q of d.queue) { const w = ListenModel.weightsOf(q); if (w.length) weightsById[q.id] = w; }
    const weights = ListenModel.weightsOf(item);
    weightsById[item.id] = weights;
    const cpm = M.paceOf(ReaderPaceModel.readingPace(d.read, weightsById, item.id));
    const t = ReadingStatsModel.dayTotals({ read: d.read, listen: d.listen, items: d.items }, day).items[item.id];
    const doneMs = t ? (t.read || 0) + (t.listen || 0) : 0;
    const finished = item.status === "done";
    return { day, cpm, doneMs, finished, all: M.total(weights), leftNow: M.charsLeft(weights, item.index || 0, item.charIndex || 0, finished) };
  }
  // Minutes a day if the book were finished by `due` (what Today will show from today on).
  function minutesFor(f, due) {
    const days = M.daysLeft(f.day, due);
    return days < 1 ? null : M.dailyMinutes(M.leftAtDayStart(f.leftNow, f.doneMs, f.cpm, f.all), f.cpm, days);
  }

  // ── The popover ──
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const button = (cls, text, fn) => { const b = el("button", cls, text); b.type = "button"; b.addEventListener("click", fn); return b; };
  let pop = null, anchor = null;
  function close(restore = true) {
    if (!pop) return;
    const had = pop.contains(document.activeElement);
    pop.hidden = true;
    const old = pop;
    pop = null;
    removeEventListener("pointerdown", outside, true);
    removeEventListener("resize", onResize);
    setTimeout(() => old.remove(), 200); // after the fade (the floating layers' --dur-fast)
    if (restore && had && anchor && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  function outside(event) { if (pop && !pop.contains(event.target) && !(anchor && anchor.contains(event.target))) close(false); }
  function onResize() { if (pop) place(); }
  function place() {
    const r = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : { left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 3, bottom: innerHeight / 3 };
    const w = pop.offsetWidth, h = pop.offsetHeight, gap = 6;
    const left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w));
    const below = r.bottom + gap + h <= innerHeight - 8;
    const top = below ? r.bottom + gap : Math.max(8, r.top - gap - h);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  // Opens the popover for a book (a queue item), next to `from`. opts.className: extra classes
  // (the Reader adds reader-floating); opts.onChange(state) after Save or Remove.
  async function open(itemId, from, opts = {}) {
    if (pop && pop.dataset.item === itemId) { close(); return; }
    close(false);
    const d = await data();
    const item = d.queue.find((q) => q.id === itemId);
    if (!item || item.source !== "file") return;
    const f = facts(d, item);
    const plan = d.plans.plans[itemId] || null;
    const frozen = plan && plan.today && plan.today.day === f.day && Number.isFinite(plan.today.minutes) ? plan.today.minutes : null;
    anchor = from || null;
    pop = el("div", `reading-plan-pop${opts.className ? ` ${opts.className}` : ""}`);
    pop.id = "reading-plan-pop";
    pop.dataset.item = itemId;
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", `Reading plan for ${item.title}`);
    pop.hidden = true;
    const head = el("div", "rp-head");
    head.append(el("strong", "", "Reading plan"), el("span", "rp-book", item.title));
    const quick = el("div", "rp-quick");
    quick.setAttribute("role", "group");
    quick.setAttribute("aria-label", "Finish in");
    const date = el("input", "rp-date-input");
    date.type = "date";
    date.min = f.day;
    date.setAttribute("aria-label", "Finish by");
    const dateRow = el("label", "rp-date");
    dateRow.append(el("span", "", "Finish by"), date);
    const about = el("p", "rp-about");
    about.setAttribute("aria-live", "polite");
    const save = button("rp-save", "Save", async () => {
      if (!M.validDay(date.value) || date.value < f.day) { date.focus(); return; }
      const next = await mutate((s) => M.setPlan(s, itemId, date.value, Date.now()));
      close();
      opts.onChange?.(next);
    });
    const remove = button("rp-remove", "Remove plan", async () => {
      const next = await mutate((s) => M.removePlan(s, itemId));
      close();
      opts.onChange?.(next);
    });
    remove.hidden = !plan;
    const picks = M.QUICK.map(([choice, label]) => {
      const b = button("rp-pick", label, () => { date.value = M.quickDue(f.day, choice); update(); });
      b.dataset.choice = choice;
      return b;
    });
    quick.append(...picks);
    function update() {
      const ok = M.validDay(date.value) && date.value >= f.day;
      for (const b of picks) b.setAttribute("aria-pressed", String(ok && M.quickDue(f.day, b.dataset.choice) === date.value));
      // The plan's own date shows today's fixed target (what Today shows); another date, a fresh estimate.
      const minutes = !ok ? null : frozen !== null && date.value === plan.due ? frozen : minutesFor(f, date.value);
      about.textContent = !ok ? "Pick a date from today on" : f.leftNow > 0 ? M.aboutLine(minutes) : "This book is finished";
      save.disabled = !ok || !(f.leftNow > 0);
    }
    date.addEventListener("input", update);
    date.addEventListener("change", update);
    date.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !(event.isComposing || event.keyCode === 229)) { event.preventDefault(); save.click(); }
    });
    date.value = plan && plan.due >= f.day ? plan.due : M.quickDue(f.day, "2weeks");
    const actions = el("div", "rp-actions");
    actions.append(remove, save);
    pop.append(head, quick, dateRow, about, actions);
    pop.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } });
    update();
    document.body.append(pop);
    pop.hidden = false;
    place();
    addEventListener("pointerdown", outside, true);
    addEventListener("resize", onResize);
    (picks.find((b) => b.getAttribute("aria-pressed") === "true") || date).focus({ preventScroll: true });
  }
  const isOpen = () => !!pop;

  return { KEYS, data, mutate, facts, minutesFor, open, close, isOpen };
})();
