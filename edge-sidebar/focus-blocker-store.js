// Serializes list edits from every open sidebar window. Each mutation starts
// from the latest stored config, so stale panels cannot replace one another's
// additions or removals with an old whole-list snapshot.
const FocusBlockerStore = (() => {
  const Model = typeof FocusBlockerModel !== "undefined"
    ? FocusBlockerModel : require("./focus-blocker-model.js");

  function siteFrom(mutation) {
    const site = Model.normalizeSite(mutation.site);
    if (!site) throw new Error("Enter a normal website domain or URL.");
    return site;
  }

  function apply(input, mutation) {
    if (!mutation || typeof mutation !== "object" || Array.isArray(mutation)) throw new Error("Blocker change is missing.");
    const config = Model.normalizeConfig(input);
    switch (mutation.op) {
      case "add": {
        const site = siteFrom(mutation);
        if (config.sites.includes(site)) return config;
        if (config.sites.length >= Model.MAX_SITES) throw new Error(`Your list can hold up to ${Model.MAX_SITES} sites.`);
        config.sites.push(site);
        return config;
      }
      case "remove": {
        const site = siteFrom(mutation);
        config.sites = config.sites.filter((entry) => entry !== site);
        return config;
      }
      case "enabled": {
        if (typeof mutation.enabled !== "boolean") throw new Error("Choose whether blocking is on or off.");
        config.enabled = mutation.enabled;
        return config;
      }
      default: throw new Error("Unknown blocker change.");
    }
  }

  function createMutationQueue(read, write) {
    if (typeof read !== "function" || typeof write !== "function") throw new TypeError("Blocker storage handlers are required.");
    let tail = Promise.resolve();
    return (mutation) => {
      const job = tail.then(async () => {
        const latest = await read();
        const next = apply(latest, mutation);
        await write(next);
        return next;
      });
      tail = job.catch(() => {});
      return job;
    };
  }

  return { apply, createMutationQueue };
})();
if (typeof module !== "undefined") module.exports = FocusBlockerStore;
