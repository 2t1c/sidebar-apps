const test = require("node:test");
const assert = require("node:assert/strict");
const Store = require("./focus-blocker-store.js");

test("add, remove, and toggle normalize domains without replacing other sites", () => {
  let config = Store.apply(undefined, { op: "add", site: "https://www.YouTube.com/watch?v=1" });
  config = Store.apply(config, { op: "add", site: "reddit.com" });
  config = Store.apply(config, { op: "add", site: "youtube.com" });
  assert.deepEqual(config, { enabled: true, sites: ["youtube.com", "reddit.com"] });
  config = Store.apply(config, { op: "enabled", enabled: false });
  config = Store.apply(config, { op: "remove", site: "https://m.youtube.com/" });
  assert.deepEqual(config, { enabled: false, sites: ["youtube.com", "reddit.com"] });
  config = Store.apply(config, { op: "remove", site: "www.youtube.com" });
  assert.deepEqual(config, { enabled: false, sites: ["reddit.com"] });
});

test("invalid mutations are rejected without changing persisted config", () => {
  const prior = { enabled: true, sites: ["example.com"] };
  assert.throws(() => Store.apply(prior, { op: "add", site: "edge://extensions" }), /normal website/);
  assert.throws(() => Store.apply(prior, { op: "enabled", enabled: "false" }), /on or off/);
  assert.throws(() => Store.apply(prior, { op: "unknown" }), /Unknown/);
  assert.deepEqual(prior, { enabled: true, sites: ["example.com"] });
});

test("concurrent adds and removes read latest config in queue order", async () => {
  let persisted = { enabled: true, sites: ["existing.example"] };
  let writes = 0;
  const mutate = Store.createMutationQueue(
    async () => { await new Promise((resolve) => setTimeout(resolve, 1)); return structuredClone(persisted); },
    async (next) => { await new Promise((resolve) => setTimeout(resolve, 1)); persisted = structuredClone(next); writes++; }
  );
  await Promise.all([
    mutate({ op: "add", site: "youtube.com" }),
    mutate({ op: "add", site: "reddit.com" }),
    mutate({ op: "remove", site: "existing.example" }),
    mutate({ op: "enabled", enabled: false }),
    mutate({ op: "remove", site: "youtube.com" }),
    mutate({ op: "add", site: "notion.so" })
  ]);
  assert.equal(writes, 6);
  assert.deepEqual(persisted, { enabled: false, sites: ["reddit.com", "notion.so"] });
});

test("a failed write does not leak unsaved sites or stall later mutations", async () => {
  let persisted = { enabled: true, sites: [] };
  let failOnce = true;
  const mutate = Store.createMutationQueue(
    async () => persisted,
    async (next) => {
      if (failOnce) { failOnce = false; throw new Error("storage failure"); }
      persisted = next;
    }
  );
  await assert.rejects(mutate({ op: "add", site: "lost.example" }), /storage failure/);
  await mutate({ op: "add", site: "saved.example" });
  assert.deepEqual(persisted.sites, ["saved.example"]);
});
