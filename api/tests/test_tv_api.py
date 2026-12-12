from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api.tests.conftest import FakeClock, FakeTmdb, build
from pipelines.imdb.changepoints import run_all
from pipelines.tests.synth import write_episodes


@pytest.fixture
def tv_client(tmp_path):
    write_episodes(tmp_path)
    run_all(tmp_path / "episodes.parquet", tmp_path / "shows.parquet", workers=1)
    app, _ = build(FakeClock(), FakeTmdb(), imdb_dir=tmp_path)
    with TestClient(app) as c:
        yield c


def test_episodes_grouped_by_season(tv_client):
    r = tv_client.get("/api/tv/tt9000001/episodes").json()
    assert r["title"] == "Drop Show" and r["episodes"] == 40 and len(r["seasons"]) == 4
    e = r["seasons"][0]["episodes"][0]
    assert set(e) == {"episode", "id", "title", "rating", "votes"} and e["episode"] == 1
    assert tv_client.get("/api/tv/tt0000001/episodes").status_code == 404
    assert tv_client.get("/api/tv/robert'); drop/episodes").status_code in (404, 422)


def test_changepoints_with_labels_and_summary(tv_client):
    r = tv_client.get("/api/tv/tt9000001/changepoints").json()
    assert r["enough"] and r["shifts"]
    drop = max(r["shifts"], key=lambda s: -s["delta"] if s["direction"] == "drop" else 0)
    assert drop["direction"] == "drop" and (drop["season"], drop["episode"]) in {(3, 6), (3, 7), (3, 5)}
    assert r["summary"].startswith("Quality dropped from 8.") and "S03E0" in r["summary"]
    assert r["segments"][0]["from"] == "S01E01"
    tiny = tv_client.get("/api/tv/tt9000003/changepoints").json()
    assert tiny["enough"] is False and "at least 20" in tiny["summary"]


def test_leaderboards(tv_client):
    cons = tv_client.get("/api/tv/leaderboard?metric=consistency&min_votes=0").json()["shows"]
    assert cons[0]["title"] == "Steady Show"
    dec = tv_client.get("/api/tv/leaderboard?metric=decline&min_votes=0").json()["shows"]
    assert dec[0]["title"] == "Drop Show" and dec[0]["decline"] > 1
    peak = tv_client.get("/api/tv/leaderboard?metric=peak&min_votes=0&limit=1").json()["shows"]
    assert len(peak) == 1
    assert tv_client.get("/api/tv/leaderboard?metric=vibes").status_code == 422
    assert tv_client.get("/api/tv/leaderboard?min_votes=10000000").json()["shows"] == []


def test_resolve_tmdb_to_imdb_via_proxy(tv_client):
    assert tv_client.get("/api/tv/resolve?tmdb_id=1399").json() == {"tmdb_id": 1399, "imdb_id": "tt0944947"}
    assert tv_client.get("/api/tv/resolve?tmdb_id=1").status_code == 404


def test_not_built_is_a_clear_503(tmp_path):
    app, _ = build(FakeClock(), FakeTmdb(), imdb_dir=tmp_path / "empty")
    with TestClient(app) as c:
        r = c.get("/api/tv/tt0944947/episodes")
        assert r.status_code == 503 and "make imdb" in r.json()["detail"]
        assert c.get("/api/tv/leaderboard").status_code == 503
