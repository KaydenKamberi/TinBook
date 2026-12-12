// Everything Tinbook keeps on the device, in IndexedDB:
//   books     {id, gutenbergId, title, authors, voice, addedAt, chapters: [...]}
//   texts     "<bookId>:<index>" -> chapter text
//   audio     "<bookId>:<index>" -> {blob (audio/mpeg), duration, voice}
//   progress  {bookId, chapter, position, speed, updatedAt}
//   settings  key -> value

const DB_NAME = "tinbook";
const DB_VERSION = 1;

let dbPromise = null;

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
  });
}

export function openDb(factory = globalThis.indexedDB) {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = factory.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("books")) db.createObjectStore("books", { keyPath: "id" });
        if (!db.objectStoreNames.contains("texts")) db.createObjectStore("texts");
        if (!db.objectStoreNames.contains("audio")) db.createObjectStore("audio");
        if (!db.objectStoreNames.contains("progress")) db.createObjectStore("progress", { keyPath: "bookId" });
        if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

/** For tests: close and forget the cached connection. */
export async function _resetForTests() {
  if (dbPromise) (await dbPromise).close();
  dbPromise = null;
}

export const key = (bookId, index) => `${bookId}:${index}`;

async function get(storeName, id) {
  const db = await openDb();
  return promisify(db.transaction(storeName).objectStore(storeName).get(id));
}

async function put(storeName, value, id) {
  const db = await openDb();
  const tx = db.transaction(storeName, "readwrite");
  tx.objectStore(storeName).put(value, id);
  await done(tx);
}

export async function listBooks() {
  const db = await openDb();
  const books = await promisify(db.transaction("books").objectStore("books").getAll());
  return books.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
}

export const getBook = (id) => get("books", id);

/**
 * Save a new book with its chapter texts. Throws if it already exists.
 * @param {object} book  book record (chapters without text)
 * @param {string[]} texts  chapter texts, same order as book.chapters
 * @param {object} progress  initial progress record
 */
export async function addBook(book, texts, progress) {
  const db = await openDb();
  const tx = db.transaction(["books", "texts", "progress"], "readwrite");
  const books = tx.objectStore("books");
  const existing = await promisify(books.get(book.id));
  if (existing) {
    tx.abort();
    const error = new Error("This book is already in your library.");
    error.code = "exists";
    throw error;
  }
  books.put(book);
  const textStore = tx.objectStore("texts");
  texts.forEach((text, index) => textStore.put(text, key(book.id, index)));
  tx.objectStore("progress").put(progress);
  await done(tx);
}

/** Read-modify-write a book atomically. `change(book)` mutates or returns a new book. */
export async function updateBook(id, change) {
  const db = await openDb();
  const tx = db.transaction("books", "readwrite");
  const store = tx.objectStore("books");
  const book = await promisify(store.get(id));
  if (!book) {
    tx.abort();
    return null;
  }
  const result = change(book) ?? book;
  store.put(result);
  await done(tx);
  return result;
}

export async function updateChapter(bookId, index, patch) {
  return updateBook(bookId, (book) => {
    if (book.chapters[index]) Object.assign(book.chapters[index], patch);
  });
}

export async function deleteBook(id) {
  const db = await openDb();
  const tx = db.transaction(["books", "texts", "audio", "progress"], "readwrite");
  const book = await promisify(tx.objectStore("books").get(id));
  const count = book?.chapters?.length ?? 0;
  tx.objectStore("books").delete(id);
  tx.objectStore("progress").delete(id);
  for (let i = 0; i < count; i++) {
    tx.objectStore("texts").delete(key(id, i));
    tx.objectStore("audio").delete(key(id, i));
  }
  await done(tx);
}

export const getText = (bookId, index) => get("texts", key(bookId, index));
export const getAudio = (bookId, index) => get("audio", key(bookId, index));
export const putAudio = (bookId, index, record) => put("audio", record, key(bookId, index));

export async function deleteAudio(bookId, indexes) {
  const db = await openDb();
  const tx = db.transaction("audio", "readwrite");
  for (const index of indexes) tx.objectStore("audio").delete(key(bookId, index));
  await done(tx);
}

export const getProgress = (bookId) => get("progress", bookId);

export async function allProgress() {
  const db = await openDb();
  const rows = await promisify(db.transaction("progress").objectStore("progress").getAll());
  return Object.fromEntries(rows.map((row) => [row.bookId, row]));
}

export function notify(type, detail) {
  if (typeof window !== "undefined" && window.dispatchEvent) window.dispatchEvent(new CustomEvent(type, { detail }));
}

export async function saveProgress(progress) {
  const record = { ...progress, updatedAt: Date.now() };
  await put("progress", record);
  notify("tinbook:progress", record);
  return record;
}

/** Store a place in a book exactly as given (sync uses this to keep the other device's time). */
export async function putProgress(progress) {
  await put("progress", progress);
}

export const getSetting = (name) => get("settings", name);
export const setSetting = (name, value) => put("settings", value, name);
