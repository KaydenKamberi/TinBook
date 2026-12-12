"""Two "devices" (browser contexts) syncing through a fake Supabase.

The Supabase REST API is faked in-process with Playwright request routing, and
each device gets a pre-made signed-in session, so no network or real account
is needed. Needs the app on --base (vite preview) and tests/web/mock_api.py.

  python tests/web/e2e_sync.py [--base http://127.0.0.1:4173]

Checks: a book added on device A appears on device B with A's voice and
skipped chapters; B's newer place in the book reaches A; removing it on B
removes it on A.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import Page, Route, expect, sync_playwright

SUPABASE = "https://vhiohhwvvlvgofezoahc.supabase.co"
USER = {"id": "11111111-2222-3333-4444-555555555555", "email": "test@example.com", "aud": "authenticated", "role": "authenticated"}
SESSION = {
    "access_token": "fake-access",
    "refresh_token": "fake-refresh",
    "token_type": "bearer",
    "expires_in": 3600 * 24,
    "expires_at": int(time.time()) + 3600 * 24,
    "user": USER,
}
CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Expose-Headers": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
}
TABLES: dict[str, dict[str, dict]] = {"tinbook_books": {}, "tinbook_progress": {}}


def handle(route: Route) -> None:
    request = route.request
    if request.method == "OPTIONS":
        route.fulfill(status=204, headers=CORS)
        return
    url = urlparse(request.url)
    if url.path.startswith("/auth/v1/"):
        if url.path.endswith("/user"):
            route.fulfill(status=200, headers={**CORS, "Content-Type": "application/json"}, body=json.dumps(USER))
        else:
            route.fulfill(status=200, headers={**CORS, "Content-Type": "application/json"}, body="{}")
        return
    table = url.path.rsplit("/", 1)[-1]
    rows = TABLES.get(table)
    if rows is None:
        route.fulfill(status=404, headers=CORS, body="{}")
        return
    if request.method == "GET":
        route.fulfill(status=200, headers={**CORS, "Content-Type": "application/json"}, body=json.dumps(list(rows.values())))
        return
    if request.method == "POST":
        conflict = parse_qs(url.query).get("on_conflict", ["user_id,book_id"])[0].split(",")
        body = json.loads(request.post_data or "[]")
        for row in body if isinstance(body, list) else [body]:
            key = "|".join(str(row[c]) for c in conflict)
            rows[key] = {**rows.get(key, {}), **row}
        route.fulfill(status=201, headers=CORS, body="")
        return
    route.fulfill(status=405, headers=CORS, body="{}")


def device(browser, base: str) -> Page:
    context = browser.new_context(viewport={"width": 420, "height": 860})
    context.add_init_script(f"localStorage.setItem('tinbook-auth', {json.dumps(json.dumps(SESSION))});")
    context.route(f"{SUPABASE}/**", handle)
    page = context.new_page()
    page.on("pageerror", lambda e: print("pageerror:", e))
    page.goto(f"{base}/?engine=fake&delay=10")
    page.wait_for_function("() => window.__tinbook && window.__tinbook.sync.getState().user")
    return page


def sync(page: Page) -> None:
    page.evaluate("() => window.__tinbook.sync.syncNow()")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4173")
    args = parser.parse_args()
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        a = device(browser, args.base)
        b = device(browser, args.base)

        # Device A adds Crime and Punishment from chapter 2 with the test voice.
        a.goto(f"{args.base}/#/search")
        a.get_by_placeholder("Title or author").fill("crime")
        a.get_by_role("button", name="Search", exact=True).click()
        a.get_by_role("button", name="Crime and Punishment").first.click()
        a.get_by_label("Voice").select_option("fake:test")
        a.get_by_label("Start from").select_option("1")
        a.get_by_role("button", name="Add and start listening").click()
        a.wait_for_function("() => window.__tinbook.player.getState().playing", timeout=30000)
        sync(a)
        assert "g2554" in "".join(TABLES["tinbook_books"].keys()), TABLES

        # Device B picks it up with the same voice and skipped chapter.
        sync(b)
        b.wait_for_function("async () => !!(await window.__tinbook.store.getBook('g2554'))", timeout=15000)
        book = b.evaluate("() => window.__tinbook.store.getBook('g2554')")
        assert book["voice"] == "fake:test", book["voice"]
        assert [c["status"] for c in book["chapters"]][0] == "skipped", book["chapters"]

        # B listens further (chapter 3 at 1.5 s); A gets that place.
        b.evaluate("() => window.__tinbook.store.saveProgress({bookId: 'g2554', chapter: 2, position: 1.5, speed: 1.25, finished: false})")
        sync(b)
        a.evaluate("() => window.__tinbook.player.toggle()")  # pause A so it accepts the new place
        a.wait_for_timeout(300)
        sync(a)
        progress = a.evaluate("() => window.__tinbook.store.getProgress('g2554')")
        assert progress["chapter"] == 2 and abs(progress["position"] - 1.5) < 0.01, progress
        state = a.evaluate("() => { const s = window.__tinbook.player.getState(); return {chapter: s.chapter, speed: s.speed}; }")
        assert state["chapter"] == 2 and state["speed"] == 1.25, state

        # Removing it on B removes it on A.
        b.goto(f"{args.base}/#/library")
        b.get_by_role("button", name="Options for Crime and Punishment").click()
        b.get_by_role("button", name="Take off the shelf").click()
        b.get_by_role("button", name="Tap again to remove it and its audio").click()
        b.wait_for_timeout(300)
        sync(b)
        assert any(r.get("deleted") for r in TABLES["tinbook_books"].values()), TABLES
        sync(a)
        a.wait_for_function("async () => !(await window.__tinbook.store.getBook('g2554'))", timeout=10000)
        expect(a.locator("#player")).to_be_hidden()

        browser.close()
    print("sync e2e passed")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as error:
        print(f"FAILED: {error}", file=sys.stderr)
        sys.exit(1)
