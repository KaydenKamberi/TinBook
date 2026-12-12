"""Tinbook web API, deployed as one Vercel Python function.

The browser does the heavy work (text-to-speech, storage). This function only
does what a browser can't: talk to Project Gutenberg (no CORS there) and run
the tested Python cleaning and chapter-splitting code.

Routes (all GET, JSON):
  /api/health                      -> {"ok": true}
  /api/search?q=<text>&page=<n>    -> {"results": [SearchResult, ...]}
  /api/book/<gutenberg_id>         -> {"gutenberg_id", "title", "authors", "chapters": [{"title", "text", "words"}]}

Run locally:  python api/index.py   (serves on 127.0.0.1:5001)
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlencode

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Vercel's filesystem is read-only except /tmp. The Gutenberg catalog fallback
# caches a CSV in the library folder, so point both folders there.
if os.environ.get("VERCEL"):
    os.environ.setdefault("TINBOOK_LIBRARY_DIR", "/tmp/tinbook/library")
    os.environ.setdefault("TINBOOK_VOICES_DIR", "/tmp/tinbook/voices")

from flask import Flask, jsonify, request  # noqa: E402
from werkzeug.exceptions import HTTPException  # noqa: E402

from core import chapters, gutenberg, text_cleaner  # noqa: E402

log = logging.getLogger(__name__)

# Vercel caps a function response at 4.5 MB; leave room for headers.
MAX_BOOK_BYTES = 4_300_000
MAX_QUERY_LENGTH = 200


class _PathFromQuery:
    """WSGI middleware: vercel.json rewrites /api/x to /api/index?__path=x.

    If the rewrite already kept the original path, nothing changes.
    """

    def __init__(self, wsgi_app):
        self.wsgi_app = wsgi_app

    def __call__(self, environ, start_response):
        query = parse_qs(environ.get("QUERY_STRING", ""), keep_blank_values=True)
        rewritten = query.pop("__path", None)
        if rewritten:
            environ["PATH_INFO"] = "/api/" + rewritten[0].lstrip("/")
            environ["QUERY_STRING"] = urlencode(query, doseq=True)
        return self.wsgi_app(environ, start_response)


def _error(message: str, status: int):
    response = jsonify({"error": message})
    response.status_code = status
    response.headers["Cache-Control"] = "no-store"
    return response


def create_app() -> Flask:
    app = Flask(__name__)
    app.wsgi_app = _PathFromQuery(app.wsgi_app)  # type: ignore[method-assign]

    @app.get("/api/health")
    def health():
        return jsonify({"ok": True})

    @app.get("/api/search")
    def search():
        query = (request.args.get("q") or "").strip()
        if not query:
            return _error("Type something to search for.", 400)
        if len(query) > MAX_QUERY_LENGTH:
            return _error("That search is too long.", 400)
        try:
            page = int(request.args.get("page", "1"))
        except ValueError:
            return _error("Page must be a number.", 400)
        if page < 1 or page > 100:
            return _error("Page must be between 1 and 100.", 400)
        try:
            results = gutenberg.search(query, page)
        except gutenberg.GutenbergError as error:
            return _error(str(error), 502)
        response = jsonify({"results": [r.to_dict() for r in results]})
        response.headers["Cache-Control"] = "public, max-age=300, s-maxage=3600"
        return response

    @app.get("/api/book/<int:gutenberg_id>")
    def book(gutenberg_id: int):
        if gutenberg_id < 1:
            return _error("Unknown book.", 404)
        try:
            meta = gutenberg.get_metadata(gutenberg_id)
            raw = gutenberg.download_text(gutenberg_id)
        except gutenberg.GutenbergError as error:
            return _error(str(error), 502)
        cleaned = text_cleaner.clean(raw)
        sections = chapters.split_chapters(cleaned, meta.authors)
        payload = {
            "gutenberg_id": meta.gutenberg_id,
            "title": meta.title,
            "authors": meta.authors,
            "chapters": [
                {"title": title, "text": body, "words": len(body.split())}
                for title, body in sections
            ],
        }
        response = jsonify(payload)
        if len(response.get_data()) > MAX_BOOK_BYTES:
            return _error(
                "This book is too large to load in the web app (over about 4 MB of text).",
                413,
            )
        # The cleaned text of a Gutenberg book doesn't change: let Vercel's CDN keep it.
        response.headers["Cache-Control"] = "public, max-age=3600, s-maxage=604800"
        return response

    @app.errorhandler(404)
    def not_found(_error_obj):
        return _error("Not found.", 404)

    @app.errorhandler(405)
    def not_allowed(_error_obj):
        return _error("Method not allowed.", 405)

    @app.errorhandler(Exception)
    def unexpected(error_obj):
        if isinstance(error_obj, HTTPException):
            return _error(error_obj.description or "Request failed.", error_obj.code or 500)
        log.exception("Unexpected API error: %s", error_obj)
        return _error("Something went wrong on the server. Please try again.", 500)

    return app


app = create_app()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    app.run(host="127.0.0.1", port=int(os.environ.get("TINBOOK_API_PORT", "5001")), debug=False)
