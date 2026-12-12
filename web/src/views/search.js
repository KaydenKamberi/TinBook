// Find books on Project Gutenberg, then add one (voice + starting chapter).
import { estimateMinutes } from "../lib/chunk.js";
import * as generator from "../lib/generator.js";
import * as player from "../lib/player.js";
import { initialChapters } from "../lib/scheduler.js";
import * as store from "../lib/store.js";
import { $, authorsLine, coverHtml, esc, fmtDuration, openSheet, toast } from "../ui.js";
import { getBooks } from "./library.js";
import { fillVoiceSelect, voiceHint } from "./voicePicker.js";

let query = "";
let page = 1;
let results = [];
let message = "";
let loading = false;
let hasMore = false;
let onAdded = () => {};

const bookCache = new Map();

export function setOnAdded(fn) {
  onAdded = fn;
}

export const bookId = (gutenbergId) => `g${gutenbergId}`;

async function api(path) {
  let response;
  try {
    response = await fetch(path);
  } catch {
    throw new Error("You're offline, so Gutenberg can't be reached. Books already in your library still play.");
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    // not JSON
  }
  if (!response.ok) throw new Error(body?.error ?? `The server answered ${response.status}. Try again in a moment.`);
  return body;
}

async function runSearch(more = false) {
  if (!query) return;
  loading = true;
  message = "";
  if (!more) {
    page = 1;
    results = [];
  }
  render();
  try {
    const body = await api(`/api/search?q=${encodeURIComponent(query)}&page=${page}`);
    const seen = new Set(results.map((r) => r.gutenberg_id));
    const fresh = body.results.filter((r) => !seen.has(r.gutenberg_id));
    results = results.concat(fresh);
    hasMore = body.results.length >= 20;
    if (!results.length) message = `No English books matched "${query}". Try a title or an author's last name.`;
  } catch (error) {
    message = error.message;
    hasMore = false;
  } finally {
    loading = false;
    render();
  }
}

export function render() {
  const root = $("#view-search");
  if (!root.querySelector(".search-form")) {
    root.innerHTML = `
      <form class="search-form" role="search">
        <input class="field" type="search" name="q" placeholder="Title or author" autocomplete="off" enterkeyhint="search" aria-label="Title or author" />
        <button class="btn btn-primary" type="submit">Search</button>
      </form>
      <div class="search-body"></div>`;
    root.querySelector(".search-form").addEventListener("submit", (event) => {
      event.preventDefault();
      query = event.target.q.value.trim();
      event.target.q.blur();
      runSearch(false);
    });
    root.addEventListener("click", (event) => {
      const pick = event.target.closest("[data-pick]");
      if (pick) {
        const result = results.find((r) => String(r.gutenberg_id) === pick.dataset.pick);
        if (result) openAddSheet(result);
      }
      if (event.target.closest("[data-more]")) {
        page += 1;
        runSearch(true);
      }
    });
  }
  const owned = new Set(getBooks().map((b) => b.gutenbergId));
  const body = root.querySelector(".search-body");
  const list = results
    .map(
      (r) => `
      <li><button class="result" type="button" data-pick="${r.gutenberg_id}">
        ${coverHtml({ key: r.gutenberg_id, title: r.title, authors: r.authors }, "s")}
        <span class="result-text">
          <div class="result-title">${esc(r.title)}</div>
          <div class="result-meta">${esc(authorsLine(r.authors))}${owned.has(r.gutenberg_id) ? ', <span class="owned">on your shelf</span>' : ""}</div>
        </span>
      </button></li>`,
    )
    .join("");
  body.innerHTML = `
    ${!results.length && !message && !loading ? '<p class="hint">Every book here is free to borrow forever: Austen, Dickens, Dostoyevsky, Shelley, Twain and about 70,000 more from Project Gutenberg.</p>' : ""}
    ${message ? `<div class="notice">${esc(message)}</div>` : ""}
    ${list ? `<ul class="results">${list}</ul>` : ""}
    ${loading ? '<div class="loading"><span class="spinner"></span>Searching Gutenberg</div>' : ""}
    ${hasMore && !loading ? '<button class="btn more" type="button" data-more>More results</button>' : ""}`;
}

export async function openAddSheet(result) {
  const id = bookId(result.gutenberg_id);
  const existing = await store.getBook(id);
  openSheet(
    async (sheet, close) => {
      sheet.innerHTML = `
        <div class="sheet-grip"></div>
        <div class="sheet-head">
          ${coverHtml({ key: result.gutenberg_id, title: result.title, authors: result.authors }, "s")}
          <div><h2>${esc(result.title)}</h2><p class="sub">${esc(authorsLine(result.authors))}</p></div>
        </div>
        <div class="add-body"></div>`;
      const bodyEl = sheet.querySelector(".add-body");
      if (existing) {
        bodyEl.innerHTML = `
          <p>This book is already on your shelf.</p>
          <div class="sheet-actions"><button class="btn btn-primary btn-block" type="button" data-act="open">Open it</button></div>`;
        bodyEl.querySelector("[data-act=open]").onclick = () => {
          close();
          location.hash = `#/book/${id}`;
        };
        return;
      }
      bodyEl.innerHTML = '<div class="loading"><span class="spinner"></span>Getting the chapters ready</div>';
      let book;
      try {
        book = bookCache.get(result.gutenberg_id) ?? (await api(`/api/book/${result.gutenberg_id}`));
        bookCache.set(result.gutenberg_id, book);
      } catch (error) {
        bodyEl.innerHTML = `<div class="notice">${esc(error.message)}</div>
          <div class="sheet-actions"><button class="btn btn-block" type="button" data-act="close">Close</button></div>`;
        bodyEl.querySelector("[data-act=close]").onclick = close;
        return;
      }
      if (sheet.hidden) return;
      const totalWords = book.chapters.reduce((sum, c) => sum + c.words, 0);
      bodyEl.innerHTML = `
        <p class="sub">${book.chapters.length} chapters, about ${fmtDuration(estimateMinutes(totalWords) * 60)} of listening.</p>
        <div class="form-row">
          <label for="add-voice">Voice</label>
          <select id="add-voice" class="select"></select>
          <small id="add-voice-hint"></small>
        </div>
        <div class="form-row">
          <label for="add-start">Start from</label>
          <select id="add-start" class="select">
            ${book.chapters
              .map((c, i) => `<option value="${i}">${i + 1}. ${esc(c.title)}, ${estimateMinutes(c.words)} min</option>`)
              .join("")}
          </select>
          <small>Chapters before this one are skipped. You can still make them later.</small>
        </div>
        <div class="sheet-actions">
          <button class="btn btn-primary btn-block" type="button" data-act="add">Add and start listening</button>
          <button class="btn btn-block" type="button" data-act="cancel">Cancel</button>
        </div>`;
      const voiceSelect = bodyEl.querySelector("#add-voice");
      const hint = bodyEl.querySelector("#add-voice-hint");
      const info = await fillVoiceSelect(voiceSelect);
      const update = () => {
        hint.textContent = voiceHint(voiceSelect.value, info);
      };
      update();
      voiceSelect.addEventListener("change", update);
      bodyEl.querySelector("[data-act=cancel]").onclick = close;
      bodyEl.querySelector("[data-act=add]").onclick = async (event) => {
        event.target.disabled = true;
        player.unlock();
        const voice = voiceSelect.value;
        const start = Number(bodyEl.querySelector("#add-start").value);
        try {
          await addBook(book, voice, start);
        } catch (error) {
          event.target.disabled = false;
          toast(error.message);
          return;
        }
        close();
        onAdded();
        const opening = player.open(id, { play: true });
        location.hash = `#/book/${id}`;
        await opening;
      };
    },
    { label: `Add ${result.title}` },
  );
}

export async function addBook(book, voice, startChapter = 0) {
  const id = bookId(book.gutenberg_id);
  const record = {
    id,
    gutenbergId: book.gutenberg_id,
    title: book.title,
    authors: book.authors,
    voice,
    addedAt: Date.now(),
    metaUpdatedAt: Date.now(),
    chapters: initialChapters(book.chapters, startChapter),
  };
  const speed = (await store.getSetting("speed")) ?? 1;
  await store.addBook(
    record,
    book.chapters.map((c) => c.text),
    { bookId: id, chapter: startChapter, position: 0, speed, updatedAt: Date.now() },
  );
  await store.setSetting("lastVoice", voice);
  // Ask the browser not to clear our storage when space runs low.
  navigator.storage?.persist?.().catch(() => {});
  generator.focus(id, startChapter);
  store.notify("tinbook:meta", { bookId: id });
  return record;
}
