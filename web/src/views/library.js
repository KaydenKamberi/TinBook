import * as generator from "../lib/generator.js";
import { summarize } from "../lib/scheduler.js";
import * as store from "../lib/store.js";
import { $, coverHtml, esc, percent } from "../ui.js";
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

function borrowed(time) {
  try {
    return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

/** The rubber stamp on the checkout card: {text, kind, title}. */
function stamp(book, gen) {
  const counts = summarize(book);
  const current = gen.current?.bookId === book.id ? gen.current : null;
  const failed = gen.failedVoices.get(book.voice);
  const dl = gen.downloading.get(book.voice);
  const playable = counts.total - counts.skipped;
  if (failed) return { text: "Voice failed", kind: "", title: failed };
  if (dl && current) return { text: `Getting voice, ${percent(dl.loaded, dl.total)}%`, kind: "is-making" };
  if (current) {
    const pct = current.stage === "speaking" && current.total ? `, ${percent(current.done, current.total)}%` : "";
    return { text: `Making ch. ${current.index + 1}${pct}`, kind: "is-making" };
  }
  if (counts.error) return { text: `${counts.error} failed`, kind: "" };
  if (counts.done === playable) return { text: "All ready", kind: "is-done" };
  return { text: `${counts.done} of ${playable} ready`, kind: "is-done" };
}

export function render() {
  const root = $("#view-library");
  const gen = generator.getState();
  if (!books.length) {
    root.innerHTML = `
      <div class="empty">
        <div class="empty-shelf" aria-hidden="true"></div>
        <h2>Your shelf is empty</h2>
        <p>Pick a free classic from Project Gutenberg and it will be read aloud to you.</p>
        <a class="btn btn-primary" href="#/search">Find a book</a>
      </div>`;
    return;
  }
  root.innerHTML = `<ul class="shelf">${books
    .map((book) => {
      const p = progress[book.id];
      const chapter = p?.chapter ?? 0;
      const total = book.chapters.length;
      const heard = Math.round((chapter / Math.max(1, total)) * 100);
      const s = stamp(book, gen);
      return `
        <li class="tile">
          <button class="tile-open" type="button" data-open="${esc(book.id)}" aria-label="Open ${esc(book.title)}">
            <div class="tile-cover">${coverHtml({ key: book.gutenbergId, title: book.title, authors: book.authors })}</div>
            <div class="card">
              <span class="card-title">Borrowed ${esc(borrowed(book.addedAt))}</span>
              <div class="card-row"><span>Chapter ${chapter + 1}</span><span>of ${total}</span></div>
              <div class="card-bar"><span style="width:${heard}%"></span></div>
              <span class="stamp ${s.kind}"${s.title ? ` title="${esc(s.title)}"` : ""}>${esc(s.text)}</span>
            </div>
          </button>
          <button class="icon-btn tile-menu" type="button" data-menu="${esc(book.id)}" aria-label="Options for ${esc(book.title)}">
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
