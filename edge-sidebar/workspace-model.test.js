const test = require("node:test");
const assert = require("node:assert/strict");
const W = require("./workspace-model.js");

const tab = (index, url, extra = {}) => ({ id: 100 + index, index, url, title: `T${index}`, pinned: false, groupId: -1, active: false, ...extra });

test("snapshot keeps web and file pages in strip order, with pins, groups and the active tab", () => {
  const tabs = [
    tab(2, "https://b.com/", { groupId: 7, active: true }),
    tab(0, "https://a.com/", { pinned: true }),
    tab(1, "edge://settings/"),
    tab(3, "file:///Users/me/notes.txt"),
    tab(4, "chrome-extension://abc/sidepanel.html"),
    tab(5, "", { pendingUrl: "https://c.com/" }),
  ];
  const snap = W.snapshot(tabs, [{ id: 7, title: "Research", color: "blue" }]);
  assert.deepEqual(snap, [
    { url: "https://a.com/", title: "T0", pinned: true },
    { url: "https://b.com/", title: "T2", pinned: false, group: { title: "Research", color: "blue" }, active: true },
    { url: "file:///Users/me/notes.txt", title: "T3", pinned: false },
    { url: "https://c.com/", title: "T5", pinned: false },
  ]);
});

test("snapshot keeps the saved title for a tab that hasn't loaded yet", () => {
  const previous = [{ url: "https://a.com/x", title: "Real title", pinned: false }];
  const snap = W.snapshot([tab(0, "https://a.com/x", { title: "a.com/x" }), tab(1, "https://n.com/", { title: "" })], [], previous);
  assert.equal(snap[0].title, "Real title");
  assert.equal(snap[1].title, "https://n.com/");
});

test("snapshot ignores groups on pinned tabs and unknown group colours", () => {
  const snap = W.snapshot([tab(0, "https://a.com/", { pinned: true, groupId: 1 }), tab(1, "https://b.com/", { groupId: 1 })], [{ id: 1, title: "G", color: "neon" }]);
  assert.equal(snap[0].group, undefined);
  assert.deepEqual(snap[1].group, { title: "G", color: "grey" });
});

test("keepUrl allows only http(s) and file", () => {
  assert.ok(W.keepUrl("https://x.com") && W.keepUrl("http://x.com") && W.keepUrl("file:///a"));
  for (const bad of ["edge://newtab/", "chrome://extensions", "about:blank", "javascript:alert(1)", "data:text/html,x", "", null]) assert.ok(!W.keepUrl(bad), bad);
});

test("site labels and default names come from the most common site", () => {
  assert.equal(W.siteLabel("https://docs.google.com/a"), "Google");
  assert.equal(W.siteLabel("https://www.bbc.co.uk/news"), "Bbc");
  assert.equal(W.siteLabel("file:///tmp/x"), "Files");
  assert.equal(W.siteLabel("http://localhost:3000/"), "Localhost");
  assert.equal(W.siteLabel("http://127.0.0.1:8791/a"), "127.0.0.1");
  assert.equal(W.siteLabel("not a url"), "");
  const tabs = ["https://airtable.com/1", "https://github.com/a", "https://airtable.com/2", "https://github.com/b", "https://airtable.com/3"].map((url) => ({ url }));
  assert.equal(W.defaultName(tabs), "Airtable");
  assert.equal(W.defaultName(tabs, ["airtable", "Airtable 2"]), "Airtable 3");
  assert.equal(W.defaultName([{ url: "https://x.com/" }, { url: "https://typefully.com/" }]), "X", "ties go to the first site");
  assert.equal(W.defaultName([]), "Workspace");
});

test("new workspaces get an unused colour, then colours repeat", () => {
  assert.equal(W.nextColor([]), W.COLORS[0]);
  assert.equal(W.nextColor([{ color: W.COLORS[0] }, { color: W.COLORS[2] }]), W.COLORS[1]);
  const full = W.COLORS.map((color) => ({ color }));
  assert.equal(W.nextColor(full), W.COLORS[0]);
  assert.match(W.newId(1700000000000, () => 0.123456), /^ws-[a-z0-9]+-[a-z0-9]+$/);
});

test("restore plan puts pinned tabs first, groups runs of tabs and picks the active one", () => {
  const plan = W.restorePlan([
    { url: "https://a.com/", pinned: false },
    { url: "https://p.com/", pinned: true },
    { url: "https://b.com/", group: { title: "R", color: "blue" } },
    { url: "https://c.com/", group: { title: "R", color: "blue" }, active: true },
    { url: "https://d.com/" },
    { url: "https://e.com/", group: { title: "R", color: "blue" } },
    { url: "edge://newtab/" },
  ]);
  assert.deepEqual(plan.tabs.map((t) => [t.url.slice(8, 9), t.pinned, t.group]),
    [["p", true, null], ["a", false, null], ["b", false, 0], ["c", false, 0], ["d", false, null], ["e", false, 1]]);
  assert.deepEqual(plan.groups, [{ title: "R", color: "blue", tabs: [2, 3] }, { title: "R", color: "blue", tabs: [5] }]);
  assert.equal(plan.active, 3);
});

test("restore plan without an active tab shows the first unpinned one", () => {
  assert.equal(W.restorePlan([{ url: "https://p.com/", pinned: true }, { url: "https://a.com/" }]).active, 1);
  assert.equal(W.restorePlan([{ url: "https://p.com/", pinned: true }]).active, 0);
  assert.equal(W.restorePlan([]).active, -1);
});

test("auto-save skips writes when nothing changed and never saves an empty window", () => {
  const ws = W.createWorkspace({ id: "w1", name: "P", color: "blue", tabs: [{ url: "https://a.com/", title: "A", pinned: false }], now: 1 });
  assert.equal(W.autosave(ws, [{ url: "https://a.com/", title: "A", pinned: false }], 5), null);
  assert.equal(W.autosave(ws, [], 5), null);
  const moved = W.autosave(ws, [{ url: "https://a.com/", title: "A", pinned: true }], 5);
  assert.equal(moved.updatedAt, 5);
  assert.equal(moved.tabs[0].pinned, true);
  assert.ok(W.autosave(ws, [{ url: "https://a.com/", title: "A", pinned: false, active: true }], 5), "a different active tab is a change");
  assert.ok(W.autosave(ws, [{ url: "https://a.com/", title: "A", pinned: false, group: { title: "", color: "red" } }], 5));
});

test("validate cleans stored data", () => {
  const list = W.validate([
    null, "x", { id: "" }, { name: "no id" },
    { id: "a", name: "  Project   Infinity ", color: "teal", tabs: [{ url: "https://a.com/", active: true }, { url: "edge://x" }, { url: "https://b.com/", active: true, pinned: true, group: { title: "G", color: "red" } }], createdAt: 10, updatedAt: "bad" },
    { id: "a", name: "duplicate" },
    { id: "b", name: "x".repeat(200), color: "rose", tabs: "nope", createdAt: 5, updatedAt: 6, lastOpenedAt: 7 },
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, "Project Infinity");
  assert.ok(W.COLORS.includes(list[0].color));
  assert.deepEqual(list[0].tabs, [{ url: "https://a.com/", title: "https://a.com/", pinned: false, active: true }, { url: "https://b.com/", title: "https://b.com/", pinned: true }]);
  assert.equal(list[0].updatedAt, 10);
  assert.equal(list[0].lastOpenedAt, null);
  assert.equal(list[1].name.length, W.MAX_NAME);
  assert.deepEqual([list[1].color, list[1].tabs, list[1].lastOpenedAt], ["rose", [], 7]);
  assert.deepEqual(W.validate({}), []);
});

test("bindings: one window per workspace, cleanup by workspace", () => {
  assert.deepEqual(W.validateBindings({ 12: "a", x: "b", 13: 5, 14: "" }), { 12: "a" });
  assert.deepEqual(W.validateBindings([1]), {});
  let b = W.bind({}, 1, "a");
  b = W.bind(b, 2, "b");
  assert.deepEqual(b, { 1: "a", 2: "b" });
  assert.deepEqual(W.bind(b, 3, "a"), { 2: "b", 3: "a" }, "binding a workspace to a new window frees the old one");
  assert.deepEqual(W.bind(b, 1, "b"), { 1: "b" });
  assert.deepEqual(W.bind(b, 1, null), { 2: "b" });
  assert.deepEqual(W.unbindWorkspace(b, "a"), { 2: "b" });
  assert.deepEqual(W.windowsFor({ 1: "a", 2: "b", 5: "a" }, "a"), [1, 5]);
});

test("relative time labels", () => {
  const now = 1_000_000_000_000;
  const ago = (ms) => W.relativeTime(now - ms, now);
  assert.equal(ago(10_000), "just now");
  assert.equal(ago(5 * 60_000), "5m ago");
  assert.equal(ago(2 * 3_600_000), "2h ago");
  assert.equal(ago(30 * 3_600_000), "yesterday");
  assert.equal(ago(3 * 86_400_000), "3d ago");
  assert.equal(ago(15 * 86_400_000), "2w ago");
  assert.equal(ago(70 * 86_400_000), "2mo ago");
  assert.equal(ago(800 * 86_400_000), "2y ago");
  assert.equal(W.relativeTime(null, now), "");
  assert.equal(W.relativeTime(now + 5000, now), "just now", "clock skew never shows the future");
});

test("row meta line", () => {
  const now = 10 * 3_600_000;
  const ws = { tabs: [{}, {}], createdAt: now - 3_600_000, lastOpenedAt: null };
  assert.equal(W.metaLabel(ws, now), "2 tabs · saved 1h ago");
  assert.equal(W.metaLabel({ ...ws, lastOpenedAt: now - 2 * 3_600_000 }, now), "2 tabs · opened 2h ago");
  assert.equal(W.metaLabel({ ...ws, tabs: [{}] }, now, true), "1 tab · this window");
});
