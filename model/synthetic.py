"""Synthetic users for evaluating the preference model.

Each user has a hidden true utility over the catalogue,

    u_i = w* · x_i + η_i

where w* is a structured taste (a few favourite genres, a favourite era, a stance on popularity and acclaim, a
direction in story-embedding space, some people/themes) and η_i is per-title idiosyncrasy the features can't
explain. The user watches 50–300 titles (more likely if popular or to their taste), rates ~70% of them with stars,
likes their favourites, and ranks them through the app's real insertion process with noisy duel answers:
P(i beats j) = σ((u_i − u_j) / τ). Answers are fixed per pair, so a user is consistent if asked twice.
"""

from __future__ import annotations

import zlib
from dataclasses import dataclass, field

import numpy as np

from .features import DECADES, GENRE_IDS, HASH_BUCKETS, FeatureBuilder, TitleMeta
from .insertion import app_insert


@dataclass
class SyntheticUser:
    uid: int
    utility: dict[str, float]  # hidden truth, by title id
    watched: list[str]  # in watch (= insertion) order
    stars: dict[str, int]
    liked: set[str]
    order: list[str] = field(default_factory=list)  # final ranking (both kinds, app layout)
    duels: list[tuple[str, str]] = field(default_factory=list)
    tau: float = 1.0
    content: dict[str, float] = field(default_factory=dict)  # w*·x part of the utility (for the oracle row)

    def prefer(self, a: str, b: str) -> bool:
        """Noisy but repeatable answer to 'a or b?'."""
        key = (a, b) if a < b else (b, a)
        r = (zlib.crc32(f"{self.uid}:{key[0]}|{key[1]}".encode()) % 1_000_003) / 1_000_003
        p = 1.0 / (1.0 + np.exp(-(self.utility[a] - self.utility[b]) / self.tau))
        p_first = p if key[0] == a else 1 - p
        first_wins = r < p_first
        return first_wins if key[0] == a else not first_wins


def make_user(
    uid: int,
    titles: list[TitleMeta],
    X: np.ndarray,
    fb: FeatureBuilder,
    n_range: tuple[int, int] = (50, 300),
    rate_frac: float = 0.7,
) -> SyntheticUser:
    rng = np.random.default_rng(10_000 + uid)
    d = X.shape[1]
    w = np.zeros(d)
    gi = len(GENRE_IDS)
    w[:gi] = rng.normal(0, 0.3, gi)
    w[rng.choice(gi, 3, replace=False)] += rng.normal(1.2, 0.3, 3)  # favourite genres
    peak = rng.integers(0, len(DECADES))
    w[gi : gi + len(DECADES)] = 0.8 * np.exp(-0.5 * ((np.arange(len(DECADES)) - peak) / 1.5) ** 2) - 0.3
    base = gi + len(DECADES)
    w[base + 0] = rng.normal(0, 0.2)  # runtime
    w[base + 2] = rng.normal(0, 0.4)  # popularity
    w[base + 3] = rng.normal(0.6, 0.3)  # acclaim (most people like well-rated films)
    w[base + 6] = rng.normal(0, 0.5)  # TV vs film
    hb = base + 7
    w[hb : hb + 2 * HASH_BUCKETS] = rng.normal(0, 0.25, 2 * HASH_BUCKETS)
    direction = rng.normal(0, 1, d - fb.story.start)
    w[fb.story] = 3.0 * direction / np.linalg.norm(direction)  # a taste direction in story space
    content = X @ w
    sd = content.std() or 1.0
    eta = rng.normal(0, 0.6 * sd, len(titles))  # what features can't explain
    u = (content + eta) / sd
    ids = [t.id for t in titles]
    utility = dict(zip(ids, u.tolist(), strict=True))

    pop = np.log1p(np.array([t.popularity or 1 for t in titles]))
    logit = 0.6 * (pop - pop.mean()) / (pop.std() or 1) + 0.5 * u
    p = np.exp(logit - logit.max())
    p /= p.sum()
    n = int(rng.integers(n_range[0], n_range[1] + 1))
    watched = [ids[i] for i in rng.choice(len(ids), size=n, replace=False, p=p)]

    uw = np.array([utility[t] for t in watched])
    pct = (uw.argsort().argsort() + 0.5) / len(uw)
    stars = {}
    for t, q in zip(watched, pct, strict=True):
        if rng.random() < rate_frac:
            stars[t] = int(
                np.clip(np.round(3 + 7 * q + rng.normal(0, 0.8)), 1, 10)
            )  # mostly 2–5 stars, like people rate
    liked = {t for t, q in zip(watched, pct, strict=True) if q > 0.88 and rng.random() < 0.8}
    return SyntheticUser(
        uid=uid,
        utility=utility,
        watched=watched,
        stars=stars,
        liked=liked,
        tau=0.35,
        content=dict(zip(ids, (content / sd).tolist(), strict=True)),
    )


def simulate_ranking(user: SyntheticUser, kinds: dict[str, str]) -> SyntheticUser:
    """Rank every watched title through the app's insertion process (star buckets, per-kind rankings)."""
    user.order, user.duels = [], []
    for t in user.watched:
        user.duels += app_insert(user.order, t, user.prefer, kinds, user.stars)
    return user


def make_users(
    n: int, titles: list[TitleMeta], X: np.ndarray, fb: FeatureBuilder, start: int = 0
) -> list[SyntheticUser]:
    kinds = {t.id: t.kind for t in titles}
    return [simulate_ranking(make_user(start + i, titles, X, fb), kinds) for i in range(n)]
