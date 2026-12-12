"""POST /api/taste: compatibility, shared lists and "watch together" from the catalogue."""

from __future__ import annotations

from api.tests.test_model_api import by_genre, client  # noqa: F401  (fixture)
from model.features import load_catalog


def profile(name: str, order: list[str], likes=(), ratings=None) -> dict:
    titles, _ = load_catalog()
    meta = {t.id: t for t in titles}
    return {
        "format": "reelrank-profile",
        "version": 1,
        "name": name,
        "titles": [{"id": i, "t": meta[i].title, "y": meta[i].year, "tm": meta[i].tmdb_id} for i in order],
        "ranking": {"movie": order, "tv": []},
        "ratings": ratings or {},
        "likes": list(likes),
        "watched": [],
    }


def test_taste_match_end_to_end(client):  # noqa: F811
    horror, anim = by_genre(27, 12), by_genre(16, 12)
    a = profile("Hemang", horror[:8] + anim[:8], likes=horror[:2])
    b = profile("Friend", horror[2:10] + anim[2:10])
    r = client.post("/api/taste", json={"a": a, "b": b}).json()
    assert r["names"] == ["Hemang", "Friend"]
    assert r["components"]["ranking"]["tau"] > 0.5
    assert r["compatibility"] >= 60
    assert r["both_love"] and all(x["id"] in horror for x in r["both_love"][:3])
    wt = r["watch_together"]
    assert wt, "both like horror over animation, so some unseen titles should suit both"
    seen = set(a["ranking"]["movie"]) | set(b["ranking"]["movie"])
    assert all(x["id"] not in seen and x["you"] > 0.5 and x["them"] > 0.5 for x in wt)
    titles, _ = load_catalog()
    genres = {t.id: t.genres for t in titles}
    assert sum(27 in genres[x["id"]] for x in wt) >= len(wt) // 2


def test_opposite_tastes(client):  # noqa: F811
    horror, anim = by_genre(27, 10), by_genre(16, 10)
    r = client.post("/api/taste", json={"a": profile("A", horror + anim), "b": profile("B", anim + horror)}).json()
    assert r["compatibility"] < 40 and r["fight_about"]


def test_bad_profile_is_422(client):  # noqa: F811
    r = client.post("/api/taste", json={"a": {"format": "nope"}, "b": {}})
    assert r.status_code == 422 and "profile" in r.json()["detail"]
