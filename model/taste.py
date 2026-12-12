"""Taste match between two profiles.

Components (each in [0, 1], shrunk toward 0.5 when the overlap is small):
  * ranking agreement: Kendall τ over pairs of titles both people ranked (pooled across films and TV),
  * rating agreement: Pearson r on titles both rated (stars),
  * genre overlap: cosine similarity of genre-preference vectors (mean affinity per genre, centred per person).
Compatibility = weighted mean of the available components × 100 (weights 0.4 / 0.3 / 0.3, renormalised).

Affinity of one person for one title, in [-1, 1]: position in their ranking for that kind (top = 1, bottom = -1),
else stars centred on 3 (÷ 2), plus 0.25 if liked (clipped).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

SHRINK = 5  # pseudo-observations pulling a component toward 0.5
WEIGHTS = {"ranking": 0.4, "ratings": 0.3, "genres": 0.3}


@dataclass
class ProfileData:
    name: str
    titles: dict[str, dict]  # id → {t, y, k, tm, g}
    ranking: dict[str, list[str]]  # kind → ordered ids
    ratings: dict[str, float] = field(default_factory=dict)
    likes: set[str] = field(default_factory=set)
    watched: set[str] = field(default_factory=set)
    alias: dict[str, str] = field(default_factory=dict)  # set by link(): id → key shared with the other profile

    @classmethod
    def from_json(cls, d: dict) -> ProfileData:
        if d.get("format") != "reelrank-profile":
            raise ValueError("Not a Reel Rank profile file.")
        titles = {t["id"]: t for t in d.get("titles", []) if isinstance(t, dict) and t.get("id")}
        ranking = {
            k: [i for i in v if isinstance(i, str)] for k, v in (d.get("ranking") or {}).items() if k in ("movie", "tv")
        }
        ratings = {}
        for k, v in (d.get("ratings") or {}).items():
            if isinstance(v, int | float) and 0.5 <= v <= 5:
                ratings[k] = float(v)
        return cls(
            name=str(d.get("name") or "Someone")[:60],
            titles=titles,
            ranking=ranking,
            ratings=ratings,
            likes=set(d.get("likes") or []),
            watched=set(d.get("watched") or []),
        )

    def key(self, tid: str) -> str:
        """Same film across two profiles: linked by TMDB id or slug id (see link()), else by TMDB id, else slug id."""
        if tid in self.alias:
            return self.alias[tid]
        return self.tm_key(tid) or tid

    def tm_key(self, tid: str) -> str | None:
        t = self.titles.get(tid) or {}
        if t.get("tm"):
            return f"{'tv' if t.get('k') == 'tv' or tid.endswith('-tv') else 'movie'}:{t['tm']}"
        return None

    def seen(self) -> set[str]:
        out = set(self.ratings) | self.likes | self.watched
        for v in self.ranking.values():
            out |= set(v)
        return out

    def affinity(self) -> dict[str, float]:
        """key → affinity in [-1, 1]."""
        out: dict[str, float] = {}
        for tid in self.seen():
            a = 0.0
            pos = None
            for v in self.ranking.values():
                if tid in v:
                    n = len(v)
                    pos = 0.0 if n == 1 else 1 - 2 * v.index(tid) / (n - 1)
            if pos is not None:
                a = pos
            elif tid in self.ratings:
                a = (self.ratings[tid] - 3) / 2
            if tid in self.likes:
                a += 0.25
            out[self.key(tid)] = max(-1.0, min(1.0, a))
        return out


def link(*profiles: ProfileData) -> None:
    """Give every title one key across all profiles: two entries are the same film when they share the slug id or the
    TMDB id (one person's copy may have a TMDB id and the other's not). Union-find; the smallest token is the key."""
    parent: dict[str, str] = {}

    def find(x: str) -> str:
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x: str, y: str) -> None:
        rx, ry = find(x), find(y)
        if rx != ry:
            parent[max(rx, ry)] = min(rx, ry)

    for p in profiles:
        for tid in p.seen() | set(p.titles):
            find(tid)
            if tm := p.tm_key(tid):
                union(tid, tm)
    for p in profiles:
        p.alias = {tid: find(tid) for tid in p.seen() | set(p.titles)}


def kendall_pairs(a: list[str], b: list[str]) -> tuple[int, int]:
    """(concordant, discordant) pairs among items both lists contain. O(m²) on the co-ranked set (m is small)."""
    pa = {x: i for i, x in enumerate(a)}
    common = [x for x in b if x in pa]
    c = d = 0
    for i in range(len(common)):
        for j in range(i + 1, len(common)):
            if pa[common[i]] < pa[common[j]]:
                c += 1
            else:
                d += 1
    return c, d


def shrink(x: float, n: int) -> float:
    return 0.5 + (x - 0.5) * n / (n + SHRINK)


def genre_vector(p: ProfileData, aff: dict[str, float], genres_of) -> dict[int, float]:
    sums: dict[int, list[float]] = {}
    vals = list(aff.values())
    mean = sum(vals) / len(vals) if vals else 0.0
    for tid in p.seen():
        k = p.key(tid)
        for g in genres_of(p, tid):
            sums.setdefault(g, []).append(aff[k] - mean)
    return {g: sum(v) / len(v) for g, v in sums.items() if len(v) >= 2}


def cosine(u: dict[int, float], v: dict[int, float]) -> float | None:
    keys = set(u) | set(v)
    if not keys:
        return None
    a = np.array([u.get(k, 0.0) for k in keys])
    b = np.array([v.get(k, 0.0) for k in keys])
    na, nb = np.linalg.norm(a), np.linalg.norm(b)
    if na == 0 or nb == 0:
        return None
    return float(a @ b / (na * nb))


def taste_match(a: ProfileData, b: ProfileData, genres_of=None, watch_together: list[dict] | None = None) -> dict:
    genres_of = genres_of or (lambda p, tid: (p.titles.get(tid) or {}).get("g") or [])
    link(a, b)
    aff_a, aff_b = a.affinity(), b.affinity()
    names = {a.key(t): (a.titles.get(t) or {}) for t in a.seen()} | {
        b.key(t): (b.titles.get(t) or {}) for t in b.seen()
    }
    comps: dict[str, dict] = {}

    # ranking agreement (pooled over kinds, compared on the shared key space)
    c = d = 0
    for kind in ("movie", "tv"):
        ra = [a.key(t) for t in a.ranking.get(kind, [])]
        rb = [b.key(t) for t in b.ranking.get(kind, [])]
        ci, di = kendall_pairs(ra, rb)
        c, d = c + ci, d + di
    co_ranked = sum(
        len({a.key(t) for t in a.ranking.get(k, [])} & {b.key(t) for t in b.ranking.get(k, [])})
        for k in ("movie", "tv")
    )
    if c + d:
        tau = (c - d) / (c + d)
        comps["ranking"] = {"tau": round(tau, 3), "co_ranked": co_ranked, "score": shrink((tau + 1) / 2, co_ranked)}

    # rating agreement
    ra_ = {a.key(t): r for t, r in a.ratings.items()}
    rb_ = {b.key(t): r for t, r in b.ratings.items()}
    common = sorted(set(ra_) & set(rb_))
    if len(common) >= 3:
        x, y = np.array([ra_[k] for k in common]), np.array([rb_[k] for k in common])
        if x.std() > 0 and y.std() > 0:
            r = float(np.corrcoef(x, y)[0, 1])
        else:
            r = 1.0 if np.allclose(x - x.mean(), y - y.mean()) else 0.0
        comps["ratings"] = {"r": round(r, 3), "co_rated": len(common), "score": shrink((r + 1) / 2, len(common))}

    # genre overlap
    ga, gb = genre_vector(a, aff_a, genres_of), genre_vector(b, aff_b, genres_of)
    cos = cosine(ga, gb)
    if cos is not None:
        n = len(set(ga) & set(gb))
        comps["genres"] = {"cosine": round(cos, 3), "shared_genres": n, "score": shrink((cos + 1) / 2, n)}

    if comps:
        wsum = sum(WEIGHTS[k] for k in comps)
        compat = 100 * sum(WEIGHTS[k] * v["score"] for k, v in comps.items()) / wsum
    else:
        compat = None
    for v in comps.values():
        v["score"] = round(v["score"], 3)

    shared = set(aff_a) & set(aff_b)
    id_a = {a.key(t): t for t in a.seen()}

    def item(k: str, **extra) -> dict:
        t = names.get(k, {})
        return {
            "key": k,
            "id": id_a.get(k, k),
            "title": t.get("t", k),
            "year": t.get("y"),
            "you": round(aff_a[k], 2),
            "them": round(aff_b[k], 2),
            **extra,
        }

    love = sorted((k for k in shared if aff_a[k] >= 0.4 and aff_b[k] >= 0.4), key=lambda k: -min(aff_a[k], aff_b[k]))
    fight = sorted((k for k in shared if abs(aff_a[k] - aff_b[k]) >= 0.8), key=lambda k: -abs(aff_a[k] - aff_b[k]))
    return {
        "compatibility": None if compat is None else round(compat),
        "components": comps,
        "shared_titles": len(shared),
        "both_love": [item(k) for k in love[:10]],
        "fight_about": [item(k) for k in fight[:10]],
        "watch_together": watch_together or [],
        "names": [a.name, b.name],
    }


def zscores(v: np.ndarray) -> np.ndarray:
    sd = float(v.std())
    return (v - v.mean()) / sd if sd > 0 and math.isfinite(sd) else np.zeros_like(v)
