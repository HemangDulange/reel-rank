"""Model evaluation on synthetic (or real) users: hold-out ranking accuracy and model-guided insertion."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .bt import BTModel, Comparisons, duel_comparisons, star_comparisons
from .insertion import app_insert, pool_for
from .synthetic import SyntheticUser

MODELS = ("random", "popularity", "content-only", "full", "oracle")


@dataclass
class Params:
    lam_b: float = 1.0
    lam_w: float = 3.0
    star_weight: float = 0.3


def pair_metrics(pred: np.ndarray, truth_pos: np.ndarray, groups: np.ndarray) -> tuple[int, int, int]:
    """Concordant, discordant and tied pairs (within each group) between predicted scores and true positions."""
    conc = disc = ties = 0
    for g in np.unique(groups):
        idx = np.where(groups == g)[0]
        p, t = pred[idx], -truth_pos[idx].astype(float)  # higher score should mean a better (smaller) position
        dp = np.sign(p[:, None] - p[None, :])
        dt = np.sign(t[:, None] - t[None, :])
        iu = np.triu_indices(len(idx), 1)
        prod = (dp * dt)[iu]
        conc += int(np.sum(prod > 0))
        disc += int(np.sum(prod < 0))
        ties += int(np.sum(prod == 0))
    return conc, disc, ties


def kendall_and_accuracy(c: int, d: int, t: int) -> tuple[float, float]:
    n = c + d + t
    if n == 0:
        return float("nan"), float("nan")
    return (c - d) / n, (c + 0.5 * t) / n


def fit_model(
    kind: str,
    X: np.ndarray,
    ids: list[str],
    duels: list[tuple[str, str]],
    stars: dict[str, int],
    liked: set[str],
    p: Params,
) -> BTModel:
    index = {t: i for i, t in enumerate(ids)}
    comps = duel_comparisons(duels, index)
    if kind == "full":
        comps = comps.concat(star_comparisons(stars, index, weight=p.star_weight))
        likes = np.array([1.0 if t in liked else 0.0 for t in ids])
        return BTModel(lam_b=p.lam_b, lam_w=p.lam_w).fit(X, comps, likes)
    return BTModel(lam_w=p.lam_w, use_offsets=False).fit(X, comps)


def evaluate_user(
    u: SyntheticUser,
    X_all: np.ndarray,
    row: dict[str, int],
    kinds: dict[str, str],
    popularity: dict[str, float],
    p: Params,
    holdout: float = 0.2,
    duel_budget: int | None = None,
    models: tuple[str, ...] = MODELS,
) -> dict[str, tuple[int, int, int]]:
    """Hold out 20% of the user's ranked titles; train on the rest; score how well held-out titles are ordered."""
    rng = np.random.default_rng(u.uid)
    ranked = u.order
    k = max(2, int(round(holdout * len(ranked))))
    held = set(rng.choice(ranked, size=k, replace=False).tolist())
    train = [t for t in ranked if t not in held]
    tr = set(train)
    duels = [(w, lo) for w, lo in u.duels if w in tr and lo in tr]
    if duel_budget is not None:
        duels = duels[:duel_budget]
    stars = {t: s for t, s in u.stars.items() if t in tr}
    liked = {t for t in u.liked if t in tr}
    held_l = sorted(held, key=ranked.index)
    pos = {t: [x for x in ranked if kinds[x] == kinds[t]].index(t) for t in held_l}
    truth = np.array([pos[t] for t in held_l])
    groups = np.array([0 if kinds[t] == "movie" else 1 for t in held_l])
    Xt = X_all[[row[t] for t in train]]
    Xh = X_all[[row[t] for t in held_l]]
    out = {}
    for m in models:
        if m == "random":
            pred = rng.random(len(held_l))
        elif m == "oracle":  # the user's true content taste w*·x (no idiosyncrasy): the best features alone can do
            pred = np.array([u.content.get(t, 0.0) for t in held_l])
        elif m == "popularity":
            pred = np.array([np.log1p(popularity.get(t) or 0) for t in held_l])
        else:
            model = fit_model(m, Xt, train, duels, stars, liked, p)
            pred = Xh @ model.w
        out[m] = pair_metrics(pred, truth, groups)
    return out


def guided_vs_binary(
    u: SyntheticUser,
    X_all: np.ndarray,
    row: dict[str, int],
    kinds: dict[str, str],
    p: Params,
    refit_every: int = 10,
    min_pool: int = 6,
    step_frac: float = 0.0,
) -> dict[str, float]:
    """Insert the user's titles twice, once with plain binary search and once galloping from the model's guess."""
    res: dict[str, float] = {}
    for mode in ("binary", "guided"):
        order: list[str] = []
        duels: list[tuple[str, str]] = []
        model: BTModel | None = None
        ids_fit: list[str] = []
        per_title: list[int] = []
        big_pool: list[int] = []
        for i, t in enumerate(u.watched):
            start = None
            pool = pool_for(order, t, kinds, u.stars)
            if mode == "guided" and model is not None and len(pool) >= min_pool:
                sc = dict(zip(ids_fit, model.scores(X_all[[row[x] for x in ids_fit]]).tolist(), strict=True))
                cand = model.predict_score(X_all[row[t]])
                start = sum(1 for x in pool if sc.get(x, model.predict_score(X_all[row[x]])) > cand)
            asked = app_insert(order, t, u.prefer, kinds, u.stars, start=start, step_frac=step_frac)
            duels += asked
            per_title.append(len(asked))
            if len(pool) >= 8:
                big_pool.append(len(asked))
            if mode == "guided" and (i + 1) % refit_every == 0:
                ids_fit = list(order)
                model = fit_model(
                    "full",
                    X_all[[row[x] for x in ids_fit]],
                    ids_fit,
                    duels,
                    {x: s for x, s in u.stars.items() if x in set(ids_fit)},
                    {x for x in u.liked if x in set(ids_fit)},
                    p,
                )
        truth_u = np.array([u.utility[x] for x in order])
        g = np.array([0 if kinds[x] == "movie" else 1 for x in order])
        c, d, ti = pair_metrics(truth_u, np.arange(len(order)), g)
        res[f"{mode}_duels_per_title"] = float(np.mean(per_title))
        res[f"{mode}_duels_big_pool"] = float(np.mean(big_pool)) if big_pool else float("nan")
        res[f"{mode}_final_tau"] = kendall_and_accuracy(c, d, ti)[0]
        res[f"{mode}_total_duels"] = float(len(duels))
    return res


def comps_from_ranking(order: list[str], index: dict[str, int]) -> Comparisons:
    """Derived comparisons (1, 2, 4, … places apart), the same rule the web app uses for imported rankings."""
    pairs = []
    for i in range(len(order)):
        gap = 1
        while i + gap < len(order):
            pairs.append((order[i], order[i + gap]))
            gap *= 2
    return duel_comparisons(pairs, index)
