// Shared plumbing for the speech workers.
import { Mp3Writer, PAUSES } from "../lib/audio.js";

/**
 * Safari and every iPhone browser (all WebKit) can hang forever when the speech
 * engine runs on several threads, so there it runs on one. Slower, but it finishes.
 */
export const SINGLE_THREAD = (() => {
  const ua = self.navigator?.userAgent ?? "";
  return /iPhone|iPad|iPod/.test(ua) || (/AppleWebKit/.test(ua) && !/Chrome\/|Chromium|Edg\//.test(ua));
})();

/**
 * Answer messages {id, type, ...args} with {id, type: "progress"|"result"|"error"}.
 * A handler returns {result, transfer?}.
 */
export function serve(handlers) {
  self.onmessage = async (event) => {
    const { id, type, ...args } = event.data ?? {};
    const progress = (data) => self.postMessage({ id, type: "progress", ...data });
    const handler = handlers[type];
    if (!handler) {
      self.postMessage({ id, type: "error", message: `Unknown request: ${type}` });
      return;
    }
    try {
      const { result, transfer } = (await handler(args, progress)) ?? {};
      self.postMessage({ id, type: "result", result }, transfer ?? []);
    } catch (error) {
      console.error(error);
      self.postMessage({ id, type: "error", message: error?.message ?? String(error) });
    }
  };
}

/**
 * Speak every chunk with `speak(text) -> {sampleRate, samples: Int16Array}`
 * and return one MP3 with short pauses between chunks.
 */
export async function renderChapter(chunks, speak, progress) {
  if (!chunks.length) throw new Error("This chapter has no text to read.");
  let writer = null;
  for (let i = 0; i < chunks.length; i++) {
    const { sampleRate, samples } = await speak(chunks[i].text);
    if (!writer) writer = new Mp3Writer(sampleRate);
    writer.add(samples);
    writer.addSilence(chunks[i].paragraphEnd ? PAUSES.paragraph : PAUSES.sentence);
    progress({ stage: "speaking", done: i + 1, total: chunks.length });
  }
  const bytes = writer.finish();
  return { result: { bytes, duration: writer.duration }, transfer: [bytes.buffer] };
}
