// When silent reading moves the saved place, the pure part (reader.js measures and saves; tests).
// One rule: turn or scroll away from the page that holds your saved place and the place comes along,
// forwards or back. Anywhere else (a search match, a link, a bookmark, a contents entry, a link that
// opened the Reader, a window left behind) you are looking around, and the place stays until you
// clearly read on from there: stay within one screen for STAY, then go on to the next.
// Flicking is looking around too: more than RUSH screens ahead of a fast reader (a screen every PACE),
// and the place stays, or goes back to, where the flicking began.
var ReadingPlaceModel = (() => {
  const STAY = 10000;    // ms on a screen before going forward counts as having read it
  const LEAVE = 0.8;     // screens: moving this far leaves the screen you were on (the wait starts again)
  const NEXT = 1.5;      // screens: going on is at most this far; further is a jump

  const RUSH = 3;        // screens: two quick turns, or a swipe of two screens, are still reading
  const PACE = 2000;     // ms a screen at the very fastest: a screen of 40 words at 1200 words a minute

  const AWAY = 60000;    // ms without you here: the iPad may have read on meanwhile, so it is asked
  const ASK = 5000;      // ms without its answer until it is asked again (each time twice as long)
  const TRY = 60000;     // ms it is asked for at most: the Wi-Fi may be coming back

  // The wait at a screen you are looking at: { since, moved } (moved: screens from where it began).
  const look = (now) => ({ since: now, moved: 0 });
  // You moved by `screens` (down or forward is positive) → { wait, read }: read, you read on from there.
  function step(wait, screens, now) {
    const moved = wait.moved + screens;
    if (screens > 0 && moved > 0 && moved <= NEXT && now - wait.since >= STAY) return { wait: look(now), read: true };
    return { wait: Math.abs(moved) >= LEAVE ? look(now) : { since: wait.since, moved }, read: false };
  }
  // Away from the window: the time there doesn't count, the time before it still does.
  const resume = (wait, left, now) => ({ ...wait, since: Math.min(now, wait.since + Math.max(0, now - left)) });

  // How far ahead of a fast reader you are: { over (screens), at, fast }. Every move adds its screens,
  // either way, and time takes them off again, so it's the same for one long scroll and for many turns.
  const calm = (now) => ({ over: 0, at: now, fast: false });
  const ahead = (run, now) => Math.max(0, run.over - Math.max(0, now - run.at) / PACE);
  function rush(run, screens, now) {
    const over = ahead(run, now) + Math.abs(screens);
    return { over: Math.min(over, RUSH + 1), at: now, fast: over > RUSH }; // capped: a long flick is over as soon as a short one
  }
  const before = (a, b) => a.index < b.index || (a.index === b.index && (a.charIndex || 0) < (b.charIndex || 0));
  const same = (a, b) => a.index === b.index && (a.charIndex || 0) === (b.charIndex || 0);

  // ── Handing a place to the worker ──
  // A page that closes while the worker sleeps loses its message (the worker wakes too late to get it).
  // So each place waits in localStorage until the worker says it is stored (a failed write says no); the
  // next Reader, or the side panel, sends what is left over. Sending one twice does no harm: the worker drops a place that isn't newer.
  const LATE = "sidebar-reader-place:"; // + item id → the message
  function post(msg) {
    const key = LATE + msg.id, text = JSON.stringify(msg);
    try { localStorage.setItem(key, text); } catch {}
    return Promise.resolve(chrome.runtime.sendMessage(msg)).then((reply) => { if (reply && reply.ok && localStorage.getItem(key) === text) localStorage.removeItem(key); }).catch(() => {});
  }
  function late(id) { try { return JSON.parse(localStorage.getItem(LATE + id)); } catch { return null; } }
  function postLate() {
    let keys = [];
    try { keys = Object.keys(localStorage).filter((k) => k.startsWith(LATE)); } catch {}
    for (const key of keys) { const msg = late(key.slice(LATE.length)); if (msg && msg.id) post(msg); else localStorage.removeItem(key); }
  }

  return { STAY, LEAVE, NEXT, RUSH, PACE, AWAY, ASK, TRY, look, step, resume, calm, ahead, rush, before, same, LATE, post, late, postLate };
})();
if (typeof module !== "undefined") module.exports = ReadingPlaceModel;
