// The audio player: plays chapter MP3s from IndexedDB, saves your place,
// waits (and asks the generator) when the next chapter isn't made yet, and
// wires up lock-screen / headphone controls (Media Session).
import * as generator from "./generator.js";
import { STATUS, nextPlayable, prevPlayable } from "./scheduler.js";
import * as store from "./store.js";

export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SAVE_EVERY_MS = 5000;
// A tiny silent MP3, played on the first tap so phones allow later autoplay.
const SILENCE =
  "data:audio/mpeg;base64,/+MYxAAAAANIAAAAAExBTUUDAAkIAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/+MYxAAAAANIAAAAAExBTUUDAAkIAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/+MYxAAAAANIAAAAAExBTUUDAAkIAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/+MYxAAAAANIAAAAAExBTUUDAAkIAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const listeners = new Set();
const audio = new Audio();
audio.preload = "auto";

const state = {
  bookId: null,
  book: null,
  chapter: 0,
  waiting: false, // chapter not generated yet
  wantPlay: false, // start playing when the waited-for chapter arrives
  speed: 1,
  ended: false,
  error: null,
};

let objectUrl = null;
let saveTimer = null;
let pendingSeek = null;
let unlocked = false;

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
    ...state,
    playing: !audio.paused && !state.waiting,
    position: audio.currentTime || 0,
    duration: Number.isFinite(audio.duration) ? audio.duration : state.book?.chapters[state.chapter]?.duration ?? 0,
    buffering: audio.readyState < 3 && !audio.paused,
  };
}

export function subscribe(fn) {
  listeners.add(fn);
  fn(getState());
  return () => listeners.delete(fn);
}

/** Call from a tap handler before anything slow, so phones allow autoplay later. */
export function unlock() {
  if (unlocked || objectUrl) return;
  unlocked = true;
  try {
    const silent = new Audio(SILENCE);
    silent.play().catch(() => {});
    if (!audio.src) {
      audio.src = SILENCE;
      audio.play().then(() => audio.pause()).catch(() => {});
    }
  } catch {
    // ignore
  }
}

let lastSaved = null; // what was last written, so unchanged saves are skipped

export async function save() {
  if (!state.bookId) return;
  const record = {
    bookId: state.bookId,
    chapter: state.chapter,
    position: state.waiting ? pendingSeek ?? 0 : audio.currentTime || 0,
    speed: state.speed,
    finished: state.ended,
  };
  // Saving an unchanged place would give it a newer time and could
  // overwrite a newer place synced from another device.
  if (
    lastSaved &&
    lastSaved.bookId === record.bookId &&
    lastSaved.chapter === record.chapter &&
    Math.abs(lastSaved.position - record.position) < 1 &&
    lastSaved.speed === record.speed &&
    lastSaved.finished === record.finished
  ) {
    return;
  }
  lastSaved = record;
  await store.saveProgress(record);
}

/** Sync brought a newer place for a book from another device. */
export async function externalProgress(p) {
  if (p.bookId !== state.bookId) return;
  lastSaved = { bookId: p.bookId, chapter: p.chapter, position: p.position, speed: p.speed, finished: p.finished };
  if (!audio.paused && !state.waiting) return; // listening here right now: keep going
  state.speed = p.speed ?? state.speed;
  if (p.chapter === state.chapter && Math.abs((audio.currentTime || 0) - p.position) < 2) return;
  state.chapter = p.chapter;
  await load(p.chapter, p.position, false);
}

function startSaving() {
  stopSaving();
  saveTimer = setInterval(() => save().catch(() => {}), SAVE_EVERY_MS);
}

function stopSaving() {
  if (saveTimer) clearInterval(saveTimer);
  saveTimer = null;
}

async function reloadBook() {
  if (!state.bookId) return;
  state.book = await store.getBook(state.bookId);
  emit();
}

/** Open a book at its saved place (or `chapter`). */
export async function open(bookId, { chapter = null, play = false } = {}) {
  if (state.bookId && state.bookId !== bookId) {
    await save().catch(() => {});
    audio.pause();
  }
  state.bookId = bookId; // set right away so a second open() for this book is skipped
  const book = await store.getBook(bookId);
  if (!book) {
    state.bookId = null;
    state.book = null;
    emit();
    throw new Error("That book isn't in your library any more.");
  }
  const progress = await store.getProgress(bookId);
  state.bookId = bookId;
  state.book = book;
  state.speed = progress?.speed ?? (await store.getSetting("speed")) ?? 1;
  state.ended = false;
  const start = Math.max(0, chapter ?? progress?.chapter ?? book.chapters.findIndex((c) => c.status !== STATUS.SKIPPED));
  const position = chapter === null || chapter === progress?.chapter ? progress?.position ?? 0 : 0;
  // Opening a book isn't a change of place: don't save it as one.
  state.chapter = start;
  lastSaved = progress ? { bookId, chapter: progress.chapter, position: progress.position, speed: progress.speed, finished: progress.finished } : null;
  await load(start, position, play);
}

/** Load a chapter; plays when ready if `play`. */
export async function load(index, position = 0, play = false) {
  if (!state.book) return;
  const fresh = await store.getBook(state.bookId);
  if (!fresh) return close();
  state.book = fresh;
  const chapter = fresh.chapters[index];
  if (!chapter) return;
  const changed = index !== state.chapter;
  state.chapter = index;
  state.error = null;
  state.ended = false;
  generator.focus(state.bookId, index);

  const record = chapter.status === STATUS.DONE ? await store.getAudio(state.bookId, index) : null;
  if (chapter.status === STATUS.DONE && !record) {
    // Marked done but the audio is gone (storage cleared): make it again.
    await store.updateChapter(state.bookId, index, { status: STATUS.PENDING });
  }
  if (!record) {
    audio.pause();
    state.waiting = true;
    state.wantPlay = play;
    pendingSeek = position;
    generator.request(state.bookId, index);
    emit();
    if (changed) save().catch(() => {});
    updateMediaSession();
    return;
  }

  state.waiting = false;
  state.wantPlay = false;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(record.blob);
  pendingSeek = position > 0 ? position : null;
  audio.src = objectUrl;
  audio.playbackRate = state.speed;
  audio.defaultPlaybackRate = state.speed;
  audio.load();
  updateMediaSession();
  emit();
  if (changed) save().catch(() => {});
  if (play) {
    try {
      await audio.play();
    } catch (error) {
      if (error?.name !== "AbortError") {
        state.error = "Tap play to start.";
        emit();
      }
    }
  }
}

export function close() {
  save().catch(() => {});
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null;
  stopSaving();
  state.bookId = null;
  state.book = null;
  state.waiting = false;
  emit();
}

export async function toggle() {
  if (!state.bookId) return;
  if (state.waiting) {
    state.wantPlay = !state.wantPlay;
    emit();
    return;
  }
  if (audio.paused) {
    if (state.ended) {
      const first = state.book.chapters.findIndex((c) => c.status !== STATUS.SKIPPED);
      await load(first, 0, true);
      return;
    }
    await audio.play().catch(() => {});
  } else {
    audio.pause();
  }
}

export function seekBy(seconds) {
  if (state.waiting || !audio.src) return;
  const duration = Number.isFinite(audio.duration) ? audio.duration : Infinity;
  audio.currentTime = Math.max(0, Math.min(duration - 0.25, audio.currentTime + seconds));
  emit();
}

export function seekTo(seconds) {
  if (state.waiting || !audio.src) return;
  audio.currentTime = Math.max(0, seconds);
  emit();
}

export async function next() {
  if (!state.book) return;
  const index = nextPlayable(state.book.chapters, state.chapter);
  if (index >= 0) await load(index, 0, !audio.paused || state.wantPlay);
}

export async function prev() {
  if (!state.book) return;
  if (!state.waiting && audio.currentTime > 5) {
    audio.currentTime = 0;
    return;
  }
  const index = prevPlayable(state.book.chapters, state.chapter);
  if (index >= 0) await load(index, 0, !audio.paused || state.wantPlay);
  else seekTo(0);
}

/** Jump to any chapter (generating it next if needed). */
export async function playChapter(index) {
  await load(index, 0, true);
}

export async function setSpeed(speed) {
  state.speed = speed;
  audio.playbackRate = speed;
  audio.defaultPlaybackRate = speed;
  await store.setSetting("speed", speed);
  await save();
  emit();
}

function updateMediaSession() {
  if (!("mediaSession" in navigator) || !state.book) return;
  const chapter = state.book.chapters[state.chapter];
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: chapter?.title ?? state.book.title,
      artist: state.book.authors?.[0] ?? "",
      album: state.book.title,
      artwork: [
        { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    });
  } catch {
    // ignore
  }
}

function setupMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const handlers = {
    play: () => toggle(),
    pause: () => audio.pause(),
    seekbackward: (d) => seekBy(-(d?.seekOffset ?? 30)),
    seekforward: (d) => seekBy(d?.seekOffset ?? 30),
    previoustrack: () => prev(),
    nexttrack: () => next(),
    seekto: (d) => d?.seekTime != null && seekTo(d.seekTime),
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      // not supported on this browser
    }
  }
}

audio.addEventListener("loadedmetadata", () => {
  if (pendingSeek != null && audio.src === objectUrl) {
    audio.currentTime = Math.min(pendingSeek, Math.max(0, audio.duration - 0.5));
    pendingSeek = null;
  }
  audio.playbackRate = state.speed;
  emit();
});
audio.addEventListener("play", () => {
  startSaving();
  emit();
});
audio.addEventListener("pause", () => {
  stopSaving();
  save().catch(() => {});
  emit();
});
audio.addEventListener("timeupdate", () => emit());
audio.addEventListener("waiting", () => emit());
audio.addEventListener("playing", () => emit());
audio.addEventListener("error", () => {
  if (!audio.src || audio.src === SILENCE || audio.src.startsWith("data:")) return;
  state.error = "This chapter's audio couldn't be played.";
  emit();
});
audio.addEventListener("ended", async () => {
  if (audio.src !== objectUrl) return;
  const index = nextPlayable(state.book?.chapters ?? [], state.chapter);
  if (index < 0) {
    state.ended = true;
    await save().catch(() => {});
    emit();
    return;
  }
  await load(index, 0, true);
});

generator.onChapterReady(async ({ bookId, index, failed }) => {
  if (bookId !== state.bookId) return;
  await reloadBook();
  if (failed) return; // the player shows the error and a Try again button
  if (state.waiting && index === state.chapter) {
    await load(index, pendingSeek ?? 0, state.wantPlay);
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") save().catch(() => {});
});
window.addEventListener("pagehide", () => save().catch(() => {}));

setupMediaSession();

export const _audioForTests = audio;
