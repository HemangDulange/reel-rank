"""Local-first sync: per-record last-write-wins with a change log.

Clients push their changed records (each with the client clock `updated_at`) and pull everything other clients wrote
since their cursor. A pushed record replaces the stored one only if it is newer; equal timestamps are broken by
client id so every replica converges to the same value. Duels are append-only (never conflict).
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlmodel import Session, col, delete, select

from .models import ChangeLog, Duel, Like, Ranking, Rating, SyncRecord, Title, Watched, now_ms

Entity = Literal["meta", "title", "kv", "poster", "hidden", "duel"]


class Change(BaseModel):
    entity: Entity
    key: str = Field(min_length=1, max_length=300)
    value: Any = None
    deleted: bool = False
    updated_at: int = Field(ge=0)


class SyncIn(BaseModel):
    profile_id: str
    client_id: str = Field(min_length=1, max_length=100)
    since: int = 0
    changes: list[Change] = Field(default_factory=list, max_length=20000)


class ChangeOut(Change):
    seq: int
    client_id: str


class SyncOut(BaseModel):
    accepted: int
    stale: int
    changes: list[ChangeOut]
    cursor: int


def newer(updated_at: int, client_id: str, cur: SyncRecord) -> bool:
    return (updated_at, client_id) > (cur.updated_at, cur.client_id)


def _project(s: Session, profile_id: str, ch: Change) -> None:
    """Keep the queryable tables (ratings, likes, watched, rankings, titles, duels) in step with the records."""
    if ch.entity == "meta":
        m = {} if ch.deleted or not isinstance(ch.value, dict) else ch.value
        r = m.get("r")
        rating = s.get(Rating, (profile_id, ch.key))
        if isinstance(r, int) and 1 <= r <= 10:
            rating = rating or Rating(profile_id=profile_id, title_id=ch.key, stars=r)
            rating.stars, rating.updated_at = r, ch.updated_at
            s.add(rating)
        elif rating:
            s.delete(rating)
        for model, on in ((Like, bool(m.get("l"))), (Watched, bool(m.get("w")) or isinstance(r, int))):
            row = s.get(model, (profile_id, ch.key))
            if on and not row:
                s.add(model(profile_id=profile_id, title_id=ch.key, updated_at=ch.updated_at))
            elif not on and row:
                s.delete(row)
    elif ch.entity == "kv" and ch.key == "order":
        s.exec(delete(Ranking).where(col(Ranking.profile_id) == profile_id))
        order = ch.value if isinstance(ch.value, list) and not ch.deleted else []
        seen: set[str] = set()
        for i, tid in enumerate(x for x in order if isinstance(x, str)):
            if tid not in seen:
                seen.add(tid)
                s.add(Ranking(profile_id=profile_id, title_id=tid, position=i))
    elif ch.entity == "title" and not ch.deleted and isinstance(ch.value, dict):
        v = ch.value
        t = s.get(Title, ch.key) or Title(id=ch.key, title=str(v.get("t") or ch.key))
        t.title = str(v.get("t") or t.title)
        t.year = v.get("y") if isinstance(v.get("y"), int) else t.year
        t.kind = "tv" if v.get("k") == "tv" else t.kind
        t.director = str(v.get("d") or t.director or "")
        t.tmdb_id = v.get("tm") if isinstance(v.get("tm"), int) else t.tmdb_id
        t.updated_at = now_ms()
        s.add(t)
    elif (
        ch.entity == "poster" and not ch.deleted and isinstance(ch.value, dict) and isinstance(ch.value.get("tm"), int)
    ):
        v = ch.value
        t = s.get(Title, ch.key)
        if t:
            t.tmdb_id = v["tm"]
            t.kind = "tv" if v.get("k") == "tv" else t.kind
            t.meta = {**(t.meta or {}), **{k: v[k] for k in ("g", "va", "ov", "pp") if k in v}}
            s.add(t)


def _apply_duel(s: Session, profile_id: str, ch: Change) -> bool:
    v = ch.value if isinstance(ch.value, dict) else {}
    w, lo = v.get("w"), v.get("l")
    if ch.deleted or not isinstance(w, str) or not isinstance(lo, str) or w == lo:
        return False
    if s.get(Duel, ch.key):
        return False
    derived = bool(v.get("derived"))
    s.add(
        Duel(
            id=ch.key,
            profile_id=profile_id,
            winner_id=w,
            loser_id=lo,
            created_at=int(v.get("at") or ch.updated_at),
            derived=derived,
            source=str(v.get("source") or ("derived" if derived else "duel"))[:20],
        )
    )
    return True


def apply_sync(s: Session, data: SyncIn) -> SyncOut:
    accepted = stale = 0
    for ch in data.changes:
        if ch.entity == "duel":
            if not _apply_duel(s, data.profile_id, ch):
                stale += 1
                continue
        else:
            cur = s.get(SyncRecord, (data.profile_id, ch.entity, ch.key))
            if cur and not newer(ch.updated_at, data.client_id, cur):
                stale += 1
                continue
            _project(s, data.profile_id, ch)
        log = ChangeLog(
            profile_id=data.profile_id,
            entity=ch.entity,
            key=ch.key,
            value=ch.value,
            deleted=ch.deleted,
            updated_at=ch.updated_at,
            client_id=data.client_id,
        )
        s.add(log)
        s.flush()
        rec = s.get(SyncRecord, (data.profile_id, ch.entity, ch.key)) or SyncRecord(
            profile_id=data.profile_id, entity=ch.entity, key=ch.key, updated_at=ch.updated_at
        )
        rec.value, rec.deleted, rec.updated_at, rec.client_id, rec.seq = (
            ch.value,
            ch.deleted,
            ch.updated_at,
            data.client_id,
            log.seq or 0,
        )
        s.add(rec)
        accepted += 1
    s.commit()
    return SyncOut(
        accepted=accepted,
        stale=stale,
        changes=pull(s, data.profile_id, data.since, data.client_id),
        cursor=cursor(s, data.profile_id),
    )


def cursor(s: Session, profile_id: str) -> int:
    rows = s.exec(
        select(ChangeLog.seq).where(ChangeLog.profile_id == profile_id).order_by(col(ChangeLog.seq).desc()).limit(1)
    )
    return rows.first() or 0


def pull(s: Session, profile_id: str, since: int, exclude_client: str | None = None) -> list[ChangeOut]:
    """Current versions of every record changed after `since` (one per record, newest), excluding the caller's own."""
    q = select(SyncRecord).where(SyncRecord.profile_id == profile_id, SyncRecord.seq > since)
    out = []
    for r in s.exec(q.order_by(col(SyncRecord.seq))):
        if exclude_client and r.client_id == exclude_client:
            continue
        out.append(
            ChangeOut(
                entity=r.entity,
                key=r.key,
                value=r.value,
                deleted=r.deleted,
                updated_at=r.updated_at,
                seq=r.seq,
                client_id=r.client_id,
            )
        )
    return out
