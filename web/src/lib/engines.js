// Talks to the speech workers from the page. One worker per engine for
// chapter generation, plus throwaway workers for voice previews so a preview
// never waits behind a long chapter.
import { KOKORO_BUILDS, catalog, parseVoiceId } from "./catalog.js";
import { STUCK_MESSAGE } from "./failures.js";
import { getSetting } from "./store.js";

const FACTORIES = {
  piper: () => new Worker(new URL("../workers/piper.worker.js", import.meta.url), { type: "module" }),
  kokoro: () => new Worker(new URL("../workers/kokoro.worker.js", import.meta.url), { type: "module" }),
  fake: () => new Worker(new URL("../workers/fake.worker.js", import.meta.url), { type: "module" }),
};

class WorkerClient {
  constructor(engine) {
    this.engine = engine;
    this.worker = FACTORIES[engine]();
    this.nextId = 1;
    this.calls = new Map();
    this.chain = Promise.resolve();
    this.dead = false; // terminated or crashed: client() starts a new one
    this.worker.onmessage = (event) => {
      const { id, type, ...data } = event.data ?? {};
      const call = this.calls.get(id);
      if (!call) return;
      if (type === "progress") call.onProgress?.(data);
      else if (type === "result") {
        this.calls.delete(id);
        call.resolve(data.result);
      } else if (type === "error") {
        this.calls.delete(id);
        call.reject(new Error(data.message));
      }
    };
    this.worker.onerror = (event) => {
      // An uncaught error leaves the engine in an unknown state: replace it.
      this.stop(new Error(event.message || `The ${engine} engine crashed.`));
    };
  }

  /** Run requests one at a time (the engines keep one model loaded). */
  call(type, args = {}, onProgress) {
    const run = () =>
      new Promise((resolve, reject) => {
        if (this.dead) {
          reject(new Error("Stopped."));
          return;
        }
        const id = this.nextId++;
        this.calls.set(id, { resolve, reject, onProgress });
        this.worker.postMessage({ id, type, ...args });
      });
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => {});
    return result;
  }

  terminate() {
    this.stop(new Error("Stopped."));
  }

  stop(error) {
    this.dead = true;
    this.worker.terminate();
    for (const call of this.calls.values()) call.reject(error);
    this.calls.clear();
  }
}

const clients = new Map();
let activeEngine = null;
let fakeEnabled = false;
let fakeDelay = 40;
let fakeStall = false;
let fakeFailStart = false;
export function setFakeStall(on) {
  fakeStall = on;
}
/** Tests: the fake engine fails to start, like onnxruntime out of memory on an iPhone. */
export function setFakeFailStart(on) {
  fakeFailStart = on;
}
let buildPromise = null;

export function enableFakeEngine(delay = 40) {
  fakeEnabled = true;
  fakeDelay = delay;
}

export const isFakeEnabled = () => fakeEnabled;

function client(engine) {
  if (!FACTORIES[engine]) throw new Error(`Unknown voice engine: ${engine}`);
  if (!clients.get(engine) || clients.get(engine).dead) clients.set(engine, new WorkerClient(engine));
  return clients.get(engine);
}

/** Stop a generation worker; the next call for its engine starts a fresh one. */
function retire(engine, worker) {
  if (!worker.dead) worker.terminate();
  if (clients.get(engine) === worker) clients.delete(engine);
  if (activeEngine === engine) activeEngine = null;
}

/** Free memory: stop every generation worker except `keep`. */
function focusEngine(engine) {
  if (activeEngine === engine) return;
  for (const [name, c] of clients) {
    if (name !== engine && name !== "fake") {
      c.terminate();
      clients.delete(name);
    }
  }
  activeEngine = engine;
}

export function isMobile() {
  if (navigator.userAgentData?.mobile) return true;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || isAppleMobile();
}

/** iPhone or iPad (iPadOS Safari says it's a Mac; touch gives it away). */
export function isAppleMobile() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
}

/**
 * onnxruntime reserves 4 GB of memory up front, which iPhones and iPads often
 * refuse ("RangeError: Out of memory"), so there the engines ask for 1 GB
 * (see workers/common.js). Piper and Kokoro's CPU model need a few hundred MB.
 */
export const APPLE_MEMORY_LIMIT_MB = 1024;
let memoryLimitOverride = null;

/** Tests: force a memory limit in MB (0 = none), or null for the device default. */
export function setEngineMemoryLimit(mb) {
  memoryLimitOverride = mb;
}

function memoryLimitMB() {
  if (memoryLimitOverride !== null) return memoryLimitOverride;
  return isAppleMobile() ? APPLE_MEMORY_LIMIT_MB : 0;
}

async function hasWebGpu() {
  try {
    if (!navigator.gpu) return false;
    return Boolean(await navigator.gpu.requestAdapter());
  } catch {
    return false;
  }
}

/**
 * Which Kokoro build this device uses. Setting "kokoroMode": "auto" | "cpu" | "gpu".
 * Auto picks the GPU on computers that have WebGPU and the CPU on phones.
 */
export function kokoroBuild() {
  if (!buildPromise) {
    buildPromise = (async () => {
      const mode = (await getSetting("kokoroMode")) ?? "auto";
      const gpu = await hasWebGpu();
      if (mode === "gpu" && gpu) return KOKORO_BUILDS.webgpu;
      if (mode === "cpu" || !gpu) return KOKORO_BUILDS.wasm;
      return isMobile() ? KOKORO_BUILDS.wasm : KOKORO_BUILDS.webgpu;
    })();
  }
  return buildPromise;
}

export function resetKokoroBuild() {
  buildPromise = null;
  clients.get("kokoro")?.terminate();
  clients.delete("kokoro");
}

export const gpuAvailable = hasWebGpu;

/** Set of installed voice IDs. */
export async function installedVoices() {
  const installed = new Set();
  const voices = catalog({ includeFake: fakeEnabled });
  const tasks = [];
  tasks.push(
    client("piper")
      .call("installed")
      .then((ids) => ids.forEach((id) => installed.add(`piper:${id}`)))
      .catch(() => {}),
  );
  tasks.push(
    (async () => {
      const build = await kokoroBuild();
      const ok = await client("kokoro").call("installed", { build });
      if (ok) voices.filter((v) => v.engine === "kokoro").forEach((v) => installed.add(v.id));
    })().catch(() => {}),
  );
  if (fakeEnabled) {
    tasks.push(
      client("fake")
        .call("installed")
        .then((ids) => ids.length && installed.add("fake:test"))
        .catch(() => {}),
    );
  }
  await Promise.all(tasks);
  return installed;
}

async function engineArgs(voiceId) {
  const { engine, name } = parseVoiceId(voiceId);
  const args = { voice: name, memoryLimitMB: memoryLimitMB() };
  if (engine === "kokoro") args.build = await kokoroBuild();
  if (engine === "fake") Object.assign(args, { delay: fakeDelay, stall: fakeStall, failStart: fakeFailStart });
  return { engine, args };
}

/** What an engine's generation worker runs with: threads, memory limit, memory in use. */
export async function engineInfo(engine) {
  return client(engine).call("info");
}

/** Download a voice (for Kokoro: the shared model). onProgress({loaded, total}). */
export async function downloadVoice(voiceId, onProgress) {
  const { engine, args } = await engineArgs(voiceId);
  if (engine === "fake") {
    await client(engine).call("download", args, onProgress);
    return;
  }
  // Its own worker, so switching engines for generation can't cut it off.
  const temp = new WorkerClient(engine);
  try {
    await temp.call("download", args, onProgress);
  } finally {
    temp.terminate();
  }
}

export async function removeVoice(voiceId) {
  const { engine, args } = await engineArgs(voiceId);
  await client(engine).call("remove", args);
  if (engine !== "fake") {
    clients.get(engine)?.terminate();
    clients.delete(engine);
    if (activeEngine === engine) activeEngine = null;
  }
  for (const [id, url] of previews) {
    if (id === voiceId || (engine === "kokoro" && id.startsWith("kokoro:"))) {
      URL.revokeObjectURL(url);
      previews.delete(id);
    }
  }
}

/**
 * Generate one chapter. `chunks` from chunkText(). onProgress gets
 * {stage: "downloading", loaded, total} or {stage: "speaking", done, total}.
 * @returns {Promise<{blob: Blob, duration: number}>}
 */
export async function synthesize(voiceId, chunks, onProgress) {
  const { engine, args } = await engineArgs(voiceId);
  focusEngine(engine);
  const worker = client(engine);
  try {
    const { bytes, duration } = await withWatchdog(engine, worker, (progress) =>
      worker.call("synthesize", { ...args, chunks }, progress), onProgress);
    return { blob: new Blob([bytes], { type: "audio/mpeg" }), duration };
  } catch (error) {
    // A failed engine can stay broken: onnxruntime remembers a failed start for
    // the life of its worker, and running out of memory kills its WebAssembly.
    // So whatever went wrong, the next call starts on a fresh worker.
    retire(engine, worker);
    throw error;
  }
}

export { STUCK_MESSAGE };
let stallLimitMs = 180_000;
export function setStallLimit(ms) {
  stallLimitMs = ms;
}

/**
 * Fail a call that makes no progress for stallLimitMs of on-screen time, and
 * restart its worker. Time with the app in the background doesn't count,
 * because the phone pauses the app then.
 */
function withWatchdog(engine, worker, run, onProgress) {
  return new Promise((resolve, reject) => {
    let idle = 0;
    let last = Date.now();
    let done = false;
    const finish = () => {
      done = true;
      clearInterval(timer);
    };
    const timer = setInterval(() => {
      const now = Date.now();
      const step = Math.min(now - last, 2000); // a long gap means the app was paused
      last = now;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      idle += step;
      if (idle < stallLimitMs || done) return;
      finish();
      reject(new Error(STUCK_MESSAGE));
      retire(engine, worker);
    }, 1000);
    run((p) => {
      idle = 0;
      onProgress?.(p);
    }).then(
      (value) => {
        if (done) return;
        finish();
        resolve(value);
      },
      (error) => {
        if (done) return;
        finish();
        reject(error);
      },
    );
  });
}

const PREVIEW_TEXT =
  "Call me Ishmael. Some years ago, never mind how long precisely, I thought I would sail about a little and see the watery part of the world.";
const previews = new Map();

/** A short sample of an installed voice, as an object URL (cached). */
export async function previewVoice(voiceId) {
  if (previews.has(voiceId)) return previews.get(voiceId);
  const { engine, args } = await engineArgs(voiceId);
  const temp = new WorkerClient(engine);
  try {
    const { bytes } = await temp.call("synthesize", { ...args, chunks: [{ text: PREVIEW_TEXT, paragraphEnd: true }] });
    const url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
    previews.set(voiceId, url);
    return url;
  } finally {
    temp.terminate();
  }
}

/** Stop everything (used when a book is deleted mid-chapter). */
export function stopAll() {
  for (const c of clients.values()) c.terminate();
  clients.clear();
  activeEngine = null;
}
