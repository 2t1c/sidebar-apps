// Local-only website time totals for the Focus timer. The caller supplies the
// currently visible tab and timestamps; only its hostname is ever persisted.
const FocusSiteModel = (() => {
  const VERSION = 1;
  const KEEP_DAYS = 90;
  const MAX_GAP_MS = 90_000;
  const dayKey = (time) => {
    const date = new Date(time);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  const validTime = (value) => Number.isFinite(value) && value >= 0;
  const validHost = (value) => typeof value === "string" && value.length > 0 && value.length <= 253 &&
    !/[\s/?#@]/.test(value) && value !== "__proto__" && value !== "constructor" && value !== "prototype";
  const empty = () => ({ version: VERSION, days: {}, active: null });

  function normalize(input) {
    const state = empty();
    if (!input || typeof input !== "object") return state;
    if (input.days && typeof input.days === "object") {
      for (const [day, sites] of Object.entries(input.days)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !sites || typeof sites !== "object") continue;
        const safeSites = {};
        for (const [site, ms] of Object.entries(sites)) {
          if (validHost(site) && validTime(ms)) safeSites[site] = ms;
        }
        if (Object.keys(safeSites).length) state.days[day] = safeSites;
      }
    }
    const active = input.active;
    if (active && validHost(active.site) && validTime(active.startedAt) &&
      Number.isInteger(active.tabId) && Number.isInteger(active.windowId)) {
      state.active = { site: active.site, startedAt: active.startedAt, tabId: active.tabId, windowId: active.windowId };
    }
    return state;
  }

  function siteFromTab(tab) {
    if (!tab || tab.incognito || typeof tab.url !== "string") return null;
    try {
      const url = new URL(tab.url);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      const site = url.hostname.toLowerCase().replace(/^www\./, "");
      return validHost(site) ? site : null;
    } catch { return null; }
  }

  function addInterval(state, site, start, end) {
    while (start < end) {
      const date = new Date(start);
      const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
      const stop = Math.min(end, midnight);
      const day = dayKey(start);
      const sites = state.days[day] || (state.days[day] = {});
      sites[site] = (Object.hasOwn(sites, site) ? sites[site] : 0) + stop - start;
      start = stop;
    }
  }

  function prune(state, now) {
    const cutoff = new Date(now);
    cutoff.setHours(0, 0, 0, 0);
    cutoff.setDate(cutoff.getDate() - KEEP_DAYS + 1);
    const oldest = dayKey(cutoff.getTime());
    for (const day of Object.keys(state.days)) {
      if (day < oldest) delete state.days[day];
    }
  }

  // Every foreground event settles the previous interval, then starts a new
  // one. The cap prevents a suspended service worker or sleeping Mac from
  // attributing hours of unobserved time to the last tab.
  function advance(input, next, now, maxGapMs = MAX_GAP_MS) {
    const state = normalize(input);
    if (state.active && validTime(now) && now >= state.active.startedAt) {
      addInterval(state, state.active.site, state.active.startedAt,
        Math.min(now, state.active.startedAt + maxGapMs));
    }
    state.active = next && validHost(next.site) &&
      Number.isInteger(next.tabId) && Number.isInteger(next.windowId) && validTime(now)
      ? { site: next.site, startedAt: now, tabId: next.tabId, windowId: next.windowId }
      : null;
    if (validTime(now)) prune(state, now);
    return state;
  }

  return { empty, normalize, siteFromTab, advance, dayKey, MAX_GAP_MS };
})();
if (typeof module !== "undefined") module.exports = FocusSiteModel;
