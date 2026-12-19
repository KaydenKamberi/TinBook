// Where the app serves the speech runtimes (onnxruntime for Piper and Kokoro,
// Piper's phonemizer). scripts/web/copy-vendor.mjs puts them in a folder named
// after their contents, and vite.config.js passes that name in as __TINBOOK_VENDOR__.
/* global __TINBOOK_VENDOR__ */
export const VENDOR_DIR = typeof __TINBOOK_VENDOR__ === "string" ? __TINBOOK_VENDOR__ : "vendor";

/** Absolute URL of a file in the vendor folder, e.g. vendorUrl("ort/"). */
export function vendorUrl(path) {
  return new URL(`/${VENDOR_DIR}/${path}`, self.location.origin).href;
}
