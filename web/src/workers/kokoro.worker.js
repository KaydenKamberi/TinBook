// Kokoro text-to-speech in a worker (kokoro-js on transformers.js).
// The model is cached by transformers.js in Cache Storage ("transformers-cache"),
// voice style files by kokoro-js ("kokoro-voices").
import { env } from "@huggingface/transformers";
import { KokoroTTS } from "kokoro-js";
import { floatToInt16 } from "../lib/audio.js";
import { vendorUrl } from "../lib/vendor.js";
import { SINGLE_THREAD, renderChapter, serve } from "./common.js";

env.backends.onnx.wasm.wasmPaths = vendorUrl("tf/");
env.allowLocalModels = false;
if (SINGLE_THREAD) env.backends.onnx.wasm.numThreads = 1;

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
const CACHES = ["transformers-cache", "kokoro-voices"];

let tts = null;
let ttsBuild = null;

function downloadProgress(progress) {
  const files = new Map();
  return (event) => {
    if (event.status === "progress" || event.status === "done") {
      const total = event.total ?? files.get(event.file)?.total ?? 0;
      const loaded = event.status === "done" ? total : event.loaded ?? 0;
      files.set(event.file, { loaded, total });
      let sumLoaded = 0;
      let sumTotal = 0;
      for (const f of files.values()) {
        sumLoaded += f.loaded;
        sumTotal += f.total;
      }
      progress({ stage: "downloading", loaded: sumLoaded, total: sumTotal });
    }
  };
}

async function load(build, progress) {
  const key = `${build.device}:${build.dtype}`;
  if (tts && ttsBuild === key) return tts;
  tts = await KokoroTTS.from_pretrained(MODEL_ID, {
    dtype: build.dtype,
    device: build.device,
    progress_callback: progress ? downloadProgress(progress) : undefined,
  });
  ttsBuild = key;
  return tts;
}

async function isCached(file) {
  if (!("caches" in self)) return false;
  try {
    const cache = await caches.open("transformers-cache");
    const keys = await cache.keys();
    return keys.some((request) => request.url.includes(MODEL_ID) && request.url.endsWith(file));
  } catch {
    return false;
  }
}

serve({
  async installed({ build }) {
    return { result: await isCached(build.file) };
  },
  async download({ build }, progress) {
    await load(build, progress);
    return { result: true };
  },
  async remove() {
    tts = null;
    ttsBuild = null;
    for (const name of CACHES) {
      try {
        await caches.delete(name);
      } catch {
        // ignore
      }
    }
    return { result: true };
  },
  async synthesize({ voice, chunks, build }, progress) {
    const model = await load(build, progress);
    return renderChapter(
      chunks,
      async (text) => {
        const audio = await model.generate(text, { voice });
        return { sampleRate: audio.sampling_rate, samples: floatToInt16(audio.audio) };
      },
      progress,
    );
  },
});
