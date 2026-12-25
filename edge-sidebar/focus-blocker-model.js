// Domain-only configuration for the Focus distraction blocker. No browsing
// history, paths, or page titles are stored here.
const FocusBlockerModel = (() => {
  const MAX_SITES = 100;

  function normalizeSite(input) {
    if (typeof input !== "string") return null;
    let value = input.trim();
    if (!value || /\s/.test(value) || value.startsWith("//")) return null;
    if (value.startsWith("*.")) value = value.slice(2);
    // Accept pasted page URLs as well as bare hostnames and paths. Reject every
    // non-web scheme instead of turning it into a misleading hostname.
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^https?:\/\//i.test(value) &&
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,}:\d+(?:\/|$)/i.test(value)) return null;
    let url;
    try { url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`); }
    catch { return null; }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
    if (hostname.length > 253 || hostname === "localhost" || !hostname.includes(".") ||
      /^\d+(?:\.\d+){3}$/.test(hostname)) return null;
    const labels = hostname.split(".");
    if (labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
    if (labels.at(-1).length < 2) return null;
    return hostname;
  }

  function normalizeConfig(input) {
    const sites = [];
    const seen = new Set();
    for (const entry of Array.isArray(input?.sites) ? input.sites : []) {
      const site = normalizeSite(entry);
      if (!site || seen.has(site)) continue;
      sites.push(site);
      seen.add(site);
      if (sites.length === MAX_SITES) break;
    }
    return { enabled: input?.enabled !== false, sites };
  }

  function matchesHost(hostname, site) {
    const host = normalizeSite(hostname);
    const target = normalizeSite(site);
    return !!(host && target && (host === target || host.endsWith(`.${target}`)));
  }

  function matches(urlOrHost, sites) {
    const host = normalizeSite(urlOrHost);
    return !!(host && Array.isArray(sites) && sites.some((site) => matchesHost(host, site)));
  }

  function isRunning(focusState) {
    return focusState?.phase === "focus" &&
      Number.isFinite(focusState.focus?.startedAt) && focusState.focus.startedAt >= 0;
  }

  function blockedSites(config, focusState) {
    const normalized = normalizeConfig(config);
    return normalized.enabled && isRunning(focusState) ? normalized.sites : [];
  }

  function networkRule(sites, id = 2000) {
    return sites.length ? {
      id,
      priority: 10,
      action: { type: "block" },
      condition: { requestDomains: sites, resourceTypes: ["main_frame", "sub_frame"] }
    } : null;
  }

  return { MAX_SITES, normalizeSite, normalizeConfig, matchesHost, matches, isRunning, blockedSites, networkRule };
})();
if (typeof module !== "undefined") module.exports = FocusBlockerModel;
