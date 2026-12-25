// What the shared code needs from its host, in Node: hashing, zip inflate, random names.
// The Worker's version is lib/platform-web.mjs (Web Crypto, DecompressionStream).
import { createHash, randomBytes } from "node:crypto";
import { inflateRawSync } from "node:zlib";

export const nodePlatform = {
  sha256Hex: async (data) => createHash("sha256").update(data).digest("hex"),
  // Hash a stream as it goes by (an upload), without holding it.
  sha256Stream() {
    const hash = createHash("sha256");
    return { update(chunk) { hash.update(chunk); }, digest: async () => hash.digest("hex") };
  },
  inflateRaw: async (bytes) => inflateRawSync(bytes),
  randomHex: (bytes) => randomBytes(bytes).toString("hex"),
};
