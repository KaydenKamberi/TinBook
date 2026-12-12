// Piper text-to-speech in a worker. Voices live in the browser's private
// file storage (OPFS), managed by piper-tts-web.
import { TtsSession, download, remove, stored } from "@mintplex-labs/piper-tts-web";
import { parseWav } from "../lib/audio.js";
import { renderChapter, serve } from "./common.js";

const WASM_PATHS = {
  onnxWasm: new URL("/vendor/ort/", self.location.origin).href,
  piperData: new URL("/vendor/piper/piper_phonemize.data", self.location.origin).href,
  piperWasm: new URL("/vendor/piper/piper_phonemize.wasm", self.location.origin).href,
};

let session = null;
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
    await download(voice, fileProgress(progress));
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
