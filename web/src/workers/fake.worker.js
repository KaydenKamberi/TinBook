// A stand-in engine for automated tests: quick beeps instead of speech,
// roughly as long as the text would take to read. Never shown to users
// unless the URL has ?engine=fake.
import { renderChapter, serve } from "./common.js";

const RATE = 16000;
let installed = false;

function beep(text) {
  const words = text.split(/\s+/).filter(Boolean).length;
  const seconds = Math.max(0.3, Math.min(3, words * 0.05));
  const samples = new Int16Array(Math.round(seconds * RATE));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(3000 * Math.sin((2 * Math.PI * 440 * i) / RATE));
  return { sampleRate: RATE, samples };
}

serve({
  async installed() {
    return { result: installed ? ["test"] : [] };
  },
  async download(_args, progress) {
    for (let i = 1; i <= 5; i++) {
      await new Promise((r) => setTimeout(r, 60));
      progress({ stage: "downloading", loaded: i * 1000, total: 5000 });
    }
    installed = true;
    return { result: true };
  },
  async remove() {
    installed = false;
    return { result: true };
  },
  async synthesize({ chunks, delay = 40, stall = false }, progress) {
    if (stall) await new Promise(() => {}); // never finishes
    return renderChapter(
      chunks,
      async (text) => {
        await new Promise((r) => setTimeout(r, delay));
        return beep(text);
      },
      progress,
    );
  },
});
