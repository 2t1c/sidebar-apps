// The winter palette: every page that copies the side panel's colours holds the same ones, and the
// text, accent and button colours reach 4.5:1 on every surface. `node theme-palette.test.js --table` prints the figures.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (file) => fs.readFileSync(path.join(__dirname, file), "utf8");

// The tokens inside the first rule that starts with `selector {` and sets `must`.
function tokens(css, selector, must = "--bg:") {
  for (let at = css.indexOf(`${selector} {`); at !== -1; at = css.indexOf(`${selector} {`, at + 1)) {
    const body = css.slice(at, css.indexOf("}", at));
    if (body.includes(must)) return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].replace(/\s+/g, "").replace(/([(,])0\./g, "$1.")]));
  }
  throw new Error(`no ${selector}`);
}
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const lum = (hex) => { const [r, g, b] = rgb(hex).map((c) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + .05) / (lo + .05); };
const lab = (hex) => { const [r, g, b] = rgb(hex).map((c) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  const l = Math.cbrt(.4122 * r + .5363 * g + .0515 * b), m = Math.cbrt(.2119 * r + .6807 * g + .1074 * b), s = Math.cbrt(.0883 * r + .2817 * g + .63 * b);
  return [.2105 * l + .7936 * m - .0041 * s, 1.978 * l - 2.4286 * m + .4506 * s, .0259 * l + .7828 * m - .8087 * s]; };
const apart = (a, b) => 100 * Math.hypot(...lab(a).map((v, i) => v - lab(b)[i])); // OKLab distance × 100

const LIGHT = ':root[data-theme="parchment"]';
const panel = read("sidepanel.css");
const themes = { dark: tokens(panel, ":root"), light: tokens(panel, LIGHT) };
const papers = { dark: tokens(panel, '#note-editor[data-paper="dark"]'), light: tokens(panel, '#note-editor[data-paper="light"]') };
const SURFACES = ["--bg", "--surface", "--surface-2", "--surface-3"];
const READ = ["--text", "--text-dim", "--text-faint", "--accent", "--danger", "--warn", "--ok"];

if (process.argv.includes("--table")) {
  for (const [name, t] of [["dark", themes.dark], ["light", themes.light], ["note paper, dark", papers.dark], ["note paper, light", papers.light]]) {
    console.log(`\n${name}: ${SURFACES.map((s) => `${s.slice(2)} ${t[s]}`).join(" · ")}`);
    for (const k of READ) if (t[k]) console.log(`| ${k.slice(2)} | ${t[k]} | ${SURFACES.map((s) => contrast(t[k], t[s]).toFixed(2)).join(" | ")} |`);
    console.log(`| on-accent | ${t["--on-accent"]} | on accent ${contrast(t["--on-accent"], t["--accent"]).toFixed(2)} |`);
  }
}

test("text, accent and state colours reach 4.5:1 on every surface, in the panel and on note paper", () => {
  for (const [name, t] of [...Object.entries(themes), ...Object.entries(papers)]) {
    for (const k of READ) for (const s of SURFACES) assert.ok(contrast(t[k], t[s]) >= 4.5, `${name} ${k} on ${s}: ${contrast(t[k], t[s]).toFixed(2)}`);
    assert.ok(contrast(t["--on-accent"], t["--accent"]) >= 4.5, `${name} on-accent`);
  }
});

test("accent, danger, warn, ok and berry can be told apart", () => {
  for (const [name, t] of Object.entries(themes)) {
    for (const paper of Object.values(papers)) if (paper["--bg"] && paper["--on-accent"] === t["--on-accent"]) for (const k of ["--danger", "--warn", "--ok"]) assert.equal(paper[k], t[k], `${name} paper ${k}`);
    const keys = ["--accent", "--danger", "--warn", "--ok", "--berry"];
    keys.forEach((a, i) => keys.slice(i + 1).forEach((b) => assert.ok(apart(t[a], t[b]) >= 8, `${name} ${a} / ${b}: ${apart(t[a], t[b]).toFixed(1)}`)));
  }
});

// Red-green colour blindness (Machado 2009, full strength): hue is gone, so lightness has to differ.
const CVD = { deuteranopia: [[.367322, .860646, -.227968], [.280085, .672501, .047413], [-.01182, .04294, .968881]], protanopia: [[.152286, 1.052583, -.204868], [.114503, .786281, .099216], [-.003882, -.048116, 1.051998]] };
const seenAs = (hex, m) => { const c = rgb(hex).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return `#${m.map((row) => { const v = Math.min(1, Math.max(0, row.reduce((sum, k, i) => sum + k * c[i], 0))); return Math.round(255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055)).toString(16).padStart(2, "0"); }).join("")}`; };
test("light: warn stays apart from danger and ok with red-green colour blindness", () => {
  for (const [name, m] of Object.entries(CVD)) for (const k of ["--danger", "--ok"]) {
    const d = apart(seenAs(themes.light["--warn"], m), seenAs(themes.light[k], m)); assert.ok(d >= 7, `${name} warn / ${k}: ${d.toFixed(1)}`);
  }
});

test("the Reader and Research use the panel's colours; sepia keeps its own", () => {
  for (const file of ["reader.css", "syntopicon.css"]) for (const [name, selector] of [["dark", ":root"], ["light", LIGHT]]) {
    const copy = tokens(read(file), selector);
    for (const k of [...SURFACES, "--border", "--border-strong", "--text", "--text-dim", "--text-faint", "--accent", "--accent-soft", "--on-accent", "--danger", "--shadow-sm", "--shadow-lg"]) assert.equal(copy[k], themes[name][k], `${file} ${name} ${k}`);
  }
  assert.equal(tokens(read("reader.css"), ':root[data-paper="sepia"]')["--bg"], "#f3e7cf");
  assert.equal(panel.match(/initial-value: (#\w+)/)[1], themes.dark["--accent"]);
});

test("the page ribbon, the in-page player and the Focus blocker follow", () => {
  const ribbon = read("content.js"), player = read("listen-page.js"), blocker = read("background.js");
  for (const t of Object.values(themes)) {
    for (const k of ["--text", "--text-dim", "--accent"]) { assert.ok(ribbon.includes(t[k]), `ribbon ${k}`); assert.ok(player.includes(t[k]), `player ${k}`); }
    assert.ok(ribbon.includes(t["--danger"]));
  }
  for (const k of ["--bg", "--surface", "--text", "--accent", "--on-accent"]) assert.ok(blocker.includes(themes.dark[k]), `blocker ${k}`);
});

test("no old autumn colour is left behind", () => {
  const old = /#(17110f|211714|2c1d19|39261f|f7ede1|cdbba9|aa9384|ffbe75|291912|ff8e80|f8f3e9|fffaf2|f2e8d9|e9dbc8|30251e|604d40|746255|915027|1c1715|2a211d)\b|rgba\((255, ?190, ?1(26|17)|79, 53, 35|145, 80, 39|72, 48, 29)/i;
  for (const file of fs.readdirSync(__dirname, { recursive: true })) {
    if (!/\.(css|js|html)$/.test(file) || /\.test\.js$/.test(file) || file.startsWith("vendor")) continue;
    assert.doesNotMatch(read(file), old, file);
  }
});
