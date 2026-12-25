// Type-to-plan: reads "Call Leanne tomorrow 3pm 30m" or "Viết bài thứ 5 9h sáng 1 tiếng" into a
// task title, day, start time and length. English and Vietnamese. Pure; used by panel/tasks.js and tests.
const PlanTextModel = (() => {
  const pad = (n) => String(n).padStart(2, "0");
  const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return x; };
  const fold = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

  const WEEKDAYS = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3,
    thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
  const MONTHS = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
    jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11 };

  // Each rule matches on the accent-folded, lower-case text (same length as the original, so the
  // matched span can be cut out of the original title). Rules return what they set.
  const B = "(?<![\\p{L}\\p{N}])", E = "(?![\\p{L}\\p{N}])";
  const rx = (s) => new RegExp(`${B}(?:${s})${E}`, "iu");

  function hourFrom(h, m, mer) {
    let hour = Number(h), min = Number(m || 0);
    if (mer) {
      const pm = /^(pm|p|chieu|toi|dem)$/.test(mer), am = /^(am|a|sang)$/.test(mer);
      if (pm && hour < 12) hour += 12;
      if (am && hour === 12) hour = 0;
      if (/^(trua)$/.test(mer) && hour < 11) hour += 12;
    }
    if (hour > 23 || min > 59) return null;
    return hour * 60 + min;
  }
  const MER = "(am|pm|a|p|sang|trua|chieu|toi|dem)";

  function parse(input, now = new Date()) {
    const original = String(input || "");
    // Folding can change length for a few letters; keep a per-character map so spans line up.
    let folded = "", map = [];
    for (let i = 0; i < original.length; i++) { const f = fold(original[i]); folded += f; for (let k = 0; k < f.length; k++) map.push(i); }
    map.push(original.length);
    const cut = [];
    // Each recognised piece is cut from the title and blanked out so later rules can't reuse it.
    const take = (m) => {
      cut.push([map[m.index], map[m.index + m[0].length]]);
      folded = folded.slice(0, m.index) + " ".repeat(m[0].length) + folded.slice(m.index + m[0].length);
    };
    const firstWhere = (re, ok) => { for (const mm of folded.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))) if (ok(mm)) return mm; return null; };
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let date = null, start = null, end = null, duration = null, m, explicitDay = false;

    // ── Time range: "3-4pm", "3pm-4:30pm", "9h-10h30", "from 3 to 4pm", "14:00–15:30"
    m = firstWhere(rx(`(?:from\\s+|tu\\s+)?(\\d{1,2})(?:[:h.](\\d{2}))?\\s*(?:h\\b)?\\s*${MER}?\\s*(?:-|–|—|to|den)\\s*(\\d{1,2})(?:[:h.](\\d{2}))?\\s*(?:h(?![\\p{L}]))?\\s*${MER}?`),
      (mm) => Boolean(mm[2] || mm[3] || mm[5] || mm[6] || /[h:]|from|tu/.test(mm[0])));
    if (m) {
      const mer2 = m[6] || m[3];
      let s = hourFrom(m[1], m[2], m[3] || mer2), e = hourFrom(m[4], m[5], mer2);
      // "11-1pm": the start is the morning one.
      if (s !== null && e !== null && e <= s && !m[3]) s = hourFrom(m[1], m[2], null);
      if (s !== null && e !== null && e > s) { start = s; end = e; take(m); }
    }
    // ── Single time: "3pm", "3:30 pm", "15:00", "9h", "9h30", "9 gio sang", "noon", "at 3"
    if (start === null && (m = rx("noon|midday|12h trua").exec(folded))) { start = 720; take(m); }
    if (start === null) {
      m = firstWhere(rx(`(?:at\\s+|luc\\s+|@\\s*)?(\\d{1,2})(?::(\\d{2})|h(\\d{2})?|\\s*gio(?:\\s*(\\d{1,2}))?)?\\s*${MER}?`),
        (mm) => Boolean(mm[5] || /[:h]|gio|^(at|luc|@)/.test(mm[0].trim())) && !/^\\d{1,2}h$/.test(mm[0].trim()) || Boolean(mm[0].trim().match(/^\\d{1,2}h$/) && !/^\\s*(?:tieng|phut)/.test(folded.slice(mm.index + mm[0].length))));
      if (m) {
        let t = hourFrom(m[1], m[2] || m[3] || m[4], m[5]);
        // "at 3" with no am/pm means 3pm, not 3am.
        if (t !== null && !m[5] && !/:\\d{2}|h|gio/.test(m[0]) && t < 7 * 60) t += 720;
        if (t !== null) { start = t; take(m); }
      }
    }

    // ── Length: "30m", "45 min", "1.5h", "2 hours", "90 phut", "1 tieng", "for an hour", and "1h" once a time is known
    m = firstWhere(rx("(?:for\\s+|trong\\s+)?(\\d+(?:[.,]\\d+)?)\\s*(m|min|mins|minute|minutes|phut|p|h|hr|hrs|hour|hours|tieng|gio)"),
      (mm) => !/^(h|gio)$/.test(mm[2]) || start !== null || /^(for|trong)/.test(mm[0]) || /[.,]/.test(mm[1]));
    if (m) {
      const n = Number(m[1].replace(",", "."));
      duration = Math.round(/^(h|hr|hrs|hour|hours|tieng|gio)$/.test(m[2]) ? n * 60 : n);
      take(m);
    } else if ((m = rx("for (an|a|one) (hour|hr)|half an hour|nua tieng|1 tieng ruoi").exec(folded))) {
      duration = /half|nua/.test(m[0]) ? 30 : /ruoi/.test(m[0]) ? 90 : 60;
      take(m);
    }

    // ── Day (Vietnamese weekdays first, so "thu 5" isn't read as English Thursday)
    // Ending with "later" / "someday" / "để sau": no day at all (the task waits in the inbox).
    if ((m = new RegExp(`${B}(?:later|someday|de sau|khi nao ranh)\\s*$`, "iu").exec(folded))) { take(m); explicitDay = true; }
    const dayRules = explicitDay ? [] : [
      [rx("today|tonight|hom nay|toi nay|chieu nay|sang nay"), () => today],
      [rx("day after tomorrow|ngay kia|ngay mot"), () => addDays(today, 2)],
      [rx("tomorrow|tmr|tmrw|ngay mai|mai"), () => addDays(today, 1)],
      [rx("(?:thu|t) ?([2-7]|hai|ba|tu|nam|sau|bay)(?: (tuan sau|tuan toi))?|chu nhat|cn"), (mm) => {
        const words = { hai: 2, ba: 3, tu: 4, nam: 5, sau: 6, bay: 7 };
        const target = mm[1] ? Number(words[mm[1]] || mm[1]) - 1 : 0; // thứ 2 = Monday, chủ nhật = Sunday
        let diff = (target - today.getDay() + 7) % 7;
        if (diff === 0) diff = 7;
        if (mm[2]) diff += 7;
        return addDays(today, diff);
      }],
      [rx("next week|tuan sau|tuan toi"), () => addDays(today, 7 - ((today.getDay() + 6) % 7))],
      [rx("in (\\d+) days?|(\\d+) ngay nua"), (mm) => addDays(today, Number(mm[1] || mm[2]))],
      [rx("(next |this )?(sun|sunday|mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)"), (mm) => {
        let diff = (WEEKDAYS[mm[2]] - today.getDay() + 7) % 7;
        if (diff === 0) diff = 7;
        if (mm[1] === "next " && diff < 7 && WEEKDAYS[mm[2]] <= ((today.getDay() + 6) % 7) + 1) diff += 0;
        return addDays(today, diff);
      }],
      [rx("(\\d{1,2})[/.](\\d{1,2})(?:[/.](\\d{2,4}))?"), (mm) => {
        // Day/month, as written in Vietnam; month/day when the second number can't be a month.
        let d = Number(mm[1]), mo = Number(mm[2]) - 1;
        if (mo > 11 && d <= 12) { const t = d; d = mo + 1; mo = t - 1; }
        const y = mm[3] ? (Number(mm[3]) < 100 ? 2000 + Number(mm[3]) : Number(mm[3])) : today.getFullYear();
        const x = new Date(y, mo, d);
        if (!mm[3] && x < today) x.setFullYear(y + 1);
        return x.getMonth() === mo ? x : null;
      }],
      [rx("(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december) (\\d{1,2})|(\\d{1,2}) (jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)"), (mm) => {
        const mo = MONTHS[mm[1] || mm[4]], d = Number(mm[2] || mm[3]);
        const x = new Date(today.getFullYear(), mo, d);
        if (x < today) x.setFullYear(today.getFullYear() + 1);
        return x;
      }],
    ];
    for (const [re, fn] of dayRules) {
      const mm = re.exec(folded);
      if (!mm) continue;
      const d = fn(mm);
      if (d) { date = d; explicitDay = true; take(mm); break; }
    }

    // ── Title: what's left, minus connector words at the ends
    const keep = [...original].map((ch, i) => !cut.some(([a, b]) => i >= a && i < b));
    let title = [...original].filter((_, i) => keep[i]).join("").replace(/\s+/g, " ").trim();
    title = title.replace(/^(?:(?:on|at|for|by|from|to|vào|lúc|từ|đến|ngày)\s+)+/iu, "").replace(/(?:\s+(?:on|at|for|by|from|to|vào|lúc|từ|đến|ngày|,|-|–))+$/iu, "").trim();

    if (end !== null && duration === null) duration = end - start;
    if (start !== null && date === null) date = today;
    return {
      title,
      date: date ? dateKey(date) : null,
      startTime: start !== null ? `${pad(Math.floor(start / 60))}:${pad(start % 60)}` : null,
      durationMinutes: start !== null ? Math.max(5, Math.min(duration || 30, 1440 - start)) : null,
      estimateMinutes: start === null && duration ? duration : null,
      recognized: cut.length > 0,
      explicitDay,
    };
  }

  // A short line describing what will be created: "Tue, Oct 20 · 15:00–15:30".
  function describe(plan, locale) {
    if (!plan.date) return plan.estimateMinutes ? `Inbox · ${plan.estimateMinutes} min` : "Inbox (no date)";
    const [y, mo, d] = plan.date.split("-").map(Number);
    const day = new Date(y, mo - 1, d).toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" });
    if (!plan.startTime) return day;
    const [h, m] = plan.startTime.split(":").map(Number);
    const endMin = h * 60 + m + plan.durationMinutes;
    return `${day} · ${plan.startTime}–${pad(Math.floor(endMin / 60) % 24)}:${pad(endMin % 60)}`;
  }

  return { parse, describe };
})();
if (typeof module !== "undefined") module.exports = PlanTextModel;
