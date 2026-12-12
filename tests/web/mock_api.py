"""Run the web API with Gutenberg replaced by local fixture books (no network).

Used by the browser tests:  python tests/web/mock_api.py  (serves 127.0.0.1:5001)
"""

from __future__ import annotations

import importlib.util
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from core import gutenberg  # noqa: E402
from core.models import SearchResult  # noqa: E402

FIXTURES = ROOT / "tests" / "fixtures"
BOOKS = {
    84: ("Frankenstein; Or, The Modern Prometheus", ["Shelley, Mary Wollstonecraft"], "excerpt_84_frankenstein.txt"),
    1342: ("Pride and Prejudice", ["Austen, Jane"], "excerpt_1342_pride_and_prejudice.txt"),
    2554: ("Crime and Punishment", ["Dostoyevsky, Fyodor"], "excerpt_2554_crime_and_punishment.txt"),
}


def _meta(gid: int) -> SearchResult:
    if gid not in BOOKS:
        raise gutenberg.GutenbergError(f"Book {gid} was not found.")
    title, authors, _file = BOOKS[gid]
    return SearchResult(gid, title, authors, "en", 1000, f"https://example.invalid/{gid}.txt")


def _search(query: str, page: int = 1):
    if page > 1:
        return []
    q = query.lower()
    return [_meta(gid) for gid, (title, authors, _f) in BOOKS.items() if q in title.lower() or q in " ".join(authors).lower()]


def _download(gid: int) -> str:
    _meta(gid)
    return (FIXTURES / BOOKS[gid][2]).read_text(encoding="utf-8")


gutenberg.search = _search
gutenberg.get_metadata = _meta
gutenberg.download_text = _download

spec = importlib.util.spec_from_file_location("tinbook_web_api", ROOT / "api" / "index.py")
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)

if __name__ == "__main__":
    api.app.run(host="127.0.0.1", port=int(os.environ.get("TINBOOK_API_PORT", "5001")))
