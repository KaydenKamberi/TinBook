# WEB handoff: Claude Code

Tinbook as a web app on Vercel, mobile first, with the two Wave 4 features Kayden asked for (voice picker with Piper + Kokoro, start from a chapter). Branch `web-vercel-claude`, from `main` at `0ed899b`.

## Why it's built this way
Kayden asked for Tinbook on Vercel, the host his Slop Factory project uses, so he can open it from a link or a phone home-screen shortcut instead of a terminal. Vercel runs short serverless functions (limited time and size, no disk, no background workers), so it can't run the desktop app's design of a server generating hours of audio with 60–330 MB voice models. So:

- **On Vercel:** the app files, plus one small Python function (`api/index.py`) that does what a browser can't: searching Gutenberg and downloading a book (gutenberg.org has no CORS), then cleaning and splitting it with the existing, tested `core/` code.
- **In the browser:** the voice itself (Piper or Kokoro, in Web Workers), the queue that decides what to make next, MP3 encoding, the player, and storage of books and audio (IndexedDB) on the device.

The desktop app is untouched and still works.

## What Kayden sees
- **Library:** each book shows a row of bars, one per chapter: brass for chapters heard, grey for made, outline for not made yet, hatched for skipped, and pulsing for the chapter being made.
- **Find books:** search, tap a book, and the Add sheet loads its chapters. It has a **Voice** dropdown (voices on this device first, then Kokoro and Piper with download sizes; the last voice used is preselected) and a **Start from** dropdown. Tap **Add and start listening**. If the voice isn't on the device yet it downloads automatically with a progress bar, then the start chapter is made and plays.
- **Player:**
  - Controls: play/pause, ±30 s, previous/next chapter, speed 0.75–2×, and a scrub bar.
  - Chapter list: shows each chapter's status, with **Make it** on skipped or failed chapters and **Make all skipped chapters**.
  - Jumping to a chapter that isn't made yet makes it next, then carries on from there.
  - Media Session gives lock-screen and headphone controls. On a computer, Space and the ←/→ keys control playback.
  - Position is saved every 5 s, on pause, on chapter change, and when the app is hidden or closed.
- **Voices:**
  - Kokoro: one download covers all 13 voices. It runs on the graphics chip on computers with WebGPU (about 326 MB model) and on the processor elsewhere (about 92 MB). A setting overrides this choice.
  - Piper: 12 voices, each downloaded separately.
  - Every installed voice has Preview and Delete.
  - A "keep the screen on while making chapters" switch, and the storage used.
- It's a PWA (manifest, icons, service worker), so it can be added to the home screen and opens offline. Saved books play offline.

## Files
- `api/index.py`, `api/requirements.txt`: the Vercel function.
- `vercel.json`: the build (`npm run build` → `web/dist`), the `/api/*` rewrite, and the COOP/COEP headers (multithreaded WebAssembly). `.vercelignore` keeps the desktop `requirements.txt` (Piper/Kokoro/pywebview) out of the deploy.
- `package.json`: pinned web dependencies. `scripts/web/copy-vendor.mjs` copies the WebAssembly runtimes into `web/public/vendor/` (gitignored) so the app serves them itself instead of loading them from CDNs.
- `web/src/lib/`: `scheduler.js` (what to make next, pure), `chunk.js` (sentence chunks), `audio.js` (WAV parse, MP3 writer), `store.js` (IndexedDB), `catalog.js` (voices), `engines.js` (workers), `generator.js` (background queue), `player.js`.
- `web/src/workers/`: Piper, Kokoro, and a fake engine for tests (`?engine=fake`).
- `web/src/views/`: the screens.
- Tests:
  - `web/test/*.test.js`: 26 tests, run with `npm test`.
  - `tests/test_web_api.py`: 20 tests.
  - `tests/web/e2e_web.py`: browser walkthrough with the fake engine, at phone and desktop size.
  - `tests/web/real_voices.py`: real Piper + Kokoro in Chromium.
  - `tests/web/mock_api.py`: the API with fixture books, for the browser tests.
  - `.github/workflows/web-check.yml`: runs all of the above on every PR and push to main.

## How to test
```
npm ci && npm test
python -m pytest -q
npm run build
python tests/web/mock_api.py &            # fixture books on :5001
npx vite preview --config web/vite.config.js --host 127.0.0.1 --port 4173 &
python tests/web/e2e_web.py               # phone size
python tests/web/e2e_web.py --desktop
python tests/web/real_voices.py           # needs huggingface.co
```

## Not done / known limits
- **Generation only happens while the app is open.** Phones suspend web pages when the screen locks. Chapters that are already made keep playing with the screen locked. The keep-awake switch keeps the screen on while generating.
- **Kokoro speed on phones:** it runs on the processor with the 8-bit model. It's natural-sounding but may take longer to make a chapter than to listen to it. Piper is much faster. CI reports real-time factors on GitHub's Linux runner (see the `report.json` artifact); phones will be slower.
- **Safari storage:**
  - iOS may clear website storage that isn't used for a few weeks unless the app is added to the home screen. The app asks for persistent storage.
  - piper-tts-web saves voices with `createWritable`. If an older Safari lacks it, the voice works but downloads again next time.
- **Book size:** the API refuses books over about 4.3 MB of cleaned text (Vercel's 4.5 MB response cap). That covers almost everything, including Crime and Punishment and War and Peace (about 3.2 MB).
- **Gutendex blocks some cloud servers:** it already blocks GitHub's. If it blocks Vercel too, `core.gutenberg` falls back to Gutenberg's catalog CSV, which is cached in `/tmp` on the function. The first search after a cold start takes a few seconds longer.
- **Kokoro download sizes are approximate:** huggingface.co was unreachable from this sandbox. Piper sizes are exact (from piper-tts-web's voice list).
- **Duplicate runtime files:** Vite also emits its own copies of the two onnxruntime `.wasm` files under `assets/`. They're unused because the workers point at `/vendor/`. That costs about 36 MB of deploy size and nothing at runtime.
- **The desktop app's Wave 4 (CP4A–CP4D) is still unbuilt.** The voice picker and start-from-chapter features now exist in the web app instead. If the desktop app should get them too, Wave 4 in `docs/CHECKPOINTS.md` is still valid as written.

## Cross-device sync (Supabase)
- **What syncs:** which books are on the shelf, each book's voice and skipped chapters, and your place in each book (chapter, position, speed). Audio never syncs; each device makes its own chapters.
- **Sign-in:** email + 6-digit code (`signInWithOtp` / `verifyOtp`), not a link. A link would open in Safari, not in the home-screen app, which has separate storage on iPhone.
- **Tables:** `supabase/schema.sql` creates `tinbook_books` and `tinbook_progress` with row-level security (each person only sees their own rows). The publishable key in `web/src/lib/cloud.js` is meant to be public. Never put the secret key in the app.
- **Conflicts:**
  - The newer `meta_updated_at` wins for voice and skipped chapters. The newer `updated_at` wins for your place in a book.
  - A book removed on one device leaves a tombstone row, so the removal reaches the others.
  - The planner is `web/src/lib/syncPlan.js` (unit-tested); `web/src/lib/sync.js` carries the plan out.
- **Unchanged saves are skipped:** the player doesn't save an unchanged place, and opening a book doesn't count as a change. Otherwise a device that just opened would overwrite a newer place from another device.
- **When sync runs:** on open (before your last book loads, with a 4 s cap), when the app comes back to the front, 2 s after a shelf change, 15 s after your place changes, and every minute while open.
- **Tests:** `tests/web/e2e_sync.py` runs two browser "devices" against a fake Supabase.

## Vercel gotcha (fixed)
Don't set `installCommand` in `vercel.json`. When it's set, Vercel's Python builder runs that command *instead of* installing `api/requirements.txt`, and the function fails with `No module named 'flask'`. Without it, Vercel runs `npm install` for the web build and installs `api/requirements.txt` for the function on its own.

## Contract changes
None to existing contracts. New: ARCHITECTURE §11 (web app). AGENTS.md now allows npm and Vite in `web/` only.

## New dependencies
- npm, all pinned: `kokoro-js` 1.2.1, `@huggingface/transformers` 3.8.1, `@mintplex-labs/piper-tts-web` 1.0.5, `onnxruntime-web` 1.31.1, `@diffusionstudio/piper-wasm` 1.0.0, `@breezystack/lamejs` 1.2.7, Fraunces and Atkinson Hyperlegible fonts (`@fontsource`). Dev: `vite` 8.4.2, `fake-indexeddb`.
- Python (Vercel function only): Flask and requests, already used by the desktop app.
