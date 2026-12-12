"""Tests for the Vercel web API in api/index.py (no network)."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

from core import gutenberg
from core.models import SearchResult

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "tests" / "fixtures"


def _load_api():
    spec = importlib.util.spec_from_file_location("tinbook_web_api", ROOT / "api" / "index.py")
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


@pytest.fixture()
def api():
    return _load_api()


@pytest.fixture()
def client(api):
    return api.create_app().test_client()


def _meta(gid=84, title="Frankenstein", authors=("Shelley, Mary Wollstonecraft",)):
    return SearchResult(gid, title, list(authors), "en", 10, "https://example.org/pg.txt")


def test_health(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.get_json() == {"ok": True}


def test_search_returns_results(client, monkeypatch):
    seen = {}

    def fake_search(query, page):
        seen["args"] = (query, page)
        return [_meta()]

    monkeypatch.setattr(gutenberg, "search", fake_search)
    response = client.get("/api/search?q=frankenstein&page=2")
    assert response.status_code == 200
    assert seen["args"] == ("frankenstein", 2)
    body = response.get_json()
    assert body["results"][0]["gutenberg_id"] == 84
    assert body["results"][0]["title"] == "Frankenstein"
    assert "s-maxage" in response.headers["Cache-Control"]


@pytest.mark.parametrize(
    "url",
    ["/api/search", "/api/search?q=", "/api/search?q=%20%20", "/api/search?q=a&page=x",
     "/api/search?q=a&page=0", "/api/search?q=a&page=101", "/api/search?q=" + "a" * 201],
)
def test_search_rejects_bad_input(client, url):
    response = client.get(url)
    assert response.status_code == 400
    assert "error" in response.get_json()


def test_search_gutenberg_error_is_502(client, monkeypatch):
    def fail(query, page):
        raise gutenberg.GutenbergError("Could not reach Gutenberg.")

    monkeypatch.setattr(gutenberg, "search", fail)
    response = client.get("/api/search?q=x")
    assert response.status_code == 502
    assert response.get_json() == {"error": "Could not reach Gutenberg."}
    assert response.headers["Cache-Control"] == "no-store"


def test_book_is_cleaned_and_split(client, monkeypatch):
    raw = (FIXTURES / "sample_book.txt").read_text(encoding="utf-8")
    monkeypatch.setattr(gutenberg, "get_metadata", lambda gid: _meta(gid))
    monkeypatch.setattr(gutenberg, "download_text", lambda gid: raw)
    response = client.get("/api/book/84")
    assert response.status_code == 200
    body = response.get_json()
    assert body["gutenberg_id"] == 84
    assert body["title"] == "Frankenstein"
    assert body["authors"] == ["Shelley, Mary Wollstonecraft"]
    titles = [c["title"] for c in body["chapters"]]
    assert titles == ["Part One — Chapter I", "Chapter II", "Chapter III"]
    for chapter in body["chapters"]:
        assert chapter["words"] == len(chapter["text"].split())
        assert "*** START OF" not in chapter["text"]
    assert "s-maxage" in response.headers["Cache-Control"]


def test_book_passes_authors_to_splitter(client, monkeypatch, api):
    seen = {}

    def fake_split(text, authors=None):
        seen["authors"] = authors
        return [("Chapter 1", "words here")]

    monkeypatch.setattr(gutenberg, "get_metadata", lambda gid: _meta(gid, authors=("Austen, Jane",)))
    monkeypatch.setattr(gutenberg, "download_text", lambda gid: "text")
    monkeypatch.setattr(api.chapters, "split_chapters", fake_split)
    response = client.get("/api/book/1342")
    assert response.status_code == 200
    assert seen["authors"] == ["Austen, Jane"]


def test_book_gutenberg_error_is_502(client, monkeypatch):
    def fail(gid):
        raise gutenberg.GutenbergError("Book 999999 was not found.")

    monkeypatch.setattr(gutenberg, "get_metadata", fail)
    response = client.get("/api/book/999999")
    assert response.status_code == 502
    assert response.get_json()["error"] == "Book 999999 was not found."


def test_book_too_large_is_413(client, monkeypatch, api):
    monkeypatch.setattr(api, "MAX_BOOK_BYTES", 500)
    monkeypatch.setattr(gutenberg, "get_metadata", lambda gid: _meta(gid))
    monkeypatch.setattr(gutenberg, "download_text", lambda gid: "word " * 2000)
    response = client.get("/api/book/84")
    assert response.status_code == 413
    assert "too large" in response.get_json()["error"]


@pytest.mark.parametrize("url", ["/api/book/abc", "/api/book/0", "/api/nope"])
def test_unknown_routes_are_json_404(client, url):
    response = client.get(url)
    assert response.status_code == 404
    assert "error" in response.get_json()


def test_post_is_405(client):
    response = client.post("/api/health")
    assert response.status_code == 405
    assert "error" in response.get_json()


def test_unexpected_error_is_json_500(client, monkeypatch):
    def boom(query, page):
        raise RuntimeError("bug")

    monkeypatch.setattr(gutenberg, "search", boom)
    response = client.get("/api/search?q=x")
    assert response.status_code == 500
    assert response.get_json() == {"error": "Something went wrong on the server. Please try again."}


def test_vercel_rewrite_path_param(client, monkeypatch):
    """vercel.json rewrites /api/<x> to /api/index?__path=<x>."""
    monkeypatch.setattr(gutenberg, "search", lambda q, p: [_meta()])
    response = client.get("/api/index?__path=search&q=frankenstein&page=1")
    assert response.status_code == 200
    assert response.get_json()["results"][0]["gutenberg_id"] == 84
    assert client.get("/api/index?__path=health").get_json() == {"ok": True}
