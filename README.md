# Tinbook

A pocket audiobook player built from free Project Gutenberg books and offline, open-source text-to-speech (Piper).

- **Phase 1 — Desktop app:** a small Windows window (Flask + pywebview). Search Gutenberg, add a book, it gets converted to audio chapter by chapter, and you listen while you work.
- **Phase 2 — The device:** a Raspberry Pi Zero 2 WH in an Altoids tin with a 2" screen and 4 buttons. It plays the same audiobooks to Bluetooth earbuds (AirPods). Books are prepared on the PC and copied over USB.

Everything runs locally. No accounts, no API keys, no cloud.

- **Web app (on Vercel):** the same idea in any browser, phone first. Vercel serves the app and fetches/cleans/splits Gutenberg books; the voice (Piper or Kokoro) runs **on your device** inside the browser, and books and audio are saved on the device. Add it to your phone's home screen like an app. See [Web app](#web-app-vercel) below.

---

## For AI agents
**Read [`AGENTS.md`](AGENTS.md) first. Always.** It tells you how this repo works, what you own, and how to hand off.

## For Kayden (human)
| File | What it's for |
|---|---|
| `AGENTS.md` | Shared rules for every AI (Claude Code, Replit, Mistral) |
| `CLAUDE.md` / `replit.md` | Auto-loaded by Claude Code / Replit; they point to AGENTS.md |
| `docs/PRD.md` | What we're building and why |
| `docs/ARCHITECTURE.md` | File layout, data formats, and function contracts (the "rules of the road" that let AIs work in parallel) |
| `docs/CHECKPOINTS.md` | Every checkpoint, who owns it, what runs in parallel, and the kickoff prompt |
| `docs/HARDWARE.md` | Exact device parts + specs (AI-facing, for Phase 2) |
| `docs/PARTS_LIST.md` | Shopping list with prices (for you / Claude Cowork) |
| `docs/handoffs/` | Each AI leaves a note here when it finishes a checkpoint |

### Kickoff prompt template
Paste this into whichever AI owns the checkpoint:

```
Repo: <your GitHub URL>
Read AGENTS.md, then docs/ARCHITECTURE.md, then checkpoint CP__ in docs/CHECKPOINTS.md.
Also read any handoff notes in docs/handoffs/ that CP__ depends on.
Do CP__ only. Work on branch cp__-<agent>. Write your handoff note when done.
```

### Merge workflow
1. Each AI works on its own branch (`cp1a-claude`, `cp1b-replit`, `cp1c-mistral`, ...).
2. When all checkpoints in a wave are done, merge them into `main` in the order listed in CHECKPOINTS.md.
3. Pull `main` onto your Windows PC and test before starting the next wave.

## Running (after CP2)
Windows:
```
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python scripts/download_voice.py en_US-lessac-medium
python -m desktop.app
```
Replit / headless: `python -m desktop.app --browser` (serves on 0.0.0.0:5000 for the preview tab).

## Web app (Vercel)

What lives where:

| Path | What it is |
|---|---|
| `web/` | The app (Vite, vanilla JS). Speech runs in Web Workers: `web/src/workers/piper.worker.js`, `kokoro.worker.js` |
| `api/index.py` | One Vercel Python function: `/api/search`, `/api/book/<id>`, `/api/health`. Reuses `core/gutenberg.py`, `text_cleaner.py`, `chapters.py` |
| `api/requirements.txt` | The function's only dependencies (Flask, requests). The root `requirements.txt` is the desktop app's and is kept out of Vercel by `.vercelignore` |
| `vercel.json` | Build command, output folder, the API rewrite, and the cross-origin-isolation headers the speech engines need for multithreading |

**First-time setup on Vercel (once):** vercel.com → Add New → Project → import `KaydenKamberi/TinBook` → leave every setting as it is (vercel.json sets them) → Deploy. After that, every push to `main` redeploys.

**Run it locally:**
```
npm install
python api/index.py            # API on 127.0.0.1:5001 (talks to the real Gutenberg)
npm run dev                    # app on http://localhost:5173
```
Tests: `npm test` (scheduler, chunking, MP3, storage), `pytest tests/test_web_api.py`, and the browser walkthrough `python tests/web/e2e_web.py` against `npm run build && npm run preview` plus `python tests/web/mock_api.py`. The **Web check** GitHub Action runs all of that plus the real Piper and Kokoro voices in Chromium, and uploads the MP3s and screenshots.

Details and limits: [`docs/handoffs/WEB.md`](docs/handoffs/WEB.md).

## CI
`.github/workflows/windows-check.yml` ("Windows check") runs on a GitHub Windows runner with Python 3.11 on every pull request to `main`, every push to `main`, and on demand. It runs `pytest`, the Piper smoke test, the real-books check, a real 2-chapter generation of *Frankenstein*, and a Playwright browser test of the UI (search → add → play → auto-advance → reload → resume).

- **Run it manually:** GitHub → **Actions** → **Windows check** → **Run workflow** → pick the branch → **Run workflow**.
- **Downloads:** open the run → **Summary** → **Artifacts** → `tinbook-windows-check` (zip): `check_real_books.txt` (says whether Gutendex or the fallback was used), `audio/*.opus` (the 2 generated chapters), `screenshots/*.png`, `server.log` and `browser-console.log`. Kept for 14 days. The run's Summary page also shows the real-books results.
- To run the browser test locally: `pip install -r requirements-dev.txt`, `python -m playwright install chromium`, then `python scripts/ci/browser_test.py --library %TEMP%\tinbook-ci-library --out %TEMP%\tinbook-ci-out` (it uses port 5000, so close any running `--browser` server first).
