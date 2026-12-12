// Full-screen player, the mini player above the tab bar, and the chapter list.
import { estimateMinutes } from "../lib/chunk.js";
import { findVoice } from "../lib/catalog.js";
import * as generator from "../lib/generator.js";
import * as player from "../lib/player.js";
import { STATUS, summarize } from "../lib/scheduler.js";
import { $, ICONS, authorsLine, coverHtml, coverTitle, esc, fmtDuration, fmtTime, openSheet, percent, spinesHtml } from "../ui.js";
import { openBookMenu } from "./bookMenu.js";

let builtFor = null; // book id the full player DOM was built for
let dragging = false;
let chapterSheetRender = null;

function stateLine(p, gen) {
  const book = p.book;
  if (!book) return "";
  const chapter = book.chapters[p.chapter];
  const failed = gen.failedVoices.get(book.voice);
  if (failed) return `<span class="warn">${esc(failed)}</span> <button class="btn btn-quiet" type="button" data-retry-voice>Try again</button>`;
  if (chapter?.status === STATUS.ERROR) {
    return `<span class="warn">This chapter couldn't be made: ${esc(chapter.error ?? "unknown error")}</span> <button class="btn btn-quiet" type="button" data-retry-chapter>Try again</button>`;
  }
  if (p.error) return `<span class="warn">${esc(p.error)}</span>`;
  if (p.waiting) {
    const dl = gen.downloading.get(book.voice);
    if (dl) return `<strong>Downloading the voice, ${percent(dl.loaded, dl.total)}%.</strong> This happens once.`;
    const cur = gen.current;
    if (cur?.bookId === book.id && cur.index === p.chapter) {
      if (cur.stage === "loading") return `<strong>Loading the voice${cur.total ? `, ${percent(cur.loaded, cur.total)}%` : ""}</strong>`;
      if (cur.stage === "speaking" && cur.total) return `<strong>Making this chapter, ${percent(cur.done, cur.total)}%.</strong> It plays when it's ready.`;
      return "<strong>Making this chapter.</strong> It plays when it's ready.";
    }
    if (cur?.bookId === book.id) return `Waiting for chapter ${cur.index + 1} to finish, then this one is next.`;
    return "Waiting to make this chapter.";
  }
  if (p.ended) return "You've reached the end of the book.";
  if (p.buffering) return "Loading";
  const voice = findVoice(book.voice);
  return voice ? `Read by ${esc(voice.name)}` : "";
}

function build(p) {
  const root = $("#player");
  const book = p.book;
  root.innerHTML = `
    <div class="player-inner">
      <div class="player-top">
        <button class="icon-btn" type="button" data-close aria-label="Close player">${ICONS.down}</button>
        <button class="icon-btn" type="button" data-menu aria-label="Book options">${ICONS.more}</button>
      </div>
      <div class="player-book">
        ${coverHtml({ key: book.gutenbergId, title: book.title, authors: book.authors }, "l")}
        <h2 class="player-title">${esc(coverTitle(book.title))}</h2>
        <p class="player-author">${esc(authorsLine(book.authors))}</p>
      </div>
      <button class="player-shelf" type="button" data-chapters aria-label="Show chapters" style="all:unset;cursor:pointer;display:block;margin:22px 0 6px"></button>
      <div class="player-chapter" data-chapter-title></div>
      <div class="player-state" data-state aria-live="polite"></div>
      <div class="scrub">
        <input class="range" type="range" min="0" max="100" step="1" value="0" data-range aria-label="Position in chapter" />
        <div class="times"><span data-elapsed>0:00</span><span data-left>0:00</span></div>
      </div>
      <div class="controls">
        <button class="icon-btn" type="button" data-prev aria-label="Previous chapter">${ICONS.prev}</button>
        <button class="icon-btn skip-label" type="button" data-back aria-label="Back 30 seconds">${ICONS.back30}<b>30</b></button>
        <button class="icon-btn play-big" type="button" data-toggle aria-label="Play">${ICONS.play}</button>
        <button class="icon-btn skip-label" type="button" data-fwd aria-label="Forward 30 seconds">${ICONS.fwd30}<b>30</b></button>
        <button class="icon-btn" type="button" data-next aria-label="Next chapter">${ICONS.next}</button>
      </div>
      <div class="player-tools">
        <button class="btn" type="button" data-speed aria-label="Playback speed">1×</button>
        <button class="btn" type="button" data-chapters>${ICONS.list.replace("<svg", '<svg style="width:20px;height:20px;fill:currentColor"')} Chapters</button>
      </div>
    </div>`;
  builtFor = book.id;
}

export function renderPlayer() {
  const root = $("#player");
  if (root.hidden) return;
  const p = player.getState();
  if (!p.book) {
    root.innerHTML = '<div class="player-inner"><div class="loading"><span class="spinner"></span>Opening the book</div></div>';
    builtFor = null;
    return;
  }
  if (builtFor !== p.book.id) build(p);
  const gen = generator.getState();
  const chapter = p.book.chapters[p.chapter];
  const making = gen.current?.bookId === p.book.id ? gen.current.index : -1;
  root.querySelector(".player-shelf").innerHTML = spinesHtml(p.book, { current: p.chapter, heardThrough: p.chapter - 1, making });
  root.querySelector("[data-chapter-title]").textContent = chapter
    ? `Chapter ${p.chapter + 1} of ${p.book.chapters.length}: ${chapter.title}`
    : "";
  const stateEl = root.querySelector("[data-state]");
  const line = stateLine(p, gen);
  if (stateEl.dataset.html !== line) {
    stateEl.innerHTML = line;
    stateEl.dataset.html = line;
  }
  const duration = p.waiting ? 0 : p.duration || 0;
  const range = root.querySelector("[data-range]");
  if (!dragging) {
    range.max = String(Math.max(1, Math.floor(duration)));
    range.value = String(Math.floor(p.position));
  }
  range.disabled = p.waiting;
  range.style.setProperty("--fill", `${duration ? (Number(range.value) / Number(range.max)) * 100 : 0}%`);
  root.querySelector("[data-elapsed]").textContent = fmtTime(dragging ? Number(range.value) : p.position);
  root.querySelector("[data-left]").textContent = p.waiting
    ? `about ${estimateMinutes(chapter?.words)} min`
    : `-${fmtTime(Math.max(0, duration - p.position))}`;
  const toggle = root.querySelector("[data-toggle]");
  const showPause = p.playing || (p.waiting && p.wantPlay);
  toggle.innerHTML = showPause ? ICONS.pause : ICONS.play;
  toggle.setAttribute("aria-label", showPause ? "Pause" : "Play");
  root.querySelector("[data-speed]").textContent = `${p.speed}×`;
  chapterSheetRender?.();
}

export function renderMini() {
  const mini = $("#mini");
  const p = player.getState();
  if (!p.book || !$("#player").hidden) {
    mini.hidden = true;
    return;
  }
  mini.hidden = false;
  const chapter = p.book.chapters[p.chapter];
  const showPause = p.playing || (p.waiting && p.wantPlay);
  const sub = p.waiting ? "Making this chapter" : chapter?.title ?? "";
  const fill = p.duration ? (p.position / p.duration) * 100 : 0;
  const html = `
    ${coverHtml({ key: p.book.gutenbergId, title: p.book.title, authors: p.book.authors }, "s")}
    <button class="mini-text" type="button" data-mini-open aria-label="Open player: ${esc(p.book.title)}"><span class="mini-title">${esc(p.book.title)}</span><span class="mini-sub">${esc(sub)}</span></button>
    <button class="mini-play" type="button" data-mini-toggle aria-label="${showPause ? "Pause" : "Play"}">${showPause ? ICONS.pause : ICONS.play}</button>
    <span class="mini-bar"><span style="width:${fill}%"></span></span>`;
  if (mini.dataset.html !== html) {
    mini.innerHTML = html;
    mini.dataset.html = html;
  }
}

function openChapters() {
  openSheet(
    (sheet, close) => {
      const draw = () => {
        const p = player.getState();
        if (!p.book) return close();
        const gen = generator.getState();
        const counts = summarize(p.book);
        const rows = p.book.chapters
          .map((c, i) => {
            const making = gen.current?.bookId === p.book.id && gen.current.index === i;
            let meta;
            let action = "";
            if (making) meta = `<strong>Making now${gen.current.total && gen.current.stage === "speaking" ? `, ${percent(gen.current.done, gen.current.total)}%` : ""}</strong>`;
            else if (c.status === STATUS.DONE) meta = fmtDuration(c.duration);
            else if (c.status === STATUS.SKIPPED) {
              meta = "Skipped";
              action = `<button class="chip" type="button" data-make="${i}">Make it</button>`;
            } else if (c.status === STATUS.ERROR) {
              meta = `<span class="warn">Failed</span>`;
              action = `<button class="chip" type="button" data-make="${i}">Try again</button>`;
            } else meta = `Not made yet, about ${estimateMinutes(c.words)} min`;
            return `
              <li class="chapter${i === p.chapter ? " is-current" : ""}">
                <button class="chapter-go" type="button" data-go="${i}">
                  <span class="chapter-name">${i + 1}. ${esc(c.title)}</span>
                  <span class="chapter-meta">${meta}</span>
                </button>
                ${action}
              </li>`;
          })
          .join("");
        const scroll = sheet.scrollTop;
        sheet.innerHTML = `
          <div class="sheet-grip"></div>
          <h2>Chapters</h2>
          <p class="sub">${counts.done} of ${counts.total - counts.skipped} made${counts.skipped ? `, ${counts.skipped} skipped` : ""}. Tap a chapter to play it; one that isn't made yet is made next.</p>
          ${counts.skipped ? `<button class="btn btn-block" type="button" data-make-all style="margin-bottom:8px">${counts.skipped === 1 ? "Make the skipped chapter" : `Make all ${counts.skipped} skipped chapters`}</button>` : ""}
          <ul class="chapters">${rows}</ul>`;
        sheet.scrollTop = scroll;
      };
      draw();
      // Scroll the current chapter into view the first time.
      sheet.querySelector(".chapter.is-current")?.scrollIntoView({ block: "center" });
      let last = 0;
      chapterSheetRender = () => {
        const now = Date.now();
        if (now - last < 700) return;
        last = now;
        draw();
      };
      sheet.addEventListener("click", async (event) => {
        const p = player.getState();
        const go = event.target.closest("[data-go]");
        const make = event.target.closest("[data-make]");
        if (make) {
          await generator.request(p.bookId, Number(make.dataset.make));
          await refreshBook();
          draw();
          return;
        }
        if (event.target.closest("[data-make-all]")) {
          await generator.requestAllSkipped(p.bookId);
          await refreshBook();
          draw();
          return;
        }
        if (go) {
          close();
          player.unlock();
          await player.playChapter(Number(go.dataset.go));
        }
      });
    },
    {
      label: "Chapters",
      onClose: () => {
        chapterSheetRender = null;
      },
    },
  );
}

async function refreshBook() {
  const p = player.getState();
  if (p.bookId) await player.load(p.chapter, p.position, p.playing || p.wantPlay);
}

export function bind({ onClose }) {
  const root = $("#player");
  root.addEventListener("click", async (event) => {
    const t = event.target.closest("button");
    if (!t) return;
    const p = player.getState();
    if (t.hasAttribute("data-close")) onClose();
    if (t.hasAttribute("data-toggle")) {
      player.unlock();
      player.toggle();
    }
    if (t.hasAttribute("data-back")) player.seekBy(-30);
    if (t.hasAttribute("data-fwd")) player.seekBy(30);
    if (t.hasAttribute("data-prev")) player.prev();
    if (t.hasAttribute("data-next")) player.next();
    if (t.hasAttribute("data-speed")) {
      const i = player.SPEEDS.indexOf(p.speed);
      player.setSpeed(player.SPEEDS[(i + 1) % player.SPEEDS.length]);
    }
    if (t.hasAttribute("data-chapters")) openChapters();
    if (t.hasAttribute("data-menu") && p.book) openBookMenu(p.book);
    if (t.hasAttribute("data-retry-voice") && p.book) generator.request(p.bookId, p.chapter);
    if (t.hasAttribute("data-retry-chapter") && p.book) {
      await generator.request(p.bookId, p.chapter);
      await refreshBook();
    }
  });
  root.addEventListener("input", (event) => {
    if (!event.target.matches("[data-range]")) return;
    dragging = true;
    const range = event.target;
    range.style.setProperty("--fill", `${(Number(range.value) / Number(range.max)) * 100}%`);
    root.querySelector("[data-elapsed]").textContent = fmtTime(Number(range.value));
  });
  root.addEventListener("change", (event) => {
    if (!event.target.matches("[data-range]")) return;
    dragging = false;
    player.seekTo(Number(event.target.value));
  });

  $("#mini").addEventListener("click", (event) => {
    if (event.target.closest("[data-mini-toggle]")) {
      player.unlock();
      player.toggle();
      return;
    }
    if (event.target.closest("[data-mini-open]")) {
      const p = player.getState();
      if (p.bookId) location.hash = `#/book/${p.bookId}`;
    }
  });
}
