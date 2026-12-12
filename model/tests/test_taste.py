"""Taste match maths."""

from __future__ import annotations

import itertools
import random

import pytest
from hypothesis import given
from hypothesis import strategies as st

from model.taste import ProfileData, cosine, kendall_pairs, shrink, taste_match


def prof(name, movies, ratings=None, likes=(), genres=None, tv=()):
    ids = list(dict.fromkeys([*movies, *tv, *(ratings or {})]))
    titles = [{"id": i, "t": i.title(), "y": 2000, "g": (genres or {}).get(i, [])} for i in ids]
    return ProfileData.from_json(
        {
            "format": "reelrank-profile",
            "version": 1,
            "name": name,
            "titles": titles,
            "ranking": {"movie": list(movies), "tv": list(tv)},
            "ratings": ratings or {},
            "likes": list(likes),
            "watched": [],
        }
    )


def brute_tau(a, b):
    common = [x for x in a if x in b]
    c = d = 0
    for x, y in itertools.combinations(common, 2):
        s = (a.index(x) - a.index(y)) * (b.index(x) - b.index(y))
        c += s > 0
        d += s < 0
    return c, d


@given(st.permutations(list("abcdefgh")), st.permutations(list("abcdefghij")))
def test_kendall_pairs_matches_brute_force(a, b):
    assert kendall_pairs(a, b) == brute_tau(a, b)


def test_identical_profiles_are_highly_compatible():
    order = [f"m{i}" for i in range(20)]
    g = {m: [18] if i % 2 else [35] for i, m in enumerate(order)}
    r = taste_match(prof("A", order, genres=g), prof("B", order, genres=g))
    assert r["components"]["ranking"]["tau"] == 1.0
    assert r["components"]["genres"]["cosine"] == pytest.approx(1.0)
    assert r["compatibility"] >= 75
    assert len(r["both_love"]) > 0 and r["fight_about"] == []


def test_reversed_rankings_fight():
    order = [f"m{i}" for i in range(20)]
    r = taste_match(prof("A", order), prof("B", order[::-1]))
    assert r["components"]["ranking"]["tau"] == -1.0
    assert r["compatibility"] <= 25
    assert r["fight_about"][0]["key"] in (order[0], order[-1])
    assert r["both_love"] == []


def test_rating_correlation_and_shrinkage():
    ra = {f"m{i}": 1 + (i % 5) for i in range(10)}
    rb = {k: v for k, v in ra.items()}
    r = taste_match(prof("A", [], ratings=ra), prof("B", [], ratings=rb))
    assert r["components"]["ratings"]["r"] == pytest.approx(1.0)
    # with only 3 co-rated titles the same correlation counts for less
    small = taste_match(
        prof("A", [], ratings=dict(list(ra.items())[:3])), prof("B", [], ratings=dict(list(rb.items())[:3]))
    )
    assert small["components"]["ratings"]["score"] < r["components"]["ratings"]["score"]


def test_no_overlap_gives_no_score():
    r = taste_match(prof("A", ["a", "b"]), prof("B", ["c", "d"]))
    assert r["compatibility"] is None and r["shared_titles"] == 0


def test_titles_match_across_profiles_by_tmdb_id():
    a = ProfileData.from_json(
        {
            "format": "reelrank-profile",
            "titles": [{"id": "dune-2021", "tm": 438631}, {"id": "heat-1995", "tm": 949}],
            "ranking": {"movie": ["dune-2021", "heat-1995"]},
        }
    )
    b = ProfileData.from_json(
        {
            "format": "reelrank-profile",
            "titles": [{"id": "dune-part-one-2021", "tm": 438631}, {"id": "heat-1995", "tm": 949}],
            "ranking": {"movie": ["dune-part-one-2021", "heat-1995"]},
        }
    )
    r = taste_match(a, b)
    assert r["shared_titles"] == 2 and r["components"]["ranking"]["tau"] == 1.0


def test_bad_profile_file():
    with pytest.raises(ValueError):
        ProfileData.from_json({"format": "something-else"})
    p = ProfileData.from_json(
        {"format": "reelrank-profile", "ratings": {"a": 9, "b": 4}, "ranking": {"movie": ["a", 3], "x": ["z"]}}
    )
    assert p.ratings == {"b": 4.0} and p.ranking == {"movie": ["a"]}


def test_shrink_and_cosine():
    assert shrink(1.0, 0) == 0.5 and shrink(1.0, 1000) > 0.99
    assert cosine({1: 1.0}, {1: 2.0}) == pytest.approx(1.0)
    assert cosine({1: 1.0}, {2: 1.0}) == pytest.approx(0.0)
    assert cosine({}, {}) is None


@given(st.integers(0, 10_000))
def test_compatibility_is_symmetric_and_bounded(seed):
    rng = random.Random(seed)
    pool = [f"m{i}" for i in range(15)]
    a = rng.sample(pool, rng.randint(2, 15))
    b = rng.sample(pool, rng.randint(2, 15))
    ra = {m: rng.choice([1, 2, 3, 4, 5]) for m in rng.sample(pool, 6)}
    rb = {m: rng.choice([1, 2, 3, 4, 5]) for m in rng.sample(pool, 6)}
    x = taste_match(prof("A", a, ra), prof("B", b, rb))
    y = taste_match(prof("B", b, rb), prof("A", a, ra))
    assert x["compatibility"] == y["compatibility"]
    assert x["compatibility"] is None or 0 <= x["compatibility"] <= 100


def test_titles_match_when_only_one_side_has_the_tmdb_id():
    a = ProfileData.from_json(
        {
            "format": "reelrank-profile",
            "titles": [{"id": "heat-1995", "tm": 949}, {"id": "up-2009", "tm": 14160}],
            "ratings": {"heat-1995": 5, "up-2009": 2, "x": 3},
        }
    )
    b = ProfileData.from_json(
        {
            "format": "reelrank-profile",
            "titles": [{"id": "heat-1995"}, {"id": "up-2009"}],
            "ratings": {"heat-1995": 4, "up-2009": 1, "x": 3},
        }
    )
    r = taste_match(a, b)
    assert r["shared_titles"] == 3 and r["components"]["ratings"]["co_rated"] == 3
