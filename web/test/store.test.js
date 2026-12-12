import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import * as store from "../src/lib/store.js";

let n = 0;
beforeEach(async () => {
  await store._resetForTests();
  // A fresh database per test.
  await new Promise((resolve) => {
    const r = indexedDB.deleteDatabase("tinbook");
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
  n += 1;
});

const book = (id = "g84") => ({
  id,
  gutenbergId: 84,
  title: "Frankenstein",
  authors: ["Shelley, Mary"],
  voice: "piper:en_US-lessac-medium",
  addedAt: Date.now(),
  chapters: [
    { index: 0, title: "One", words: 2, status: "skipped" },
    { index: 1, title: "Two", words: 2, status: "pending" },
  ],
});

test("add, read, update and delete a book", async () => {
  await store.addBook(book(), ["a b", "c d"], { bookId: "g84", chapter: 1, position: 0, speed: 1 });
  assert.equal((await store.listBooks()).length, 1);
  assert.equal(await store.getText("g84", 1), "c d");
  assert.equal((await store.getProgress("g84")).chapter, 1);

  await store.updateChapter("g84", 1, { status: "done", duration: 3 });
  assert.equal((await store.getBook("g84")).chapters[1].status, "done");

  await store.putAudio("g84", 1, { blob: "x", duration: 3 });
  assert.equal((await store.getAudio("g84", 1)).duration, 3);

  await store.deleteBook("g84");
  assert.equal(await store.getBook("g84"), undefined);
  assert.equal(await store.getText("g84", 1), undefined);
  assert.equal(await store.getAudio("g84", 1), undefined);
  assert.equal(await store.getProgress("g84"), undefined);
});

test("adding the same book twice fails and changes nothing", async () => {
  await store.addBook(book(), ["a b", "c d"], { bookId: "g84", chapter: 0, position: 0, speed: 1 });
  await assert.rejects(
    store.addBook(book(), ["x", "y"], { bookId: "g84", chapter: 1, position: 9, speed: 1 }),
    (error) => error.code === "exists",
  );
  assert.equal(await store.getText("g84", 0), "a b");
  assert.equal((await store.getProgress("g84")).chapter, 0);
});

test("updateBook on a missing book returns null", async () => {
  assert.equal(await store.updateBook("nope", () => {}), null);
});

test("progress and settings round-trip", async () => {
  const saved = await store.saveProgress({ bookId: "g1", chapter: 3, position: 12.5, speed: 1.25 });
  assert.ok(saved.updatedAt > 0);
  assert.deepEqual(Object.keys(await store.allProgress()), ["g1"]);
  await store.setSetting("lastVoice", "kokoro:af_heart");
  assert.equal(await store.getSetting("lastVoice"), "kokoro:af_heart");
  assert.equal(await store.getSetting("missing"), undefined);
});
