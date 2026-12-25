// Reader: ⋯ › Reading plan… opens the plan popover (reading-plan-ui.js) for the book that's open.
// Books only (My books items), not web articles, and not in Research panes. The row reads
// "Reading plan · finish by Dec 3" once the book has a plan. Uses window.ReaderHost.
(() => {
  const host = window.ReaderHost, M = ReadingPlanModel;
  if (!host || !host.itemId || new URLSearchParams(location.search).has("pane")) return;
  const ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/></svg>';
  const row = document.createElement("button");
  row.type = "button";
  row.id = "reader-plan-toggle";
  row.className = "reader-icon reader-more-item";
  row.innerHTML = ICON;
  row.hidden = true;
  row.setAttribute("aria-label", "Reading plan…");
  const help = document.querySelector("#reader-help-toggle");
  if (help) help.before(row);
  // The menu closes on the click (reader.js); the popover opens under ⋯.
  row.addEventListener("click", () => ReadingPlanUI.open(host.itemId, document.querySelector("#reader-more-toggle"), { className: "reader-floating", onChange: label }));
  function label(state) {
    const plan = state && state.plans[host.itemId];
    row.setAttribute("aria-label", plan ? `Reading plan · finish by ${M.dueLabel(plan.due, M.dayKey(Date.now()))}` : "Reading plan…");
  }
  Promise.resolve(host.ready).then(async () => {
    if (!host.item || host.item.source !== "file") return;
    row.hidden = false;
    label((await ReadingPlanUI.data()).plans);
  }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes[M.KEY] && !row.hidden) label(M.normalize(changes[M.KEY].newValue)); });
})();
