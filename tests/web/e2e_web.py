"""Browser test of the web app with the beeping test engine (no real voices, no network).

Needs the app served (vite preview on :4173) with the API proxied to
tests/web/mock_api.py on :5001. Usage:

  python tests/web/e2e_web.py [--base http://127.0.0.1:4173] [--out ci-out/web] [--desktop]

Checks: search -> add from chapter 2 with a voice that must be downloaded ->
player waits, downloads, generates, plays -> earlier chapter shows as skipped ->
"Make it" generates it -> next chapter auto-plays -> reload resumes ->
voices screen. Saves a screenshot of each step.
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

from playwright.sync_api import Page, expect, sync_playwright


def shot(page: Page, out: Path, name: str) -> None:
    page.screenshot(path=str(out / f"{name}.png"))


def player_state(page: Page) -> dict:
    return page.evaluate(
        """() => { const s = window.__tinbook.player.getState();
        return {chapter: s.chapter, playing: s.playing, waiting: s.waiting, position: s.position,
                duration: s.duration, ended: s.ended, error: s.error,
                statuses: s.book ? s.book.chapters.map(c => c.status) : []}; }"""
    )


def wait_for(page: Page, predicate, timeout=30.0, what="condition"):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = player_state(page)
        if predicate(last):
            return last
        page.wait_for_timeout(200)
    raise AssertionError(f"Timed out waiting for {what}. Last player state: {last}")


def run(base: str, out: Path, desktop: bool) -> None:
    out.mkdir(parents=True, exist_ok=True)
    errors: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        if desktop:
            context = browser.new_context(viewport={"width": 1280, "height": 860}, device_scale_factor=1)
        else:
            context = browser.new_context(**p.devices["iPhone 13"])
        page = context.new_page()
        page.on("console", lambda m: m.type == "error" and errors.append(m.text))
        page.on("pageerror", lambda e: errors.append(str(e)))

        page.goto(f"{base}/?engine=fake&delay=15")
        expect(page.get_by_role("heading", name="Your shelf is empty")).to_be_visible()
        assert page.evaluate("crossOriginIsolated"), "page is not cross-origin isolated"
        shot(page, out, "01-empty-library")

        page.get_by_role("link", name="Find a book").click()
        page.get_by_placeholder("Title or author").fill("frankenstein")
        page.get_by_role("button", name="Search", exact=True).click()
        result = page.get_by_role("button", name="Frankenstein")
        expect(result).to_be_visible()
        shot(page, out, "02-search")

        result.click()
        expect(page.get_by_label("Voice")).to_be_visible(timeout=15000)
        page.get_by_label("Voice").select_option("fake:test")
        expect(page.locator("#add-voice-hint")).to_contain_text("Instant beeps")
        page.get_by_label("Start from").select_option("1")  # "2. Letter 2"
        shot(page, out, "03-add-sheet")
        page.get_by_role("button", name="Add and start listening").click()

        expect(page.locator(".player-title")).to_have_text("Frankenstein")
        state = wait_for(page, lambda s: s["playing"] and s["chapter"] == 1, 40, "chapter 2 to play")
        assert state["statuses"][0] == "skipped", state
        shot(page, out, "04-player-playing")

        # Chapter list: chapter 1 is skipped; make it.
        page.get_by_role("button", name="Chapters", exact=True).click()
        expect(page.get_by_role("button", name="Make it")).to_be_visible()
        shot(page, out, "05-chapters")
        page.get_by_role("button", name="Make it").click()
        wait_for(page, lambda s: s["statuses"][0] == "done", 40, "skipped chapter 1 to be made")
        page.keyboard.press("Escape")

        # Seek near the end of chapter 2: it should roll into chapter 3.
        wait_for(page, lambda s: s["duration"] > 2, 20, "duration")
        page.evaluate("() => { const p = window.__tinbook.player; const s = p.getState(); p.seekTo(s.duration - 0.6); }")
        state = wait_for(page, lambda s: s["chapter"] == 2 and s["playing"], 60, "auto-advance to chapter 3")
        page.wait_for_timeout(1500)
        page.get_by_role("button", name="Pause").first.click()
        paused_at = player_state(page)["position"]
        shot(page, out, "06-chapter-3")

        # Reload: resumes chapter 3 at the same place.
        page.reload()
        page.wait_for_function("() => window.__tinbook && window.__tinbook.player.getState().book")
        expect(page.locator(".player-title")).to_be_visible()
        resumed = wait_for(page, lambda s: s["duration"] > 0 and s["position"] > 0, 10, "the saved position to load")
        page.get_by_role("button", name="Close player").click()
        expect(page.locator("#mini")).to_be_visible()
        shot(page, out, "07-library-after-reload")
        assert resumed["chapter"] == 2, resumed
        assert abs(resumed["position"] - paused_at) < 1.0, (resumed, paused_at)

        # Voices screen renders the catalog.
        page.get_by_role("link", name="Voices").click()
        expect(page.get_by_role("heading", name="Kokoro")).to_be_visible()
        expect(page.get_by_role("heading", name="Piper")).to_be_visible()
        shot(page, out, "08-voices")

        # Library shows the book with spine bars.
        page.get_by_role("link", name="Shelf").click()
        expect(page.locator(".card-title")).to_contain_text("Borrowed")
        expect(page.locator(".tile .cover-title")).to_have_text("Frankenstein")
        assert page.locator("#view-library .tile").count() == 1
        shot(page, out, "09-library")

        # Remove the book.
        page.get_by_role("button", name="Options for Frankenstein; Or, The Modern Prometheus").click()
        page.get_by_role("button", name="Take off the shelf").click()
        page.get_by_role("button", name="Tap again to remove it and its audio").click()
        expect(page.get_by_role("heading", name="Your shelf is empty")).to_be_visible()

        browser.close()

    real_errors = [e for e in errors if "favicon" not in e]
    if real_errors:
        raise AssertionError("Console errors:\n" + "\n".join(real_errors))
    print(f"web e2e passed ({'desktop' if desktop else 'phone'}); screenshots in {out}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4173")
    parser.add_argument("--out", default="ci-out/web")
    parser.add_argument("--desktop", action="store_true")
    args = parser.parse_args()
    try:
        run(args.base, Path(args.out), args.desktop)
    except AssertionError as error:
        print(f"FAILED: {error}", file=sys.stderr)
        sys.exit(1)
