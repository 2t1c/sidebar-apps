// Tidy tabs: group loose tabs by site, undo, close duplicates.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// ══ Tidy tabs ═════════════════════════════════════════════════════════════
// One click: group this window's loose tabs by site (Google, YouTube, X…),
// line the one-offs up after them, and offer to close exact duplicates.
// Pinned tabs and groups you made yourself are left alone. Undoable.
const SITE_NAMES = {
  "google.com": "Google", "youtube.com": "YouTube", "x.com": "X", "twitter.com": "X",
  "typefully.com": "Typefully", "claude.ai": "Claude", "anthropic.com": "Anthropic",
  "chatgpt.com": "ChatGPT", "openai.com": "OpenAI", "notion.so": "Notion",
  "pinterest.com": "Pinterest", "instagram.com": "Instagram", "facebook.com": "Facebook",
  "messenger.com": "Messenger", "github.com": "GitHub", "airtable.com": "Airtable",
  "linkedin.com": "LinkedIn", "reddit.com": "Reddit", "amazon.com": "Amazon",
  "stripe.com": "Stripe", "gumroad.com": "Gumroad",
  "canva.com": "Canva", "railway.app": "Railway", "vercel.com": "Vercel"
};
const SITE_COLORS = {
  Google: "blue", YouTube: "red", X: "grey", Typefully: "blue", Claude: "orange",
  Anthropic: "orange", ChatGPT: "green", OpenAI: "green", Notion: "grey", Pinterest: "red",
  Instagram: "pink", Facebook: "blue", Messenger: "purple", GitHub: "purple",
  Airtable: "yellow", LinkedIn: "blue", Reddit: "orange", Amazon: "yellow",
  Stripe: "purple", Canva: "cyan"
};
const GROUP_COLORS = ["blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange", "grey"];
let tidyUndo = null;

function tabUrl(t) { return t.url || t.pendingUrl || ""; }

function siteKeyOf(url) {
  let h;
  try { h = new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return null; }
  const p = h.split(".");
  if (p.length <= 2) return h;
  const two = p.slice(-2).join(".");
  if (/^(co|com|org|net|gov|edu|ac)\.[a-z]{2}$/.test(two)) return p.slice(-3).join(".");
  return two;
}

function siteName(key) {
  if (SITE_NAMES[key]) return SITE_NAMES[key];
  const base = key.split(".")[0];
  return base.charAt(0).toUpperCase() + base.slice(1);
}

function siteColor(name) {
  return SITE_COLORS[name] || GROUP_COLORS[hueForName(name) % GROUP_COLORS.length];
}

async function tidyTabs() {
  let win, tabs;
  try {
    win = await chrome.windows.getCurrent();
    tabs = await chrome.tabs.query({ windowId: win.id });
  } catch { toast("Couldn't read your tabs"); return; }

  const loose = tabs
    .filter((t) => !t.pinned && (t.groupId === undefined || t.groupId === -1) && /^https?:/.test(tabUrl(t)))
    .sort((a, b) => a.index - b.index);

  // Exact duplicates across the window — keep the active copy, else the first
  const seen = new Set();
  const dups = [];
  [...tabs]
    .sort((a, b) => (Number(b.active) - Number(a.active)) || (a.index - b.index))
    .forEach((t) => {
      const u = tabUrl(t).replace(/#.*$/, "");
      if (!/^https?:/.test(u)) return;
      if (seen.has(u)) { if (!t.pinned) dups.push(t); } else seen.add(u);
    });

  if (loose.length < 2 && !dups.length) { toast("Already tidy ✓"); return; }

  let groupCount = 0, groupedTabs = 0;
  const snapshot = loose.map((t) => ({ id: t.id, index: t.index }));
  if (loose.length >= 2) {
    const byKey = new Map();
    const order = [];
    for (const t of loose) {
      const k = siteKeyOf(tabUrl(t));
      if (!k) continue;
      if (!byKey.has(k)) { byKey.set(k, []); order.push(k); }
      byKey.get(k).push(t);
    }
    const canGroup = !!(chrome.tabs.group && chrome.tabGroups);
    let existing = [];
    if (canGroup) { try { existing = await chrome.tabGroups.query({ windowId: win.id }); } catch {} }
    try {
      for (const k of order.filter((key) => byKey.get(key).length >= 2)) {
        const ids = byKey.get(k).map((t) => t.id);
        await chrome.tabs.move(ids, { index: -1 });
        if (!canGroup) continue;
        const name = siteName(k);
        const reuse = existing.find((g) => g.title === name);
        const gid = reuse
          ? await chrome.tabs.group({ groupId: reuse.id, tabIds: ids })
          : await chrome.tabs.group({ tabIds: ids, createProperties: { windowId: win.id } });
        if (!reuse) await chrome.tabGroups.update(gid, { title: name, color: siteColor(name), collapsed: false });
        groupCount++;
        groupedTabs += ids.length;
      }
      for (const k of order.filter((key) => byKey.get(key).length === 1).sort()) {
        await chrome.tabs.move(byKey.get(k).map((t) => t.id), { index: -1 });
      }
    } catch (err) {
      console.error("tidy failed", err);
    }
    tidyUndo = snapshot;
  }

  const actions = [];
  if (loose.length >= 2) actions.push({ label: "Undo", run: undoTidy });
  if (dups.length) {
    actions.push({ label: "Close " + dups.length + " duplicate" + (dups.length > 1 ? "s" : ""),
                   run: () => closeDuplicates(dups) });
  }
  const msg = groupCount
    ? "Grouped " + groupedTabs + " tabs into " + groupCount + " group" + (groupCount > 1 ? "s" : "")
    : loose.length >= 2
      ? "Sorted tabs by site"
      : dups.length + " duplicate tab" + (dups.length > 1 ? "s" : "") + " found";
  toast(msg, actions, 10000);
}

async function undoTidy() {
  const snap = tidyUndo;
  tidyUndo = null;
  if (!snap) return;
  const ids = snap.map((s) => s.id);
  if (chrome.tabs.ungroup) {
    try { await chrome.tabs.ungroup(ids); }
    catch { for (const id of ids) { try { await chrome.tabs.ungroup(id); } catch {} } }
  }
  for (const s of [...snap].sort((a, b) => a.index - b.index)) {
    try { await chrome.tabs.move(s.id, { index: s.index }); } catch {}
  }
  toast("Tabs put back");
}

async function closeDuplicates(dups) {
  const info = dups.map((t) => ({ url: tabUrl(t), index: t.index, windowId: t.windowId }));
  try { await chrome.tabs.remove(dups.map((t) => t.id)); } catch {}
  toast("Closed " + dups.length + " duplicate" + (dups.length > 1 ? "s" : ""), [{
    label: "Undo",
    run: async () => {
      for (const i of info.sort((a, b) => a.index - b.index)) {
        try { await chrome.tabs.create({ windowId: i.windowId, url: i.url, index: i.index, active: false }); } catch {}
      }
      toast("Reopened");
    }
  }], 8000);
}

tidyBtn.addEventListener("click", tidyTabs);
