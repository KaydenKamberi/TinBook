// Copy the WebAssembly runtimes the speech engines need into web/public/vendor/,
// so the app serves them itself instead of loading them from third-party CDNs.
// Runs before `vite` and `vite build` (see package.json). The folder is gitignored.
//
// The files go in web/public/vendor/<hash of their contents>/, and that folder's
// name goes in web/public/vendor/manifest.json for vite.config.js. Browsers and
// the service worker keep /vendor/ files for a year, so a changed runtime has to
// get a new folder name to reach phones that already have the old one.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { patchOrtLoader } from "./patch-ort.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// [file in node_modules, path in the vendor folder, patch]
export const VENDOR_FILES = [
  // onnxruntime-web used by Piper (top-level onnxruntime-web, pinned in package.json)
  ["onnxruntime-web/dist/ort-wasm-simd-threaded.mjs", "ort/ort-wasm-simd-threaded.mjs", patchOrtLoader],
  ["onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", "ort/ort-wasm-simd-threaded.wasm"],
  // Piper's phonemizer (espeak-ng compiled to WebAssembly + its data)
  ["@diffusionstudio/piper-wasm/build/piper_phonemize.wasm", "piper/piper_phonemize.wasm"],
  ["@diffusionstudio/piper-wasm/build/piper_phonemize.data", "piper/piper_phonemize.data"],
  // onnxruntime-web build that ships with transformers.js (used by Kokoro)
  ["@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs", "tf/ort-wasm-simd-threaded.jsep.mjs", patchOrtLoader],
  ["@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm", "tf/ort-wasm-simd-threaded.jsep.wasm"],
];

/** The vendor files (patched) and the folder they go in, e.g. "vendor/3f2a9c01b7de". */
export function vendorFiles(nodeModules = join(root, "node_modules")) {
  const hash = createHash("sha256");
  const files = VENDOR_FILES.map(([from, to, patch]) => {
    const src = join(nodeModules, from);
    if (!existsSync(src)) throw new Error(`copy-vendor: missing ${from}. Run "npm ci" first.`);
    let bytes = readFileSync(src);
    if (patch) bytes = Buffer.from(patch(bytes.toString("utf8"), from), "utf8");
    hash.update(`${to}\0`).update(bytes);
    return { to, bytes };
  });
  return { dir: `vendor/${hash.digest("hex").slice(0, 12)}`, files };
}

/** Write the vendor files into publicDir and delete older vendor folders. */
export function copyVendor(publicDir = join(root, "web", "public"), nodeModules = undefined) {
  const { dir, files } = vendorFiles(nodeModules);
  let copied = 0;
  for (const { to, bytes } of files) {
    const dest = join(publicDir, dir, to);
    if (existsSync(dest) && readFileSync(dest).equals(bytes)) continue;
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytes);
    copied += 1;
  }
  const vendorRoot = join(publicDir, "vendor");
  const keep = new Set([dir.split("/")[1], "manifest.json"]);
  for (const entry of readdirSync(vendorRoot)) {
    if (!keep.has(entry)) rmSync(join(vendorRoot, entry), { recursive: true, force: true });
  }
  writeFileSync(join(vendorRoot, "manifest.json"), `${JSON.stringify({ dir }, null, 2)}\n`);
  return { dir, copied, total: files.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { dir, copied, total } = copyVendor();
    console.log(`copy-vendor: ${dir}: ${copied} file(s) copied, ${total - copied} up to date.`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
