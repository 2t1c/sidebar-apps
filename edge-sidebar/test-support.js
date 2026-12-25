// Tests read the panel code as one text, in the order sidepanel.html loads it.
const fs = require("node:fs");
const path = require("node:path");

function panelSource() {
  const html = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");
  const files = [...html.matchAll(/<script src="(panel\/[^"]+)"><\/script>/g)].map((m) => m[1]);
  if (!files.length) throw new Error("No panel scripts found in sidepanel.html");
  return files.map((file) => fs.readFileSync(path.join(__dirname, file), "utf8")).join("\n");
}

module.exports = { panelSource };
