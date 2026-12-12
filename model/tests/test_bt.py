from __future__ import annotations

import numpy as np
from scipy.optimize import approx_fprime

from model.bt import BTModel, Comparisons, duel_comparisons, star_comparisons


def _problem(seed=0, n=30, d=6, m=200):
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n, d))
    win = rng.integers(0, n, m)
    lose = (win + rng.integers(1, n, m)) % n
    comps = Comparisons(win, lose, rng.uniform(0.2, 1.5, m))
    liked = (rng.random(n) < 0.3).astype(float)
    return X, comps, liked


def test_gradient_matches_finite_differences():
    X, comps, liked = _problem()
    for use_offsets in (True, False):
        model = BTModel(lam_b=0.7, lam_w=1.3, lam_like=2.0, use_offsets=use_offsets)
        theta = np.random.default_rng(1).normal(scale=0.3, size=model.n_params(*X.shape))
        _, g = model.loss_grad(theta, X, comps, liked)
        num = approx_fprime(theta, lambda t, m=model: m.loss_grad(t, X, comps, liked)[0], 1e-6)
        assert np.allclose(g, num, rtol=1e-4, atol=1e-4)


def test_recovers_known_weights_from_simulated_duels():
    rng = np.random.default_rng(42)
    n, d = 300, 5
    X = rng.normal(size=(n, d))
    w_true = np.array([1.5, -1.0, 0.5, 0.0, 2.0])
    s = X @ w_true
    i = rng.integers(0, n, 20000)
    j = (i + rng.integers(1, n, 20000)) % n
    i_wins = rng.random(20000) < 1 / (1 + np.exp(-(s[i] - s[j])))
    comps = Comparisons(np.where(i_wins, i, j), np.where(i_wins, j, i), np.ones(20000))
    m = BTModel(lam_w=1e-3, use_offsets=False).fit(X, comps)
    assert np.allclose(m.w, w_true, atol=0.12)
    # per-title offsets: titles whose true score includes a bump get a positive offset
    bump = np.zeros(n)
    bump[:30] = 2.0
    s2 = s + bump
    i_wins = rng.random(20000) < 1 / (1 + np.exp(-(s2[i] - s2[j])))
    comps2 = Comparisons(np.where(i_wins, i, j), np.where(i_wins, j, i), np.ones(20000))
    m2 = BTModel(lam_b=0.5, lam_w=1e-3).fit(X, comps2)
    assert m2.b[:30].mean() > 1.0 > abs(m2.b[30:].mean())


def test_like_bonus_is_learned_and_scores_rank_titles():
    rng = np.random.default_rng(3)
    n = 60
    X = np.zeros((n, 1))
    liked = np.zeros(n)
    liked[:20] = 1
    i = rng.integers(0, n, 3000)
    j = (i + rng.integers(1, n, 3000)) % n
    p = 1 / (1 + np.exp(-(1.5 * liked[i] - 1.5 * liked[j])))
    w = rng.random(3000) < p
    comps = Comparisons(np.where(w, i, j), np.where(w, j, i), np.ones(3000))
    m = BTModel(lam_b=50.0, lam_like=0.1).fit(X, comps, liked)
    assert 1.0 < m.beta < 2.2


def test_predict_rank_position():
    assert BTModel.predict_rank_position(0.5, np.array([2.0, 1.0, 0.4, -1.0])) == 2
    assert BTModel.predict_rank_position(9.0, np.array([2.0, 1.0])) == 0
    assert BTModel.predict_rank_position(-9.0, np.array([2.0, 1.0])) == 2


def test_comparison_builders():
    idx = {"a": 0, "b": 1, "c": 2}
    c = duel_comparisons([("a", "b"), ("x", "a"), ("c", "c")], idx)
    assert c.win.tolist() == [0] and c.lose.tolist() == [1]
    s = star_comparisons({"a": 10, "b": 9, "c": 4}, idx)
    pairs = sorted(zip(s.win.tolist(), s.lose.tolist(), s.weight.tolist(), strict=True))
    assert pairs == [(0, 2, 0.3), (1, 2, 0.3)]  # a vs b differ by one half star: not a comparison
    assert (
        len(star_comparisons({str(k): k % 10 + 1 for k in range(200)}, {str(k): k for k in range(200)}, max_pairs=50))
        == 50
    )


def test_empty_fit_is_safe():
    m = BTModel().fit(np.zeros((3, 2)), Comparisons.empty())
    assert m.w.tolist() == [0.0, 0.0] and m.predict_score(np.ones(2)) == 0.0
