"""Test harness: in-memory SQLite, a fake clock, instant sleeps, and a TMDB that only serves recorded fixtures."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from api.app.config import Settings
from api.app.db import make_engine
from api.app.main import create_app
from api.app.tmdb_proxy import TmdbClient, TokenBucket

FIX = Path(__file__).parent / "fixtures" / "tmdb"


def load_fixtures() -> list[dict]:
    return [json.loads(f.read_text(encoding="utf-8")) for f in sorted(FIX.glob("*.json"))]


def find_fixture(fixtures: list[dict], path: str, params: dict[str, str]) -> dict | None:
    """The recorded response for this path whose 'query' (if any) matches the request."""
    hits = [
        f
        for f in fixtures
        if f["path"] == path and f["params"].get("query", params.get("query")) == params.get("query")
    ]
    return hits[0] if hits else None


@dataclass
class FakeClock:
    t: float = 1_000_000.0

    def __call__(self) -> float:
        return self.t

    async def sleep(self, s: float) -> None:
        self.slept.append(s)
        self.t += s

    slept: list[float] = field(default_factory=list)


@dataclass
class FakeTmdb:
    """Serves fixtures by path. `script` can force responses (status codes / exceptions) for the next calls."""

    fixtures: list[dict] = field(default_factory=load_fixtures)
    calls: list[httpx.Request] = field(default_factory=list)
    script: list[int | Exception | Callable[[], httpx.Response]] = field(default_factory=list)

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if self.script:
            nxt = self.script.pop(0)
            if isinstance(nxt, Exception):
                raise nxt
            if callable(nxt):
                return nxt()
            if nxt != 200:
                return httpx.Response(nxt, json={"status_message": "scripted"})
        path = request.url.path.removeprefix("/3/")
        fx = find_fixture(self.fixtures, path, dict(request.url.params))
        if not fx:
            return httpx.Response(
                404, json={"status_code": 34, "status_message": "The resource you requested could not be found."}
            )
        return httpx.Response(fx["status"], json=fx["body"])


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def fake_tmdb() -> FakeTmdb:
    return FakeTmdb()


def build(clock: FakeClock, fake: FakeTmdb, key: str = "test-key", **overrides):
    settings = Settings(tmdb_api_key=key, database_url="sqlite:///:memory:", **overrides)
    engine = make_engine(settings.database_url)
    bucket = TokenBucket(settings.rate_per_sec, settings.burst, clock=clock, sleep=clock.sleep)
    client = TmdbClient(
        settings, engine, transport=httpx.MockTransport(fake.handler), clock=clock, sleep=clock.sleep, bucket=bucket
    )
    return create_app(settings, engine, client), client


@pytest.fixture
def app_client(clock, fake_tmdb):
    app, _ = build(clock, fake_tmdb)
    with TestClient(app) as c:
        yield c


@pytest.fixture
def nokey_client(clock, fake_tmdb):
    app, _ = build(clock, fake_tmdb, key="")
    with TestClient(app) as c:
        yield c


@pytest.fixture
def profile(app_client) -> str:
    return app_client.post("/api/profiles", json={"name": "Hemang"}).json()["id"]
