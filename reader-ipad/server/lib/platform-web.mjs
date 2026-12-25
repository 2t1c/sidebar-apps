// What the shared code needs from its host, with Web APIs only (the Worker): Web Crypto for
// hashes, DecompressionStream("deflate-raw") for EPUB pictures. Node's is lib/platform-node.mjs.
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const utf8 = new TextEncoder();

export const webPlatform = {
  sha256Hex: async (data) => hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? utf8.encode(data) : data)),
  // Workers have crypto.DigestStream, which hashes an upload as it streams past. Elsewhere (the
  // tests in Node) the chunks are kept and hashed at the end.
  sha256Stream() {
    if (typeof crypto.DigestStream === "function") {
      const stream = new crypto.DigestStream("SHA-256");
      const writer = stream.getWriter();
      return { update: (chunk) => writer.write(chunk), async digest() { await writer.close(); return hex(await stream.digest); } };
    }
    const chunks = [];
    return {
      update(chunk) { chunks.push(chunk); },
      async digest() { return hex(await crypto.subtle.digest("SHA-256", await new Blob(chunks).arrayBuffer())); },
    };
  },
  async inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  },
  randomHex: (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes))),
};
