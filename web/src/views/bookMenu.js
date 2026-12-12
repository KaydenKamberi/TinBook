// The "…" menu for a book: change voice, make skipped chapters, retry, delete.
import * as generator from "../lib/generator.js";
import * as player from "../lib/player.js";
import { STATUS, summarize } from "../lib/scheduler.js";
import * as store from "../lib/store.js";
import { closeSheet, coverHtml, esc, openSheet, toast } from "../ui.js";
import { fillVoiceSelect, voiceHint } from "./voicePicker.js";

let onChange = () => {};
export function setOnChange(fn) {
  onChange = fn;
}

export function openBookMenu(book) {
  const counts = summarize(book);
  openSheet(
    (sheet, close) => {
      sheet.innerHTML = `
        <div class="sheet-grip"></div>
        <div class="sheet-head">
          ${coverHtml({ key: book.gutenbergId, title: book.title, authors: book.authors }, "s")}
          <div><h2>${esc(book.title)}</h2></div>
        </div>
        <ul class="menu-list">
          <li><button type="button" data-act="voice">Change the voice</button></li>
          ${counts.skipped ? `<li><button type="button" data-act="skipped">${counts.skipped === 1 ? "Make the skipped chapter" : `Make the ${counts.skipped} skipped chapters`}</button></li>` : ""}
          ${counts.error ? `<li><button type="button" data-act="retry">${counts.error === 1 ? "Try the failed chapter again" : `Try the ${counts.error} failed chapters again`}</button></li>` : ""}
          <li><button type="button" data-act="delete" class="danger">Take off the shelf</button></li>
        </ul>`;
      sheet.addEventListener("click", async (event) => {
        const act = event.target.closest("[data-act]")?.dataset.act;
        if (!act) return;
        if (act === "voice") openVoiceSheet(book);
        if (act === "skipped") {
          close();
          await generator.requestAllSkipped(book.id);
          toast(counts.skipped === 1 ? "Making the skipped chapter" : `Making ${counts.skipped} skipped chapters`);
          onChange();
        }
        if (act === "retry") {
          close();
          await generator.retryErrors(book.id);
          onChange();
        }
        if (act === "delete") {
          const button = event.target.closest("button");
          if (button.dataset.confirm !== "1") {
            button.dataset.confirm = "1";
            button.textContent = "Tap again to remove it and its audio";
            return;
          }
          close();
          await removeBook(book);
        }
      });
    },
    { label: `Options for ${book.title}` },
  );
}

export async function removeBook(book) {
  generator.cancelBook(book.id);
  if (player.getState().bookId === book.id) player.close();
  await store.deleteBook(book.id);
  store.notify("tinbook:removed", book);
  toast(`Removed ${book.title}`);
  if (location.hash.startsWith(`#/book/${book.id}`)) location.hash = "#/library";
  onChange();
  generator.kick();
}

function openVoiceSheet(book) {
  openSheet(
    async (sheet, close) => {
      sheet.innerHTML = `
        <div class="sheet-grip"></div>
        <h2>Change the voice</h2>
        <p class="sub">Every chapter already made is made again with the new voice. Chapters you skipped stay skipped.</p>
        <div class="form-row">
          <label for="voice-change">Voice</label>
          <select id="voice-change" class="select"></select>
          <small id="voice-change-hint"></small>
        </div>
        <div class="sheet-actions">
          <button type="button" class="btn btn-primary btn-block" data-act="apply">Remake with this voice</button>
          <button type="button" class="btn btn-block" data-act="cancel">Cancel</button>
        </div>`;
      const select = sheet.querySelector("#voice-change");
      const hint = sheet.querySelector("#voice-change-hint");
      const info = await fillVoiceSelect(select, book.voice);
      const update = () => {
        hint.textContent = voiceHint(select.value, info);
      };
      update();
      select.addEventListener("change", update);
      sheet.addEventListener("click", async (event) => {
        const act = event.target.closest("[data-act]")?.dataset.act;
        if (act === "cancel") close();
        if (act !== "apply") return;
        const voice = select.value;
        if (voice === book.voice) {
          close();
          return;
        }
        generator.cancelBook(book.id);
        const updated = await store.updateBook(book.id, (b) => {
          b.voice = voice;
          b.metaUpdatedAt = Date.now();
          for (const chapter of b.chapters) {
            if (chapter.status === STATUS.DONE || chapter.status === STATUS.ERROR) {
              chapter.status = STATUS.PENDING;
              chapter.duration = null;
              chapter.error = null;
            }
          }
        });
        await store.deleteAudio(book.id, book.chapters.map((_c, i) => i));
        await store.setSetting("lastVoice", voice);
        close();
        toast("Remaking the audio with the new voice");
        if (player.getState().bookId === book.id) {
          const p = player.getState();
          await player.load(p.chapter, 0, false);
        }
        onChange(updated);
        store.notify("tinbook:meta", { bookId: book.id });
        generator.kick();
      });
    },
    { label: "Change the voice" },
  );
  return closeSheet;
}
