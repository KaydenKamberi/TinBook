import assert from "node:assert/strict";
import { test } from "node:test";
import { Mp3Writer, floatToInt16, parseWav } from "../src/lib/audio.js";

function wav(samples, rate = 22050) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => v.setInt16(44 + i * 2, s, true));
  return buf;
}

test("parseWav reads rate and samples", () => {
  const { sampleRate, samples } = parseWav(wav([0, 100, -100, 32767], 16000));
  assert.equal(sampleRate, 16000);
  assert.deepEqual([...samples], [0, 100, -100, 32767]);
});

test("parseWav rejects other files", () => {
  assert.throws(() => parseWav(new ArrayBuffer(10)), /Not a WAV/);
});

test("floatToInt16 clamps", () => {
  assert.deepEqual([...floatToInt16(new Float32Array([0, 1, -1, 2, -2, 0.5]))], [0, 32767, -32768, 32767, -32768, 16383]);
});

test("Mp3Writer makes an MP3 with the right duration", () => {
  const writer = new Mp3Writer(24000);
  writer.add(new Int16Array(24000)); // 1 s
  writer.addSilence(0.5);
  assert.equal(writer.duration, 1.5);
  const bytes = writer.finish();
  assert.ok(bytes.length > 1000);
  // MPEG audio frame sync: 11 set bits
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1] & 0xe0, 0xe0);
});

test("Mp3Writer rejects sample rates MP3 can't store", () => {
  assert.throws(() => new Mp3Writer(23000));
});
