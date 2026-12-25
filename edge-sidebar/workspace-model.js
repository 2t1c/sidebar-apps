// Pure logic for Workspaces: a saved set of tabs per project that a window can switch between.
// Shared by workspaces.js (worker), panel/workspaces.js and tests.
const WorkspaceModel = (() => {
  const STORE_KEY = "workspaces_v1";
  const BINDINGS_KEY = "workspace_bindings_v1";   // storage.session: windowId → workspaceId
  const COLORS = ["amber", "green", "blue", "violet", "rose", "grey"];
  const GROUP_COLORS = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"];
  const MAX_TABS = 500;
  const MAX_NAME = 60;
  const MAX_TITLE = 300;
  // Second-level labels that aren't the site's name (bbc.co.uk → "Bbc", not "Co").
  const GENERIC_SLD = new Set(["co", "com", "org", "net", "gov", "ac", "edu"]);

  const keepUrl = (url) => typeof url === "string" && /^(https?|file):\/\//i.test(url);
  const cleanName = (name) => String(name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  const num = (value) => (Number.isFinite(value) && value > 0 ? value : null);

  function cleanGroup(group) {
    if (!group || typeof group !== "object") return null;
    return { title: String(group.title ?? "").slice(0, MAX_TITLE), color: GROUP_COLORS.includes(group.color) ? group.color : "grey" };
  }

  // Window tabs (chrome.tabs objects) → stored tabs, in strip order. Only web and file pages are kept.
  // A tab that hasn't loaded yet (title = its URL) keeps the title saved before for that URL.
  function snapshot(tabs, groups = [], previous = []) {
    const groupsById = new Map((groups || []).map((g) => [g.id, g]));
    const oldTitles = new Map();
    for (const t of previous || []) if (t && t.title && !oldTitles.has(t.url)) oldTitles.set(t.url, t.title);
    const out = [];
    for (const tab of [...(tabs || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
      const url = tab.url || tab.pendingUrl || "";
      if (!keepUrl(url)) continue;
      let title = String(tab.title || "").trim();
      if (!title || title === url || title === url.replace(/^\w+:\/\//, "")) title = oldTitles.get(url) || title || url;
      const entry = { url, title: title.slice(0, MAX_TITLE), pinned: !!tab.pinned };
      const group = !tab.pinned && tab.groupId > -1 ? cleanGroup(groupsById.get(tab.groupId)) : null;
      if (group) entry.group = group;
      if (tab.active) entry.active = true;
      out.push(entry);
      if (out.length >= MAX_TABS) break;
    }
    return out;
  }

  // The short name of the site a URL belongs to: docs.google.com → "Google", a file → "Files".
  function siteLabel(url) {
    let u;
    try { u = new URL(url); } catch { return ""; }
    if (u.protocol === "file:") return "Files";
    const host = u.hostname.replace(/^www\./, "");
    if (!host) return "";
    if (host === "localhost") return "Localhost";
    if (/^\d+(\.\d+){3}$/.test(host) || host.includes(":")) return host;
    const parts = host.split(".");
    let label = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
    if (parts.length >= 3 && GENERIC_SLD.has(label)) label = parts[parts.length - 3];
    return label.charAt(0).toUpperCase() + label.slice(1);
  }

  function uniqueName(name, existing = []) {
    const base = cleanName(name) || "Workspace";
    const taken = new Set(existing.map((n) => String(n).toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
  }

  // Named after the window's most common site (ties go to the one that comes first).
  function defaultName(tabs, existing = []) {
    const counts = new Map();
    for (const tab of tabs || []) {
      const label = siteLabel(tab && tab.url);
      if (label) counts.set(label, (counts.get(label) || 0) + 1);
    }
    let best = "";
    for (const [label, count] of counts) if (!best || count > counts.get(best)) best = label;
    return uniqueName(best || "Workspace", existing);
  }

  function nextColor(list = []) {
    const used = new Set(list.map((w) => w.color));
    return COLORS.find((c) => !used.has(c)) || COLORS[list.length % COLORS.length];
  }

  const newId = (now = Date.now(), rand = Math.random) => `ws-${now.toString(36)}-${rand().toString(36).slice(2, 8)}`;

  function createWorkspace({ id, name, color, tabs, now }) {
    return { id, name: cleanName(name) || "Workspace", color: COLORS.includes(color) ? color : COLORS[0],
      tabs: (tabs || []).slice(0, MAX_TABS), createdAt: now, updatedAt: now, lastOpenedAt: now };
  }

  // How to open a workspace's tabs: pinned tabs first, grouped tabs in runs, and which one to show.
  function restorePlan(tabs) {
    const clean = (tabs || []).filter((t) => t && keepUrl(t.url));
    const ordered = [...clean.filter((t) => t.pinned), ...clean.filter((t) => !t.pinned)];
    const groups = [];
    let prev = null;
    const items = ordered.map((tab, index) => {
      let group = null;
      if (!tab.pinned && tab.group) {
        const g = cleanGroup(tab.group);
        const continues = prev && !prev.pinned && prev.group && prev.group.title === g.title && prev.group.color === g.color;
        if (!continues) groups.push({ ...g, tabs: [] });
        group = groups.length - 1;
        groups[group].tabs.push(index);
      }
      prev = tab;
      return { url: tab.url, pinned: !!tab.pinned, group };
    });
    let active = ordered.findIndex((t) => t.active);
    if (active < 0) active = ordered.findIndex((t) => !t.pinned);
    if (active < 0) active = ordered.length ? 0 : -1;
    return { tabs: items, groups, active };
  }

  const tabKey = (t) => [t.url, t.title, !!t.pinned, !!t.active, t.group ? `${t.group.title}\u0000${t.group.color}` : ""];
  function sameTabs(a = [], b = []) {
    if (a.length !== b.length) return false;
    return a.every((t, i) => JSON.stringify(tabKey(t)) === JSON.stringify(tabKey(b[i])));
  }

  // The workspace with the window's new tabs, or null when nothing changed. An empty window never
  // overwrites a workspace (that's a window closing, not a choice).
  function autosave(workspace, tabs, now) {
    if (!workspace || !tabs || !tabs.length || sameTabs(workspace.tabs, tabs)) return null;
    return { ...workspace, tabs, updatedAt: now };
  }

  function cleanTab(tab) {
    if (!tab || !keepUrl(tab.url)) return null;
    const out = { url: tab.url, title: String(tab.title ?? "").slice(0, MAX_TITLE) || tab.url, pinned: !!tab.pinned };
    const group = !out.pinned ? cleanGroup(tab.group) : null;
    if (group) out.group = group;
    if (tab.active === true) out.active = true;
    return out;
  }

  // Stored data → a clean list: bad entries dropped, ids unique, one active tab at most.
  function validate(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const w of raw) {
      if (!w || typeof w !== "object" || typeof w.id !== "string" || !w.id || seen.has(w.id)) continue;
      seen.add(w.id);
      const tabs = (Array.isArray(w.tabs) ? w.tabs : []).map(cleanTab).filter(Boolean).slice(0, MAX_TABS);
      let activeSeen = false;
      for (const t of tabs) if (t.active) { if (activeSeen) delete t.active; activeSeen = true; }
      const createdAt = num(w.createdAt) || num(w.updatedAt) || Date.now();
      out.push({ id: w.id.slice(0, 64), name: cleanName(w.name) || "Workspace",
        color: COLORS.includes(w.color) ? w.color : COLORS[out.length % COLORS.length],
        tabs, createdAt, updatedAt: num(w.updatedAt) || createdAt, lastOpenedAt: num(w.lastOpenedAt) });
    }
    return out;
  }

  function validateBindings(raw) {
    const out = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [windowId, id] of Object.entries(raw)) if (/^\d+$/.test(windowId) && typeof id === "string" && id) out[windowId] = id;
    return out;
  }

  // Bind a window to a workspace; a workspace lives in one window at a time.
  function bind(bindings, windowId, id) {
    const out = {};
    for (const [w, ws] of Object.entries(bindings || {})) if (ws !== id && w !== String(windowId)) out[w] = ws;
    if (id) out[String(windowId)] = id;
    return out;
  }
  const unbindWorkspace = (bindings, id) => Object.fromEntries(Object.entries(bindings || {}).filter(([, ws]) => ws !== id));
  const windowsFor = (bindings, id) => Object.entries(bindings || {}).filter(([, ws]) => ws === id).map(([w]) => Number(w));

  function relativeTime(then, now = Date.now()) {
    if (!Number.isFinite(then) || then <= 0) return "";
    const minutes = Math.floor(Math.max(0, now - then) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days === 1) return "yesterday";
    if (days < 7) return `${days}d ago`;
    if (days < 30) return `${Math.floor(days / 7)}w ago`;
    if (days < 365) return `${Math.floor(days / 30)}mo ago`;
    return `${Math.floor(days / 365)}y ago`;
  }

  const tabCount = (n) => `${n} tab${n === 1 ? "" : "s"}`;
  function metaLabel(workspace, now = Date.now(), here = false) {
    const count = tabCount(workspace.tabs.length);
    if (here) return `${count} · this window`;
    if (workspace.lastOpenedAt) return `${count} · opened ${relativeTime(workspace.lastOpenedAt, now)}`;
    return `${count} · saved ${relativeTime(workspace.createdAt, now)}`;
  }

  return { STORE_KEY, BINDINGS_KEY, COLORS, GROUP_COLORS, MAX_TABS, MAX_NAME, keepUrl, cleanName, snapshot, siteLabel,
    uniqueName, defaultName, nextColor, newId, createWorkspace, restorePlan, sameTabs, autosave, validate, validateBindings,
    bind, unbindWorkspace, windowsFor, relativeTime, tabCount, metaLabel };
})();
if (typeof module !== "undefined") module.exports = WorkspaceModel;
