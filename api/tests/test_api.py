from __future__ import annotations


def test_health(app_client):
    assert app_client.get("/api/health").json() == {"ok": True, "version": "2.0.0", "tmdb": True}


def test_profiles(app_client):
    a = app_client.post("/api/profiles", json={"name": "Hemang"}).json()
    b = app_client.post("/api/profiles", json={"name": "Hemang"}).json()
    assert (a["id"], b["id"]) == ("hemang", "hemang-2")
    assert app_client.post("/api/profiles", json={"name": "X", "id": "hemang"}).status_code == 409
    assert app_client.post("/api/profiles", json={"name": ""}).status_code == 422
    assert [p["id"] for p in app_client.get("/api/profiles").json()] == ["hemang", "hemang-2"]
    got = app_client.get("/api/profiles/hemang").json()
    assert got["name"] == "Hemang" and got["duels"] == 0
    assert app_client.get("/api/profiles/nobody").status_code == 404


def test_titles_upsert_merges_metadata(app_client):
    t = {"id": "the-godfather-1972", "title": "The Godfather", "year": 1972, "director": "Francis Ford Coppola"}
    assert app_client.post("/api/titles", json=[t]).json() == {"upserted": 1}
    app_client.post(
        "/api/titles", json=[{"id": t["id"], "title": "The Godfather", "tmdb_id": 238, "meta": {"g": [18, 80]}}]
    )
    got = app_client.get("/api/titles/the-godfather-1972").json()
    assert got["tmdb_id"] == 238 and got["year"] == 1972 and got["director"] == "Francis Ford Coppola"
    assert got["meta"] == {"g": [18, 80]}
    assert app_client.get("/api/titles/nope").status_code == 404
    assert app_client.post("/api/titles", json=[{"id": "x", "title": "X", "kind": "book"}]).status_code == 422


def test_duels_are_all_kept_and_deduplicated(app_client, profile):
    d = [
        {"id": "d1", "winner_id": "a", "loser_id": "b", "created_at": 1},
        {"id": "d2", "winner_id": "a", "loser_id": "c", "created_at": 2},
        {"id": "x1", "winner_id": "b", "loser_id": "c", "derived": True},
    ]
    assert app_client.post(f"/api/profiles/{profile}/duels", json=d).json() == {"added": 3, "duplicates": 0}
    assert app_client.post(f"/api/profiles/{profile}/duels", json=d[:1]).json() == {"added": 0, "duplicates": 1}
    all_ = app_client.get(f"/api/profiles/{profile}/duels").json()
    assert [x["id"] for x in all_][:2] == ["d1", "d2"]
    derived = app_client.get(f"/api/profiles/{profile}/duels?derived=true").json()
    assert [(x["id"], x["source"]) for x in derived] == [("x1", "derived")]
    assert (
        app_client.post(f"/api/profiles/{profile}/duels", json=[{"winner_id": "a", "loser_id": "a"}]).status_code == 422
    )
    assert app_client.post("/api/profiles/ghost/duels", json=d).status_code == 404


def test_ratings_likes_rankings_follow_synced_records(app_client, profile):
    changes = [
        {"entity": "meta", "key": "the-godfather-1972", "value": {"r": 10, "l": True, "w": True}, "updated_at": 10},
        {"entity": "meta", "key": "heat-1995", "value": {"w": True}, "updated_at": 10},
        {
            "entity": "title",
            "key": "panchayat-2020-tv",
            "value": {"id": "panchayat-2020-tv", "t": "Panchayat", "y": 2020, "d": "", "k": "tv", "tm": 1},
            "updated_at": 10,
        },
        {
            "entity": "kv",
            "key": "order",
            "value": ["the-godfather-1972", "panchayat-2020-tv", "heat-1995"],
            "updated_at": 10,
        },
    ]
    r = app_client.post("/api/sync", json={"profile_id": profile, "client_id": "c1", "changes": changes}).json()
    assert r["accepted"] == 4
    assert app_client.get(f"/api/profiles/{profile}/ratings").json() == {"the-godfather-1972": 10}
    assert app_client.get(f"/api/profiles/{profile}/likes").json() == ["the-godfather-1972"]
    assert sorted(app_client.get(f"/api/profiles/{profile}/watched").json()) == ["heat-1995", "the-godfather-1972"]
    assert app_client.get(f"/api/profiles/{profile}/rankings").json() == {
        "movie": ["the-godfather-1972", "heat-1995"],
        "tv": ["panchayat-2020-tv"],
    }
    assert app_client.get("/api/titles/panchayat-2020-tv").json()["kind"] == "tv"


def test_sync_requires_a_profile(app_client):
    assert (
        app_client.post("/api/sync", json={"profile_id": "ghost", "client_id": "c", "changes": []}).status_code == 404
    )
    bad = {"profile_id": "ghost", "client_id": "c", "changes": [{"entity": "nope", "key": "k", "updated_at": 1}]}
    assert app_client.post("/api/sync", json=bad).status_code == 422
