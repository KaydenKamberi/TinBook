// Piper text-to-speech in a worker: espeak-ng phonemizer (@diffusionstudio/piper-wasm)
// + the voice model on onnxruntime-web. Voice files live in the browser's private
// file storage (OPFS, folder "piper"), in piper-tts-web's layout, so its
// stored()/remove() still work.
//
// We run the model ourselves instead of using piper-tts-web's TtsSession. That
// started a new phonemizer for every sentence chunk and never freed a voice's
// model when it switched voices; on a phone that memory churn adds up. Here the
// phonemizer runs once per batch of chunks (lib/phonemize.js) and a replaced
// voice's model is released.
import createPiperPhonemize from "@diffusionstudio/piper-wasm/build/piper_phonemize.js";
import { HF_BASE, remove, stored } from "@mintplex-labs/piper-tts-web";
import * as ort from "onnxruntime-web/wasm";
import { floatToInt16 } from "../lib/audio.js";
import { nextBatch, phonemize } from "../lib/phonemize.js";
import { vendorUrl } from "../lib/vendor.js";
import { SINGLE_THREAD, renderChapter, serve } from "./common.js";

ort.env.wasm.wasmPaths = vendorUrl("ort/");
ort.env.wasm.numThreads = SINGLE_THREAD ? 1 : Math.max(1, self.navigator.hardwareConcurrency || 1);

const PHONEMIZER_WASM = vendorUrl("piper/piper_phonemize.wasm");
const PHONEMIZER_DATA = vendorUrl("piper/piper_phonemize.data");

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

async function piperDir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("piper", { create: true });
}

async function writeFile(name, buffer) {
  const dir = await piperDir();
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

async function readFile(name) {
  try {
    const handle = await (await piperDir()).getFileHandle(name);
    return await (await handle.getFile()).arrayBuffer();
  } catch {
    return null;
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

/** A voice file from OPFS, or (if the browser dropped it) from Hugging Face again. */
async function voiceFile(voice, ext, progress) {
  const name = `${voice}${ext}`;
  const saved = await readFile(name);
  if (saved) return saved;
  const url = `${HF_BASE}/${voicePath(voice)}${ext === ".onnx" ? "" : ".json"}`;
  const buffer = await fetchWithProgress(url, (loaded, total) => progress?.({ stage: "downloading", loaded, total }));
  await writeFile(name, buffer).catch((error) => console.warn("Couldn't save the voice:", error));
  return buffer;
}

let loaded = null; // {voice, session, config}

async function loadVoice(voice, progress) {
  if (loaded?.voice === voice) return loaded;
  if (loaded) {
    // Free the old voice's model before loading the next one.
    const old = loaded;
    loaded = null;
    await old.session.release().catch(() => {});
  }
  const config = JSON.parse(new TextDecoder().decode(await voiceFile(voice, ".onnx.json")));
  const model = await voiceFile(voice, ".onnx", progress);
  const session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ["wasm"] });
  loaded = { voice, session, config };
  return loaded;
}

let phonemizerData = null;

/** piper_phonemize.data, fetched once per worker and shared by every phonemizer run. */
function phonemizerFiles() {
  if (!phonemizerData) {
    phonemizerData = fetch(PHONEMIZER_DATA).then((response) => {
      if (!response.ok) throw new Error(`Couldn't load the phonemizer (${response.status})`);
      return response.arrayBuffer();
    });
    phonemizerData.catch(() => {
      phonemizerData = null; // try again next time
    });
  }
  return phonemizerData.then((data) => ({ wasm: PHONEMIZER_WASM, data }));
}

/** Phoneme IDs for chunks[index], phonemizing the batch it starts when needed. */
async function phonemesFor(chunks, index, cache, espeakVoice) {
  if (!cache.has(index)) {
    const texts = nextBatch(chunks, index);
    const files = await phonemizerFiles();
    let ids;
    try {
      ids = await phonemize(createPiperPhonemize, texts, espeakVoice, files);
    } catch (error) {
      if (texts.length === 1) throw error;
      // Find the sentence it choked on: one run each.
      ids = [];
      for (const text of texts) ids.push(...(await phonemize(createPiperPhonemize, [text], espeakVoice, files)));
    }
    ids.forEach((value, k) => cache.set(index + k, value));
  }
  const value = cache.get(index);
  cache.delete(index);
  return value;
}

async function speak({ session, config }, ids) {
  const int64 = (values) => BigInt64Array.from(values, (v) => BigInt(v));
  const inference = config.inference ?? {};
  const feeds = {
    input: new ort.Tensor("int64", int64(ids), [1, ids.length]),
    input_lengths: new ort.Tensor("int64", int64([ids.length]), [1]),
    scales: new ort.Tensor(
      "float32",
      Float32Array.from([inference.noise_scale ?? 0.667, inference.length_scale ?? 1, inference.noise_w ?? 0.8]),
      [3],
    ),
  };
  if (Object.keys(config.speaker_id_map ?? {}).length) feeds.sid = new ort.Tensor("int64", int64([0]), [1]);
  const results = await session.run(feeds);
  const output = results.output ?? results[session.outputNames[0]];
  return { sampleRate: config.audio.sample_rate, samples: floatToInt16(output.data) };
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
    if (loaded?.voice === voice) {
      const old = loaded;
      loaded = null;
      await old.session.release().catch(() => {});
    }
    await remove(voice);
    return { result: true };
  },
  async synthesize({ voice, chunks }, progress) {
    const piper = await loadVoice(voice, progress);
    const espeakVoice = piper.config.espeak?.voice ?? "en-us";
    const cache = new Map();
    return renderChapter(
      chunks,
      async (_text, index) => speak(piper, await phonemesFor(chunks, index, cache, espeakVoice)),
      progress,
    );
  },
});
