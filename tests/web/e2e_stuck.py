"""Browser test: a voice that hangs turns into "couldn't be made ... Try again"
instead of sitting on "Loading the voice" forever, and Try again recovers.

Needs the same servers as e2e_web.py. Usage:

  python tests/web/e2e_stuck.py [--base http://127.0.0.1:4173] [--out ci-out/web-stuck]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def run(base: str, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        context = browser.new_context(**p.devices["iPhone 13"])
        page = context.new_page()
        page.goto(f"{base}/?engine=fake&delay=15&stall=1")

        page.get_by_role("link", name="Find a book").click()
        page.get_by_placeholder("Title or author").fill("frankenstein")
        page.get_by_role("button", name="Search", exact=True).click()
        page.get_by_role("button", name="Frankenstein").click()
        expect(page.get_by_label("Voice")).to_be_visible(timeout=15000)
        page.get_by_label("Voice").select_option("fake:test")
        page.get_by_role("button", name="Add and start listening").click()

        warning = page.locator(".warn", has_text="the voice got stuck")
        expect(warning.first).to_be_visible(timeout=20000)
        page.screenshot(path=str(out / "01-stuck.png"))

        # The engine works again: Try again makes the chapter and it plays.
        page.evaluate("() => window.__tinbook.engines.setFakeStall(false)")
        page.get_by_role("button", name="Try again").first.click()
        page.wait_for_function(
            "() => window.__tinbook.player.getState().book.chapters[0].status === 'done'", timeout=30000
        )
        page.screenshot(path=str(out / "02-recovered.png"))
        browser.close()
    print("stuck-voice e2e: ok")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4173")
    parser.add_argument("--out", default="ci-out/web-stuck")
    args = parser.parse_args()
    try:
        run(args.base, Path(args.out))
    except Exception as exc:  # noqa: BLE001
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
