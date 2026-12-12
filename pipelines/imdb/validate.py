"""Check the changepoint detector against 10 well-known shows with widely agreed quality shifts.

The expected shift for each show is fixed in advance from common critical consensus (docs/changepoint-validation.md
explains each); a show counts as found if the detector reports a shift in the same direction within ±3 episodes.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import duckdb
import numpy as np

from .changepoints import detect, label

ROOT = Path(__file__).resolve().parents[2]
EPISODES = ROOT / "data" / "cache" / "imdb" / "episodes.parquet"
TOLERANCE = 3


@dataclass(frozen=True)
class Expected:
    imdb_id: str
    title: str
    season: int
    episode: int
    direction: str
    why: str


SHOWS = [
    Expected(
        "tt0944947",
        "Game of Thrones",
        8,
        1,
        "drop",
        "The rushed final season is the most widely criticised run in the show; its ratings collapsed.",
    ),
    Expected(
        "tt0386676",
        "The Office (US)",
        8,
        1,
        "drop",
        "Steve Carell's Michael Scott left at the end of season 7; seasons 8 onward are widely seen as weaker.",
    ),
    Expected(
        "tt0369179",
        "Two and a Half Men",
        9,
        1,
        "drop",
        "Charlie Sheen was fired and replaced by Ashton Kutcher from season 9.",
    ),
    Expected(
        "tt0285403",
        "Scrubs",
        9,
        1,
        "drop",
        "Season 9 ('Med School') rebooted the show around new characters and is widely disliked.",
    ),
    Expected(
        "tt1856010",
        "House of Cards",
        6,
        1,
        "drop",
        "Kevin Spacey was removed; the shortened final season is the show's worst received.",
    ),
    Expected(
        "tt0475784",
        "Westworld",
        3,
        1,
        "drop",
        "Season 3 moved to the real world and is widely seen as a big step down.",
    ),
    Expected(
        "tt0813715", "Heroes", 2, 1, "drop", "A celebrated first season was followed by a famous sophomore slump."
    ),
    Expected(
        "tt1266020",
        "Parks and Recreation",
        2,
        1,
        "rise",
        "A rough, short first season; the show found its voice from season 2.",
    ),
    Expected(
        "tt1520211",
        "The Walking Dead",
        7,
        1,
        "drop",
        "The Negan era opened with a divisive premiere; reception and viewership declined from season 7.",
    ),
    Expected(
        "tt2356777",
        "True Detective",
        2,
        1,
        "drop",
        "Season 1 is acclaimed; season 2 is the standard example of a disappointing follow-up.",
    ),
]


def episodes_of(con: duckdb.DuckDBPyConnection, imdb_id: str):
    return con.execute(
        f"SELECT season, episode, rating, votes FROM read_parquet('{EPISODES}') WHERE parent = ? ORDER BY season, episode",
        [imdb_id],
    ).fetchnumpy()


def validate() -> list[dict]:
    con = duckdb.connect()
    con.execute("SET enable_progress_bar=false")
    rows = []
    for ex in SHOWS:
        d = episodes_of(con, ex.imdb_id)
        se, ep = d["season"], d["episode"]
        res = detect(d["rating"], d["votes"], se, ep)
        target = next((i for i in range(len(se)) if (se[i], ep[i]) >= (ex.season, ex.episode)), len(se) - 1)
        cands = [s for s in res.shifts if s.direction == ex.direction]
        best = min(cands, key=lambda s: abs(s.index - target), default=None)
        hit = best is not None and abs(best.index - target) <= TOLERANCE
        rows.append(
            {
                "show": ex.title,
                "imdb_id": ex.imdb_id,
                "expected": f"{label(ex.season, ex.episode)} {ex.direction}",
                "episodes": int(len(se)),
                "found": hit,
                "nearest": f"{label(best.season, best.episode)} ({best.before:.1f} → {best.after:.1f}, effect {best.effect:+.1f})"
                if best
                else "none",
                "off_by": int(best.index - target) if best else None,
                "all_shifts": [label(s.season, s.episode) + " " + s.direction for s in res.shifts],
            }
        )
    con.close()
    return rows


if __name__ == "__main__":
    r = validate()
    print(json.dumps(r, indent=1))
    print(f"found {sum(x['found'] for x in r)}/{len(r)} within ±{TOLERANCE} episodes")
    _ = np  # keep numpy import for fetchnumpy arrays
