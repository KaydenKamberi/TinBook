import "./style.css";
import * as engines from "./lib/engines.js";
import * as generator from "./lib/generator.js";
import * as player from "./lib/player.js";
import * as store from "./lib/store.js";
import * as sync from "./lib/sync.js";
import * as account from "./views/account.js";
import { $, closeSheet, percent, sheetIsOpen, toast } from "./ui.js";
import * as bookMenu from "./views/bookMenu.js";
import * as library from "./views/library.js";
import * as playerView from "./views/player.js";
import * as search from "./views/search.js";
import * as voices from "./views/voices.js";

const TITLES = { library: "Your shelf", search: "Find books", voices: "Voices" };
let currentView = "library";

// ?engine=fake swaps in a beeping test engine (used by the automated browser tests).
const params = new URLSearchParams(location.search);
if (params.get("engine") === "fake" || sessionStorage.getItem("tinbook.fake") === "1") {
  sessionStorage.setItem("tinbook.fake", "1");
  engines.enableFakeEngine(Number(params.get("delay") ?? 40));
  // ?stall=1: the fake engine hangs, to test the "voice got stuck" watchdog.
  if (params.get("stall") === "1") {
    engines.setFakeStall(true);
    engines.setStallLimit(1500);
  }
  // ?failstart=1: the fake engine fails to start, like an iPhone out of memory.
  if (params.get("failstart") === "1") engines.setFakeFailStart(true);
}

function showView(name) {
  currentView = name;
  for (const key of Object.keys(TITLES)) $(`#view-${key}`).hidden = key !== name;
  $("#view-title").textContent = TITLES[name];
  document.title = name === "library" ? "Tinbook" : `${TITLES[name]}, Tinbook`;
  document.querySelectorAll(".tab").forEach((tab) => {
    if (tab.dataset.tab === name) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  if (name === "search") {
    search.render();
    setTimeout(() => {
      const field = $("#view-search .field");
      if (field && !field.value && !matchMedia("(pointer: coarse)").matches) field.focus();
    }, 0);
  }
  if (name === "voices") voices.load();
  if (name === "library") library.refresh();
}

async function route() {
  const hash = location.hash || "#/library";
  const book = hash.match(/^#\/book\/([^/]+)$/);
  if (book) {
    const id = decodeURIComponent(book[1]);
    $("#player").hidden = false;
    document.body.style.overflow = "hidden";
    if (player.getState().bookId !== id) {
      try {
        await player.open(id);
      } catch (error) {
        toast(error.message);
        location.hash = "#/library";
        return;
      }
    }
    playerView.renderPlayer();
    playerView.renderMini();
    return;
  }
  $("#player").hidden = true;
  document.body.style.overflow = "";
  playerView.renderMini();
  const name = hash.replace(/^#\//, "");
  showView(TITLES[name] ? name : "library");
}

function closePlayer() {
  location.hash = `#/${currentView}`;
}

function topbarStatus(gen) {
  const el = $("#topbar-status");
  if (gen.downloading.size) {
    const [, dl] = [...gen.downloading.entries()][0];
    el.textContent = `Downloading a voice, ${percent(dl.loaded, dl.total)}%`;
  } else if (gen.current) {
    el.textContent = `Making chapter ${gen.current.index + 1}`;
  } else {
    el.textContent = "";
  }
}

function keyboard(event) {
  if (event.target.closest("input, select, textarea") || event.metaKey || event.ctrlKey || event.altKey) return;
  if (sheetIsOpen()) return;
  if (!player.getState().bookId) return;
  if (event.code === "Space") {
    event.preventDefault();
    player.toggle();
  } else if (event.key === "ArrowLeft") {
    player.seekBy(-30);
  } else if (event.key === "ArrowRight") {
    player.seekBy(30);
  }
}

async function main() {
  library.bind();
  voices.bind();
  playerView.bind({ onClose: closePlayer });
  bookMenu.setOnChange(() => library.refresh());
  search.setOnAdded(() => library.refresh());

  let lastShelfDraw = 0;
  generator.subscribe((gen) => {
    topbarStatus(gen);
    playerView.renderPlayer();
    const now = Date.now();
    if (currentView === "library" && now - lastShelfDraw > 500) {
      lastShelfDraw = now;
      library.render();
    }
    if (currentView === "voices") voices.render();
  });
  generator.onChapterReady(() => library.refresh());
  player.subscribe(() => {
    playerView.renderPlayer();
    playerView.renderMini();
  });

  window.addEventListener("hashchange", () => {
    closeSheet();
    route();
  });
  document.addEventListener("keydown", keyboard);

  // Sync events: changes here go up a few seconds later; changes from other devices come down.
  window.addEventListener("tinbook:progress", () => sync.schedule(15000));
  window.addEventListener("tinbook:meta", () => sync.schedule(2000));
  window.addEventListener("tinbook:removed", (event) => sync.rememberRemoval(event.detail));
  window.addEventListener("tinbook:library-changed", async () => {
    await library.refresh();
    // The open book was removed on another device.
    const open = location.hash.match(/^#\/book\/([^/]+)$/);
    if (open && !(await store.getBook(decodeURIComponent(open[1])))) location.hash = `#/${currentView}`;
  });
  sync.subscribe(() => account.renderButton());
  $("#sync-button").addEventListener("click", () => account.openAccount());

  // Pull the latest from the cloud before opening your last book, so it opens
  // at the place you reached on your other device (gives up after 4 s offline).
  await Promise.race([sync.start().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);

  await library.refresh();
  // Pick up where you left off: load the most recently played book into the mini player.
  const progress = await store.allProgress();
  const latest = Object.values(progress).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
  if (latest && !location.hash.startsWith("#/book/")) {
    try {
      await player.open(latest.bookId);
    } catch {
      // book was removed
    }
  }
  await route();
  generator.start();

  if ("serviceWorker" in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register("/sw.js").catch((error) => console.warn("Service worker:", error));
  }

  // Hooks for the automated browser tests.
  window.__tinbook = { store, generator, player, engines, sync };
}

main().catch((error) => {
  console.error(error);
  toast(`Tinbook couldn't start: ${error.message}`, 10000);
});
