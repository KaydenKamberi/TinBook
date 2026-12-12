// Keeps your shelf and your place in each book the same on every device you
// sign in on. Runs when the app opens, when it comes back to the front, a few
// seconds after you change something, and every minute while it's open.
import * as cloud from "./cloud.js";
import * as generator from "./generator.js";
import * as player from "./player.js";
import { STATUS } from "./scheduler.js";
import * as store from "./store.js";
import { planSync, statusesFor } from "./syncPlan.js";

const listeners = new Set();
const state = { user: null, syncing: false, lastSync: null, error: null };
let timer = null;
let interval = null;
let running = null;
let again = false;

function emit() {
  for (const fn of listeners) {
    try {
      fn({ ...state });
    } catch (error) {
      console.error(error);
    }
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  fn({ ...state });
  return () => listeners.delete(fn);
}

export const getState = () => ({ ...state });

/** Sync soon (several changes in a row become one sync). */
export function schedule(delay = 4000) {
  if (!state.user) return;
  clearTimeout(timer);
  timer = setTimeout(() => syncNow().catch(() => {}), delay);
}

export async function rememberRemoval(book) {
  const stones = (await store.getSetting("tombstones")) ?? [];
  stones.push({
    bookId: book.id,
    at: Date.now(),
    gutenbergId: book.gutenbergId,
    title: book.title,
    authors: book.authors,
    voice: book.voice,
    addedAt: book.addedAt,
  });
  await store.setSetting("tombstones", stones.filter((s, i, all) => all.findLastIndex((x) => x.bookId === s.bookId) === i));
  schedule();
}

export async function syncNow() {
  if (!state.user) return;
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    state.syncing = true;
    state.error = null;
    emit();
    try {
      await runOnce();
      state.lastSync = Date.now();
    } catch (error) {
      console.warn("Sync failed:", error);
      state.error = /fetch|network|offline/i.test(error.message) ? "Offline. Will sync when you're back online." : error.message;
    } finally {
      state.syncing = false;
      running = null;
      emit();
      if (again) {
        again = false;
        schedule(500);
      }
    }
  })();
  return running;
}

async function runOnce() {
  const db = cloud.supabase();
  const userId = state.user.id;
  const [{ data: remoteBooks, error: e1 }, { data: remoteProgress, error: e2 }] = await Promise.all([
    db.from("tinbook_books").select("*"),
    db.from("tinbook_progress").select("*"),
  ]);
  if (e1 || e2) throw new Error((e1 ?? e2).message);
  const [books, progress, tombstones] = await Promise.all([
    store.listBooks(),
    store.allProgress(),
    store.getSetting("tombstones").then((t) => t ?? []),
  ]);
  const plan = planSync({ books, progress, tombstones, remoteBooks, remoteProgress, userId });

  if (plan.pushBooks.length) {
    const { error } = await db.from("tinbook_books").upsert(plan.pushBooks, { onConflict: "user_id,book_id" });
    if (error) throw new Error(error.message);
  }
  if (plan.clearTombstones.length) {
    const clear = new Set(plan.clearTombstones);
    const now = (await store.getSetting("tombstones")) ?? [];
    await store.setSetting("tombstones", now.filter((t) => !clear.has(t.bookId)));
  }

  let changed = false;
  for (const id of plan.deleteLocal) {
    generator.cancelBook(id);
    if (player.getState().bookId === id) player.close();
    await store.deleteBook(id);
    changed = true;
  }
  for (const meta of plan.applyMeta) {
    await applyMeta(meta);
    changed = true;
  }
  for (const s of plan.settleMeta) {
    await store.updateBook(s.bookId, (b) => {
      b.metaUpdatedAt = s.metaUpdatedAt;
    });
  }
  for (const row of plan.importBooks) {
    try {
      await importBook(row);
      changed = true;
    } catch (error) {
      console.warn(`Couldn't bring ${row.title} to this device yet:`, error);
    }
  }
  for (const p of plan.applyProgress) {
    if (!(await store.getBook(p.bookId))) continue;
    await store.putProgress(p);
    player.externalProgress(p);
    changed = true;
  }
  if (plan.pushProgress.length) {
    const { error } = await db.from("tinbook_progress").upsert(plan.pushProgress, { onConflict: "user_id,book_id" });
    if (error) throw new Error(error.message);
  }
  if (changed) {
    window.dispatchEvent(new CustomEvent("tinbook:library-changed"));
    generator.kick();
  }
}

async function applyMeta({ bookId, voice, skipped, metaUpdatedAt }) {
  const before = await store.getBook(bookId);
  if (!before) return;
  const voiceChanged = before.voice !== voice;
  if (voiceChanged) generator.cancelBook(bookId);
  const skip = new Set(skipped);
  await store.updateBook(bookId, (b) => {
    b.metaUpdatedAt = metaUpdatedAt;
    if (voiceChanged) b.voice = voice;
    for (const chapter of b.chapters) {
      if (voiceChanged && (chapter.status === STATUS.DONE || chapter.status === STATUS.ERROR)) {
        chapter.status = STATUS.PENDING;
        chapter.duration = null;
        chapter.error = null;
      }
      if (skip.has(chapter.index) && chapter.status === STATUS.PENDING) chapter.status = STATUS.SKIPPED;
      if (!skip.has(chapter.index) && chapter.status === STATUS.SKIPPED) chapter.status = STATUS.PENDING;
    }
  });
  if (voiceChanged) await store.deleteAudio(bookId, before.chapters.map((_c, i) => i));
}

async function importBook(row) {
  const response = await fetch(`/api/book/${row.gutenberg_id}`);
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
  const statuses = statusesFor(body.chapters.length, row.skipped);
  const first = Math.max(0, statuses.indexOf("pending"));
  const record = {
    id: row.book_id,
    gutenbergId: row.gutenberg_id,
    title: row.title,
    authors: row.authors,
    voice: row.voice,
    addedAt: row.added_at,
    metaUpdatedAt: row.meta_updated_at,
    chapters: body.chapters.map((c, index) => ({
      index,
      title: c.title,
      words: c.words,
      status: statuses[index],
      duration: null,
      error: null,
    })),
  };
  try {
    await store.addBook(
      record,
      body.chapters.map((c) => c.text),
      { bookId: row.book_id, chapter: first, position: 0, speed: 1, updatedAt: 0 },
    );
  } catch (error) {
    if (error.code !== "exists") throw error;
  }
}

export async function setUser(user) {
  const changed = (user?.id ?? null) !== (state.user?.id ?? null);
  state.user = user;
  emit();
  if (user && changed) await syncNow();
  if (user && !interval) {
    interval = setInterval(() => {
      if (document.visibilityState === "visible") syncNow().catch(() => {});
    }, 60_000);
  }
  if (!user && interval) {
    clearInterval(interval);
    interval = null;
  }
}

/** Sign-in state, plus sync on open / when the app comes back to the front. */
export async function start() {
  await setUser(await cloud.currentUser());
  cloud.onAuthChange((user) => setUser(user));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncNow().catch(() => {});
  });
  window.addEventListener("online", () => syncNow().catch(() => {}));
}
