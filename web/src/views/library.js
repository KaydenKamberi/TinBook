import * as generator from "../lib/generator.js";
import { summarize } from "../lib/scheduler.js";
import * as store from "../lib/store.js";
import { $, authorsLine, esc, percent, spinesHtml } from "../ui.js";
import { openBookMenu } from "./bookMenu.js";

let books = [];
let progress = {};

export async function refresh() {
  [books, progress] = await Promise.all([store.listBooks(), store.allProgress()]);
  render();
}

export function getBooks() {
  return books;
}

function statusLine(book, gen) {
  const counts = summarize(book);
  const current = gen.current?.bookId === book.id ? gen.current : null;
  const failed = gen.failedVoices.get(book.voice);
  const dl = gen.downloading.get(book.voice);
  if (failed) return `<span class="warn">${esc(failed)}</span>`;
  if (dl && current) return `<strong>Downloading the voice, ${percent(dl.loaded, dl.total)}%</strong>`;
  if (current) {
    const pct = current.stage === "speaking" ? `, ${percent(current.done, current.total)}%` : "";
    return `<strong>Making chapter ${current.index + 1}${pct}</strong>`;
  }
  const parts = [];
  const playable = counts.total - counts.skipped;
  if (counts.done === playable) parts.push("Every chapter is ready");
  else parts.push(`${counts.done} of ${playable} chapters ready`);
  if (counts.skipped) parts.push(`${counts.skipped} skipped`);
  if (counts.error) parts.push(`<span class="warn">${counts.error} failed</span>`);
  return parts.join(", ");
}

export function render() {
  const root = $("#view-library");
  const gen = generator.getState();
  if (!books.length) {
    root.innerHTML = `
      <div class="empty">
        <h2>Your shelf is empty</h2>
        <p>Find a free classic from Project Gutenberg and it will be read aloud to you.</p>
        <a class="btn btn-primary" href="#/search">Find a book</a>
      </div>`;
    return;
  }
  root.innerHTML = `<ul class="shelf">${books
    .map((book) => {
      const p = progress[book.id];
      const chapter = p?.chapter ?? 0;
      const making = gen.current?.bookId === book.id ? gen.current.index : -1;
      return `
        <li class="book" data-id="${esc(book.id)}">
          <button class="book-main" type="button" data-open="${esc(book.id)}" aria-label="Open ${esc(book.title)}">
            <h2 class="book-title">${esc(book.title)}</h2>
            <p class="book-author">${esc(authorsLine(book.authors))}</p>
            ${spinesHtml(book, { current: chapter, heardThrough: chapter - 1, making })}
            <div class="book-status">Chapter ${chapter + 1} of ${book.chapters.length}. ${statusLine(book, gen)}</div>
          </button>
          <button class="icon-btn" type="button" data-menu="${esc(book.id)}" aria-label="Options for ${esc(book.title)}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
          </button>
        </li>`;
    })
    .join("")}</ul>`;
}

export function bind() {
  $("#view-library").addEventListener("click", (event) => {
    const open = event.target.closest("[data-open]");
    if (open) {
      location.hash = `#/book/${open.dataset.open}`;
      return;
    }
    const menu = event.target.closest("[data-menu]");
    if (menu) {
      const book = books.find((b) => b.id === menu.dataset.menu);
      if (book) openBookMenu(book);
    }
  });
}
