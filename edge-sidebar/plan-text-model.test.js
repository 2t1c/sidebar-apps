const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("./plan-text-model.js");

const now = new Date(2026, 9, 19, 10, 0); // Monday, Oct 19 2026, 10:00
const plan = (text) => { const p = P.parse(text, now); return [p.title, p.date, p.startTime, p.durationMinutes, p.estimateMinutes]; };

test("English: day, time, length", () => {
  assert.deepEqual(plan("Call Leanne tomorrow 3pm 30m"), ["Call Leanne", "2026-10-20", "15:00", 30, null]);
  assert.deepEqual(plan("Write thread fri 9am 1h"), ["Write thread", "2026-10-23", "09:00", 60, null]);
  assert.deepEqual(plan("Team sync 14:00-15:30"), ["Team sync", "2026-10-19", "14:00", 90, null]);
  assert.deepEqual(plan("Gym 6-7pm"), ["Gym", "2026-10-19", "18:00", 60, null]);
  assert.deepEqual(plan("Edit video 11-1pm"), ["Edit video", "2026-10-19", "11:00", 120, null]);
  assert.deepEqual(plan("Lunch at noon"), ["Lunch", "2026-10-19", "12:00", 30, null]);
  assert.deepEqual(plan("Call at 3"), ["Call", "2026-10-19", "15:00", 30, null]);
  assert.deepEqual(plan("Deep work next mon 9-11am"), ["Deep work", "2026-10-26", "09:00", 120, null]);
  assert.deepEqual(plan("Read for 2 hours tonight 9pm"), ["Read", "2026-10-19", "21:00", 120, null]);
  assert.deepEqual(plan("Dentist 25/10 at 2:30pm"), ["Dentist", "2026-10-25", "14:30", 30, null]);
  assert.deepEqual(plan("Pay bills oct 25"), ["Pay bills", "2026-10-25", null, null, null]);
});

test("Vietnamese: thứ, mai, 9h sáng, 8h tối, tiếng", () => {
  assert.deepEqual(plan("Viết bài thứ 5 9h sáng 1 tiếng"), ["Viết bài", "2026-10-22", "09:00", 60, null]);
  assert.deepEqual(plan("Gọi mẹ mai 8h tối"), ["Gọi mẹ", "2026-10-20", "20:00", 30, null]);
  assert.deepEqual(plan("Họp 9h30"), ["Họp", "2026-10-19", "09:30", 30, null]);
  assert.deepEqual(plan("Họp team 14h-15h30 thứ 3"), ["Họp team", "2026-10-20", "14:00", 90, null]);
  assert.deepEqual(plan("Đọc sách chủ nhật"), ["Đọc sách", "2026-10-25", null, null, null]);
});

test("no date or time: inbox, with a length as the estimate", () => {
  assert.deepEqual(plan("Review inbox"), ["Review inbox", null, null, null, null]);
  assert.deepEqual(plan("Draft post 45m"), ["Draft post", null, null, null, 45]);
  assert.equal(P.describe(P.parse("Call Leanne tomorrow 3pm 30m", now), "en-US"), "Tue, Oct 20 · 15:00–15:30");
  assert.equal(P.describe(P.parse("Review inbox", now), "en-US"), "Inbox (no date)");
});

test("later / someday / inbox: no day", () => {
  const p = P.parse("Read the Dalio book later", now);
  assert.deepEqual([p.title, p.date, p.startTime, p.explicitDay], ["Read the Dalio book", null, null, true]);
  assert.equal(P.parse("Đọc sách để sau", now).date, null);
});
