"""An offline stand-in for TMDB's /search/movie, used by the Letterboxd matcher tests and bench/eval_letterboxd.py.

It behaves like TMDB's search in the ways that matter for matching: accent- and punctuation-insensitive token match
on title or original title, `primary_release_year` as an exact filter, results ordered by popularity, max 20.
"""

from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path

FIX = Path(__file__).parent / "fixtures" / "letterboxd"


def _tokens(s: str) -> list[str]:
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.findall(r"\w+", s)


class SimIndex:
    def __init__(self, entries: list[dict]):
        self.entries = entries
        self.calls = 0
        self._tok = [(set(_tokens(e["title"])), set(_tokens(e.get("original_title", "")))) for e in entries]

    @classmethod
    def load(cls) -> SimIndex:
        return cls(json.loads((FIX / "index.json").read_text(encoding="utf-8")))

    def search(self, params: dict[str, str]) -> list[dict]:
        self.calls += 1
        q = _tokens(params.get("query", ""))
        if not q:
            return []
        year = params.get("primary_release_year")
        hits = []
        for e, (tt, ot) in zip(self.entries, self._tok, strict=True):
            if year and not e.get("release_date", "").startswith(year):
                continue
            if all(w in tt for w in q) or (ot and all(w in ot for w in q)):
                hits.append(e)
        hits.sort(key=lambda e: -e.get("popularity", 0))
        return hits[:20]

    async def asearch(self, params: dict[str, str]) -> list[dict]:
        return self.search(params)


def load_films() -> list[dict]:
    return json.loads((FIX / "films.json").read_text(encoding="utf-8"))
