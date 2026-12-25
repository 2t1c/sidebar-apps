const test = require("node:test");
const assert = require("node:assert/strict");
const Blocker = require("./focus-blocker-model.js");

test("normalizes pasted web URLs to domain-only entries", () => {
  assert.equal(Blocker.normalizeSite(" https://www.YouTube.com/watch?v=private#part "), "youtube.com");
  assert.equal(Blocker.normalizeSite("*.reddit.com"), "reddit.com");
  assert.equal(Blocker.normalizeSite("news.ycombinator.com:8080/item?id=1"), "news.ycombinator.com");
  assert.equal(Blocker.normalizeSite("https://bücher.example/path"), "xn--bcher-kva.example");
});

test("rejects schemes, credentials, local addresses, and malformed domains", () => {
  for (const value of ["edge://extensions", "chrome://extensions", "file:///tmp/a", "javascript:alert(1)",
    "https://user:pass@example.com", "//example.com", "localhost", "127.0.0.1", "bad host.com",
    "example..com", "-bad.com", "example.c", "https://example.com:999999/"]) {
    assert.equal(Blocker.normalizeSite(value), null, value);
  }
});

test("matches exact domains and subdomains with label boundaries", () => {
  assert.equal(Blocker.matchesHost("youtube.com", "youtube.com"), true);
  assert.equal(Blocker.matchesHost("m.youtube.com", "youtube.com"), true);
  assert.equal(Blocker.matchesHost("evil-youtube.com", "youtube.com"), false);
  assert.equal(Blocker.matchesHost("youtube.com.evil.example", "youtube.com"), false);
  assert.equal(Blocker.matches("https://m.youtube.com/watch?v=1", ["youtube.com"]), true);
  assert.equal(Blocker.matches("https://youtube.com.evil.example/", ["youtube.com"]), false);
  assert.equal(Blocker.matches("edge://extensions", ["youtube.com"]), false);
});

test("only active focus rounds activate configured sites", () => {
  const config = Blocker.normalizeConfig({ sites: ["https://www.youtube.com/watch", "youtube.com", "reddit.com"] });
  assert.deepEqual(config, { enabled: true, sites: ["youtube.com", "reddit.com"] });
  const running = { phase: "focus", focus: { startedAt: 123 } };
  assert.deepEqual(Blocker.blockedSites(config, running), ["youtube.com", "reddit.com"]);
  assert.deepEqual(Blocker.blockedSites({ ...config, enabled: false }, running), []);
  assert.deepEqual(Blocker.blockedSites(config, { phase: "focus", focus: { startedAt: null } }), []);
  assert.deepEqual(Blocker.blockedSites(config, { phase: "break", focus: { startedAt: 123 } }), []);
  assert.deepEqual(Blocker.networkRule(["youtube.com"], 2000), {
    id: 2000,
    priority: 10,
    action: { type: "block" },
    condition: { requestDomains: ["youtube.com"], resourceTypes: ["main_frame", "sub_frame"] }
  });
  assert.equal(Blocker.networkRule([]), null);
});

test("invalid stored entries are ignored and site list has a bounded size", () => {
  const sites = Array.from({ length: 120 }, (_, i) => `site${i}.example`);
  const config = Blocker.normalizeConfig({ enabled: "yes", sites: [...sites, "edge://extensions", "site0.example"] });
  assert.equal(config.sites.length, Blocker.MAX_SITES);
  assert.equal(config.sites[0], "site0.example");
  assert.equal(config.sites.at(-1), "site99.example");
});
