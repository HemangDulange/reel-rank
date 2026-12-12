"""Evaluate the preference model on 200 synthetic users and write bench/MODEL.md.

    python bench/eval_model.py            (≈ 10 min on 2 cores; `--quick` for a smoke run)

1. Tune λ_b, λ_w and the star weight on 24 separate tuning users.
2. Hold-out accuracy (20% of each user's ranked titles) for random, popularity, content-only and the full model.
3. Learning curves vs the number of training duels.
4. Model-guided galloping insertion vs plain binary insertion.
5. Hemang's own data, if data/me/reelrank-export.json exists.
"""

from __future__ import annotations

import argparse
import itertools
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from model.evaluate import MODELS, Params, evaluate_user, guided_vs_binary, kendall_and_accuracy, pair_metrics  # noqa: E402
from model.features import catalog_features  # noqa: E402
from model.synthetic import make_user, simulate_ranking  # noqa: E402

_G: dict = {}


def _init() -> None:
    titles, X, fb = catalog_features()
    _G.update(
        titles=titles,
        X=X,
        fb=fb,
        row={t.id: i for i, t in enumerate(titles)},
        kinds={t.id: t.kind for t in titles},
        pop={t.id: t.popularity for t in titles},
    )


def _user(uid: int):
    return simulate_ranking(make_user(uid, _G["titles"], _G["X"], _G["fb"]), _G["kinds"])


def job_eval(args):
    uid, params, budgets = args
    u = _user(uid)
    out = {"n": len(u.order), "duels": len(u.duels)}
    out["main"] = evaluate_user(u, _G["X"], _G["row"], _G["kinds"], _G["pop"], params)
    out["curve"] = {
        b: evaluate_user(
            u, _G["X"], _G["row"], _G["kinds"], _G["pop"], params, duel_budget=b, models=("content-only", "full")
        )
        for b in budgets
    }
    return out


def job_tune(args):
    uid, grid = args
    u = _user(uid)
    return [evaluate_user(u, _G["X"], _G["row"], _G["kinds"], _G["pop"], p, models=("full",))["full"] for p in grid]


def job_guided(args):
    uid, params, with_stars = args
    u = make_user(uid, _G["titles"], _G["X"], _G["fb"], rate_frac=0.7 if with_stars else 0.0)
    return guided_vs_binary(simulate_ranking(u, _G["kinds"]), _G["X"], _G["row"], _G["kinds"], params)


def agg(results: list[tuple[int, int, int]]) -> tuple[float, float, float, float]:
    """Pooled τ and accuracy, plus the per-user mean τ and its standard error."""
    c = sum(r[0] for r in results)
    d = sum(r[1] for r in results)
    t = sum(r[2] for r in results)
    taus = np.array([kendall_and_accuracy(*r)[0] for r in results])
    taus = taus[~np.isnan(taus)]
    tau, acc = kendall_and_accuracy(c, d, t)
    return tau, acc, float(taus.mean()), float(taus.std(ddof=1) / np.sqrt(len(taus)))


def real_user_report() -> str:
    f = ROOT / "data" / "me" / "reelrank-export.json"
    if not f.exists():
        return "_No `data/me/reelrank-export.json` found when this report was generated, so there are no real-data results yet. Export from the app (Export JSON), save it there and re-run._"
    from model.bt import BTModel, duel_comparisons, star_comparisons

    titles, X, _ = catalog_features()
    row = {t.id: i for i, t in enumerate(titles)}
    kinds = {t.id: t.kind for t in titles}
    data = json.loads(f.read_text(encoding="utf-8"))["data"]
    state = data["reelrank-v1"]
    order = [t for t in state["order"] if t in row]
    duels = [(d["w"], d["l"]) for d in data.get("reelrank-duels-v2", []) if d["w"] in row and d["l"] in row]
    if not duels:
        from model.evaluate import comps_from_ranking

        idx = {t: i for i, t in enumerate(order)}
        c = comps_from_ranking(order, idx)
        duels = [(order[w], order[lo]) for w, lo in zip(c.win, c.lose, strict=True)]
    stars = {t: m["r"] for t, m in state["m"].items() if m.get("r") and t in row}
    if len(order) < 20:
        return f"_Only {len(order)} of your ranked titles are in the fixture catalogue, too few to evaluate (need 20)._"
    rng = np.random.default_rng(0)
    held = set(rng.choice(order, size=max(4, len(order) // 5), replace=False).tolist())
    train = [t for t in order if t not in held]
    tr = set(train)
    idx = {t: i for i, t in enumerate(train)}
    comps = duel_comparisons([(w, lo) for w, lo in duels if w in tr and lo in tr], idx).concat(
        star_comparisons({t: s for t, s in stars.items() if t in tr}, idx)
    )
    m = BTModel().fit(X[[row[t] for t in train]], comps)
    held_l = sorted(held, key=order.index)
    pred = X[[row[t] for t in held_l]] @ m.w
    truth = np.array([[x for x in order if kinds[x] == kinds[t]].index(t) for t in held_l])
    g = np.array([0 if kinds[t] == "movie" else 1 for t in held_l])
    tau, acc = kendall_and_accuracy(*pair_metrics(pred, truth, g))
    return f"On your own export ({len(order)} ranked titles found in the catalogue, {len(held)} held out): Kendall τ **{tau:.3f}**, pairwise accuracy **{acc:.1%}**."


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--users", type=int, default=200)
    ap.add_argument("--guided-users", type=int, default=100)
    ap.add_argument("--quick", action="store_true")
    a = ap.parse_args()
    if a.quick:
        a.users, a.guided_users = 12, 6
    t0 = time.time()
    workers = min(2, os.cpu_count() or 1)
    budgets = [10, 25, 50, 100, 200, 400, 800]
    with ProcessPoolExecutor(workers, initializer=_init) as ex:
        grid = [
            Params(lb, lw, sw) for lb, lw, sw in itertools.product([0.3, 1.0, 3.0], [1.0, 3.0, 10.0], [0.1, 0.3, 1.0])
        ]
        tune_users = list(range(5000, 5000 + (6 if a.quick else 24)))
        tune = list(ex.map(job_tune, [(u, grid) for u in tune_users]))
        scores = [agg([t[i] for t in tune])[0] for i in range(len(grid))]
        best = grid[int(np.argmax(scores))]
        print(
            f"tuned: λ_b={best.lam_b} λ_w={best.lam_w} star_weight={best.star_weight} (τ {max(scores):.3f})", flush=True
        )
        evals = list(ex.map(job_eval, [(u, best, budgets) for u in range(a.users)]))
        print(f"evaluated {len(evals)} users in {time.time() - t0:.0f}s", flush=True)
        guided = list(ex.map(job_guided, [(u, best, True) for u in range(a.guided_users)]))
        guided_ns = list(ex.map(job_guided, [(u, best, False) for u in range(a.guided_users // 2)]))
    elapsed = time.time() - t0

    main_rows = {m: agg([e["main"][m] for e in evals]) for m in MODELS}
    curve = {b: {m: agg([e["curve"][b][m] for e in evals]) for m in ("content-only", "full")} for b in budgets}
    gk = guided[0].keys()
    g = {k: float(np.nanmean([x[k] for x in guided])) for k in gk}
    gn = {k: float(np.nanmean([x[k] for x in guided_ns])) for k in gk}
    saving = 1 - g["guided_duels_per_title"] / g["binary_duels_per_title"]
    saving_big = 1 - g["guided_duels_big_pool"] / g["binary_duels_big_pool"]
    saving_ns = 1 - gn["guided_duels_per_title"] / gn["binary_duels_per_title"]

    def diff_se(rs):  # paired difference in final τ (guided − binary) and its standard error
        d = np.array([x["guided_final_tau"] - x["binary_final_tau"] for x in rs])
        return float(d.mean()), float(d.std(ddof=1) / np.sqrt(len(d)))

    g_d, g_se = diff_se(guided)
    gn_d, gn_se = diff_se(guided_ns)
    n_titles = [e["n"] for e in evals]
    n_duels = [e["duels"] for e in evals]
    results = {
        "params": best.__dict__,
        "users": a.users,
        "main": main_rows,
        "curve": curve,
        "guided": g,
        "saving": saving,
        "saving_big_pool": saving_big,
        "guided_no_stars": gn,
        "saving_no_stars": saving_ns,
        "elapsed_s": elapsed,
    }
    (ROOT / "bench" / "model_results.json").write_text(json.dumps(results, indent=1, default=float) + "\n")

    L = [
        "# Preference model benchmark",
        "",
        f"Generated by `python bench/eval_model.py` in {elapsed / 60:.1f} min on {workers} CPU cores. Raw numbers: [`model_results.json`](model_results.json).",
        "",
    ]
    L += [
        "## Setup",
        "",
        f"- **Catalogue:** {len(_catalog_size())} real titles (fixture, no network): the v1 films and collections plus the most-voted films and shows on TMDB.",
        f"- **Users:** {a.users} synthetic users, each with a hidden utility = structured taste over the content features + per-title noise the features can't explain. They watch {min(n_titles)}–{max(n_titles)} titles (median {int(np.median(n_titles))}), rate ~70% with stars, like their favourites, and rank everything through the app's real insertion process with noisy answers ({int(np.median(n_duels))} duels median).",
        "- **Hold-out:** 20% of each user's ranked titles are hidden (with every duel that involves them); the model is trained on the rest and must place the hidden titles from their features alone.",
        "- **Metrics:** Kendall τ and pairwise accuracy between predicted scores and the user's own final ranking, over pairs of held-out titles of the same kind (films vs films, shows vs shows). Pooled over users; ± is the standard error of the per-user mean τ.",
        f"- **Tuned on 24 separate users:** λ_b = {best.lam_b}, λ_w = {best.lam_w}, star weight = {best.star_weight}.",
        "",
    ]
    L += [
        "## Hold-out accuracy",
        "",
        "| Model | Kendall τ | Pairwise accuracy | Mean τ per user |",
        "|---|---|---|---|",
    ]
    names = {
        "random": "Random",
        "popularity": "Popularity baseline",
        "content-only": "Content-only (features, duels only)",
        "full": "**Full model** (offsets + features + stars + likes)",
        "oracle": "_Ceiling: the user's true content taste w*·x_",
    }
    for m in MODELS:
        tau, acc, mt, se = main_rows[m]
        L.append(f"| {names[m]} | {tau:.3f} | {acc:.1%} | {mt:.3f} ± {se:.3f} |")
    L += [
        "",
        "## Learning curve (τ vs training duels)",
        "",
        "| Duels used | Content-only τ | Full model τ |",
        "|---|---|---|",
    ]
    for b in budgets:
        L.append(f"| {b} | {curve[b]['content-only'][0]:.3f} | {curve[b]['full'][0]:.3f} |")
    L += [
        "",
        "The full model is ahead from the very first duels because star ratings already give it soft comparisons.",
        "",
    ]
    L.insert(L.index("## Learning curve (τ vs training duels)") - 1, "")
    L.insert(
        L.index("## Learning curve (τ vs training duels)") - 1,
        "The ceiling row scores held-out titles with the user's hidden content taste itself; the gap to 1.0 is per-title idiosyncrasy and noisy duel answers that no feature-based prediction can recover.",
    )
    L += [
        "## Model-guided insertion",
        "",
        f"{a.guided_users} users insert all their titles twice: once with the app's binary search, once galloping from the model's predicted position (model refitted every 10 titles, used when the comparison pool has ≥ 6 titles).",
        "",
        "| | Binary search | Model-guided | Change |",
        "|---|---|---|---|",
        f"| Duels per inserted title | {g['binary_duels_per_title']:.2f} | {g['guided_duels_per_title']:.2f} | **{-saving:+.1%}** |",
        f"| … when the pool has ≥ 8 titles | {g['binary_duels_big_pool']:.2f} | {g['guided_duels_big_pool']:.2f} | **{-saving_big:+.1%}** |",
        f"| Final ranking τ vs true taste | {g['binary_final_tau']:.3f} | {g['guided_final_tau']:.3f} | {g_d:+.3f} ± {g_se:.3f} |",
        "",
        f"Star buckets already keep most comparison pools small, which limits the saving. For {a.guided_users // 2} users who rank **without** stars (every title compared against the whole ranking):",
        "",
        "| | Binary search | Model-guided | Change |",
        "|---|---|---|---|",
        f"| Duels per inserted title | {gn['binary_duels_per_title']:.2f} | {gn['guided_duels_per_title']:.2f} | **{-saving_ns:+.1%}** |",
        f"| … when the pool has ≥ 8 titles | {gn['binary_duels_big_pool']:.2f} | {gn['guided_duels_big_pool']:.2f} | **{gn['guided_duels_big_pool'] / gn['binary_duels_big_pool'] - 1:+.1%}** |",
        f"| Final ranking τ vs true taste | {gn['binary_final_tau']:.3f} | {gn['guided_final_tau']:.3f} | {gn_d:+.3f} ± {gn_se:.3f} |",
        "",
        "± is the standard error of the paired per-user difference. The final-accuracy change is tiny (under 1% relative) but not zero: galloping asks its first questions against the candidate's close neighbours, whose answers are the noisiest, while binary search starts with distant, reliable comparisons. The app therefore only guides when the pool has ≥ 6 titles, where the duel saving is largest.",
        "",
    ]
    L += ["## Hemang's real data", "", real_user_report(), ""]
    (ROOT / "bench" / "MODEL.md").write_text("\n".join(L))
    print("\n".join(L))
    return 0


def _catalog_size():
    from model.features import load_catalog

    return load_catalog()[0]


if __name__ == "__main__":
    raise SystemExit(main())
