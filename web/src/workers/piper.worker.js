// Piper text-to-speech in a worker. Voices live in the browser's private
// file storage (OPFS), managed by piper-tts-web.
import { HF_BASE, TtsSession, remove, stored } from "@mintplex-labs/piper-tts-web";
import { parseWav } from "../lib/audio.js";
import { SINGLE_THREAD, renderChapter, serve } from "./common.js";

// piper-tts-web sets its thread count from navigator.hardwareConcurrency.
if (SINGLE_THREAD) {
  try {
    Object.defineProperty(self.navigator, "hardwareConcurrency", { get: () => 1, configurable: true });
  } catch {
    // leave it; the watchdog in engines.js still catches a hang
  }
}

const WASM_PATHS = {
  onnxWasm: new URL("/vendor/ort/", self.location.origin).href,
  piperData: new URL("/vendor/piper/piper_phonemize.data", self.location.origin).href,
  piperWasm: new URL("/vendor/piper/piper_phonemize.wasm", self.location.origin).href,
};

let session = null;

// piper-tts-web's own download() doesn't wait for its file writes to finish,
// so a worker that stops right after loses the voice. This one waits, and
// falls back to the sync access handle that every OPFS browser supports in workers.
function voicePath(voice) {
  const [langRegion, rest] = voice.split(/-(.*)/s);
  const cut = rest.lastIndexOf("-");
  const speaker = rest.slice(0, cut);
  const quality = rest.slice(cut + 1);
  const lang = langRegion.split("_")[0];
  return `${lang}/${langRegion}/${speaker}/${quality}/${voice}.onnx`;
}

async function writeFile(name, buffer) {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle("piper", { create: true });
  const handle = await dir.getFileHandle(name, { create: true });
  if (handle.createWritable) {
    const writable = await handle.createWritable();
    await writable.write(buffer);
    await writable.close();
    return;
  }
  const access = await handle.createSyncAccessHandle();
  try {
    access.truncate(0);
    access.write(new Uint8Array(buffer), { at: 0 });
    access.flush();
  } finally {
    access.close();
  }
}

async function fetchWithProgress(url, onBytes) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  const total = Number(response.headers.get("Content-Length") ?? 0);
  if (!response.body) return response.arrayBuffer();
  const reader = response.body.getReader();
  const parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onBytes(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out.buffer;
}

async function downloadVoice(voice, progress) {
  const path = voicePath(voice);
  const files = [path, `${path}.json`];
  const seen = new Map();
  const report = () => {
    let loaded = 0;
    let total = 0;
    for (const v of seen.values()) {
      loaded += v.loaded;
      total += v.total;
    }
    progress({ stage: "downloading", loaded, total });
  };
  const buffers = await Promise.all(
    files.map((file) =>
      fetchWithProgress(`${HF_BASE}/${file}`, (loaded, total) => {
        seen.set(file, { loaded, total });
        report();
      }),
    ),
  );
  // Write the small config first, the model last: stored() lists a voice by its .onnx file.
  await writeFile(`${voice}.onnx.json`, buffers[1]);
  await writeFile(`${voice}.onnx`, buffers[0]);
}
let sessionVoice = null;

function fileProgress(progress, files) {
  // piper-tts-web reports per file; add the files up.
  const seen = new Map();
  return (p) => {
    seen.set(p.url, { loaded: p.loaded, total: p.total });
    let loaded = 0;
    let total = 0;
    for (const value of seen.values()) {
      loaded += value.loaded;
      total += value.total;
    }
    progress({ stage: "downloading", loaded, total: Math.max(total, files ?? 0) });
  };
}

async function getSession(voice, progress) {
  if (session && sessionVoice === voice) return session;
  // TtsSession is a singleton that keeps its first model; start fresh per voice.
  TtsSession._instance = null;
  session = await TtsSession.create({
    voiceId: voice,
    wasmPaths: WASM_PATHS,
    progress: progress ? fileProgress(progress) : undefined,
  });
  sessionVoice = voice;
  return session;
}

serve({
  async installed() {
    return { result: await stored() };
  },
  async download({ voice }, progress) {
    await downloadVoice(voice, progress);
    return { result: true };
  },
  async remove({ voice }) {
    if (sessionVoice === voice) {
      session = null;
      sessionVoice = null;
      TtsSession._instance = null;
    }
    await remove(voice);
    return { result: true };
  },
  async synthesize({ voice, chunks }, progress) {
    const tts = await getSession(voice, progress);
    return renderChapter(
      chunks,
      async (text) => parseWav(await (await tts.predict(text)).arrayBuffer()),
      progress,
    );
  },
});
