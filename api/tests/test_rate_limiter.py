from __future__ import annotations

import asyncio

from hypothesis import given, settings
from hypothesis import strategies as st

from api.app.tmdb_proxy import TokenBucket
from api.tests.conftest import FakeClock


def test_burst_then_refill():
    c = FakeClock()
    b = TokenBucket(rate=2.0, burst=3, clock=c, sleep=c.sleep)
    assert [b.try_take() for _ in range(4)] == [True, True, True, False]
    c.t += 0.5  # one token back
    assert b.try_take() is True
    assert b.try_take() is False
    c.t += 100  # never more than the burst
    assert sum(b.try_take() for _ in range(10)) == 3


def test_take_waits_for_a_token_within_max_wait():
    c = FakeClock()
    b = TokenBucket(rate=4.0, burst=1, clock=c, sleep=c.sleep)

    async def go():
        assert await b.take(1.0)
        assert await b.take(1.0)  # waits 0.25 s
        return c.slept

    assert asyncio.run(go()) == [0.25]


def test_take_gives_up_when_the_wait_is_too_long():
    c = FakeClock()
    b = TokenBucket(rate=0.5, burst=1, clock=c, sleep=c.sleep)

    async def go():
        assert await b.take(0.1)
        return await b.take(1.0)  # next token is 2 s away

    assert asyncio.run(go()) is False
    assert c.slept == []


@settings(max_examples=200)
@given(
    rate=st.floats(0.5, 50),
    burst=st.integers(1, 30),
    steps=st.lists(st.tuples(st.floats(0, 2), st.integers(0, 10)), min_size=1, max_size=40),
)
def test_never_grants_more_than_burst_plus_rate_times_elapsed(rate, burst, steps):
    c = FakeClock()
    b = TokenBucket(rate=rate, burst=burst, clock=c, sleep=c.sleep)
    start, granted = c.t, 0
    for dt, tries in steps:
        c.t += dt
        granted += sum(b.try_take() for _ in range(tries))
        assert granted <= burst + rate * (c.t - start) + 1e-9
