import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The folder `npm run vendor` put the speech runtimes in (see web/src/lib/vendor.js).
function vendorDir() {
  try {
    return JSON.parse(readFileSync(new URL("./public/vendor/manifest.json", import.meta.url), "utf8")).dir;
  } catch {
    return "vendor"; // `npm run vendor` hasn't run, so the voices can't load
  }
}

// Cross-origin isolation lets the speech engines use several CPU threads
// (SharedArrayBuffer). vercel.json sends the same headers in production.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

const apiTarget = process.env.TINBOOK_API_URL || "http://127.0.0.1:5001";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  publicDir: "public",
  define: { __TINBOOK_VENDOR__: JSON.stringify(vendorDir()) },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 4000,
  },
  worker: { format: "es" },
  server: {
    headers: isolation,
    proxy: { "/api": apiTarget },
    fs: { allow: [".."] }, // core/voice_catalog.json lives outside web/
  },
  preview: {
    headers: isolation,
    proxy: { "/api": apiTarget },
  },
  optimizeDeps: {
    exclude: ["onnxruntime-web", "@huggingface/transformers", "kokoro-js", "@mintplex-labs/piper-tts-web"],
  },
});
