// Voices screen: download, preview and delete voices; device settings.
import { ENGINE_INFO, KOKORO_BUILDS, catalog, formatMB } from "../lib/catalog.js";
import * as engines from "../lib/engines.js";
import * as generator from "../lib/generator.js";
import * as player from "../lib/player.js";
import * as store from "../lib/store.js";
import { $, esc, percent, toast } from "../ui.js";

let build = null;
let gpu = false;
let kokoroMode = "auto";
let keepAwake = false;
let usage = null;
let previewAudio = null;
let previewing = null; // voice id being previewed
let confirmDelete = null;

export async function load() {
  [build, gpu, kokoroMode, keepAwake] = await Promise.all([
    engines.kokoroBuild(),
    engines.gpuAvailable(),
    store.getSetting("kokoroMode").then((v) => v ?? "auto"),
    store.getSetting("keepAwake").then(Boolean),
  ]);
  try {
    const estimate = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    usage = estimate ? { used: estimate.usage ?? 0, quota: estimate.quota ?? 0, persisted } : null;
  } catch {
    usage = null;
  }
  render();
}

const cap = (text) => (text ? text[0].toUpperCase() + text.slice(1) : "");

function describe(voice) {
  const detail = voice.quality.split(" · ").slice(1).join(", ");
  return `${cap(voice.gender)}, ${voice.accent}.${detail ? ` ${cap(detail)}.` : ""}`;
}

function voiceRow(voice, gen) {
  const installed = gen.installed?.has(voice.id);
  const dl = gen.downloading.get(voice.id);
  const failed = gen.failedVoices.get(voice.id);
  const isKokoro = voice.engine === "kokoro";
  let actions = "";
  if (installed) {
    actions += `<button class="btn btn-quiet" type="button" data-preview="${esc(voice.id)}">${previewing === voice.id ? "Loading" : "Preview"}</button>`;
    if (!isKokoro) {
      actions += `<button class="btn btn-quiet btn-danger" type="button" data-delete="${esc(voice.id)}">${confirmDelete === voice.id ? "Sure?" : "Delete"}</button>`;
    }
  } else if (!isKokoro) {
    actions += dl
      ? `<span class="chip">${percent(dl.loaded, dl.total)}%</span>`
      : `<button class="btn" type="button" data-download="${esc(voice.id)}">Get, ${formatMB(voice.sizeBytes)}</button>`;
  }
  return `
    <li class="voice">
      <div>
        <div class="voice-name">${esc(voice.name)}${voice.recommended ? '<span class="star">recommended</span>' : ""}</div>
        <div class="voice-meta">${esc(describe(voice))}</div>
        ${failed ? `<div class="voice-meta" style="color:var(--danger)">${esc(failed)}</div>` : ""}
      </div>
      <div class="voice-actions">${actions}</div>
      ${dl ? `<div class="meter"><span style="width:${percent(dl.loaded, dl.total)}%"></span></div>` : ""}
    </li>`;
}

export function render() {
  const root = $("#view-voices");
  if (!build) {
    root.innerHTML = '<div class="loading"><span class="spinner"></span>Checking voices</div>';
    return;
  }
  const gen = generator.getState();
  const voices = catalog({ includeFake: engines.isFakeEnabled() });
  const kokoroVoices = voices.filter((v) => v.engine === "kokoro");
  const piperVoices = voices.filter((v) => v.engine === "piper");
  const kokoroInstalled = kokoroVoices.some((v) => gen.installed?.has(v.id));
  const kokoroDl = kokoroVoices.map((v) => gen.downloading.get(v.id)).find(Boolean);
  const kokoroFailed = kokoroVoices.map((v) => gen.failedVoices.get(v.id)).find(Boolean);

  let kokoroPack;
  if (kokoroDl) {
    kokoroPack = `<div class="pack-text">Downloading Kokoro, ${percent(kokoroDl.loaded, kokoroDl.total)}%</div>
      <div class="meter" style="flex-basis:100%"><span style="width:${percent(kokoroDl.loaded, kokoroDl.total)}%"></span></div>`;
  } else if (kokoroInstalled) {
    kokoroPack = `<div class="pack-text">Kokoro is on this device (${esc(build.label)} version, about ${formatMB(build.sizeBytes)}).</div>
      <button class="btn btn-quiet btn-danger" type="button" data-delete-kokoro>${confirmDelete === "kokoro" ? "Sure? Delete all Kokoro voices" : "Delete"}</button>`;
  } else {
    kokoroPack = `<div class="pack-text">One download, about ${formatMB(build.sizeBytes)}, gives you every Kokoro voice.${kokoroFailed ? `<br><span style="color:var(--danger)">${esc(kokoroFailed)}</span>` : ""}</div>
      <button class="btn btn-primary" type="button" data-download-kokoro>Get Kokoro</button>`;
  }

  const modeRow = gpu
    ? `<div class="settings-row">
        <p>Run Kokoro on
          <small>The graphics chip is much faster but needs the bigger ${formatMB(KOKORO_BUILDS.webgpu.sizeBytes)} model.</small></p>
        <select class="select" data-kokoro-mode aria-label="Run Kokoro on">
          <option value="auto"${kokoroMode === "auto" ? " selected" : ""}>Automatic</option>
          <option value="gpu"${kokoroMode === "gpu" ? " selected" : ""}>Graphics chip</option>
          <option value="cpu"${kokoroMode === "cpu" ? " selected" : ""}>Processor</option>
        </select>
      </div>`
    : "";

  const usedLine = usage
    ? `Tinbook is using ${formatMB(usage.used) || "0 MB"} on this device${usage.persisted ? ", and the browser has agreed to keep it." : "."}`
    : "";

  root.innerHTML = `
    <div class="group">
      <div class="group-head"><h2>${ENGINE_INFO.kokoro.name}</h2></div>
      <p class="group-blurb">${ENGINE_INFO.kokoro.blurb}</p>
      <div class="pack">${kokoroPack}</div>
      <ul class="voice-list">${kokoroVoices.map((v) => voiceRow(v, gen)).join("")}</ul>
    </div>
    <div class="group">
      <div class="group-head"><h2>${ENGINE_INFO.piper.name}</h2></div>
      <p class="group-blurb">${ENGINE_INFO.piper.blurb}</p>
      <ul class="voice-list">${piperVoices.map((v) => voiceRow(v, gen)).join("")}</ul>
    </div>
    <div class="group">
      <div class="group-head"><h2>This device</h2></div>
      <div class="settings-row">
        <p>Keep the screen on while making chapters
          <small>Phones pause the app when the screen locks, so chapters only get made while it's on.</small></p>
        <input class="switch" type="checkbox" data-keep-awake ${keepAwake ? "checked" : ""} aria-label="Keep the screen on while making chapters" />
      </div>
      ${modeRow}
      ${usedLine ? `<p class="group-blurb" style="margin-top:12px">${esc(usedLine)}</p>` : ""}
    </div>`;
}

async function startDownload(voiceId) {
  try {
    await generator.ensureVoice(voiceId);
    toast("Voice downloaded. It works offline now.");
  } catch (error) {
    toast(error.message);
  }
  load();
}

async function preview(voiceId) {
  if (previewAudio) {
    previewAudio.pause();
    previewAudio = null;
  }
  previewing = voiceId;
  render();
  try {
    const url = await engines.previewVoice(voiceId);
    if (player.getState().playing) player.toggle();
    previewAudio = new Audio(url);
    await previewAudio.play();
  } catch (error) {
    toast(`Couldn't play a preview: ${error.message}`);
  } finally {
    previewing = null;
    render();
  }
}

export function bind() {
  const root = $("#view-voices");
  root.addEventListener("click", async (event) => {
    const t = event.target.closest("button");
    if (!t) return;
    if (t.dataset.download) startDownload(t.dataset.download);
    if (t.hasAttribute("data-download-kokoro")) {
      const first = catalog().find((v) => v.engine === "kokoro");
      startDownload(first.id);
    }
    if (t.dataset.preview) preview(t.dataset.preview);
    if (t.dataset.delete) {
      if (confirmDelete !== t.dataset.delete) {
        confirmDelete = t.dataset.delete;
        render();
        return;
      }
      confirmDelete = null;
      await generator.removeVoice(t.dataset.delete);
      toast("Voice deleted");
      load();
    }
    if (t.hasAttribute("data-delete-kokoro")) {
      if (confirmDelete !== "kokoro") {
        confirmDelete = "kokoro";
        render();
        return;
      }
      confirmDelete = null;
      const first = catalog().find((v) => v.engine === "kokoro");
      await generator.removeVoice(first.id);
      toast("Kokoro deleted");
      load();
    }
  });
  root.addEventListener("change", async (event) => {
    if (event.target.matches("[data-keep-awake]")) {
      keepAwake = event.target.checked;
      await generator.setKeepAwake(keepAwake);
    }
    if (event.target.matches("[data-kokoro-mode]")) {
      kokoroMode = event.target.value;
      await store.setSetting("kokoroMode", kokoroMode);
      engines.resetKokoroBuild();
      await generator.refreshInstalled();
      load();
    }
  });
}
