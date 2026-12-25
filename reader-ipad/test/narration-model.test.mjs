import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const N = require("../app/js/narration-model.js");
const C = require("../app/shared/cloud-voice-model.js");

const INFO = { enabled: true, model: "microsoft/mai-voice-2.1-flash", voices: ["en-US-Harper:MAI-Voice-2.1-Flash", "en-US-Jasper:MAI-Voice-2.1-Flash"], perMillion: 5, liveToday: 0 };

test("the cloud voice is the default when the server has it; Apple when chosen or when it hasn't", () => {
  assert.equal(N.source("", INFO), "cloud");
  assert.equal(N.source("cloud", INFO), "cloud");
  assert.equal(N.source("apple", INFO), "apple");
  assert.equal(N.source("", { ...INFO, enabled: false }), "apple");
  assert.equal(N.source("cloud", { ...INFO, voices: [] }), "apple");
  assert.equal(N.source("cloud", null), "apple");
});

test("the Voice menu: Cloud · voice first (extension values), then Apple · voice", () => {
  const list = N.options(INFO.voices, [{ value: "Ava (Premium)", label: "Ava (Premium) · en-US" }]);
  assert.deepEqual(list.map((o) => o.label), ["Cloud · Harper · en-US", "Cloud · Jasper · en-US", "Apple · Ava (Premium) · en-US"]);
  assert.equal(list[0].value, "openrouter:en-US-Harper:MAI-Voice-2.1-Flash");
  assert.ok(C.isCloud(list[1].value));
  assert.ok(!C.isCloud(list[2].value));
  assert.equal(N.picked("cloud", "en-US-Jasper:MAI-Voice-2.1-Flash", "Ava (Premium)", list), "openrouter:en-US-Jasper:MAI-Voice-2.1-Flash");
  assert.equal(N.picked("apple", "en-US-Jasper:MAI-Voice-2.1-Flash", "Ava (Premium)", list), "Ava (Premium)");
  // A voice that's gone: the first of the same kind.
  assert.equal(N.picked("cloud", "gone", "Ava (Premium)", list), "openrouter:en-US-Harper:MAI-Voice-2.1-Flash");
  assert.equal(N.picked("apple", "", "", list), "Ava (Premium)");
  assert.equal(N.picked("cloud", "", "", []), "");
  assert.deepEqual(N.options(null, null), []);
});

test("one retry for a dropped connection or a busy server, none when the answer won't change", () => {
  assert.equal(N.retryable(0, "network"), true);
  assert.equal(N.retryable(502, "failed"), true);
  assert.equal(N.retryable(503, "busy"), true);
  for (const code of ["over-cap", "credits", "key", "invalid", "disabled", "limited", "offline"]) assert.equal(N.retryable(400, code), false, code);
  assert.equal(N.retryable(0, "offline"), false);
  assert.equal(N.retryable(402, "credits"), false);
  assert.equal(N.retryable(404, ""), false);
});

test("the notice says why, and that the Apple voice takes over", () => {
  assert.equal(N.notice(402, "over-cap"), "Today's cloud voice limit is reached · using the Apple voice");
  assert.equal(N.notice(402, "credits"), "OpenRouter credits are used up · using the Apple voice");
  assert.equal(N.notice(502, "key"), "OpenRouter didn't accept the key · using the Apple voice");
  assert.equal(N.notice(0, "offline"), "You're offline · using the Apple voice");
  assert.equal(N.notice(0, "network"), "You're offline · using the Apple voice");
  assert.equal(N.notice(429, "limited"), "The cloud voice is busy right now · using the Apple voice");
  assert.equal(N.notice(502, "failed"), "The cloud voice isn't available · using the Apple voice");
});

test("pieces kept on the iPad: newest last, played-again moves up, oldest out past the cap", () => {
  let r = N.remember([], { url: "a", size: 40, at: 1 }, 100);
  r = N.remember(r.index, { url: "b", size: 40, at: 2 }, 100);
  assert.deepEqual(r.evict, []);
  r = N.remember(r.index, { url: "a", size: 40, at: 3 }, 100);   // a played again
  assert.deepEqual(r.index.map((e) => e.url), ["b", "a"]);
  r = N.remember(r.index, { url: "c", size: 40, at: 4 }, 100);
  assert.deepEqual(r.evict, ["b"]);
  assert.deepEqual(r.index.map((e) => e.url), ["a", "c"]);
  assert.deepEqual(N.remember(null, { url: "x", size: 1, at: 1 }, 10).index.length, 1);
});

test("the cost line: what the cloud voice cost today, and per hour", () => {
  assert.equal(N.costLine(INFO), "Cloud voice · ≈ $0.30/hr");
  assert.equal(N.costLine({ ...INFO, liveToday: 0.042 }), "Cloud voice · about $0.04 today · ≈ $0.30/hr");
  assert.equal(N.costLine({ ...INFO, liveToday: 0.004, perMillion: null }), "Cloud voice · under $0.01 today");
  assert.equal(N.costLine({ ...INFO, enabled: false }), "");
});

test("fast speeds: cloud and saved audio to 4×, Apple voices stop at 2× and say so", () => {
  assert.equal(N.effectiveRate(4, "cloud"), 4);
  assert.equal(N.effectiveRate(4, "audio"), 4);
  assert.equal(N.effectiveRate(4, "apple"), 2);
  assert.equal(N.effectiveRate(1.5, "apple"), 1.5);
  assert.equal(N.effectiveRate(9, "cloud"), 4);
  assert.equal(N.rateLabel(4, "apple"), "4× (voice max 2×)");
  assert.equal(N.rateLabel(3.5, "cloud"), "3.5×");
  assert.equal(N.rateLabel(2, "apple"), "2×");
  assert.equal(N.audioRate(4, 2), 2);    // a chapter made at 2× plays at 2× to sound like 4×
  assert.equal(N.audioRate(4, 1), 4);
  assert.equal(N.audioRate(3, 1.5), 2);
  assert.equal(N.audioRate(0.75, 2), 0.5);
});
