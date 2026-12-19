// Shared plumbing for the speech workers.
import { Mp3Writer, PAUSES } from "../lib/audio.js";

/**
 * Safari and every iPhone browser (all WebKit) can hang forever when the speech
 * engine runs on several threads, so there it runs on one. Slower, but it finishes.
 */
export const SINGLE_THREAD = (() => {
  const ua = globalThis.navigator?.userAgent ?? "";
  return /iPhone|iPad|iPod/.test(ua) || (/AppleWebKit/.test(ua) && !/Chrome\/|Chromium|Edg\//.test(ua));
})();

/**
 * How much memory onnxruntime may reserve. By default it asks for a 4 GB shared
 * memory up front, which iPhones often refuse ("RangeError: Out of memory"), so
 * on those the page sends memoryLimitMB (engines.js) and the patched loader in
 * /vendor/ (scripts/web/patch-ort.mjs) asks this hook for the memory instead.
 * If even the limit is refused, try half of it, then a quarter: the voices need
 * a few hundred MB.
 */
const memory = { limitMB: 0, maxMB: null };

export function setEngineMemoryLimit(limitMB) {
  memory.limitMB = Number(limitMB) > 0 ? Number(limitMB) : 0;
}

globalThis.tinbookWasmMemory = (descriptor) => {
  const tries = memory.limitMB ? [memory.limitMB, memory.limitMB / 2, memory.limitMB / 4] : [null];
  let lastError = null;
  for (const mb of tries) {
    // 16 pages of 64 KB make 1 MB.
    const maximum = mb === null ? descriptor.maximum : Math.max(descriptor.initial, Math.min(descriptor.maximum, Math.floor(mb * 16)));
    try {
      const result = new WebAssembly.Memory({ ...descriptor, maximum });
      memory.maxMB = maximum / 16;
      return result;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
};

/** What this worker runs with (for tests and bug reports). */
export function engineInfo() {
  return {
    singleThread: SINGLE_THREAD,
    crossOriginIsolated: Boolean(globalThis.crossOriginIsolated),
    memoryLimitMB: memory.limitMB,
    memoryMB: memory.maxMB, // null until the engine has started
  };
}

/**
 * Answer messages {id, type, ...args} with {id, type: "progress"|"result"|"error"}.
 * A handler returns {result, transfer?}. Every worker also answers "info".
 */
export function serve(handlers) {
  const all = { info: async () => ({ result: engineInfo() }), ...handlers };
  self.onmessage = async (event) => {
    const { id, type, ...args } = event.data ?? {};
    const progress = (data) => self.postMessage({ id, type: "progress", ...data });
    const handler = all[type];
    if (!handler) {
      self.postMessage({ id, type: "error", message: `Unknown request: ${type}` });
      return;
    }
    try {
      if ("memoryLimitMB" in args) setEngineMemoryLimit(args.memoryLimitMB);
      const { result, transfer } = (await handler(args, progress)) ?? {};
      self.postMessage({ id, type: "result", result }, transfer ?? []);
    } catch (error) {
      console.error(error);
      self.postMessage({ id, type: "error", message: error?.message ?? String(error) });
    }
  };
}

/**
 * Speak every chunk with `speak(text, index) -> {sampleRate, samples: Int16Array}`
 * and return one MP3 with short pauses between chunks. Call it once the voice
 * is loaded: it reports {stage: "ready"} first.
 */
export async function renderChapter(chunks, speak, progress) {
  if (!chunks.length) throw new Error("This chapter has no text to read.");
  progress({ stage: "ready", total: chunks.length });
  let writer = null;
  for (let i = 0; i < chunks.length; i++) {
    const { sampleRate, samples } = await speak(chunks[i].text, i);
    if (!writer) writer = new Mp3Writer(sampleRate);
    writer.add(samples);
    writer.addSilence(chunks[i].paragraphEnd ? PAUSES.paragraph : PAUSES.sentence);
    progress({ stage: "speaking", done: i + 1, total: chunks.length });
  }
  const bytes = writer.finish();
  return { result: { bytes, duration: writer.duration }, transfer: [bytes.buffer] };
}
