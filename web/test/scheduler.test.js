import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addPriority,
  initialChapters,
  nextJob,
  nextPlayable,
  prevPlayable,
  prunePriority,
  summarize,
} from "../src/lib/scheduler.js";

const book = (id, statuses, addedAt = 0) => ({
  id,
  addedAt,
  chapters: statuses.map((status) => ({ status })),
});

test("generates the focused book from the current chapter forward, then wraps", () => {
  const b = book("a", ["pending", "pending", "done", "pending"]);
  assert.deepEqual(nextJob([b], {}, { focusBookId: "a", focusChapter: 2 }), { bookId: "a", index: 3 });
  b.chapters[3].status = "done";
  assert.deepEqual(nextJob([b], {}, { focusBookId: "a", focusChapter: 2 }), { bookId: "a", index: 0 });
});

test("skipped chapters are never generated", () => {
  const b = book("a", ["skipped", "skipped", "done"]);
  assert.equal(nextJob([b], {}, { focusBookId: "a", focusChapter: 0 }), null);
});

test("priority requests come first, newest first", () => {
  const a = book("a", ["pending", "pending", "pending", "pending"]);
  let priority = addPriority([], "a", 1);
  priority = addPriority(priority, "a", 3);
  assert.deepEqual(nextJob([a], {}, { priority, focusBookId: "a", focusChapter: 0 }), { bookId: "a", index: 3 });
});

test("jumping ahead: requested chapter, then continues forward from it", () => {
  const a = book("a", Array(25).fill("pending"));
  a.chapters[5].status = "done";
  const priority = addPriority([], "a", 19);
  assert.deepEqual(nextJob([a], {}, { priority, focusBookId: "a", focusChapter: 19 }), { bookId: "a", index: 19 });
  a.chapters[19].status = "done";
  const pruned = prunePriority(priority, [a]);
  assert.deepEqual(pruned, []);
  assert.deepEqual(nextJob([a], {}, { priority: pruned, focusBookId: "a", focusChapter: 19 }), { bookId: "a", index: 20 });
});

test("other books follow, oldest first, from their saved chapter", () => {
  const a = book("a", ["done", "done"], 2);
  const b = book("b", ["pending", "pending", "pending"], 3);
  const c = book("c", ["pending", "pending"], 1);
  const progress = { b: { chapter: 2 }, c: { chapter: 1 } };
  assert.deepEqual(nextJob([a, b, c], progress, { focusBookId: "a" }), { bookId: "c", index: 1 });
});

test("priority for a missing book or a non-pending chapter is ignored", () => {
  const a = book("a", ["done", "pending"]);
  const priority = [
    { bookId: "zzz", index: 0 },
    { bookId: "a", index: 0 },
  ];
  assert.deepEqual(nextJob([a], {}, { priority }), { bookId: "a", index: 1 });
});

test("errors are not retried automatically", () => {
  assert.equal(nextJob([book("a", ["error", "done"])], {}, {}), null);
});

test("addPriority dedupes and caps", () => {
  let p = [];
  for (let i = 0; i < 60; i++) p = addPriority(p, "a", i % 55);
  assert.equal(p.length, 50);
  assert.equal(new Set(p.map((x) => x.index)).size, 50);
});

test("next/prev playable skip skipped chapters", () => {
  const chapters = ["skipped", "skipped", "done", "pending", "skipped", "done"].map((status) => ({ status }));
  assert.equal(nextPlayable(chapters, 2), 3);
  assert.equal(nextPlayable(chapters, 3), 5);
  assert.equal(nextPlayable(chapters, 5), -1);
  assert.equal(prevPlayable(chapters, 2), -1);
  assert.equal(prevPlayable(chapters, 5), 3);
});

test("summarize counts and completeness", () => {
  assert.deepEqual(summarize(book("a", ["done", "skipped", "pending"])), {
    done: 1,
    skipped: 1,
    pending: 1,
    error: 0,
    total: 3,
    complete: false,
  });
  assert.equal(summarize(book("a", ["done", "skipped"])).complete, true);
  assert.equal(summarize(book("a", ["done", "error"])).complete, false);
});

test("initialChapters skips everything before the start chapter", () => {
  const chapters = initialChapters(
    [
      { title: "One", words: 10 },
      { title: "Two", words: 20 },
      { title: "Three", words: 30 },
    ],
    1,
  );
  assert.deepEqual(
    chapters.map((c) => c.status),
    ["skipped", "pending", "pending"],
  );
  assert.equal(chapters[2].title, "Three");
  assert.throws(() => initialChapters([{ title: "x", words: 1 }], 1), RangeError);
  assert.throws(() => initialChapters([{ title: "x", words: 1 }], -1), RangeError);
  assert.throws(() => initialChapters([{ title: "x", words: 1 }], 0.5), RangeError);
});
