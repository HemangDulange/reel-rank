"""Synthetic IMDb-shaped data for tests (never real IMDb data)."""

from __future__ import annotations

import gzip
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

SHOWS = {
    # imdb id: (title, ratings by season, votes level)
    "tt9000001": ("Drop Show", [[8.6] * 10, [8.7] * 10, [8.5] * 6 + [7.0] * 4, [6.9] * 10], 5000),
    "tt9000002": ("Steady Show", [[8.0] * 12, [8.05] * 12], 20000),
    "tt9000003": ("Tiny Show", [[7.0] * 8], 100),
    "tt9000004": ("Rise Show", [[6.5] * 8, [8.2] * 10, [8.3] * 10], 3000),
}


def episodes_table(seed: int = 0, noise: float = 0.12) -> pa.Table:
    rng = np.random.default_rng(seed)
    rows = []
    for parent, (title, seasons, votes) in SHOWS.items():
        for s, eps in enumerate(seasons, start=1):
            for e, r in enumerate(eps, start=1):
                rows.append(
                    {
                        "parent": parent,
                        "series_title": title,
                        "series_type": "tvSeries",
                        "start_year": 2010,
                        "end_year": 2015,
                        "season": s,
                        "episode": e,
                        "tconst": f"tt8{len(rows):06d}",
                        "episode_title": f"{title} {s}x{e}",
                        "rating": float(np.clip(round(r + rng.normal(0, noise), 1), 1, 10)),
                        "votes": int(votes * rng.uniform(0.5, 1.5)),
                    }
                )
    return pa.Table.from_pylist(rows)


def write_episodes(dirpath: Path) -> Path:
    dirpath.mkdir(parents=True, exist_ok=True)
    out = dirpath / "episodes.parquet"
    pq.write_table(episodes_table(), out)
    return out


def write_tsvs(dirpath: Path) -> None:
    """Tiny gzipped TSVs in IMDb's format (tabs, \\N for null) for the DuckDB build."""
    dirpath.mkdir(parents=True, exist_ok=True)
    basics = [
        "tconst\ttitleType\tprimaryTitle\toriginalTitle\tisAdult\tstartYear\tendYear\truntimeMinutes\tgenres",
        "tt1000001\ttvSeries\tShow A\tShow A\t0\t2010\t2012\t\\N\tDrama",
        "tt1000002\tmovie\tA Film\tA Film\t0\t2001\t\\N\t120\tDrama",
        "tt1000003\ttvMiniSeries\tMini B\tMini B\t0\t2020\t2020\t\\N\tCrime",
    ]
    episodes = ["tconst\tparentTconst\tseasonNumber\tepisodeNumber"]
    ratings = ["tconst\taverageRating\tnumVotes"]
    k = 0
    for parent, n in (("tt1000001", 25), ("tt1000003", 6)):
        for i in range(n):
            k += 1
            t = f"tt2{k:06d}"
            basics.append(f"{t}\ttvEpisode\tEp {i}\tEp {i}\t0\t2010\t\\N\t45\tDrama")
            episodes.append(f"{t}\t{parent}\t{1 + i // 10}\t{1 + i % 10}")
            if i != 3:  # one unrated episode
                ratings.append(f"{t}\t{7.5 + (i % 3) / 10}\t{100 + i}")
    episodes.append("tt3000001\ttt1000001\t\\N\t\\N")  # unnumbered: dropped
    for name, lines in (
        ("title.basics.tsv.gz", basics),
        ("title.episode.tsv.gz", episodes),
        ("title.ratings.tsv.gz", ratings),
    ):
        with gzip.open(dirpath / name, "wt", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")


if __name__ == "__main__":  # python -m pipelines.tests.synth DIR  → synthetic episodes + shows for e2e tests
    import sys

    from pipelines.imdb.changepoints import run_all

    d = Path(sys.argv[1])
    write_episodes(d)
    run_all(d / "episodes.parquet", d / "shows.parquet", workers=1)
    print(f"synthetic IMDb fixture written to {d}")
