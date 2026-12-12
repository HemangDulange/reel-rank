from __future__ import annotations

import numpy as np
from hypothesis import given, settings
from hypothesis import strategies as st

from pipelines.imdb.changepoints import WeightedL2, detect, false_alarms, weights_from_votes


def run(r, votes=None, per_season=10):
    r = np.asarray(r, dtype=float)
    n = len(r)
    v = np.full(n, 1000) if votes is None else np.asarray(votes)
    return detect(r, v, np.arange(n) // per_season + 1, np.arange(n) % per_season + 1)


def test_finds_a_drop_where_it_happens():
    rng = np.random.default_rng(1)
    r = np.r_[8.6 + rng.normal(0, 0.12, 25), 7.0 + rng.normal(0, 0.12, 20)]
    res = run(r)
    assert len(res.shifts) == 1
    s = res.shifts[0]
    assert abs(s.index - 25) <= 1 and s.direction == "drop" and s.effect < -3
    assert (s.season, s.episode) == (3, 6) or abs(s.index - 25) == 1
    assert res.summary.startswith("Quality dropped from 8.6 to 7.0 starting S03E0")
    assert [seg["start"] for seg in res.segments] == [0, s.index]


def test_rise_and_two_shifts():
    rng = np.random.default_rng(2)
    r = np.r_[6.5 + rng.normal(0, 0.1, 12), 8.3 + rng.normal(0, 0.1, 15), 7.2 + rng.normal(0, 0.1, 15)]
    res = run(r)
    assert [s.direction for s in res.shifts] == ["rise", "drop"]
    assert abs(res.shifts[0].index - 12) <= 1 and abs(res.shifts[1].index - 27) <= 1


def test_false_alarm_rate_on_steady_shows_is_low():
    fa = false_alarms(300)
    assert fa["rate"] <= 0.05
    assert fa["rate"] < fa["bic_rate"]  # mBIC is stricter than plain BIC


@settings(max_examples=60, deadline=None)
@given(st.lists(st.floats(1, 10, allow_nan=False), min_size=20, max_size=150), st.integers(1, 10**6))
def test_structural_invariants(ratings, votes):
    n = len(ratings)
    res = run(ratings, votes=np.full(n, votes))
    segs = res.segments
    assert segs[0]["start"] == 0 and segs[-1]["end"] == n
    assert all(a["end"] == b["start"] for a, b in zip(segs, segs[1:], strict=False))
    assert all(seg["end"] - seg["start"] >= 5 for seg in segs)
    assert [s.index for s in res.shifts] == [seg["start"] for seg in segs[1:]]
    assert all((s.delta > 0) == (s.direction == "rise") for s in res.shifts)
    assert 0 < res.consistency <= 1 and res.summary


def test_steady_show_is_consistent_and_says_so():
    steady = run(8.0 + np.random.default_rng(3).normal(0, 0.05, 30))
    bumpy = run(8.0 + np.random.default_rng(3).normal(0, 0.6, 30))
    assert steady.shifts == [] and steady.summary.startswith("Remarkably steady: about 8.0 across all 30")
    assert steady.consistency > bumpy.consistency and 0 < bumpy.consistency <= 1


def test_low_vote_outliers_count_less():
    r = np.r_[np.full(15, 8.0), [4.0, 4.0, 4.0], np.full(15, 8.0)]
    loud = run(r, votes=np.full(33, 5000))
    quiet = run(r, votes=np.r_[np.full(15, 5000), [3, 3, 3], np.full(15, 5000)])
    w = weights_from_votes(np.r_[np.full(15, 5000), [3, 3, 3], np.full(15, 5000)])
    assert w[15] < 0.3 * w[0] and abs(w.mean() - 1) < 1e-9
    assert loud.mean < quiet.mean  # the 3-vote episodes barely move the weighted mean


def test_weighted_cost_matches_direct_computation():
    rng = np.random.default_rng(4)
    x, w = rng.normal(size=20), rng.uniform(0.2, 2, 20)
    c = WeightedL2().fit(np.column_stack([x, w]))
    for a, b in ((0, 20), (3, 9), (10, 12)):
        m = np.average(x[a:b], weights=w[a:b])
        assert np.isclose(c.error(a, b), np.sum(w[a:b] * (x[a:b] - m) ** 2))
