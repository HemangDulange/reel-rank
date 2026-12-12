"""Download the IMDb datasets used by the TV deep-dive into data/cache/imdb/ (personal, non-commercial use only).

    python -m pipelines.imdb.download

Files younger than 7 days are kept. Nothing here is ever committed (data/cache/ is gitignored).
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "data" / "cache" / "imdb"
BASE = "https://datasets.imdbws.com/"
FILES = ["title.basics.tsv.gz", "title.episode.tsv.gz", "title.ratings.tsv.gz"]
MAX_AGE = 7 * 24 * 3600


def fresh(path: Path, now: float | None = None) -> bool:
    return path.exists() and path.stat().st_size > 0 and (now or time.time()) - path.stat().st_mtime < MAX_AGE


def download(dest: Path = DEST, client: httpx.Client | None = None, now: float | None = None) -> list[str]:
    """Fetch any missing or stale file; returns the names actually downloaded."""
    dest.mkdir(parents=True, exist_ok=True)
    got = []
    own = client is None
    c = client or httpx.Client(timeout=httpx.Timeout(60, read=300), follow_redirects=True)
    try:
        for name in FILES:
            target = dest / name
            if fresh(target, now):
                continue
            tmp = target.with_suffix(target.suffix + ".part")
            with c.stream("GET", BASE + name) as r:
                r.raise_for_status()
                with tmp.open("wb") as f:
                    for chunk in r.iter_bytes(1 << 20):
                        f.write(chunk)
            tmp.replace(target)
            got.append(name)
    finally:
        if own:
            c.close()
    return got


if __name__ == "__main__":
    t = time.time()
    names = download()
    print(f"downloaded {names or 'nothing (all fresh)'} in {time.time() - t:.0f}s")
    sys.exit(0)
