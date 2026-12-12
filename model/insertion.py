"""Placing a new title in a ranking by asking duels (Python port of web/src/lib/ranking.ts, plus galloping).

`prefer(a, b)` answers a duel: True when the user prefers a over b. Rankings are lists, best first.

binary_insert   the app's binary search over the whole window: ⌈log2(n+1)⌉ duels.
gallop_insert   model-guided: start at the predicted position, step outwards (step0, 2·step0, 4·step0, …) until the
                answer flips, then binary-search inside that bracket. A good prediction needs few duels; step0
                should match the model's typical error (too small wastes duels walking, too large wastes the guess).
"""

from __future__ import annotations

from collections.abc import Callable
from typing import TypeVar

T = TypeVar("T")
Prefer = Callable[[T, T], bool]


def _binary(order: list[T], cand: T, prefer: Prefer, lo: int, hi: int, duels: list[tuple[T, T]]) -> int:
    while lo < hi:
        mid = (lo + hi) >> 1
        if prefer(cand, order[mid]):
            duels.append((cand, order[mid]))
            hi = mid
        else:
            duels.append((order[mid], cand))
            lo = mid + 1
    return lo


def binary_insert(order: list[T], cand: T, prefer: Prefer) -> tuple[int, list[tuple[T, T]]]:
    duels: list[tuple[T, T]] = []
    return _binary(order, cand, prefer, 0, len(order), duels), duels


def gallop_insert(order: list[T], cand: T, prefer: Prefer, start: int, step0: int = 1) -> tuple[int, list[tuple[T, T]]]:
    n = len(order)
    duels: list[tuple[T, T]] = []
    if n == 0:
        return 0, duels
    s = min(max(start, 0), n - 1)
    lo, hi = 0, n

    def ask(j: int) -> bool:
        wins = prefer(cand, order[j])
        duels.append((cand, order[j]) if wins else (order[j], cand))
        return wins

    if ask(s):  # better than the title at the guess: look upwards
        hi, step = s, max(1, step0)
        while True:
            j = hi - step
            if j < lo:
                break
            if ask(j):
                hi, step = j, step * 2
            else:
                lo = j + 1
                break
    else:  # worse: look downwards
        lo, step = s + 1, max(1, step0)
        while True:
            j = lo + step - 1
            if j >= hi:
                break
            if ask(j):
                hi = j
                break
            lo, step = j + 1, step * 2
    return _binary(order, cand, prefer, lo, hi, duels), duels


def pool_for(order: list[str], cand: str, kind: dict[str, str], stars: dict[str, int]) -> list[str]:
    """The app's comparison pool: ranked titles of the same kind, and of the same stars if the candidate is rated."""
    same = [x for x in order if kind[x] == kind[cand]]
    r = stars.get(cand, 0)
    return [x for x in same if stars.get(x, 0) == r] if r else same


def place_index(
    order: list[str], cand: str, pool: list[str], lo: int, kind: dict[str, str], stars: dict[str, int]
) -> int:
    """Where the candidate goes in `order` after the duels (same rules as the app, incl. empty star buckets)."""
    if pool:
        return order.index(pool[lo]) if lo < len(pool) else order.index(pool[-1]) + 1
    same = [x for x in order if kind[x] == kind[cand]]
    if not same:
        return len(order)
    r = stars.get(cand, 0)
    below = next((x for x in same if 0 < stars.get(x, 0) < r), None) if r else None
    return order.index(below) if below else order.index(same[-1]) + 1


def app_insert(
    order: list[str],
    cand: str,
    prefer: Prefer,
    kind: dict[str, str],
    stars: dict[str, int],
    start: int | None = None,
    step_frac: float = 0.0,
) -> list[tuple[str, str]]:
    """Insert `cand` into `order` (in place) the way the app does; galloping from `start` if given."""
    pool = pool_for(order, cand, kind, stars)
    if start is None:
        lo, duels = binary_insert(pool, cand, prefer)
    else:
        lo, duels = gallop_insert(pool, cand, prefer, start, step0=max(1, round(step_frac * len(pool))))
    order.insert(place_index(order, cand, pool, lo, kind, stars), cand)
    return duels
