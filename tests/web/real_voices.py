"""Run the REAL speech engines (Piper and Kokoro) inside Chromium.

Downloads the voices from Hugging Face, so it needs internet; it runs in CI on
GitHub's servers (this repo's own sandboxes can't reach huggingface.co).
Needs the app served on --base (vite preview). Saves the MP3s it makes.

Then it makes each voice again with the memory limit iPhones get (1 GB instead
of onnxruntime's 4 GB, Kokoro on the CPU like on a phone), to show the real
models fit in it.

  python tests/web/real_voices.py --out ci-out/web/voices
"""

from __future__ import annotations

import argparse
import base64
import json
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

TEXT = (
    "It was on a dreary night of November that I beheld the accomplishment of my toils. "
    "With an anxiety that almost amounted to agony, I collected the instruments of life around me."
)
VOICES = ["piper:en_US-lessac-medium", "kokoro:af_heart"]

JS = """
async ([voice, text]) => {
  const t = window.__tinbook;
  const started = performance.now();
  await t.engines.downloadVoice(voice, () => {});
  const downloaded = performance.now();
  const installed = await t.engines.installedVoices();
  const {blob, duration} = await t.engines.synthesize(voice, [{text, paragraphEnd: true}], () => {});
  const made = performance.now();
  const again = await t.engines.synthesize(voice, [{text, paragraphEnd: true}], () => {});
  const warm = performance.now();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {
    installed: installed.has(voice),
    duration,
    size: bytes.length,
    downloadSeconds: (downloaded - started) / 1000,
    synthSeconds: (made - downloaded) / 1000,
    warmSynthSeconds: (warm - made) / 1000,
    warmRealtimeFactor: again.duration / ((warm - made) / 1000),
    mp3: btoa(binary),
  };
}
"""

IPHONE_LIMIT_MB = 1024
IPHONE_JS = """
async ([voice, text, limit]) => {
  const t = window.__tinbook;
  const engine = voice.split(":")[0];
  t.engines.stopAll();
  t.engines.setEngineMemoryLimit(limit);
  if (engine === "kokoro") {
    await t.store.setSetting("kokoroMode", "cpu");
    t.engines.resetKokoroBuild();
    await t.engines.downloadVoice(voice, () => {});
  }
  const started = performance.now();
  const {blob, duration} = await t.engines.synthesize(voice, [{text, paragraphEnd: true}], () => {});
  const info = await t.engines.engineInfo(engine);
  t.engines.setEngineMemoryLimit(null);
  return {duration, size: blob.size, synthSeconds: (performance.now() - started) / 1000, info};
}
"""


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4173")
    parser.add_argument("--out", default="ci-out/web/voices")
    parser.add_argument("--browser", default="chromium", choices=["chromium", "webkit"],
                        help="webkit = Safari's engine, which runs the voices on one thread")
    parser.add_argument("--no-service-worker", action="store_true")
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    report = {}
    failed = False
    with sync_playwright() as p:
        browser = getattr(p, args.browser).launch()
        page = browser.new_context(service_workers="block" if args.no_service_worker else "allow").new_page()
        page.on("console", lambda m: print(f"[console.{m.type}] {m.text}"))
        page.goto(args.base)
        page.wait_for_function("() => window.__tinbook && window.__tinbook.engines")
        print("browser:", args.browser, "crossOriginIsolated:", page.evaluate("crossOriginIsolated"))
        for voice in VOICES:
            print(f"--- {voice}")
            t0 = time.time()
            try:
                result = page.evaluate(JS, [voice, TEXT])
            except Exception as error:  # noqa: BLE001
                print(f"FAILED {voice}: {error}")
                report[voice] = {"error": str(error)}
                failed = True
                continue
            mp3 = base64.b64decode(result.pop("mp3"))
            name = voice.replace(":", "_") + ".mp3"
            (out / name).write_bytes(mp3)
            result["realtime_factor"] = round(result["duration"] / max(result["synthSeconds"], 1e-6), 2)
            result["wall_seconds"] = round(time.time() - t0, 1)
            report[voice] = result
            print(json.dumps(result, indent=2))
            is_mp3 = mp3[:3] == b"ID3" or (len(mp3) > 1 and mp3[0] == 0xFF and (mp3[1] & 0xE0) == 0xE0)
            ok = result["installed"] and result["duration"] > 3 and is_mp3
            if not ok:
                print(f"FAILED {voice}: bad output")
                failed = True
        for voice in VOICES:
            print(f"--- {voice} with the iPhone memory limit ({IPHONE_LIMIT_MB} MB)")
            try:
                result = page.evaluate(IPHONE_JS, [voice, TEXT, IPHONE_LIMIT_MB])
            except Exception as error:  # noqa: BLE001
                print(f"FAILED {voice} (iPhone limit): {error}")
                report[f"{voice} (iPhone limit)"] = {"error": str(error)}
                failed = True
                continue
            report[f"{voice} (iPhone limit)"] = result
            print(json.dumps(result, indent=2))
            if result["duration"] <= 3 or result["info"]["memoryMB"] != IPHONE_LIMIT_MB:
                print(f"FAILED {voice} (iPhone limit): bad output or the limit wasn't applied")
                failed = True
        browser.close()
    (out / "report.json").write_text(json.dumps(report, indent=2))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
