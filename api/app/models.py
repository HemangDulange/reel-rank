"""SQLite tables (SQLModel).

Sync is record-based: every client record (a title's stars/like/watch/note, a custom title, the ranking order, a poster
pick, a duel) is a SyncRecord keyed by (profile, entity, key) with last-write-wins on `updated_at`. Every accepted
write is also appended to ChangeLog, whose autoincrement `seq` is the pull cursor. Ratings, likes and rankings are
projections kept up to date from the records so the model and the API can query them directly.
"""

from __future__ import annotations

from datetime import UTC, datetime

from sqlmodel import JSON, Column, Field, SQLModel


def now_ms() -> int:
    return int(datetime.now(UTC).timestamp() * 1000)


class Profile(SQLModel, table=True):
    id: str = Field(primary_key=True)
    name: str
    created_at: int = Field(default_factory=now_ms)


class Title(SQLModel, table=True):
    """Shared title catalogue (app id like 'the-godfather-1972') with TMDB metadata cache."""

    id: str = Field(primary_key=True)
    title: str
    year: int | None = None
    kind: str = "movie"  # movie | tv
    director: str = ""
    tmdb_id: int | None = Field(default=None, index=True)
    imdb_id: str | None = Field(default=None, index=True)
    meta: dict = Field(default_factory=dict, sa_column=Column(JSON))  # genres, overview, popularity, …
    updated_at: int = Field(default_factory=now_ms)


class Duel(SQLModel, table=True):
    """One comparison: winner_id was preferred over loser_id. Every duel is kept: it is the training data."""

    id: str = Field(primary_key=True)  # client-generated uuid, or a deterministic id for derived duels
    profile_id: str = Field(index=True, foreign_key="profile.id")
    winner_id: str
    loser_id: str
    created_at: int = Field(default_factory=now_ms, index=True)
    derived: bool = False  # implied by an imported ranking rather than asked
    source: str = "duel"  # duel | derived | stars | letterboxd


class Rating(SQLModel, table=True):
    profile_id: str = Field(primary_key=True, foreign_key="profile.id")
    title_id: str = Field(primary_key=True)
    stars: int  # half stars, 1..10
    updated_at: int = Field(default_factory=now_ms)


class Like(SQLModel, table=True):
    profile_id: str = Field(primary_key=True, foreign_key="profile.id")
    title_id: str = Field(primary_key=True)
    updated_at: int = Field(default_factory=now_ms)


class Watched(SQLModel, table=True):
    profile_id: str = Field(primary_key=True, foreign_key="profile.id")
    title_id: str = Field(primary_key=True)
    updated_at: int = Field(default_factory=now_ms)


class Ranking(SQLModel, table=True):
    """Position of a title in the profile's (single, mixed-kind) order; per-kind ranks are computed on read."""

    profile_id: str = Field(primary_key=True, foreign_key="profile.id")
    title_id: str = Field(primary_key=True)
    position: int


class SyncRecord(SQLModel, table=True):
    profile_id: str = Field(primary_key=True, foreign_key="profile.id")
    entity: str = Field(primary_key=True)  # meta | title | kv | poster | hidden | duel
    key: str = Field(primary_key=True)
    value: dict | list | str | int | None = Field(default=None, sa_column=Column(JSON))
    deleted: bool = False
    updated_at: int
    client_id: str = ""
    seq: int = 0  # ChangeLog seq of the write that produced this version


class ChangeLog(SQLModel, table=True):
    seq: int | None = Field(default=None, primary_key=True)
    profile_id: str = Field(index=True, foreign_key="profile.id")
    entity: str
    key: str
    value: dict | list | str | int | None = Field(default=None, sa_column=Column(JSON))
    deleted: bool = False
    updated_at: int
    client_id: str = ""
    received_at: int = Field(default_factory=now_ms)


class TmdbCache(SQLModel, table=True):
    key: str = Field(primary_key=True)  # path?sorted-params (no api key)
    status: int
    body: dict | list = Field(sa_column=Column(JSON))
    fetched_at: float  # unix seconds
