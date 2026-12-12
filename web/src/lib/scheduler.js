// Which chapter to generate next. Pure functions, no browser APIs (unit-tested).
//
// Chapter statuses: "pending" (to generate), "done", "skipped" (before the
// chosen start chapter; never generated unless asked), "error".
//
// Order:
//  1. Explicit requests (newest first): a chapter the player jumped to, a
//     skipped chapter the user tapped Generate on.
//  2. The book in focus (open in the player): from the current chapter
//     forward, then wrapping round to earlier pending chapters.
//  3. Every other book, oldest first, the same way from its saved chapter.

export const STATUS = Object.freeze({
  PENDING: "pending",
  DONE: "done",
  SKIPPED: "skipped",
  ERROR: "error",
});

function scanFrom(chapters, start) {
  const n = chapters.length;
  if (!n) return -1;
  const from = Math.min(Math.max(0, start | 0), n - 1);
  for (let i = from; i < n; i++) if (chapters[i].status === STATUS.PENDING) return i;
  for (let i = 0; i < from; i++) if (chapters[i].status === STATUS.PENDING) return i;
  return -1;
}

/**
 * @param {{id: string, addedAt: number, chapters: {status: string}[]}[]} books
 * @param {Record<string, {chapter?: number}>} progress  saved positions by book id
 * @param {{priority?: {bookId: string, index: number}[], focusBookId?: string|null, focusChapter?: number|null}} state
 * @returns {{bookId: string, index: number} | null}
 */
export function nextJob(books, progress = {}, state = {}) {
  const byId = new Map(books.map((b) => [b.id, b]));
  for (const want of state.priority ?? []) {
    const book = byId.get(want.bookId);
    if (book && book.chapters[want.index]?.status === STATUS.PENDING) {
      return { bookId: book.id, index: want.index };
    }
  }
  const focus = state.focusBookId ? byId.get(state.focusBookId) : null;
  if (focus) {
    const start = state.focusChapter ?? progress[focus.id]?.chapter ?? 0;
    const index = scanFrom(focus.chapters, start);
    if (index >= 0) return { bookId: focus.id, index };
  }
  const others = books.filter((b) => b !== focus).sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
  for (const book of others) {
    const index = scanFrom(book.chapters, progress[book.id]?.chapter ?? 0);
    if (index >= 0) return { bookId: book.id, index };
  }
  return null;
}

/** Put a request at the front of the priority list (deduplicated, capped). */
export function addPriority(priority, bookId, index, limit = 50) {
  const rest = (priority ?? []).filter((p) => !(p.bookId === bookId && p.index === index));
  return [{ bookId, index }, ...rest].slice(0, limit);
}

/** Drop requests whose chapter no longer needs generating. */
export function prunePriority(priority, books) {
  const byId = new Map(books.map((b) => [b.id, b]));
  return (priority ?? []).filter((p) => byId.get(p.bookId)?.chapters[p.index]?.status === STATUS.PENDING);
}

/** Next chapter after `from` that isn't skipped, or -1. */
export function nextPlayable(chapters, from) {
  for (let i = from + 1; i < chapters.length; i++) if (chapters[i].status !== STATUS.SKIPPED) return i;
  return -1;
}

/** Previous chapter before `from` that isn't skipped, or -1. */
export function prevPlayable(chapters, from) {
  for (let i = Math.min(from, chapters.length) - 1; i >= 0; i--) if (chapters[i].status !== STATUS.SKIPPED) return i;
  return -1;
}

/** Counts by status, and whether the book is complete (all done or skipped). */
export function summarize(book) {
  const counts = { done: 0, skipped: 0, pending: 0, error: 0, total: book.chapters.length };
  for (const chapter of book.chapters) {
    if (chapter.status in counts) counts[chapter.status] += 1;
  }
  counts.complete = counts.pending === 0 && counts.error === 0;
  return counts;
}

/** Build the chapter list for a new book that starts at `startChapter`. */
export function initialChapters(chapters, startChapter = 0) {
  if (!Number.isInteger(startChapter) || startChapter < 0 || startChapter >= chapters.length) {
    throw new RangeError("Start chapter is out of range");
  }
  return chapters.map((chapter, index) => ({
    index,
    title: chapter.title,
    words: chapter.words,
    status: index < startChapter ? STATUS.SKIPPED : STATUS.PENDING,
    duration: null,
    error: null,
  }));
}
