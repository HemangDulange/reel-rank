from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api.app.model_service import ModelService
from api.tests.conftest import FakeClock, FakeTmdb, build
from model.features import Embedder, load_catalog


@pytest.fixture
def client(tmp_path):
    from api.app.main import create_app

    app, tmdb = build(FakeClock(), FakeTmdb())
    ms = ModelService(embedder=Embedder(cache_dir=tmp_path, model_name="definitely/not-a-model"))
    app2 = create_app(app.state.settings, app.state.engine, tmdb, model=ms)
    with TestClient(app2) as c:
        yield c


def by_genre(gid: int, n: int, kind: str = "movie") -> list[str]:
    """The most-voted titles whose main genre is `gid`."""
    titles, _ = load_catalog()
    picks = [t for t in titles if t.kind == kind and t.genres and t.genres[0] == gid]
    return [t.id for t in sorted(picks, key=lambda t: -(t.vote_count or 0))][:n]


def setup_taste(c) -> tuple[str, list[str], list[str]]:
    """A user who loves horror and dislikes animation: horror titles beat animation titles in every duel."""
    pid = c.post("/api/profiles", json={"name": "Taste"}).json()["id"]
    horror, anim = by_genre(27, 14), by_genre(16, 14)
    train_h, train_a = horror[:10], anim[:10]
    duels = [
        {"entity": "duel", "key": f"d{i}-{j}", "value": {"w": h, "l": a}, "updated_at": 1}
        for i, h in enumerate(train_h)
        for j, a in enumerate(train_a)
    ]
    order = train_h + train_a
    duels.append({"entity": "kv", "key": "order", "value": order, "updated_at": 1})
    c.post("/api/sync", json={"profile_id": pid, "client_id": "t", "changes": duels})
    return pid, horror[10:], anim[10:]


def test_empty_profile_is_not_ready(client):
    pid = client.post("/api/profiles", json={"name": "New"}).json()["id"]
    r = client.post("/api/predict", json={"profile_id": pid, "title_ids": ["the-godfather-1972"]}).json()
    assert r == {"ready": False, "message": "Rank or rate a few titles first.", "predictions": []}
    assert client.get(f"/api/recommendations?profile_id={pid}").json() == {"ready": False, "items": []}


def test_predicts_unseen_titles_from_their_features(client):
    pid, horror, anim = setup_taste(client)
    r = client.post(
        "/api/predict", json={"profile_id": pid, "title_ids": horror + anim, "pool": horror[:2] + anim[:2]}
    ).json()
    assert r["ready"] and r["trained_on"]["duels"] == 100
    sc = {p["id"]: p["score"] for p in r["predictions"]}
    assert min(sc[h] for h in horror) > max(sc[a] for a in anim)
    pos = {p["id"]: p for p in r["predictions"]}
    assert all(pos[h]["rank_position"] <= 10 for h in horror) and all(pos[a]["rank_position"] >= 10 for a in anim)
    assert pos[horror[0]]["pool_position"] <= 1 and pos[anim[0]]["pool_position"] >= 2
    unknown = client.post("/api/predict", json={"profile_id": pid, "title_ids": ["no-such-title-1999"]}).json()
    assert unknown["predictions"] == [{"id": "no-such-title-1999", "score": None}]


def test_recommendations_are_unseen_explained_and_filtered(client):
    pid, horror, _ = setup_taste(client)
    r = client.get(f"/api/recommendations?profile_id={pid}&limit=10&kind=movie").json()
    assert r["ready"] and len(r["items"]) == 10
    titles, _ = load_catalog()
    genre = {t.id: t.genres for t in titles}
    assert sum(27 in genre[i["id"]] for i in r["items"]) >= 7  # mostly horror
    assert not any(16 in genre[i["id"]] for i in r["items"])  # no animation
    assert all(i["kind"] == "movie" and i["why"] for i in r["items"])
    assert any(i["because"] for i in r["items"])
    assert not {i["id"] for i in r["items"]} & set(by_genre(27, 10) + by_genre(16, 10))  # nothing already ranked
    excl = r["items"][0]["id"]
    r2 = client.get(f"/api/recommendations?profile_id={pid}&limit=10&kind=movie&exclude={excl}&from_year=2000").json()
    assert excl not in {i["id"] for i in r2["items"]} and all(i["year"] >= 2000 for i in r2["items"])
    assert client.get(f"/api/recommendations?profile_id={pid}&kind=book").status_code == 422


def test_model_fit_is_cached_until_data_changes(client):
    pid, horror, _ = setup_taste(client)
    ms = client.app.state  # noqa: F841  (the service lives in the app closure)
    a = client.post("/api/predict", json={"profile_id": pid, "title_ids": horror[:1]}).json()["predictions"][0]["score"]
    b = client.post("/api/predict", json={"profile_id": pid, "title_ids": horror[:1]}).json()["predictions"][0]["score"]
    assert a == b
    client.post(
        "/api/sync",
        json={
            "profile_id": pid,
            "client_id": "t",
            "changes": [{"entity": "meta", "key": horror[0], "value": {"r": 2}, "updated_at": 5}],
        },
    )
    c2 = client.post("/api/predict", json={"profile_id": pid, "title_ids": horror[:1]}).json()
    assert c2["trained_on"]["ratings"] == 1
