// Voices the web app offers. Names, accents and quality notes come from the
// desktop catalog (core/voice_catalog.json) so both apps describe voices the
// same way. Download sizes are the real file sizes of the browser builds:
// Piper from the piper-tts-web voice list, Kokoro from the ONNX model files.
import desktopCatalog from "../../../core/voice_catalog.json";

const PIPER_SIZES = {
  "en_US-lessac-medium": 63_201_294,
  "en_US-lessac-high": 113_895_201,
  "en_US-ryan-high": 120_786_792,
  "en_US-ljspeech-high": 114_199_011,
  "en_US-amy-medium": 63_201_294,
  "en_US-joe-medium": 63_201_294,
  "en_US-hfc_female-medium": 63_201_294,
  "en_US-hfc_male-medium": 63_201_294,
  "en_GB-alba-medium": 63_201_294,
  "en_GB-cori-high": 114_219_352,
  "en_GB-northern_english_male-medium": 63_201_294,
  "en_GB-jenny_dioco-medium": 63_201_294,
};

// Kokoro is one model shared by every Kokoro voice. Which file depends on the
// device: the 8-bit model on CPU (WebAssembly), the full model on a GPU.
// Sizes are approximate (huggingface.co wasn't reachable when this was written);
// each voice also fetches a ~0.5 MB style file the first time it's used.
export const KOKORO_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const KOKORO_BUILDS = {
  wasm: { device: "wasm", dtype: "q8", file: "onnx/model_quantized.onnx", sizeBytes: 92_000_000, label: "CPU" },
  webgpu: { device: "webgpu", dtype: "fp32", file: "onnx/model.onnx", sizeBytes: 326_000_000, label: "GPU" },
};

export const ENGINE_INFO = {
  piper: { name: "Piper", blurb: "Fast. Clear but a bit robotic. Each voice is its own download." },
  kokoro: { name: "Kokoro", blurb: "Most natural, like a real narrator. Slower to generate. One download covers every Kokoro voice." },
};

export const DEFAULT_VOICE = "piper:en_US-lessac-medium";

/** @typedef {{id: string, engine: "piper"|"kokoro"|"fake", name: string, gender: string, accent: string, quality: string, recommended: boolean, sizeBytes?: number}} Voice */

/** @returns {Voice[]} */
export function catalog({ includeFake = false } = {}) {
  const voices = desktopCatalog.voices.map((v) => {
    const [engine, name] = v.id.split(":");
    return {
      id: v.id,
      engine,
      name: v.name,
      gender: v.gender,
      accent: v.accent,
      quality: v.quality,
      recommended: Boolean(v.recommended),
      sizeBytes: engine === "piper" ? PIPER_SIZES[name] : undefined,
    };
  });
  if (includeFake) {
    voices.unshift({
      id: "fake:test",
      engine: "fake",
      name: "Test tone",
      gender: "none",
      accent: "none",
      quality: "Instant beeps, for automated tests only",
      recommended: false,
      sizeBytes: 0,
    });
  }
  return voices;
}

export function parseVoiceId(id) {
  const text = String(id ?? "");
  const colon = text.indexOf(":");
  if (colon < 0) return { engine: "piper", name: text };
  return { engine: text.slice(0, colon), name: text.slice(colon + 1) };
}

export function findVoice(id, voices = catalog({ includeFake: true })) {
  return voices.find((v) => v.id === id) ?? null;
}

export function formatMB(bytes) {
  if (!bytes) return "";
  return `${Math.round(bytes / 1_000_000)} MB`;
}
