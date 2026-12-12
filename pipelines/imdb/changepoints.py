"""Where did the show change? Changepoints in episode ratings.

For a show with ≥ 20 rated episodes (in air order), we look for points where the average rating shifts:

* **Signal**: each episode's IMDb rating, weighted by log(1 + votes) (normalised to mean 1), so a widely-watched
  episode counts more than an obscure one but a finale's vote spike can't dominate.
* **Cost**: weighted squared error around each segment's weighted mean (a custom ruptures cost on prefix sums).
* **Search**: PELT (ruptures), minimum segment length 5 episodes.
* **Penalty by BIC**: PELT is run for a range of penalties (multiples of σ²·log n, σ² estimated robustly from
  episode-to-episode differences) and we keep the segmentation with the lowest modified BIC (mBIC, the BIC variant
  derived for changepoint models): n·log(RSS/n) + 3k·log(n) + Σ log(n_j/n) for k changepoints.

Each shift is labelled rise or drop with its size in rating points and as an effect size (difference of means over
the pooled within-segment standard deviation). The consistency score is 1 / (1 + weighted variance of ratings).
"""

from __future__ import annotations

import json
import math
import multiprocessing
import time
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict, dataclass, field
from pathlib import Path

import numpy as np
import ruptures as rpt
from ruptures.base import BaseCost

ROOT = Path(__file__).resolve().parents[2]
IMDB = ROOT / "data" / "cache" / "imdb"
MIN_EPISODES = 20
MIN_SIZE = 5  # a "quality era" shorter than 5 episodes is a blip, not a shift
PEN_MULTIPLIERS = (0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 6.0, 8.0, 12.0)


class WeightedL2(BaseCost):
    """Σ w·(x − weighted mean)² over a segment, O(1) per segment from prefix sums. Signal columns: value, weight."""

    model = "weighted_l2"
    min_size = 2

    def fit(self, signal: np.ndarray) -> WeightedL2:
        self.signal = signal  # ruptures reads its length
        x, w = signal[:, 0].astype(np.float64), signal[:, 1].astype(np.float64)
        self.sw = np.concatenate([[0.0], np.cumsum(w)])
        self.swx = np.concatenate([[0.0], np.cumsum(w * x)])
        self.swx2 = np.concatenate([[0.0], np.cumsum(w * x * x)])
        return self

    def error(self, start: int, end: int) -> float:
        W = self.sw[end] - self.sw[start]
        if W <= 0:
            return 0.0
        a = self.swx[end] - self.swx[start]
        return float(self.swx2[end] - self.swx2[start] - a * a / W)


@dataclass
class Shift:
    index: int  # first episode (0-based, air order) of the new segment
    season: int
    episode: int
    before: float
    after: float
    delta: float
    effect: float
    direction: str  # rise | drop


@dataclass
class Result:
    n: int
    mean: float
    sd: float
    consistency: float
    segments: list[dict] = field(default_factory=list)  # {start, end (exclusive), mean}
    shifts: list[Shift] = field(default_factory=list)
    penalty: float = 0.0
    summary: str = ""

    def to_json(self) -> dict:
        d = asdict(self)
        d["shifts"] = [asdict(s) for s in self.shifts]
        return d


def weights_from_votes(votes: np.ndarray) -> np.ndarray:
    w = np.log1p(np.maximum(votes, 0).astype(np.float64))
    return w / w.mean() if w.sum() > 0 else np.ones(len(votes))


def robust_sigma2(x: np.ndarray) -> float:
    d = np.diff(x)
    mad = np.median(np.abs(d - np.median(d))) if len(d) else 0.0
    s2 = (mad / 0.6745) ** 2 / 2.0
    return float(max(s2, 1e-3))


def segment_stats(x: np.ndarray, w: np.ndarray, bkps: list[int]) -> list[tuple[int, int, float, float]]:
    out, start = [], 0
    for end in bkps:
        ww, xx = w[start:end], x[start:end]
        m = float(np.average(xx, weights=ww))
        v = float(np.average((xx - m) ** 2, weights=ww))
        out.append((start, end, m, v))
        start = end
    return out


def bic(x: np.ndarray, w: np.ndarray, bkps: list[int]) -> float:
    """Modified BIC for changepoint models (Zhang & Siegmund 2007), on the −2·log-likelihood scale:

        n·log(RSS/n) + 3k·log(n) + Σ_j log(n_j / n)

    Plain BIC (2k + 2)·log(n) accepted a spurious shift in ~11% of pure-noise shows; the extra terms penalise each
    changepoint a little more and short segments in particular, which halves false alarms (bench/IMDB.md)."""
    n = len(x)
    stats = segment_stats(x, w, bkps)
    rss = sum(float(np.sum(w[s:e] * (x[s:e] - m) ** 2)) for s, e, m, _ in stats)
    k = len(bkps) - 1
    return n * math.log(max(rss, 1e-9) / n) + 3 * k * math.log(n) + sum(math.log((e - s) / n) for s, e, _, _ in stats)


def label(season: int, episode: int) -> str:
    return f"S{season:02d}E{episode:02d}"


def detect(ratings: np.ndarray, votes: np.ndarray, seasons: np.ndarray, episodes: np.ndarray) -> Result:
    """Changepoints for one show; arrays in air order."""
    x = np.asarray(ratings, dtype=np.float64)
    n = len(x)
    w = weights_from_votes(np.asarray(votes))
    mean = float(np.average(x, weights=w))
    var = float(np.average((x - mean) ** 2, weights=w))
    res = Result(n=n, mean=round(mean, 3), sd=round(math.sqrt(var), 3), consistency=round(1.0 / (1.0 + var), 4))
    if n < 2 * MIN_SIZE:
        res.segments = [{"start": 0, "end": n, "mean": res.mean}]
        res.summary = _summary(res, seasons, episodes)
        return res
    signal = np.column_stack([x, w])
    algo = rpt.Pelt(custom_cost=WeightedL2(), min_size=MIN_SIZE, jump=1).fit(signal)
    s2 = robust_sigma2(x)
    best, best_bic, best_pen = [n], bic(x, w, [n]), 0.0
    seen: set[tuple[int, ...]] = {(n,)}
    for c in PEN_MULTIPLIERS:
        pen = c * s2 * math.log(n)
        bkps = algo.predict(pen=pen)
        if tuple(bkps) in seen:
            continue
        seen.add(tuple(bkps))
        b = bic(x, w, bkps)
        if b < best_bic:
            best, best_bic, best_pen = bkps, b, pen
    stats = segment_stats(x, w, best)
    res.penalty = round(best_pen, 4)
    res.segments = [{"start": s, "end": e, "mean": round(m, 3)} for s, e, m, _ in stats]
    for (s0, e0, m0, v0), (s1, e1, m1, v1) in zip(stats, stats[1:], strict=False):
        pooled = math.sqrt(((e0 - s0) * v0 + (e1 - s1) * v1) / max(1, (e0 - s0) + (e1 - s1)))
        delta = m1 - m0
        res.shifts.append(
            Shift(
                index=s1,
                season=int(seasons[s1]),
                episode=int(episodes[s1]),
                before=round(m0, 2),
                after=round(m1, 2),
                delta=round(delta, 3),
                effect=round(delta / max(pooled, 0.05), 2),
                direction="rise" if delta > 0 else "drop",
            )
        )
    res.summary = _summary(res, seasons, episodes)
    return res


def _summary(res: Result, seasons: np.ndarray, episodes: np.ndarray) -> str:
    if not res.shifts:
        return f"Remarkably steady: about {res.mean:.1f} across all {res.n} episodes."
    s = max(res.shifts, key=lambda z: abs(z.delta))
    verb = "dropped" if s.direction == "drop" else "rose"
    more = f" ({len(res.shifts)} shifts in all)" if len(res.shifts) > 1 else ""
    return f"Quality {verb} from {s.before:.1f} to {s.after:.1f} starting {label(s.season, s.episode)}{more}."


def plain_bic(x: np.ndarray, w: np.ndarray, bkps: list[int]) -> float:
    n = len(x)
    rss = sum(float(np.sum(w[s:e] * (x[s:e] - m) ** 2)) for s, e, m, _ in segment_stats(x, w, bkps))
    return n * math.log(max(rss, 1e-9) / n) + (2 * (len(bkps) - 1) + 2) * math.log(n)


def false_alarms(n_shows: int = 300, seed: int = 0) -> dict:
    """Share of simulated steady shows (no real shift) where a shift is reported, with mBIC and with plain BIC."""
    global bic
    rng = np.random.default_rng(seed)
    hits = {"mbic": 0, "bic": 0}
    for _ in range(n_shows):
        n = int(rng.integers(20, 121))
        x = 8.0 + rng.normal(0, rng.choice([0.2, 0.4]), n)
        se, ep = np.arange(n) // 10 + 1, np.arange(n) % 10 + 1
        hits["mbic"] += bool(detect(x, np.full(n, 1000), se, ep).shifts)
        saved, bic = bic, plain_bic
        try:
            hits["bic"] += bool(detect(x, np.full(n, 1000), se, ep).shifts)
        finally:
            bic = saved
    return {"n": n_shows, "rate": hits["mbic"] / n_shows, "bic_rate": hits["bic"] / n_shows}


# ---------------- batch over every show ----------------
def _one(args: tuple[str, str, list[float], list[int], list[int], list[int]]) -> dict:
    parent, title, r, v, se, ep = args
    res = detect(np.array(r), np.array(v), np.array(se), np.array(ep))
    drops = [s.delta for s in res.shifts if s.direction == "drop"]
    return {
        "imdb_id": parent,
        "title": title,
        "n": res.n,
        "mean": res.mean,
        "sd": res.sd,
        "consistency": res.consistency,
        "peak": max(seg["mean"] for seg in res.segments),
        "decline": round(-min(drops), 3) if drops else 0.0,
        "n_shifts": len(res.shifts),
        "total_votes": int(sum(v)),
        "summary": res.summary,
        "result": json.dumps(res.to_json()),
    }


def run_all(src: Path = IMDB / "episodes.parquet", out: Path = IMDB / "shows.parquet", workers: int = 2) -> dict:
    import duckdb
    import pyarrow as pa
    import pyarrow.parquet as pq

    t0 = time.time()
    con = duckdb.connect()
    con.execute("SET threads=2; SET enable_progress_bar=false")
    rows = con.execute(
        f"""SELECT parent, any_value(series_title), list(rating ORDER BY season, episode), list(votes ORDER BY season, episode),
                   list(season ORDER BY season, episode), list(episode ORDER BY season, episode)
            FROM read_parquet('{src}') GROUP BY parent HAVING count(*) >= {MIN_EPISODES}"""
    ).fetchall()
    con.close()
    if workers <= 1:
        results = [_one(r) for r in rows]
    else:  # spawn, not fork: DuckDB has threads running in this process
        with ProcessPoolExecutor(workers, mp_context=multiprocessing.get_context("spawn")) as ex:
            results = list(ex.map(_one, rows, chunksize=64))
    pq.write_table(pa.Table.from_pylist(results), out, compression="zstd")
    return {"shows": len(results), "seconds": time.time() - t0, "with_shifts": sum(r["n_shifts"] > 0 for r in results)}


if __name__ == "__main__":
    print(run_all())
