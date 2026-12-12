"""Record real TMDB responses as test fixtures (run once by hand; tests never touch the network).

    TMDB_API_KEY=... python api/scripts/record_tmdb_fixtures.py

The key is read from the environment only and is scrubbed from everything written.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import httpx

OUT = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "tmdb"
CALLS = {
    "search_movie_sholay": (
        "search/movie",
        {"query": "Sholay", "primary_release_year": "1975", "include_adult": "false", "language": "en-US"},
    ),
    "search_multi_panchayat": ("search/multi", {"query": "Panchayat", "include_adult": "false", "language": "en-US"}),
    "search_movie_none": (
        "search/movie",
        {"query": "zzqqxx no such film", "include_adult": "false", "language": "en-US"},
    ),
    "movie_238": ("movie/238", {"append_to_response": "credits", "language": "en-US"}),
    "movie_238_recommendations": ("movie/238/recommendations", {"page": "1", "language": "en-US"}),
    "tv_1399": ("tv/1399", {"language": "en-US"}),
    "tv_1399_external_ids": ("tv/1399/external_ids", {}),
    "movie_popular_p1": ("movie/popular", {"page": "1", "language": "en-US"}),
    "trending_all_week": ("trending/all/week", {"page": "1", "language": "en-US"}),
    "movie_999999999": ("movie/999999999", {"language": "en-US"}),
}


def main() -> int:
    key = os.environ.get("TMDB_API_KEY", "")
    if not key:
        print("Set TMDB_API_KEY to record fixtures.", file=sys.stderr)
        return 1
    OUT.mkdir(parents=True, exist_ok=True)
    with httpx.Client(base_url="https://api.themoviedb.org/3/", timeout=20) as c:
        for name, (path, params) in CALLS.items():
            r = c.get(path, params={**params, "api_key": key})
            body = r.json()
            text = json.dumps(
                {"path": path, "params": params, "status": r.status_code, "body": body}, ensure_ascii=False, indent=1
            )
            assert key not in text
            (OUT / f"{name}.json").write_text(text + "\n", encoding="utf-8")
            print(name, r.status_code, len(text))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
