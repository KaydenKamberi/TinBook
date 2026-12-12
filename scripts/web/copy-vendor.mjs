// Copy the WebAssembly runtimes the TTS engines need into web/public/vendor/,
// so the app serves them itself instead of loading them from third-party CDNs.
// Runs before `vite` and `vite build` (see package.json). The folder is gitignored.
import { copyFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const nm = join(root, "node_modules");
const out = join(root, "web", "public", "vendor");

const files = [
  // onnxruntime-web used by Piper (top-level onnxruntime-web, pinned in package.json)
  ["onnxruntime-web/dist/ort-wasm-simd-threaded.mjs", "ort/ort-wasm-simd-threaded.mjs"],
  ["onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", "ort/ort-wasm-simd-threaded.wasm"],
  // Piper's phonemizer (espeak-ng compiled to WebAssembly + its data)
  ["@diffusionstudio/piper-wasm/build/piper_phonemize.wasm", "piper/piper_phonemize.wasm"],
  ["@diffusionstudio/piper-wasm/build/piper_phonemize.data", "piper/piper_phonemize.data"],
  // onnxruntime-web build that ships with transformers.js (used by Kokoro)
  ["@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs", "tf/ort-wasm-simd-threaded.jsep.mjs"],
  ["@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm", "tf/ort-wasm-simd-threaded.jsep.wasm"],
];

let copied = 0;
for (const [from, to] of files) {
  const src = join(nm, from);
  const dest = join(out, to);
  if (!existsSync(src)) {
    console.error(`copy-vendor: missing ${from}. Run "npm ci" first.`);
    process.exit(1);
  }
  mkdirSync(dirname(dest), { recursive: true });
  if (existsSync(dest) && statSync(dest).size === statSync(src).size) continue;
  copyFileSync(src, dest);
  copied += 1;
}
console.log(`copy-vendor: ${copied} file(s) copied, ${files.length - copied} up to date.`);
