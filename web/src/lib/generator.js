// Generates chapter audio in the background, one chapter at a time, while the
// app is open. Picks the next chapter with scheduler.nextJob, downloads the
// book's voice first if it isn't on the device yet, and saves MP3s to IndexedDB.
import { chunkText } from "./chunk.js";
import { parseVoiceId } from "./catalog.js";
import * as engines from "./engines.js";
import { STOPPED, voiceStartMessage, worthRetrying } from "./failures.js";
import { STATUS, addPriority, nextJob, prunePriority } from "./scheduler.js";
import * as store from "./store.js";

const listeners = new Set();
const readyListeners = new Set();

const state = {
  current: null, // {bookId, index, voice, stage, done, total, loaded, bytes}
  priority: [],
  focusBookId: null,
  focusChapter: null,
  failedVoices: new Map(), // voiceId -> error message
  downloading: new Map(), // voiceId -> {loaded, total}
  installed: null, // Set of voice IDs, or null until known
};

let running = false;
let again = false;
let wakeLock = null;
let keepAwake = false;

function emit() {
  const snapshot = getState();
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch (error) {
      console.error(error);
    }
  }
}

export function getState() {
  return {
    current: state.current ? { ...state.current } : null,
    failedVoices: new Map(state.failedVoices),
    downloading: new Map(state.downloading),
    installed: state.installed ? new Set(state.installed) : null,
    priority: [...state.priority],
  };
}

/** fn(state) on every change. Returns an unsubscribe function. */
export function subscribe(fn) {
  listeners.add(fn);
  fn(getState());
  return () => listeners.delete(fn);
}

/** fn({bookId, index, failed?}) whenever a chapter finishes or fails. */
export function onChapterReady(fn) {
  readyListeners.add(fn);
  return () => readyListeners.delete(fn);
}

export async function refreshInstalled() {
  state.installed = await engines.installedVoices();
  emit();
  return state.installed;
}

/** Download a voice (shared by the Voices screen and automatic downloads). */
export async function ensureVoice(voiceId) {
  if (!state.installed) await refreshInstalled();
  if (state.installed.has(voiceId)) return;
  if (state.downloading.has(voiceId)) {
    // Someone else started it; wait for them.
    await new Promise((resolve, reject) => {
      const stop = subscribe((s) => {
        if (!s.downloading.has(voiceId)) {
          queueMicrotask(() => stop());
          if (s.installed?.has(voiceId)) resolve();
          else reject(new Error(s.failedVoices.get(voiceId) ?? "The voice download didn't finish."));
        }
      });
    });
    return;
  }
  state.downloading.set(voiceId, { loaded: 0, total: 0 });
  state.failedVoices.delete(voiceId);
  emit();
  try {
    await engines.downloadVoice(voiceId, (p) => {
      if (p.stage === "downloading") {
        state.downloading.set(voiceId, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
        emit();
      }
    });
    await refreshInstalled();
    // Kokoro: one model covers every Kokoro voice.
    if (!state.installed.has(voiceId)) state.installed.add(voiceId);
  } catch (error) {
    state.failedVoices.set(voiceId, `Couldn't download the voice: ${error.message}`);
    throw error;
  } finally {
    state.downloading.delete(voiceId);
    emit();
  }
}

export async function removeVoice(voiceId) {
  await engines.removeVoice(voiceId);
  await refreshInstalled();
}

/** The player is showing this chapter of this book. */
export function focus(bookId, chapter) {
  state.focusBookId = bookId;
  state.focusChapter = chapter;
  kick();
}

/** Generate this chapter next (also un-skips it or clears an error). */
export async function request(bookId, index) {
  const book = await store.getBook(bookId);
  const chapter = book?.chapters[index];
  if (!chapter) return;
  if (chapter.status === STATUS.SKIPPED || chapter.status === STATUS.ERROR) {
    await store.updateBook(bookId, (b) => {
      Object.assign(b.chapters[index], { status: STATUS.PENDING, error: null });
      if (chapter.status === STATUS.SKIPPED) b.metaUpdatedAt = Date.now();
    });
    if (chapter.status === STATUS.SKIPPED) store.notify("tinbook:meta", { bookId });
  }
  if (chapter.status !== STATUS.DONE) state.priority = addPriority(state.priority, bookId, index);
  if (state.failedVoices.has(book.voice)) state.failedVoices.delete(book.voice);
  emit();
  kick();
}

export async function requestAllSkipped(bookId) {
  const book = await store.updateBook(bookId, (b) => {
    for (const chapter of b.chapters) if (chapter.status === STATUS.SKIPPED) chapter.status = STATUS.PENDING;
    b.metaUpdatedAt = Date.now();
  });
  if (book) {
    store.notify("tinbook:meta", { bookId });
    kick();
  }
  return book;
}

/** Retry every chapter that failed, in one book. */
export async function retryErrors(bookId) {
  const book = await store.updateBook(bookId, (b) => {
    for (const chapter of b.chapters) {
      if (chapter.status === STATUS.ERROR) {
        chapter.status = STATUS.PENDING;
        chapter.error = null;
      }
    }
  });
  if (book) state.failedVoices.delete(book.voice);
  emit();
  kick();
}

/** Stop work on a book that is being deleted or re-voiced. */
export function cancelBook(bookId) {
  state.priority = state.priority.filter((p) => p.bookId !== bookId);
  if (state.current?.bookId === bookId) engines.stopAll();
}

export async function setKeepAwake(on) {
  keepAwake = Boolean(on);
  await store.setSetting("keepAwake", keepAwake);
  syncWakeLock();
}

async function syncWakeLock() {
  const want = keepAwake && state.current && document.visibilityState === "visible";
  try {
    if (want && !wakeLock && "wakeLock" in navigator) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    } else if (!want && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;
  }
}

export function kick() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  loop()
    .catch((error) => console.error("Generator stopped:", error))
    .finally(() => {
      running = false;
      state.current = null;
      emit();
      syncWakeLock();
      if (again) {
        again = false;
        kick();
      }
    });
}

async function loop() {
  for (;;) {
    again = false;
    const [books, progress] = await Promise.all([store.listBooks(), store.allProgress()]);
    state.priority = prunePriority(state.priority, books);
    const usable = books.filter((b) => !state.failedVoices.has(b.voice));
    const job = nextJob(usable, progress, {
      priority: state.priority,
      focusBookId: state.focusBookId,
      focusChapter: state.focusChapter,
    });
    if (!job) return;
    const book = books.find((b) => b.id === job.bookId);
    await generateChapter(book, job.index);
  }
}

async function generateChapter(book, index) {
  const voice = book.voice;
  state.current = { bookId: book.id, index, voice, stage: "starting", done: 0, total: 0 };
  emit();
  syncWakeLock();

  try {
    await ensureVoice(voice);
  } catch {
    return; // failedVoices now blocks this book until the user retries
  }

  // Until the engine has loaded the voice, a failure is the voice's (it would
  // fail every chapter the same way); after that, it's this chapter's.
  let blame = "voice";
  try {
    const text = await store.getText(book.id, index);
    const { engine } = parseVoiceId(voice);
    const chunks = chunkText(text ?? "", engine === "kokoro" ? 240 : 400);
    if (!chunks.length) {
      blame = "chapter";
      throw new Error("This chapter has no text to read.");
    }
    state.current = { ...state.current, stage: "loading", loaded: 0, total: 0 };
    emit();
    const onProgress = (p) => {
      if (p.stage === "ready") blame = "chapter";
      if (!state.current) return;
      if (p.stage === "downloading") state.current = { ...state.current, stage: "loading", loaded: p.loaded, total: p.total };
      else if (p.stage === "ready") state.current = { ...state.current, stage: "speaking", done: 0, total: p.total };
      else if (p.stage === "speaking") state.current = { ...state.current, stage: "speaking", done: p.done, total: p.total };
      else return;
      emit();
    };
    let made;
    try {
      made = await engines.synthesize(voice, chunks, onProgress);
    } catch (error) {
      if (!worthRetrying(error.message) || !(await stillWanted(book.id, voice, index))) throw error;
      // engines.synthesize has already swapped in a fresh worker.
      console.warn("Trying the chapter once more on a fresh engine:", error);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (!(await stillWanted(book.id, voice, index))) throw error;
      blame = "voice";
      made = await engines.synthesize(voice, chunks, onProgress);
    }
    const { blob, duration } = made;
    // The book may have been deleted or switched to another voice meanwhile.
    const latest = await store.getBook(book.id);
    if (!latest || latest.voice !== voice || latest.chapters[index]?.status !== STATUS.PENDING) return;
    await store.putAudio(book.id, index, { blob, duration, voice });
    await store.updateChapter(book.id, index, { status: STATUS.DONE, duration, error: null });
    state.priority = state.priority.filter((p) => !(p.bookId === book.id && p.index === index));
    for (const fn of readyListeners) {
      try {
        fn({ bookId: book.id, index });
      } catch (error) {
        console.error(error);
      }
    }
  } catch (error) {
    const latest = await store.getBook(book.id);
    if (!latest || latest.voice !== voice) return; // cancelled on purpose
    if (error.message === STOPPED) return;
    console.error(error);
    if (blame === "voice") {
      // Pause the books that use this voice, with one Try again, instead of
      // failing their chapters one after another. The chapter stays pending.
      state.failedVoices.set(voice, voiceStartMessage(error.message));
      return;
    }
    await store.updateChapter(book.id, index, { status: STATUS.ERROR, error: error.message });
    for (const fn of readyListeners) {
      try {
        fn({ bookId: book.id, index, failed: true });
      } catch (err) {
        console.error(err);
      }
    }
  } finally {
    state.current = null;
    emit();
  }
}

/** Is this chapter still waiting to be made in this voice? */
async function stillWanted(bookId, voice, index) {
  const latest = await store.getBook(bookId);
  return Boolean(latest && latest.voice === voice && latest.chapters[index]?.status === STATUS.PENDING);
}

/** Load settings, start generating, keep the wake lock in sync. */
export async function start() {
  keepAwake = Boolean(await store.getSetting("keepAwake"));
  document.addEventListener("visibilitychange", syncWakeLock);
  refreshInstalled().catch(() => {});
  kick();
}
