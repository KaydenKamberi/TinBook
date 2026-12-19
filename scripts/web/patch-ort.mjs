// Patch onnxruntime-web's WebAssembly loader (the ort-wasm-simd-threaded*.mjs
// files copied into /vendor/) so a worker can choose how much memory it reserves.
//
// Every onnxruntime build creates its memory as
//   new WebAssembly.Memory({initial: 256, maximum: 65536, shared: true})
// even when it runs on one thread. A shared memory can't move, so the browser
// reserves the whole maximum (4 GB) up front, and iPhones often refuse that
// with "RangeError: Out of memory". The patched loader asks
// globalThis.tinbookWasmMemory(descriptor) first (see web/src/workers/common.js)
// and falls back to the original call when no worker set that hook.

export const ORT_MEMORY = "new WebAssembly.Memory({initial:256,maximum:65536,shared:!0})";
export const ORT_MEMORY_HOOK = "globalThis.tinbookWasmMemory";

/** Return the loader source with its memory creation routed through the hook. */
export function patchOrtLoader(source, name = "onnxruntime loader") {
  const count = source.split(ORT_MEMORY).length - 1;
  if (count !== 1) {
    throw new Error(
      `patch-ort: expected one "${ORT_MEMORY}" in ${name}, found ${count}. ` +
        "onnxruntime-web changed how it makes its memory; update scripts/web/patch-ort.mjs.",
    );
  }
  const descriptor = ORT_MEMORY.slice("new WebAssembly.Memory(".length, -1);
  return source.replace(ORT_MEMORY, `(${ORT_MEMORY_HOOK}?.(${descriptor})??${ORT_MEMORY})`);
}
