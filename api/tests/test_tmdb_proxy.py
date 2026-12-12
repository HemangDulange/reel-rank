from __future__ import annotations

import httpx
from fastapi.testclient import TestClient

from api.tests.conftest import build

SHOLAY = "/api/tmdb/search/movie?query=Sholay&primary_release_year=1975&include_adult=false&language=en-US"


def test_no_key_gives_clean_503(nokey_client, fake_tmdb):
    r = nokey_client.get(SHOLAY)
    assert r.status_code == 503
    assert "TMDB_API_KEY" in r.json()["detail"]
    assert fake_tmdb.calls == []
    assert nokey_client.get("/api/health").json()["tmdb"] is False


def test_proxies_with_server_key_and_never_leaks_it(app_client, fake_tmdb):
    r = app_client.get(SHOLAY + "&api_key=client-supplied")
    assert r.status_code == 200
    assert r.json()["results"][0]["title"] == "Sholay"
    assert r.headers["x-cache"] == "miss"
    sent = fake_tmdb.calls[0].url.params
    assert sent["api_key"] == "test-key"  # the client's api_key is dropped, the server's is used
    assert "test-key" not in r.text


def test_unknown_paths_are_refused(app_client, fake_tmdb):
    assert app_client.get("/api/tmdb/account/1/lists").status_code == 404
    assert app_client.get("/api/tmdb/movie/abc").status_code == 404
    assert fake_tmdb.calls == []


def test_cache_hit_then_ttl_expiry(app_client, fake_tmdb, clock):
    assert app_client.get(SHOLAY).headers["x-cache"] == "miss"
    assert app_client.get(SHOLAY).headers["x-cache"] == "hit"
    assert len(fake_tmdb.calls) == 1
    clock.t += 24 * 3600 - 1  # search TTL is one day
    assert app_client.get(SHOLAY).headers["x-cache"] == "hit"
    clock.t += 2
    assert app_client.get(SHOLAY).headers["x-cache"] == "miss"
    assert len(fake_tmdb.calls) == 2


def test_param_order_does_not_matter_for_the_cache(app_client, fake_tmdb):
    app_client.get("/api/tmdb/movie/popular?page=1&language=en-US")
    assert app_client.get("/api/tmdb/movie/popular?language=en-US&page=1").headers["x-cache"] == "hit"
    assert len(fake_tmdb.calls) == 1


def test_retries_with_backoff_then_succeeds(app_client, fake_tmdb, clock):
    fake_tmdb.script = [500, 502, httpx.ConnectTimeout("slow")]
    r = app_client.get("/api/tmdb/movie/238?append_to_response=credits&language=en-US")
    assert r.status_code == 200
    assert r.json()["title"] == "The Godfather"
    assert len(fake_tmdb.calls) == 4
    assert clock.slept == [0.5, 1.0, 2.0]  # exponential backoff


def test_honours_retry_after(app_client, fake_tmdb, clock):
    fake_tmdb.script = [lambda: httpx.Response(429, headers={"Retry-After": "3"}, json={})]
    assert app_client.get("/api/tmdb/tv/1399/external_ids").status_code == 200
    assert clock.slept == [3.0]


def test_gives_up_with_502_after_retries(app_client, fake_tmdb):
    fake_tmdb.script = [503, 503, 503, 503]
    r = app_client.get("/api/tmdb/trending/all/week?page=1&language=en-US")
    assert r.status_code == 502
    assert len(fake_tmdb.calls) == 4


def test_serves_stale_copy_when_tmdb_is_down(app_client, fake_tmdb, clock):
    app_client.get("/api/tmdb/trending/all/week?page=1&language=en-US")
    clock.t += 7 * 3600  # lists live 6 hours
    fake_tmdb.script = [500, 500, 500, 500]
    r = app_client.get("/api/tmdb/trending/all/week?page=1&language=en-US")
    assert r.status_code == 200
    assert r.headers["x-cache"] == "stale"


def test_stale_copy_also_used_without_a_key(clock, fake_tmdb):
    app, client = build(clock, fake_tmdb)
    with TestClient(app) as c:
        c.get(SHOLAY)
    client.s.tmdb_api_key = ""
    clock.t += 3 * 24 * 3600
    with TestClient(app) as c:
        r = c.get(SHOLAY)
        assert r.status_code == 200 and r.headers["x-cache"] == "stale"


def test_not_found_is_passed_through_and_cached(app_client, fake_tmdb):
    assert app_client.get("/api/tmdb/movie/999999999?language=en-US").status_code == 404
    assert app_client.get("/api/tmdb/movie/999999999?language=en-US").headers["x-cache"] == "hit"
    assert len(fake_tmdb.calls) == 1


def test_rejected_key_is_a_503_with_advice(app_client, fake_tmdb):
    fake_tmdb.script = [401]
    r = app_client.get("/api/tmdb/tv/1399?language=en-US")
    assert r.status_code == 503 and "rejected" in r.json()["detail"]


def test_rate_limited_requests_wait_or_get_429(clock, fake_tmdb):
    app, _ = build(clock, fake_tmdb, rate_per_sec=1.0, burst=2, max_wait=1.5)
    with TestClient(app) as c:
        codes = [c.get(f"/api/tmdb/movie/{i}?language=en-US").status_code for i in range(1, 5)]
    # two from the burst, the third waits ~1 s for a refill, the fourth would need >1.5 s more in total… but the clock
    # moved during the wait, so it gets a token too; every call is answered (404 from the fake), none fail outright
    assert codes == [404, 404, 404, 404]
    assert sum(clock.slept) > 0
