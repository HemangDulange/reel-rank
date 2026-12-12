from __future__ import annotations

import math

from hypothesis import given, settings
from hypothesis import strategies as st

from model.insertion import app_insert, binary_insert, gallop_insert


@settings(max_examples=300)
@given(st.lists(st.integers(-(10**6), 10**6), unique=True, min_size=1, max_size=60), st.data())
def test_binary_and_gallop_both_place_exactly(vals, data):
    order = sorted(vals[:-1], reverse=True)
    cand = vals[-1]
    truth = sum(1 for v in order if v > cand)
    pos, duels = binary_insert(order, cand, lambda a, b: a > b)
    assert pos == truth and len(duels) <= math.ceil(math.log2(len(order) + 1))
    start = data.draw(st.integers(-5, len(order) + 5))
    gpos, gduels = gallop_insert(order, cand, lambda a, b: a > b, start)
    assert gpos == truth
    err = abs(min(max(start, 0), max(len(order) - 1, 0)) - truth)
    assert len(gduels) <= 2 * math.ceil(math.log2(err + 1)) + 2


@settings(max_examples=200)
@given(
    st.lists(st.integers(0, 10**6), unique=True, min_size=2, max_size=40),
    st.lists(st.booleans(), min_size=1, max_size=200),
    st.integers(0, 40),
)
def test_every_answer_is_honoured_even_if_inconsistent(vals, coins, start):
    k = iter(coins * 400)
    order: list[int] = []
    for v in vals:
        pos, duels = gallop_insert(order, v, lambda a, b: next(k), start)
        order.insert(pos, v)
        p = {x: i for i, x in enumerate(order)}
        for w, lo in duels:
            assert p[w] < p[lo]
    assert sorted(order) == sorted(vals)


def test_perfect_guess_costs_two_duels():
    order = list(range(100, 0, -1))
    pos, duels = gallop_insert(order, 50.5, lambda a, b: a > b, start=50)
    assert pos == 50 and len(duels) == 2


def test_app_insert_respects_kinds_and_star_buckets():
    kinds = {"a": "movie", "b": "movie", "c": "movie", "s": "tv", "d": "movie"}
    stars = {"a": 10, "b": 8, "c": 8, "d": 8}
    util = {"a": 5, "b": 3, "c": 4, "s": 1, "d": 3.5}
    order: list[str] = []
    asked = []
    for t in ["a", "b", "s", "c", "d"]:
        asked += app_insert(order, t, lambda x, y: util[x] > util[y], kinds, stars)
    assert order == ["a", "c", "d", "b", "s"]
    assert all(kinds[w] == kinds[lo] and stars.get(w) == stars.get(lo) for w, lo in asked)
