const test = require("node:test");
const assert = require("node:assert/strict");
const Sites = require("./focus-site-model.js");

const at = (day, hour, minute, second = 0) => new Date(2026, 8, day, hour, minute, second).getTime();

test("stores only a normalized hostname from a normal web tab", () => {
  assert.equal(Sites.siteFromTab({ url: "https://www.Notion.so/Private/Page?secret=1", incognito: false }), "notion.so");
  assert.equal(Sites.siteFromTab({ url: "http://example.com:8080/p#fragment", incognito: false }), "example.com");
  assert.equal(Sites.siteFromTab({ url: "edge://extensions", incognito: false }), null);
  assert.equal(Sites.siteFromTab({ url: "https://private.example/", incognito: true }), null);
});

test("switching sites commits only prior foreground time, and pause closes it", () => {
  const first = { site: "notion.so", tabId: 1, windowId: 2 };
  const second = { site: "example.com", tabId: 3, windowId: 2 };
  let state = Sites.advance(Sites.empty(), first, at(27, 9, 0));
  assert.equal(Object.keys(state.days).length, 0);
  state = Sites.advance(state, second, at(27, 9, 1));
  state = Sites.advance(state, null, at(27, 9, 1, 30));
  assert.equal(state.days["2026-09-27"]["notion.so"], 60_000);
  assert.equal(state.days["2026-09-27"]["example.com"], 30_000);
  assert.equal(state.active, null);
  assert.equal(JSON.stringify(state).includes("/Private/Page"), false);
});

test("midnight splits site duration into local-day buckets", () => {
  const site = { site: "example.com", tabId: 1, windowId: 2 };
  let state = Sites.advance(Sites.empty(), site, at(27, 23, 59, 30));
  state = Sites.advance(state, null, at(28, 0, 0, 30));
  assert.equal(state.days["2026-09-27"]["example.com"], 30_000);
  assert.equal(state.days["2026-09-28"]["example.com"], 30_000);
});

test("sleep or suspended worker cannot attribute hours to the last site", () => {
  const site = { site: "example.com", tabId: 1, windowId: 2 };
  let state = Sites.advance(Sites.empty(), site, at(27, 9, 0));
  state = Sites.advance(state, null, at(27, 12, 0));
  assert.equal(state.days["2026-09-27"]["example.com"], Sites.MAX_GAP_MS);
});

test("old daily totals are pruned while current data remains", () => {
  let state = Sites.empty();
  state.days["2026-01-01"] = { "old.example": 1000 };
  state.days["2026-09-26"] = { "recent.example": 2000 };
  state = Sites.advance(state, null, at(27, 9, 0));
  assert.equal(state.days["2026-01-01"], undefined);
  assert.equal(state.days["2026-09-26"]["recent.example"], 2000);
});

test("malformed persisted values do not enter totals", () => {
  const state = Sites.normalize({ days: { "2026-09-27": { "site.example": 1000, "bad/path": 500, "negative.example": -1 } },
    active: { site: "bad/path", startedAt: 100, tabId: 1, windowId: 2 } });
  assert.deepEqual(state.days["2026-09-27"], { "site.example": 1000 });
  assert.equal(state.active, null);
});
