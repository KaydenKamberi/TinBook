// Piper's phonemizer (espeak-ng compiled to WebAssembly, @diffusionstudio/piper-wasm):
// turns text into the phoneme IDs a Piper voice reads.
//
// A phonemizer instance can only run once (a second run crashes), and each one
// has its own 16 MB of memory and loads an 18 MB data file. piper-tts-web makes
// a new instance for every sentence chunk, which on a phone is a lot of memory
// churn. Here one run handles a batch of chunks, and the data file is shared.

/** Input bytes per run. Runs work up to about 16 KB and crash past 32 KB, so stay well under. */
export const BATCH_BYTES = 6000;
export const BATCH_COUNT = 16;

const encoder = new TextEncoder();

/** The chunk texts to phonemize in one run, starting at chunks[start]. */
export function nextBatch(chunks, start, { maxBytes = BATCH_BYTES, maxCount = BATCH_COUNT } = {}) {
  const texts = [];
  let bytes = 2; // the JSON array's brackets
  for (let i = start; i < chunks.length && texts.length < maxCount; i++) {
    const text = chunks[i].text.trim();
    bytes += encoder.encode(JSON.stringify({ text })).length + 1;
    if (texts.length && bytes > maxBytes) break;
    texts.push(text);
  }
  return texts;
}

/**
 * Phoneme IDs for each text, from one phonemizer run.
 * @param {Function} create createPiperPhonemize from @diffusionstudio/piper-wasm
 * @param {string[]} texts
 * @param {string} espeakVoice the voice config's espeak.voice, e.g. "en-us"
 * @param {{wasm: string, data: ArrayBuffer}} files piper_phonemize.wasm's URL and piper_phonemize.data's bytes
 * @returns {Promise<number[][]>}
 */
export async function phonemize(create, texts, espeakVoice, files) {
  const lines = [];
  const errors = [];
  const module = await create({
    print: (line) => lines.push(line),
    printErr: (message) => errors.push(message),
    locateFile: (name) => (name.endsWith(".wasm") ? files.wasm : name),
    getPreloadedPackage: () => files.data,
  });
  const input = JSON.stringify(texts.map((text) => ({ text })));
  module.callMain(["-l", espeakVoice, "--input", input, "--espeak_data", "/espeak-ng-data"]);
  if (lines.length !== texts.length) {
    const detail = errors.length ? `: ${errors[errors.length - 1]}` : "";
    throw new Error(`The phonemizer read ${lines.length} of ${texts.length} sentences${detail}`);
  }
  return lines.map((line) => JSON.parse(line).phoneme_ids);
}
