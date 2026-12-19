// The patched onnxruntime loader (scripts/web/patch-ort.mjs, copy-vendor.mjs)
// and the memory hook the speech workers install (web/src/workers/common.js).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { copyVendor, vendorFiles } from "../../scripts/web/copy-vendor.mjs";
import { ORT_MEMORY, patchOrtLoader } from "../../scripts/web/patch-ort.mjs";
import { engineInfo, setEngineMemoryLimit } from "../src/workers/common.js";

const nodeModules = new URL("../../node_modules/", import.meta.url);
// A one-node ONNX model: y = Relu(x), x and y float32 [1, 4].
const RELU_MODEL = Buffer.from(
  "CAg6OwoMCgF4EgF5IgRSZWx1EgFnWhMKAXgSDgoMCAESCAoCCAEKAggEYhMKAXkSDgoMCAESCAoCCAEKAggEQgQKABAN",
  "base64",
);

test("the loader patch routes onnxruntime's memory through the hook, once", () => {
  const source = `a();x=${ORT_MEMORY},b();`;
  const patched = patchOrtLoader(source);
  assert.equal(patched, `a();x=(globalThis.tinbookWasmMemory?.({initial:256,maximum:65536,shared:!0})??${ORT_MEMORY}),b();`);
  assert.throws(() => patchOrtLoader("x=new WebAssembly.Memory({initial:1})"), /expected one/);
  assert.throws(() => patchOrtLoader(`${ORT_MEMORY};${ORT_MEMORY}`), /found 2/);
});

test("both onnxruntime builds we ship still have the line the patch expects", () => {
  for (const file of [
    "onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
    "@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs",
  ]) {
    const source = readFileSync(new URL(file, nodeModules), "utf8");
    assert.match(patchOrtLoader(source, file), /globalThis\.tinbookWasmMemory\?\./);
  }
});

test("copyVendor writes a folder named after its contents and drops old ones", () => {
  const publicDir = mkdtempSync(join(tmpdir(), "tinbook-vendor-"));
  mkdirSync(join(publicDir, "vendor", "ort"), { recursive: true });
  writeFileSync(join(publicDir, "vendor", "ort", "old.mjs"), "old layout");
  const first = copyVendor(publicDir);
  assert.equal(first.dir, vendorFiles().dir);
  assert.match(first.dir, /^vendor\/[0-9a-f]{12}$/);
  assert.equal(first.copied, first.total);
  assert.deepEqual(JSON.parse(readFileSync(join(publicDir, "vendor", "manifest.json"), "utf8")), { dir: first.dir });
  assert.ok(!existsSync(join(publicDir, "vendor", "ort")), "the old unversioned folder is gone");
  for (const loader of ["ort/ort-wasm-simd-threaded.mjs", "tf/ort-wasm-simd-threaded.jsep.mjs"]) {
    assert.match(readFileSync(join(publicDir, first.dir, loader), "utf8"), /globalThis\.tinbookWasmMemory\?\./);
  }
  assert.equal(copyVendor(publicDir).copied, 0, "a second run has nothing to copy");
});

test("with a limit, the hook asks for less memory, and less again if refused", () => {
  const descriptor = { initial: 256, maximum: 65536, shared: true };
  const RealMemory = WebAssembly.Memory;
  const asked = [];
  WebAssembly.Memory = function FakeMemory(d) {
    asked.push(d.maximum);
    if (d.maximum > 8192) throw new RangeError("Out of memory"); // refuses more than 512 MB
    return { fake: d };
  };
  try {
    setEngineMemoryLimit(1024);
    assert.deepEqual(globalThis.tinbookWasmMemory(descriptor), { fake: { ...descriptor, maximum: 8192 } });
    assert.deepEqual(asked, [16384, 8192]);
    assert.equal(engineInfo().memoryMB, 512);

    asked.length = 0;
    setEngineMemoryLimit(64); // refused at every size: the error comes through
    WebAssembly.Memory = function Refuse(d) {
      asked.push(d.maximum);
      throw new RangeError("Out of memory");
    };
    assert.throws(() => globalThis.tinbookWasmMemory(descriptor), /Out of memory/);
    assert.deepEqual(asked, [1024, 512, 256]);

    asked.length = 0;
    setEngineMemoryLimit(0); // no limit: onnxruntime's own 4 GB
    WebAssembly.Memory = function Record(d) {
      asked.push(d.maximum);
      return {};
    };
    globalThis.tinbookWasmMemory(descriptor);
    assert.deepEqual(asked, [65536]);
  } finally {
    WebAssembly.Memory = RealMemory;
    setEngineMemoryLimit(0);
  }
});

test("onnxruntime runs a model in the 1 GB the hook gives it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tinbook-ort-"));
  for (const { to, bytes } of vendorFiles().files) {
    if (!to.startsWith("ort/")) continue;
    writeFileSync(join(dir, to.slice(4)), bytes);
  }
  assert.ok(existsSync(join(dir, "ort-wasm-simd-threaded.wasm")));
  setEngineMemoryLimit(1024);
  const ort = await import("onnxruntime-web/wasm");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = `${dir}/`;
  const session = await ort.InferenceSession.create(new Uint8Array(RELU_MODEL), { executionProviders: ["wasm"] });
  const { y } = await session.run({ x: new ort.Tensor("float32", Float32Array.from([-1, 2, -3, 4]), [1, 4]) });
  assert.deepEqual([...y.data], [0, 2, 0, 4]);
  assert.equal(engineInfo().memoryMB, 1024);
  await session.release();
});

