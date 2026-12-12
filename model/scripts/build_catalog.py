"""Build the fixed title catalogue used by the model's tests and benchmarks (run once, needs TMDB_API_KEY).

    TMDB_API_KEY=... python -m model.scripts.build_catalog

Writes model/fixtures/catalog.json (facts only: ids, year, genres, runtime, popularity, votes, cast/crew/keyword ids)
and model/fixtures/catalog_emb.npy (int8-quantised all-MiniLM-L6-v2 embeddings of each overview). Overviews
themselves are kept only in data/cache/ (gitignored). The key is read from the environment and never written.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import sys
from pathlib import Path

import httpx
import numpy as np

from model.text import film_id, norm_title

ROOT = Path(__file__).resolve().parents[2]
FIX = ROOT / "model" / "fixtures"
CACHE = ROOT / "data" / "cache"


def v1_titles() -> list[tuple[str, int]]:
    """The 120 built-in films and the 7 Discover collections from web/src/data/catalog.ts."""
    src = (ROOT / "web" / "src" / "data" / "catalog.ts").read_text(encoding="utf-8")
    rows = re.findall(r'\["((?:[^"\\]|\\.)*)",\s*(\d{4}),\s*"', src)
    seen, out = set(), []
    for t, y in rows:
        t = json.loads(f'"{t}"')
        if (t, y) not in seen:
            seen.add((t, y))
            out.append((t, int(y)))
    return out


async def main() -> int:
    key = os.environ.get("TMDB_API_KEY", "")
    if not key:
        print("TMDB_API_KEY is not set", file=sys.stderr)
        return 1
    sem = asyncio.Semaphore(8)
    async with httpx.AsyncClient(base_url="https://api.themoviedb.org/3/", timeout=30) as c:

        async def get(path: str, **params):
            async with sem:
                for attempt in range(5):
                    r = await c.get(path, params={**params, "api_key": key, "language": "en-US"})
                    if r.status_code == 429:
                        await asyncio.sleep(1 + attempt)
                        continue
                    return r.json() if r.status_code == 200 else None
            return None

        # 1) v1 titles by search
        async def find(t: str, y: int):
            res = (await get("search/movie", query=t, primary_release_year=y) or {}).get("results") or []
            if not res:
                res = (await get("search/movie", query=t) or {}).get("results") or []
            best, bs = None, 0.0
            for i, r in enumerate(res):
                a, b, o = norm_title(t), norm_title(r.get("title")), norm_title(r.get("original_title"))
                s = 4 if a in (b, o) else 1 if a and b and (b.startswith(a) or a.startswith(b)) else 0
                ry = int((r.get("release_date") or "0")[:4] or 0)
                if ry:
                    d = abs(ry - y)
                    s += 3 if d == 0 else 2 if d == 1 else -2 if d > 2 else 0
                s -= i * 0.05
                if s > bs:
                    best, bs = r, s
            return best

        v1 = v1_titles()
        found = await asyncio.gather(*(find(t, y) for t, y in v1))
        movies = {r["id"]: (t, y) for (t, y), r in zip(v1, found, strict=True) if r}
        print(f"v1 titles matched: {len(movies)}/{len(v1)}")
        # 2) the most-voted films and shows
        pages = await asyncio.gather(*(get("discover/movie", sort_by="vote_count.desc", page=p) for p in range(1, 46)))
        for pg in pages:
            for r in (pg or {}).get("results", []):
                movies.setdefault(r["id"], None)
        tv_pages = await asyncio.gather(*(get("discover/tv", sort_by="vote_count.desc", page=p) for p in range(1, 18)))
        shows = {r["id"] for pg in tv_pages for r in (pg or {}).get("results", [])}
        print(f"candidates: {len(movies)} films, {len(shows)} shows")

        # 3) details
        mdet = await asyncio.gather(*(get(f"movie/{i}", append_to_response="credits,keywords") for i in movies))
        tdet = await asyncio.gather(*(get(f"tv/{i}", append_to_response="aggregate_credits,keywords") for i in shows))

    out, overviews, ids = [], [], set()
    for d, kind in [(d, "movie") for d in mdet] + [(d, "tv") for d in tdet]:
        if not d:
            continue
        title = d.get("title") if kind == "movie" else d.get("name")
        date = d.get("release_date") if kind == "movie" else d.get("first_air_date")
        year = int(date[:4]) if date else None
        if not title or not year:
            continue
        if kind == "movie" and movies.get(d["id"]):  # keep v1's own spelling so ids match the app
            title, year = movies[d["id"]]
        fid = film_id(title, year, kind)
        if fid in ids:
            continue
        ids.add(fid)
        if kind == "movie":
            cr = d.get("credits") or {}
            cast = [p["id"] for p in (cr.get("cast") or [])[:5]]
            crew = [p["id"] for p in (cr.get("crew") or []) if p.get("job") in ("Director", "Screenplay", "Writer")][:4]
            kws = [k["id"] for k in ((d.get("keywords") or {}).get("keywords") or [])][:15]
            runtime = d.get("runtime") or None
        else:
            cr = d.get("aggregate_credits") or {}
            cast = [p["id"] for p in (cr.get("cast") or [])[:5]]
            crew = [p["id"] for p in (d.get("created_by") or [])][:4]
            kws = [k["id"] for k in ((d.get("keywords") or {}).get("results") or [])][:15]
            rt = d.get("episode_run_time") or []
            runtime = rt[0] if rt else None
        out.append(
            {
                "id": fid,
                "tm": d["id"],
                "k": kind,
                "t": title,
                "y": year,
                "g": [g["id"] for g in d.get("genres") or []],
                "runtime": runtime,
                "pop": round(float(d.get("popularity") or 0), 3),
                "va": d.get("vote_average") or 0,
                "vc": d.get("vote_count") or 0,
                "cast": cast,
                "crew": crew,
                "kw": kws,
                "lang": d.get("original_language") or "",
            }
        )
        overviews.append(d.get("overview") or "")

    from sentence_transformers import SentenceTransformer

    m = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2", device="cpu")
    emb = m.encode(overviews, batch_size=64, normalize_embeddings=True, show_progress_bar=False)
    q = np.clip(np.round(emb * 127), -127, 127).astype(np.int8)
    FIX.mkdir(parents=True, exist_ok=True)
    (FIX / "catalog.json").write_text(
        json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
    )
    np.save(FIX / "catalog_emb.npy", q)
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / "catalog_overviews.json").write_text(
        json.dumps(dict(zip([o["id"] for o in out], overviews, strict=True))), encoding="utf-8"
    )
    text = (FIX / "catalog.json").read_text(encoding="utf-8")
    assert key not in text
    print(f"catalogue: {len(out)} titles ({sum(o['k'] == 'tv' for o in out)} shows), embeddings {q.shape}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
