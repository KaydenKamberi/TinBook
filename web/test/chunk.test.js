import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkText, estimateMinutes, splitSentences } from "../src/lib/chunk.js";

test("splits sentences and keeps punctuation", () => {
  assert.deepEqual(splitSentences('He left. "Who?" she asked! Then Mr. Darcy came.'), [
    "He left.",
    '"Who?" she asked!',
    "Then Mr.",
    "Darcy came.",
  ]);
});

test("chunks never exceed the limit and keep every word", () => {
  const paragraph = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here, and it goes on a while.`).join(" ");
  const text = `${paragraph}\n\n${paragraph}`;
  const chunks = chunkText(text, 120);
  assert.ok(chunks.every((c) => c.text.length <= 120), "chunk too long");
  const words = (s) => s.split(/\s+/).filter(Boolean);
  assert.deepEqual(words(chunks.map((c) => c.text).join(" ")), words(text));
});

test("marks the last chunk of each paragraph", () => {
  const chunks = chunkText("One. Two.\n\nThree.", 300);
  assert.deepEqual(chunks, [
    { text: "One. Two.", paragraphEnd: true },
    { text: "Three.", paragraphEnd: true },
  ]);
});

test("a very long sentence without punctuation is cut at spaces", () => {
  const sentence = Array.from({ length: 200 }, () => "word").join(" ");
  const chunks = chunkText(sentence, 50);
  assert.ok(chunks.length > 10);
  assert.ok(chunks.every((c) => c.text.length <= 50));
  assert.equal(chunks.at(-1).paragraphEnd, true);
  assert.equal(chunks[0].paragraphEnd, false);
});

test("empty text gives no chunks", () => {
  assert.deepEqual(chunkText(""), []);
  assert.deepEqual(chunkText("   \n\n  "), []);
  assert.deepEqual(chunkText(undefined), []);
});

test("estimateMinutes", () => {
  assert.equal(estimateMinutes(0), 1);
  assert.equal(estimateMinutes(1550), 10);
});
