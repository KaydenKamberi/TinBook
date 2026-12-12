// Works out what to send and what to change when syncing with the cloud.
// Pure functions (unit-tested); lib/sync.js carries the plan out.
//
// What syncs: which books are on the shelf, each book's voice and skipped
// chapters ("meta"), and your place in each book. Audio never syncs.
// Conflicts: for meta, the newer metaUpdatedAt wins; for your place, the
// newer updatedAt wins. A book removed on one device leaves a tombstone so
// the removal reaches the others.

export function skippedOf(book) {
  return book.chapters.filter((c) => c.status === "skipped").map((c) => c.index);
}

export const metaTime = (book) => book.metaUpdatedAt ?? book.addedAt ?? 0;

export function bookRow(book, userId) {
  return {
    user_id: userId,
    book_id: book.id,
    gutenberg_id: book.gutenbergId,
    title: book.title,
    authors: book.authors ?? [],
    voice: book.voice,
    skipped: skippedOf(book),
    added_at: book.addedAt ?? 0,
    meta_updated_at: metaTime(book),
    deleted: false,
  };
}

export function tombstoneRow(stone, userId) {
  return {
    user_id: userId,
    book_id: stone.bookId,
    gutenberg_id: stone.gutenbergId,
    title: stone.title,
    authors: stone.authors ?? [],
    voice: stone.voice,
    skipped: [],
    added_at: stone.addedAt ?? 0,
    meta_updated_at: stone.at,
    deleted: true,
  };
}

export function progressRow(progress, userId) {
  return {
    user_id: userId,
    book_id: progress.bookId,
    chapter: progress.chapter ?? 0,
    position: progress.position ?? 0,
    speed: progress.speed ?? 1,
    finished: Boolean(progress.finished),
    updated_at: progress.updatedAt ?? 0,
  };
}

const sameList = (a, b) => a.length === b.length && [...a].sort((x, y) => x - y).every((v, i) => v === [...b].sort((x, y) => x - y)[i]);

/**
 * @param {object} input
 * @param {object[]} input.books        local book records
 * @param {Record<string, object>} input.progress  local progress by book id
 * @param {object[]} input.tombstones   [{bookId, at, gutenbergId, title, authors, voice, addedAt}]
 * @param {object[]} input.remoteBooks  rows of tinbook_books
 * @param {object[]} input.remoteProgress rows of tinbook_progress
 * @param {string} input.userId
 */
export function planSync({ books, progress = {}, tombstones = [], remoteBooks = [], remoteProgress = [], userId }) {
  const plan = {
    pushBooks: [],
    importBooks: [],
    deleteLocal: [],
    applyMeta: [],
    settleMeta: [],
    pushProgress: [],
    applyProgress: [],
    clearTombstones: [],
  };
  const local = new Map(books.map((b) => [b.id, b]));
  const remote = new Map(remoteBooks.map((r) => [r.book_id, r]));
  const stones = new Map(tombstones.map((t) => [t.bookId, t]));
  const ids = new Set([...local.keys(), ...remote.keys(), ...stones.keys()]);
  const willHave = new Set();

  for (const id of ids) {
    const L = local.get(id);
    const R = remote.get(id);
    const T = stones.get(id);

    if (!L && T) {
      if (R && !R.deleted && R.meta_updated_at > T.at) {
        plan.importBooks.push(R); // added again on another device after we removed it
        willHave.add(id);
      } else if (!R || !R.deleted || R.meta_updated_at < T.at) {
        plan.pushBooks.push(tombstoneRow(T, userId));
      }
      plan.clearTombstones.push(id);
      continue;
    }
    if (L && !R) {
      plan.pushBooks.push(bookRow(L, userId));
      willHave.add(id);
      continue;
    }
    if (!L && R) {
      if (!R.deleted) {
        plan.importBooks.push(R);
        willHave.add(id);
      }
      continue;
    }
    // On both sides.
    const lt = metaTime(L);
    if (R.deleted) {
      if (R.meta_updated_at >= lt) plan.deleteLocal.push(id);
      else {
        plan.pushBooks.push(bookRow(L, userId));
        willHave.add(id);
      }
      continue;
    }
    willHave.add(id);
    if (R.meta_updated_at > lt) {
      const changed = R.voice !== L.voice || !sameList(R.skipped ?? [], skippedOf(L));
      if (changed) plan.applyMeta.push({ bookId: id, voice: R.voice, skipped: R.skipped ?? [], metaUpdatedAt: R.meta_updated_at });
      else plan.settleMeta.push({ bookId: id, metaUpdatedAt: R.meta_updated_at });
    } else if (lt > R.meta_updated_at) {
      plan.pushBooks.push(bookRow(L, userId));
    }
  }

  const remoteP = new Map(remoteProgress.map((r) => [r.book_id, r]));
  for (const id of willHave) {
    const LP = progress[id];
    const RP = remoteP.get(id);
    const lt = LP?.updatedAt ?? 0;
    const rt = RP?.updated_at ?? 0;
    if (RP && rt > lt) {
      plan.applyProgress.push({
        bookId: id,
        chapter: RP.chapter,
        position: RP.position,
        speed: RP.speed,
        finished: RP.finished,
        updatedAt: rt,
      });
    } else if (LP && lt > rt) {
      plan.pushProgress.push(progressRow(LP, userId));
    }
  }
  return plan;
}

/** Chapter statuses for a book imported from the cloud. */
export function statusesFor(chapterCount, skipped) {
  const set = new Set(skipped ?? []);
  return Array.from({ length: chapterCount }, (_v, i) => (set.has(i) ? "skipped" : "pending"));
}
