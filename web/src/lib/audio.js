// Audio helpers shared by the speech workers: WAV parsing, float→int16, and
// a streaming MP3 writer (MP3 keeps a 20-hour book under ~450 MB and is the
// format the future ESP32 player can decode).
import { Mp3Encoder } from "@breezystack/lamejs";

const MP3_RATES = new Set([8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000]);
const FRAME = 1152;

/** Parse a 16-bit PCM mono/stereo WAV into Int16 samples (first channel). */
export function parseWav(buffer) {
  const view = new DataView(buffer);
  const tag = (offset) =>
    String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
  if (buffer.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") {
    throw new Error("Not a WAV file");
  }
  let offset = 12;
  let sampleRate = 0;
  let channels = 1;
  let bits = 16;
  while (offset + 8 <= buffer.byteLength) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === "data") {
      if (bits !== 16) throw new Error(`Unsupported WAV bit depth: ${bits}`);
      const available = Math.min(size, buffer.byteLength - body);
      const frames = Math.floor(available / (2 * channels));
      const samples = new Int16Array(frames);
      for (let i = 0; i < frames; i++) {
        samples[i] = view.getInt16(body + i * 2 * channels, true);
      }
      return { sampleRate, samples };
    }
    offset = body + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

/** Convert float samples in [-1, 1] to Int16. */
export function floatToInt16(floats) {
  const out = new Int16Array(floats.length);
  for (let i = 0; i < floats.length; i++) {
    const v = Math.max(-1, Math.min(1, floats[i]));
    out[i] = v < 0 ? v * 32768 : v * 32767;
  }
  return out;
}

/** Collects Int16 audio and encodes it to MP3 as it goes. */
export class Mp3Writer {
  constructor(sampleRate, kbps = 48) {
    if (!MP3_RATES.has(sampleRate)) throw new Error(`MP3 can't encode ${sampleRate} Hz audio`);
    this.sampleRate = sampleRate;
    this.encoder = new Mp3Encoder(1, sampleRate, kbps);
    this.parts = [];
    this.pending = new Int16Array(0);
    this.totalSamples = 0;
  }

  add(samples) {
    this.totalSamples += samples.length;
    let data = samples;
    if (this.pending.length) {
      data = new Int16Array(this.pending.length + samples.length);
      data.set(this.pending, 0);
      data.set(samples, this.pending.length);
    }
    const whole = data.length - (data.length % FRAME);
    for (let i = 0; i < whole; i += FRAME) {
      const encoded = this.encoder.encodeBuffer(data.subarray(i, i + FRAME));
      if (encoded.length) this.parts.push(new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.length).slice());
    }
    this.pending = data.slice(whole);
  }

  addSilence(seconds) {
    const count = Math.max(0, Math.round(seconds * this.sampleRate));
    if (count) this.add(new Int16Array(count));
  }

  get duration() {
    return this.totalSamples / this.sampleRate;
  }

  /** @returns {Uint8Array} the finished MP3 bytes */
  finish() {
    if (this.pending.length) {
      const encoded = this.encoder.encodeBuffer(this.pending);
      if (encoded.length) this.parts.push(new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.length).slice());
      this.pending = new Int16Array(0);
    }
    const tail = this.encoder.flush();
    if (tail.length) this.parts.push(new Uint8Array(tail.buffer, tail.byteOffset, tail.length).slice());
    const size = this.parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(size);
    let at = 0;
    for (const part of this.parts) {
      out.set(part, at);
      at += part.length;
    }
    this.parts = [];
    return out;
  }
}

/** Pause lengths between chunks, in seconds. */
export const PAUSES = { sentence: 0.12, paragraph: 0.45 };
