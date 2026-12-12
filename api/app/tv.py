"""TV deep-dive endpoints, served from the IMDb pipeline's Parquet files (data/cache/imdb/, never committed)."""

from __future__ import annotations

import re
from collections.abc import Callable
from pathlib import Path

import duckdb
import numpy as np
from fastapi import APIRouter, HTTPException, Query

from pipelines.imdb.changepoints import MIN_EPISODES, detect

from .tmdb_proxy import TmdbClient

NOT_BUILT = (
    "IMDb data has not been built on this server yet: run `make imdb` (downloads IMDb's datasets for personal use)."
)
IMDB_ID = re.compile(r"^tt\d{5,10}$")


def make_router(imdb_dir: Path, get_tmdb: Callable[[], TmdbClient]) -> APIRouter:
    router = APIRouter(prefix="/api/tv")
    episodes_pq = imdb_dir / "episodes.parquet"
    shows_pq = imdb_dir / "shows.parquet"

    def con() -> duckdb.DuckDBPyConnection:
        if not episodes_pq.exists():
            raise HTTPException(503, NOT_BUILT)
        c = duckdb.connect()
        c.execute("SET threads=1; SET enable_progress_bar=false")
        return c

    def check(imdb_id: str) -> None:
        if not IMDB_ID.match(imdb_id):
            raise HTTPException(422, "Not an IMDb title id (tt…).")

    def load(imdb_id: str) -> dict:
        check(imdb_id)
        c = con()
        try:
            d = c.execute(
                f"""SELECT season, episode, tconst, episode_title, rating, votes, series_title, start_year, end_year
                    FROM read_parquet('{episodes_pq}') WHERE parent = ? ORDER BY season, episode""",
                [imdb_id],
            ).fetchnumpy()
        finally:
            c.close()
        if not len(d["season"]):
            raise HTTPException(404, "No rated episodes for this show in IMDb's data.")
        return d

    @router.get("/leaderboard")
    def leaderboard(
        metric: str = Query("consistency", pattern="^(consistency|peak|decline)$"),
        limit: int = Query(20, ge=1, le=100),
        min_votes: int = Query(50000, ge=0),
    ):
        if not shows_pq.exists():
            raise HTTPException(503, NOT_BUILT)
        order = {
            "consistency": "consistency DESC, mean DESC",
            "peak": "peak DESC, total_votes DESC",
            "decline": "decline DESC, total_votes DESC",
        }[metric]
        c = con()
        try:
            rows = c.execute(
                f"""SELECT imdb_id, title, n, mean, sd, consistency, peak, decline, n_shifts, total_votes, summary
                    FROM read_parquet('{shows_pq}') WHERE total_votes >= ? ORDER BY {order} LIMIT ?""",
                [min_votes, limit],
            ).fetchall()
        finally:
            c.close()
        cols = [
            "imdb_id",
            "title",
            "episodes",
            "mean",
            "sd",
            "consistency",
            "peak",
            "decline",
            "shifts",
            "total_votes",
            "summary",
        ]
        return {"metric": metric, "min_votes": min_votes, "shows": [dict(zip(cols, r, strict=True)) for r in rows]}

    @router.get("/resolve")
    async def resolve(tmdb_id: int):
        """TMDB TV id → IMDb id, through the TMDB proxy (cached)."""
        up, _ = await get_tmdb().get(f"tv/{tmdb_id}/external_ids", {})
        imdb = up.body.get("imdb_id") if isinstance(up.body, dict) else None
        if up.status != 200 or not imdb:
            raise HTTPException(404, "TMDB has no IMDb id for this show.")
        return {"tmdb_id": tmdb_id, "imdb_id": imdb}

    @router.get("/{imdb_id}/episodes")
    def episodes(imdb_id: str):
        d = load(imdb_id)
        seasons: dict[int, list] = {}
        for i in range(len(d["season"])):
            seasons.setdefault(int(d["season"][i]), []).append(
                {
                    "episode": int(d["episode"][i]),
                    "id": d["tconst"][i],
                    "title": d["episode_title"][i] or "",
                    "rating": float(d["rating"][i]),
                    "votes": int(d["votes"][i]),
                }
            )
        return {
            "imdb_id": imdb_id,
            "title": d["series_title"][0],
            "start_year": _int(d["start_year"][0]),
            "end_year": _int(d["end_year"][0]),
            "episodes": int(len(d["season"])),
            "seasons": [{"season": s, "episodes": eps} for s, eps in sorted(seasons.items())],
        }

    @router.get("/{imdb_id}/changepoints")
    def changepoints(imdb_id: str):
        d = load(imdb_id)
        n = len(d["season"])
        if n < MIN_EPISODES:
            return {
                "imdb_id": imdb_id,
                "title": d["series_title"][0],
                "enough": False,
                "episodes": n,
                "summary": f"Only {n} rated episodes: the deep dive needs at least {MIN_EPISODES}.",
            }
        res = detect(d["rating"], d["votes"], d["season"], d["episode"])
        out = res.to_json()
        for seg in out["segments"]:
            s, e = seg["start"], seg["end"] - 1
            seg["from"] = f"S{int(d['season'][s]):02d}E{int(d['episode'][s]):02d}"
            seg["to"] = f"S{int(d['season'][e]):02d}E{int(d['episode'][e]):02d}"
        return {"imdb_id": imdb_id, "title": d["series_title"][0], "enough": True, **out}

    return router


def _int(x) -> int | None:
    try:
        return None if x is None or (isinstance(x, float) and np.isnan(x)) else int(x)
    except (TypeError, ValueError):
        return None
