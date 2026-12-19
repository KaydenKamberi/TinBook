"""Browser test: a voice engine that can't start (like onnxruntime running out of
memory on an iPhone) pauses the book with one Try again instead of failing every
chapter, and Try again starts a fresh engine that works.

The fake engine's ?failstart=1 mode fails the way onnxruntime does: once a worker
has failed to start, it stays broken, so only a new worker can recover.

Needs the same servers as e2e_web.py. Usage:

  python tests/web/e2e_engine_fail.py [--base http://127.0.0.1:4173] [--out ci-out/web/engine-fail]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

CHAPTERS = "() => window.__tinbook.player.getState().book.chapters.map((c) => c.status)"


def run(base: str, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        context = browser.new_context(**p.devices["iPhone 13"])
        page = context.new_page()
        page.goto(f"{base}/?engine=fake&delay=15&failstart=1")

        page.get_by_role("link", name="Find a book").click()
        page.get_by_placeholder("Title or author").fill("frankenstein")
        page.get_by_role("button", name="Search", exact=True).click()
        page.get_by_role("button", name="Frankenstein").click()
        expect(page.get_by_label("Voice")).to_be_visible(timeout=15000)
        page.get_by_label("Voice").select_option("fake:test")
        page.get_by_role("button", name="Add and start listening").click()

        warning = page.locator(".warn", has_text="ran out of memory")
        expect(warning.first).to_be_visible(timeout=20000)
        expect(page.get_by_role("button", name="Try again")).to_be_visible()
        page.screenshot(path=str(out / "01-voice-could-not-start.png"))

        # The book waits; no chapter was marked as failed.
        statuses = page.evaluate(CHAPTERS)
        assert "error" not in statuses, f"chapters were marked failed: {statuses}"
        assert statuses[0] == "pending", statuses

        # The phone has memory again. The worker that failed stays broken (like
        # onnxruntime), so this only works if Try again gets a fresh one.
        page.evaluate("() => window.__tinbook.engines.setFakeFailStart(false)")
        page.get_by_role("button", name="Try again").first.click()
        page.wait_for_function(
            "() => window.__tinbook.player.getState().book.chapters.every((c) => c.status === 'done')",
            timeout=30000,
        )
        page.screenshot(path=str(out / "02-recovered.png"))

        # On an iPhone the page asks the engines for 1 GB instead of onnxruntime's 4 GB.
        info = page.evaluate("() => window.__tinbook.engines.engineInfo('fake')")
        assert info["memoryLimitMB"] == 1024, info
        browser.close()
    print("engine-start-failure e2e: ok")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4173")
    parser.add_argument("--out", default="ci-out/web/engine-fail")
    args = parser.parse_args()
    try:
        run(args.base, Path(args.out))
    except Exception as exc:  # noqa: BLE001
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
