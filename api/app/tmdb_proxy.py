"""The only place that talks to TMDB.

GET /api/tmdb/{path}?params → TMDB with the server's key. Responses are cached in SQLite with a TTL that depends on
the kind of path; an allowlist keeps the proxy from being an open relay; a token bucket keeps us under TMDB's rate
limit; 429/5xx/timeouts are retried with exponential backoff (honouring Retry-After); a stale cached copy is served if
TMDB is down; and with no key configured every call answers 503 with a clear message.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy.engine import Engine
from sqlmodel import Session

from .config import Settings
from .models import TmdbCache

NO_KEY = "TMDB is not configured on this server: set TMDB_API_KEY in .env (free at themoviedb.org) and restart."

# path pattern -> cache class
ALLOWED: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"^search/(movie|tv|multi)$"), "search"),
    (re.compile(r"^(movie|tv)/\d+$"), "details"),
    (re.compile(r"^(movie|tv)/\d+/(recommendations|similar|keywords|credits)$"), "recommendations"),
    (re.compile(r"^(movie|tv)/\d+/external_ids$"), "external_ids"),
    (re.compile(r"^find/tt\d+$"), "external_ids"),
    (re.compile(r"^trending/(all|movie|tv)/(day|week)$"), "lists"),
    (re.compile(r"^(movie/(popular|top_rated|now_playing|upcoming)|tv/(popular|top_rated|on_the_air))$"), "lists"),
    (re.compile(r"^discover/(movie|tv)$"), "lists"),
    (re.compile(r"^genre/(movie|tv)/list$"), "other"),
]
PARAM_OK = re.compile(r"^[a-z_.]{1,40}$")


def classify(path: str) -> str | None:
    for pat, kind in ALLOWED:
        if pat.match(path):
            return kind
    return None


def cache_key(path: str, params: dict[str, str]) -> str:
    return path + "?" + "&".join(f"{k}={params[k]}" for k in sorted(params))


class TokenBucket:
    """Classic token bucket. `clock` and `sleep` are injectable so tests run instantly."""

    def __init__(
        self,
        rate: float,
        burst: int,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ):
        self.rate, self.burst, self.clock, self.sleep = rate, burst, clock, sleep
        self.tokens = float(burst)
        self.t = clock()
        self.lock = asyncio.Lock()

    def _refill(self) -> None:
        now = self.clock()
        self.tokens = min(self.burst, self.tokens + (now - self.t) * self.rate)
        self.t = now

    def try_take(self) -> bool:
        self._refill()
        if self.tokens >= 1:
            self.tokens -= 1
            return True
        return False

    async def take(self, max_wait: float) -> bool:
        """Wait for a token for at most `max_wait` seconds. False means the caller should give up (429)."""
        async with self.lock:
            waited = 0.0
            while not self.try_take():
                need = (1 - self.tokens) / self.rate
                if waited + need > max_wait:
                    return False
                await self.sleep(need)
                waited += need
            return True


@dataclass
class Upstream:
    status: int
    body: dict | list


class TmdbClient:
    def __init__(
        self,
        settings: Settings,
        engine: Engine,
        transport: httpx.AsyncBaseTransport | None = None,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        bucket: TokenBucket | None = None,
    ):
        self.s, self.engine, self.clock, self.sleep = settings, engine, clock, sleep
        self.bucket = bucket or TokenBucket(settings.rate_per_sec, settings.burst, sleep=sleep)
        self.http = httpx.AsyncClient(base_url=settings.tmdb_base, timeout=settings.timeout, transport=transport)
        self.upstream_calls = 0

    @property
    def configured(self) -> bool:
        return bool(self.s.tmdb_api_key)

    def _cached(self, key: str) -> TmdbCache | None:
        with Session(self.engine) as s:
            return s.get(TmdbCache, key)

    def _store(self, key: str, up: Upstream) -> None:
        with Session(self.engine) as s:
            row = s.get(TmdbCache, key) or TmdbCache(key=key, status=up.status, body=up.body, fetched_at=0)
            row.status, row.body, row.fetched_at = up.status, up.body, self.clock()
            s.add(row)
            s.commit()

    async def _fetch(self, path: str, params: dict[str, str]) -> Upstream:
        last: Exception | None = None
        for attempt in range(self.s.retries + 1):
            if not await self.bucket.take(self.s.max_wait):
                raise HTTPException(429, "Too many TMDB requests right now; try again in a moment.")
            try:
                self.upstream_calls += 1
                r = await self.http.get(path, params={**params, "api_key": self.s.tmdb_api_key})
            except (httpx.TimeoutException, httpx.TransportError) as e:
                last = e
                await self.sleep(self.s.backoff_base * 2**attempt)
                continue
            if r.status_code == 429 or r.status_code >= 500:
                last = RuntimeError(f"TMDB answered {r.status_code}")
                if attempt < self.s.retries:
                    ra = r.headers.get("retry-after")
                    delay = float(ra) if ra and ra.replace(".", "", 1).isdigit() else self.s.backoff_base * 2**attempt
                    await self.sleep(min(delay, 10.0))
                    continue
                break
            try:
                body = r.json()
            except json.JSONDecodeError:
                body = {"status_message": r.text[:200]}
            return Upstream(r.status_code, body)
        raise HTTPException(502, f"TMDB is not responding ({last}).")

    async def get(self, path: str, params: dict[str, str]) -> tuple[Upstream, str]:
        """Returns (response, cache state: hit | miss | stale)."""
        kind = classify(path)
        if kind is None:
            raise HTTPException(404, "This TMDB path is not available through the proxy.")
        clean = {k: v for k, v in params.items() if k != "api_key" and PARAM_OK.match(k)}
        key = cache_key(path, clean)
        row = self._cached(key)
        ttl = self.s.ttl.get(kind, self.s.ttl["other"])
        if row and self.clock() - row.fetched_at < ttl:
            return Upstream(row.status, row.body), "hit"
        if not self.configured:
            if row:  # an old copy is better than nothing
                return Upstream(row.status, row.body), "stale"
            raise HTTPException(503, NO_KEY)
        try:
            up = await self._fetch(path, clean)
        except HTTPException:
            if row:
                return Upstream(row.status, row.body), "stale"
            raise
        if up.status == 200 or up.status == 404:
            self._store(key, up)
        return up, "miss"

    async def aclose(self) -> None:
        await self.http.aclose()


def make_router(get_client: Callable[[], TmdbClient]) -> APIRouter:
    router = APIRouter()

    @router.get("/api/tmdb/{path:path}")
    async def proxy(path: str, request: Request):
        client = get_client()
        up, state = await client.get(path.strip("/"), dict(request.query_params))
        if up.status == 401:
            raise HTTPException(503, "TMDB rejected the server's API key. Check TMDB_API_KEY in .env.")
        return JSONResponse(up.body, status_code=up.status, headers={"X-Cache": state})

    return router
