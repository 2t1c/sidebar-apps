// Re-encodes speech to a compact MP3 (mono, 24 kHz, 48 kb/s): about a fifth of the size the speech
// service sends (160 kb/s) with no audible difference for a single voice. Runs off the panel's
// thread so a long book doesn't freeze it. Used by panel/audio-export.js.
importScripts("vendor/lamejs/lame.min.js");

self.onmessage = (event) => {
  const { id, samples, sampleRate, kbps } = event.data;
  try {
    const encoder = new lamejs.Mp3Encoder(1, sampleRate, kbps);
    const pcm = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const chunks = [];
    let size = 0;
    for (let i = 0; i < pcm.length; i += 1152 * 20) {
      const out = encoder.encodeBuffer(pcm.subarray(i, i + 1152 * 20));
      if (out.length) { chunks.push(out); size += out.length; }
    }
    const end = encoder.flush();
    if (end.length) { chunks.push(end); size += end.length; }
    const mp3 = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { mp3.set(c, at); at += c.length; }
    self.postMessage({ id, mp3 }, [mp3.buffer]);
  } catch (error) {
    self.postMessage({ id, error: String(error && error.message || error) });
  }
};
