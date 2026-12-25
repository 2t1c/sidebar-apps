// No sign-in: the app lives under a secret path (/r/<READER_SECRET>/…) and everything else is a
// plain 404. Plus simple per-address rate limits and a daily spending cap for cloud audio.
// No Node built-ins here: the Worker (worker/index.mjs) uses this file too.

export const MIN_SECRET = 32;

export function checkSecret(secret) {
  if (!secret) throw new Error("READER_SECRET is not set. Make one with: node -e \"console.log(require('crypto').randomBytes(24).toString('base64url'))\"");
  if (secret.length < MIN_SECRET) throw new Error(`READER_SECRET must be at least ${MIN_SECRET} characters.`);
  if (!/^[A-Za-z0-9_-]+$/.test(secret)) throw new Error("READER_SECRET may only use letters, digits, - and _.");
  return secret;
}

// Equal-length byte strings compared in the same time however many bytes match.
const utf8 = new TextEncoder();
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// "/r/<secret>/api/books" → "/api/books"; anything else → null. The comparison takes the same time
// however much of the secret is right.
export function stripSecret(pathname, secret) {
  const m = /^\/r\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!m) return null;
  if (!sameBytes(utf8.encode(m[1]), utf8.encode(secret))) return null;
  return m[2] || "";
}

// At most `limit` requests per address in each `windowMs`. In memory: on Workers each isolate
// keeps its own count, so the limit there is per isolate, not global.
export function createLimiter({ limit, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return {
    take(ip) {
      const t = now();
      const list = (hits.get(ip) || []).filter((at) => t - at < windowMs);
      if (list.length >= limit) { hits.set(ip, list); return false; }
      list.push(t);
      hits.set(ip, list);
      return true;
    },
  };
}

// The day used for the cap. Without a time zone it's the server's local date (set TZ, e.g.
// Asia/Saigon, on the host); Workers always run in UTC, so they pass the zone (the TZ var).
const dayFormats = new Map();
export const dayKey = (ms, timeZone) => {
  if (timeZone) {
    if (!dayFormats.has(timeZone)) dayFormats.set(timeZone, new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }));
    return dayFormats.get(timeZone).format(new Date(ms)); // en-CA writes YYYY-MM-DD
  }
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Can this generation start? Estimated cost against the per-request cap and what's left today.
export function capCheck({ cost, spentToday, dailyCap, requestCap }) {
  if (cost === null || !Number.isFinite(cost)) return { ok: false, message: "The price of this voice isn't known right now, so audio can't be made safely. Try again later." };
  if (cost > requestCap) return { ok: false, message: `This chapter would cost about $${cost.toFixed(2)}, over the $${requestCap.toFixed(2)} limit for one chapter.` };
  if (spentToday + cost > dailyCap) return { ok: false, message: `That would go over today's limit: $${spentToday.toFixed(2)} of $${dailyCap.toFixed(2)} spent, this chapter is about $${cost.toFixed(2)}. Try again tomorrow.` };
  return { ok: true };
}
