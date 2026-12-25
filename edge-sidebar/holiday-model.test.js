// The holiday layer: which days it shows (local calendar), the countdown's exact words, the switch.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const M = require("./holiday-model.js");
const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min);

test("the season runs from 1 December to 6 January, local dates", () => {
  for (const [date, want] of [
    [at(2026, 11, 30, 23, 59), false], [at(2026, 12, 1, 0, 0), true], [at(2026, 12, 24), true], [at(2026, 12, 25), true],
    [at(2026, 12, 26), true], [at(2026, 12, 31, 23, 59), true], [at(2027, 1, 1, 0, 0), true], [at(2027, 1, 6, 23, 59), true],
    [at(2027, 1, 7, 0, 0), false], [at(2027, 2, 1), false], [at(2027, 7, 25), false], [at(2027, 12, 1), true],
  ]) assert.equal(M.inSeason(date), want, date.toString());
});

test("the countdown's words", () => {
  for (const [date, want] of [
    [at(2026, 11, 30), ""], [at(2026, 12, 1), "24 days until Christmas"], [at(2026, 12, 20), "5 days until Christmas"],
    [at(2026, 12, 23, 23, 59), "2 days until Christmas"], [at(2026, 12, 24, 0, 0), "Tomorrow is Christmas"], [at(2026, 12, 24, 23, 59), "Tomorrow is Christmas"],
    [at(2026, 12, 25, 0, 0), "Merry Christmas"], [at(2026, 12, 25, 23, 59), "Merry Christmas"], [at(2026, 12, 26, 0, 0), ""],
    [at(2027, 1, 1), ""], [at(2027, 1, 6), ""], [at(2027, 1, 7), ""], [at(2027, 12, 20), "5 days until Christmas"],
  ]) assert.equal(M.countdown(date), want, date.toString());
});

test("local time decides, not UTC: the same moment on either side of the date line", () => {
  const ask = (TZ, iso) => JSON.parse(execFileSync(process.execPath, ["-e",
    `const M = require("./holiday-model.js"); const d = new Date(${JSON.stringify(iso)}); console.log(JSON.stringify([M.inSeason(d), M.countdown(d)]))`],
    { cwd: __dirname, env: { ...process.env, TZ }, encoding: "utf8" }));
  assert.deepEqual(ask("Asia/Saigon", "2026-11-30T17:30:00Z"), [true, "24 days until Christmas"]);
  assert.deepEqual(ask("America/Los_Angeles", "2026-12-01T07:30:00Z"), [false, ""]);
  assert.deepEqual(ask("Asia/Saigon", "2026-12-24T17:00:00Z"), [true, "Merry Christmas"]);
  assert.deepEqual(ask("America/Los_Angeles", "2026-12-25T07:59:00Z"), [true, "Tomorrow is Christmas"]);
  assert.deepEqual(ask("Asia/Saigon", "2027-01-06T17:00:00Z"), [false, ""]);
});

test("the switch: on unless turned off, and never on outside the season", () => {
  assert.equal(M.isOn(null), true);
  assert.equal(M.isOn(""), true);
  assert.equal(M.isOn("off"), false);
  assert.equal(M.shows(null, at(2026, 12, 20)), true);
  assert.equal(M.shows("off", at(2026, 12, 20)), false);
  assert.equal(M.shows(null, at(2027, 1, 7)), false);
});

test("the string fits above the controls and its tile repeats cleanly; the snow stays light", () => {
  const bulbs = M.bulbs();
  assert.equal(M.TILE % M.SWAG, 0);
  assert.equal(bulbs.length * M.PITCH, M.TILE);
  for (const b of bulbs) assert.ok(b.y + 5.4 <= 7.5, `bulb tip at ${b.y + 5.4}px`); // the title row's buttons start at 7.5px
  bulbs.forEach((b, i) => { const next = bulbs[(i + 1) % bulbs.length]; assert.notEqual(b.colour, next.colour); assert.notEqual(b.phase, next.phase); });
  assert.ok(M.FLAKES.length <= 12 && M.FLAKES.filter((f) => f.crystal).length >= 9);
  assert.ok(M.FLAKES.every((f) => f.size <= 11));
});

test("every animation is over within the play time, so the rest is always at rest", () => {
  assert.ok(M.PLAY_MS >= 20000 && M.PLAY_MS <= 30000);
  for (const f of M.FLAKES) assert.ok((f.fall + f.wait) * 1000 <= M.PLAY_MS, JSON.stringify(f));
  const css = fs.readFileSync(path.join(__dirname, "holiday.css"), "utf8"), first = css.match(/holiday-twinkle ([\d.]+)s (\d+);/);
  assert.ok(first[1] * first[2] * 1000 <= M.PLAY_MS);
  for (let p = 1; p < M.PHASES; p++) {
    const rule = css.match(new RegExp(`\\.playing \\.p${p} \\{([^}]+)\\}`))[1], of = (name, or) => parseFloat(rule.match(new RegExp(`${name}: ([\\d.]+)`))?.[1] ?? or);
    const turns = of("iteration-count", first[2]); assert.equal(turns % 1, 0);
    assert.ok((of("duration", first[1]) * turns + of("delay", 0)) * 1000 <= M.PLAY_MS, `p${p}`);
  }
  assert.doesNotMatch(css, /infinite/);
});

test("it can't be kept running by switching views", () => {
  assert.equal(M.mayPlay(null, 5), true);
  assert.equal(M.mayPlay(1000, 1000 + M.REPLAY_MS - 1), false);
  assert.equal(M.mayPlay(1000, 1000 + M.REPLAY_MS), true);
  assert.equal(M.mayPlay(1000, 500), true); // the clock was set back
  assert.ok(M.REPLAY_MS >= 4 * M.PLAY_MS);
});

test("only the side panel loads the holiday layer, after the views it decorates", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, file), "utf8");
  const html = read("sidepanel.html");
  assert.ok(html.indexOf("holiday-model.js") < html.indexOf("panel/holiday.js"));
  assert.ok(html.indexOf("panel/today.js") < html.indexOf("panel/holiday.js"));
  for (const file of ["reader.html", "syntopicon.html", "content.js", "listen-page.js", "manifest.json"]) assert.doesNotMatch(read(file), /holiday/i, file);
  assert.doesNotMatch(read("holiday.css") + read("panel/holiday.js").replaceAll("http://www.w3.org/2000/svg", ""), /https?:|@import|url\((?!#)/);
});
