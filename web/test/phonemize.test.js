// Piper's phonemizer, batched (web/src/lib/phonemize.js), against the real
// espeak-ng WebAssembly build from @diffusionstudio/piper-wasm.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BATCH_BYTES, nextBatch, phonemize } from "../src/lib/phonemize.js";

const require = createRequire(import.meta.url);
const build = new URL("../../node_modules/@diffusionstudio/piper-wasm/build/", import.meta.url);
const createPiperPhonemize = require(fileURLToPath(new URL("piper_phonemize.js", build)));
const data = readFileSync(new URL("piper_phonemize.data", build));
const files = {
  wasm: fileURLToPath(new URL("piper_phonemize.wasm", build)),
  data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
};

const chunk = (text) => ({ text, paragraphEnd: false });

test("nextBatch fills a batch up to the byte budget, and always takes one", () => {
  const sentence = "It was on a dreary night of November that I beheld the accomplishment of my toils. ".repeat(4).trim();
  const chunks = Array.from({ length: 40 }, (_, i) => chunk(`${i} ${sentence}`));
  const first = nextBatch(chunks, 0);
  assert.ok(first.length > 1 && first.length < 40);
  assert.ok(JSON.stringify(first.map((text) => ({ text }))).length <= BATCH_BYTES);
  assert.equal(first[0], chunks[0].text);
  assert.deepEqual(nextBatch(chunks, 38), [chunks[38].text, chunks[39].text]);
  assert.deepEqual(nextBatch([chunk("x".repeat(BATCH_BYTES * 2))], 0).length, 1);
  assert.equal(nextBatch(chunks, 0, { maxCount: 3 }).length, 3);
  // Curly quotes take 3 bytes each in the phonemizer's input.
  const curly = Array.from({ length: 10 }, () => chunk("“”".repeat(150)));
  assert.equal(nextBatch(curly, 0, { maxBytes: 2000 }).length, 2);
});

test("one batched run gives the same phonemes as one run per text", async () => {
  const texts = [
    "Hello there.",
    "* * *",
    "“Quoted,” she said; ‘inner’ — dash… end!",
    "ÉLAN naïve café 1820 £5",
    "It was on a dreary night of November that I beheld the accomplishment of my toils.",
  ];
  const batched = await phonemize(createPiperPhonemize, texts, "en-us", files);
  assert.equal(batched.length, texts.length);
  for (let i = 0; i < texts.length; i++) {
    const [alone] = await phonemize(createPiperPhonemize, [texts[i]], "en-us", files);
    assert.deepEqual(batched[i], alone, texts[i]);
    assert.ok(alone.length >= 3 && alone.every(Number.isInteger));
  }
});

test("a full batch of long chunks works in one run", async () => {
  const sentence = "With an anxiety that almost amounted to agony, I collected the instruments of life around me. ";
  const chunks = Array.from({ length: 40 }, (_, i) => chunk(`${i}. ${sentence.repeat(4)}`.slice(0, 400).trim()));
  const texts = nextBatch(chunks, 0);
  const ids = await phonemize(createPiperPhonemize, texts, "en-us", files);
  assert.equal(ids.length, texts.length);
  assert.ok(ids.every((list) => list.length > 100));
});
