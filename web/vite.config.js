import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// Cross-origin isolation lets the speech engines use several CPU threads
// (SharedArrayBuffer). vercel.json sends the same headers in production.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  // Safari also wants this on the worker scripts before it will start them.
  "Cross-Origin-Resource-Policy": "same-origin",
};

const apiTarget = process.env.TINBOOK_API_URL || "http://127.0.0.1:5001";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  publicDir: "public",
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
