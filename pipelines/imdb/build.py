"""Build the episodes table: every TV series' episodes with season, number, rating and votes (DuckDB → Parquet).

    python -m pipelines.imdb.build            (after pipelines.imdb.download)

Reads the gzipped TSVs straight from data/cache/imdb/ with DuckDB (memory capped at 3 GB, 2 threads), writes
data/cache/imdb/episodes.parquet and records row counts and runtime in bench/IMDB.md.
"""

from __future__ import annotations

import time
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "data" / "cache" / "imdb"
OUT = SRC / "episodes.parquet"


def tsv(path: Path) -> str:
    # IMDb TSVs: tab separated, '\N' for NULL, no quoting
    return f"read_csv('{path}', delim='\\t', header=true, nullstr='\\N', quote='', all_varchar=true)"


def build(src: Path = SRC, out: Path = OUT, memory_limit: str = "3GB") -> dict:
    t0 = time.time()
    con = duckdb.connect()
    con.execute(
        f"SET memory_limit='{memory_limit}'; SET threads=2; SET preserve_insertion_order=false; SET enable_progress_bar=false;"
    )
    basics, episodes, ratings = (
        tsv(src / f) for f in ("title.basics.tsv.gz", "title.episode.tsv.gz", "title.ratings.tsv.gz")
    )
    counts = {}
    con.execute(
        f"CREATE TEMP TABLE ep AS SELECT tconst, parentTconst AS parent, TRY_CAST(seasonNumber AS INT) AS season, TRY_CAST(episodeNumber AS INT) AS episode FROM {episodes}"
    )
    counts["episode rows (title.episode)"] = con.execute("SELECT count(*) FROM ep").fetchone()[0]
    con.execute(
        f"CREATE TEMP TABLE rt AS SELECT tconst, TRY_CAST(averageRating AS DOUBLE) AS rating, TRY_CAST(numVotes AS INT) AS votes FROM {ratings}"
    )
    counts["rated titles (title.ratings)"] = con.execute("SELECT count(*) FROM rt").fetchone()[0]
    con.execute(
        f"""CREATE TEMP TABLE b AS SELECT tconst, titleType, primaryTitle, TRY_CAST(startYear AS INT) AS start_year,
                   TRY_CAST(endYear AS INT) AS end_year
            FROM {basics} WHERE titleType IN ('tvSeries', 'tvMiniSeries', 'tvEpisode')"""
    )
    counts["series + mini-series (title.basics)"] = con.execute(
        "SELECT count(*) FROM b WHERE titleType <> 'tvEpisode'"
    ).fetchone()[0]
    con.execute(
        f"""COPY (
              SELECT ep.parent, s.primaryTitle AS series_title, s.titleType AS series_type, s.start_year, s.end_year,
                     ep.season, ep.episode, ep.tconst, e.primaryTitle AS episode_title, rt.rating, rt.votes
              FROM ep
              JOIN b s ON s.tconst = ep.parent AND s.titleType IN ('tvSeries', 'tvMiniSeries')
              JOIN rt ON rt.tconst = ep.tconst
              LEFT JOIN b e ON e.tconst = ep.tconst
              WHERE ep.season IS NOT NULL AND ep.episode IS NOT NULL AND ep.season > 0 AND rt.rating IS NOT NULL
              ORDER BY ep.parent, ep.season, ep.episode
            ) TO '{out}' (FORMAT parquet, COMPRESSION zstd)"""
    )
    counts["rated, numbered episodes written"] = con.execute(f"SELECT count(*) FROM read_parquet('{out}')").fetchone()[
        0
    ]
    counts["series with rated episodes"] = con.execute(
        f"SELECT count(DISTINCT parent) FROM read_parquet('{out}')"
    ).fetchone()[0]
    counts["series with ≥ 20 rated episodes"] = con.execute(
        f"SELECT count(*) FROM (SELECT parent FROM read_parquet('{out}') GROUP BY parent HAVING count(*) >= 20)"
    ).fetchone()[0]
    con.close()
    return {"counts": counts, "seconds": time.time() - t0, "parquet_mb": out.stat().st_size / 1e6}


if __name__ == "__main__":
    import json

    r = build()
    print(json.dumps(r, indent=1))
