import assert from "node:assert/strict";
import { test } from "node:test";
import { planSync, statusesFor } from "../src/lib/syncPlan.js";

const U = "user-1";

function book(id, { voice = "piper:a", skipped = [], meta = 100, n = 4 } = {}) {
  return {
    id,
    gutenbergId: Number(id.slice(1)),
    title: `Book ${id}`,
    authors: ["X"],
    voice,
    addedAt: 50,
    metaUpdatedAt: meta,
    chapters: Array.from({ length: n }, (_v, index) => ({ index, status: skipped.includes(index) ? "skipped" : "done" })),
  };
}

function row(id, { voice = "piper:a", skipped = [], meta = 100, deleted = false } = {}) {
  return { book_id: id, gutenberg_id: Number(id.slice(1)), title: `Book ${id}`, authors: ["X"], voice, skipped, added_at: 50, meta_updated_at: meta, deleted };
}

test("a local-only book is pushed", () => {
  const plan = planSync({ books: [book("g1", { skipped: [0] })], userId: U });
  assert.equal(plan.pushBooks.length, 1);
  assert.deepEqual(plan.pushBooks[0].skipped, [0]);
  assert.equal(plan.pushBooks[0].user_id, U);
  assert.equal(plan.pushBooks[0].deleted, false);
});

test("a remote-only book is imported; a remote tombstone is not", () => {
  const plan = planSync({ books: [], remoteBooks: [row("g1"), row("g2", { deleted: true })], userId: U });
  assert.deepEqual(plan.importBooks.map((r) => r.book_id), ["g1"]);
});

test("newer remote meta changes the voice and skipped chapters here", () => {
  const plan = planSync({
    books: [book("g1", { voice: "piper:a", skipped: [0, 1], meta: 100 })],
    remoteBooks: [row("g1", { voice: "kokoro:af_heart", skipped: [0], meta: 200 })],
    userId: U,
  });
  assert.deepEqual(plan.applyMeta, [{ bookId: "g1", voice: "kokoro:af_heart", skipped: [0], metaUpdatedAt: 200 }]);
  assert.equal(plan.pushBooks.length, 0);
});

test("newer remote meta with nothing changed just settles the time", () => {
  const plan = planSync({ books: [book("g1", { meta: 100 })], remoteBooks: [row("g1", { meta: 300 })], userId: U });
  assert.deepEqual(plan.settleMeta, [{ bookId: "g1", metaUpdatedAt: 300 }]);
  assert.equal(plan.applyMeta.length, 0);
});

test("newer local meta is pushed", () => {
  const plan = planSync({ books: [book("g1", { voice: "piper:b", meta: 500 })], remoteBooks: [row("g1", { meta: 100 })], userId: U });
  assert.equal(plan.pushBooks[0].voice, "piper:b");
});

test("a removal on another device removes it here, unless it was changed here later", () => {
  let plan = planSync({ books: [book("g1", { meta: 100 })], remoteBooks: [row("g1", { deleted: true, meta: 200 })], userId: U });
  assert.deepEqual(plan.deleteLocal, ["g1"]);
  plan = planSync({ books: [book("g1", { meta: 300 })], remoteBooks: [row("g1", { deleted: true, meta: 200 })], userId: U });
  assert.deepEqual(plan.deleteLocal, []);
  assert.equal(plan.pushBooks[0].deleted, false);
});

test("a removal here is pushed as a tombstone and then forgotten", () => {
  const stone = { bookId: "g1", at: 400, gutenbergId: 1, title: "Book g1", authors: [], voice: "piper:a", addedAt: 50 };
  const plan = planSync({ books: [], tombstones: [stone], remoteBooks: [row("g1", { meta: 100 })], userId: U });
  assert.equal(plan.pushBooks[0].deleted, true);
  assert.equal(plan.pushBooks[0].meta_updated_at, 400);
  assert.deepEqual(plan.clearTombstones, ["g1"]);
  assert.equal(plan.importBooks.length, 0);
});

test("a book re-added elsewhere after our removal comes back", () => {
  const stone = { bookId: "g1", at: 400, gutenbergId: 1, title: "t", authors: [], voice: "piper:a", addedAt: 50 };
  const plan = planSync({ books: [], tombstones: [stone], remoteBooks: [row("g1", { meta: 900 })], userId: U });
  assert.deepEqual(plan.importBooks.map((r) => r.book_id), ["g1"]);
  assert.equal(plan.pushBooks.length, 0);
});

test("the newer place in the book wins, either way", () => {
  const books = [book("g1"), book("g2")];
  const progress = {
    g1: { bookId: "g1", chapter: 2, position: 30, speed: 1, updatedAt: 1000 },
    g2: { bookId: "g2", chapter: 0, position: 5, speed: 1, updatedAt: 1000 },
  };
  const remoteBooks = [row("g1"), row("g2")];
  const remoteProgress = [
    { book_id: "g1", chapter: 3, position: 12.5, speed: 1.25, finished: false, updated_at: 2000 },
    { book_id: "g2", chapter: 0, position: 1, speed: 1, finished: false, updated_at: 500 },
  ];
  const plan = planSync({ books, progress, remoteBooks, remoteProgress, userId: U });
  assert.deepEqual(plan.applyProgress, [{ bookId: "g1", chapter: 3, position: 12.5, speed: 1.25, finished: false, updatedAt: 2000 }]);
  assert.deepEqual(plan.pushProgress.map((p) => [p.book_id, p.position]), [["g2", 5]]);
});

test("imported books bring their place along; deleted books don't push theirs", () => {
  const plan = planSync({
    books: [book("g2")],
    progress: { g2: { bookId: "g2", chapter: 1, position: 2, updatedAt: 10 } },
    remoteBooks: [row("g1"), row("g2", { deleted: true, meta: 200 })],
    remoteProgress: [{ book_id: "g1", chapter: 4, position: 9, speed: 1, finished: false, updated_at: 5 }],
    userId: U,
  });
  assert.deepEqual(plan.applyProgress.map((p) => p.bookId), ["g1"]);
  assert.deepEqual(plan.pushProgress, []);
  assert.deepEqual(plan.deleteLocal, ["g2"]);
});

test("statusesFor marks skipped chapters", () => {
  assert.deepEqual(statusesFor(4, [0, 2]), ["skipped", "pending", "skipped", "pending"]);
});
