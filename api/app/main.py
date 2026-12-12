"""Reel Rank API.

Run: uvicorn api.app.asgi:app --port 8000   (or `make dev-api`)
"""

import base64
import binascii
import re
import uuid
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy.engine import Engine
from sqlmodel import Session, col, select

from . import letterboxd, tv
from .config import Settings
from .db import make_engine, session_dep
from .model_service import ModelService
from .models import Duel, Like, Profile, Ranking, Rating, Title, Watched, now_ms
from .sync import SyncIn, SyncOut, apply_sync
from .tmdb_proxy import TmdbClient, make_router

VERSION = "2.0.0"


class ProfileIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    id: str | None = Field(default=None, pattern=r"^[a-z0-9-]{1,40}$")


class TitleIn(BaseModel):
    id: str = Field(min_length=1, max_length=300)
    title: str = Field(min_length=1, max_length=300)
    year: int | None = None
    kind: str = Field(default="movie", pattern="^(movie|tv)$")
    director: str = ""
    tmdb_id: int | None = None
    meta: dict = Field(default_factory=dict)


class DuelIn(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()), max_length=300)
    winner_id: str = Field(min_length=1, max_length=300)
    loser_id: str = Field(min_length=1, max_length=300)
    created_at: int | None = None
    derived: bool = False
    source: str = Field(default="duel", pattern="^(duel|derived|stars|letterboxd)$")


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40] or "profile"


class PredictIn(BaseModel):
    profile_id: str
    title_ids: list[str] = Field(min_length=1, max_length=2000)
    pool: list[str] | None = Field(default=None, max_length=5000)


class LetterboxdIn(BaseModel):
    files: dict[str, str] = Field(min_length=1, max_length=20)  # file name → base64 content (ZIP or CSV)
    match: bool = True


class TasteIn(BaseModel):
    a: dict
    b: dict


MAX_IMPORT_BYTES = 20_000_000
MAX_IMPORT_FILMS = 5000


def create_app(
    settings: Settings | None = None,
    engine: Engine | None = None,
    tmdb: TmdbClient | None = None,
    model: ModelService | None = None,
) -> FastAPI:
    settings = settings or Settings.from_env()
    engine = engine or make_engine(settings.database_url)
    client = tmdb or TmdbClient(settings, engine)
    holder: dict[str, ModelService] = {"m": model} if model else {}

    def model_service() -> ModelService:  # built on first use (loads the catalogue features)
        if "m" not in holder:
            holder["m"] = ModelService()
        return holder["m"]

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        yield
        await client.aclose()

    app = FastAPI(title="Reel Rank API", version=VERSION, lifespan=lifespan)
    app.state.engine, app.state.settings, app.state.tmdb = engine, settings, client
    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_methods=["*"], allow_headers=["*"])
    SessionDep = Annotated[Session, Depends(session_dep(engine))]

    def profile_or_404(s: Session, pid: str) -> Profile:
        p = s.get(Profile, pid)
        if not p:
            raise HTTPException(404, "No such profile.")
        return p

    @app.get("/api/health")
    def health():
        return {"ok": True, "version": VERSION, "tmdb": client.configured}

    # ---------------- profiles (local, no passwords) ----------------
    @app.get("/api/profiles")
    def list_profiles(s: SessionDep) -> list[Profile]:
        return list(s.exec(select(Profile).order_by(col(Profile.created_at))))

    @app.post("/api/profiles", status_code=201)
    def create_profile(body: ProfileIn, s: SessionDep) -> Profile:
        pid = body.id or slugify(body.name)
        base, n = pid, 2
        while s.get(Profile, pid):
            if body.id:
                raise HTTPException(409, "That profile id is taken.")
            pid, n = f"{base}-{n}", n + 1
        p = Profile(id=pid, name=body.name.strip())
        s.add(p)
        s.commit()
        s.refresh(p)
        return p

    @app.get("/api/profiles/{pid}")
    def get_profile(pid: str, s: SessionDep):
        p = profile_or_404(s, pid)
        count = lambda m: len(s.exec(select(m).where(m.profile_id == pid)).all())  # noqa: E731
        return {
            **p.model_dump(),
            "duels": count(Duel),
            "ratings": count(Rating),
            "likes": count(Like),
            "ranked": count(Ranking),
        }

    # ---------------- titles ----------------
    @app.post("/api/titles")
    def upsert_titles(body: list[TitleIn], s: SessionDep):
        if len(body) > 5000:
            raise HTTPException(413, "At most 5000 titles per request.")
        for t in body:
            row = s.get(Title, t.id) or Title(id=t.id, title=t.title)
            row.title, row.kind = t.title, t.kind
            row.year = t.year if t.year is not None else row.year
            row.director = t.director or row.director
            row.tmdb_id = t.tmdb_id if t.tmdb_id is not None else row.tmdb_id
            row.meta = {**(row.meta or {}), **t.meta}
            row.updated_at = now_ms()
            s.add(row)
        s.commit()
        return {"upserted": len(body)}

    @app.get("/api/titles/{tid}")
    def get_title(tid: str, s: SessionDep) -> Title:
        t = s.get(Title, tid)
        if not t:
            raise HTTPException(404, "No such title.")
        return t

    # ---------------- duels ----------------
    @app.post("/api/profiles/{pid}/duels", status_code=201)
    def add_duels(pid: str, body: list[DuelIn], s: SessionDep):
        profile_or_404(s, pid)
        added = 0
        for d in body:
            if d.winner_id == d.loser_id:
                raise HTTPException(422, "A title cannot beat itself.")
            if s.get(Duel, d.id):
                continue
            s.add(
                Duel(
                    id=d.id,
                    profile_id=pid,
                    winner_id=d.winner_id,
                    loser_id=d.loser_id,
                    created_at=d.created_at or now_ms(),
                    derived=d.derived,
                    source="derived" if d.derived else d.source,
                )
            )
            added += 1
        s.commit()
        return {"added": added, "duplicates": len(body) - added}

    @app.get("/api/profiles/{pid}/duels")
    def list_duels(
        pid: str, s: SessionDep, derived: bool | None = None, limit: int = Query(10000, le=100000)
    ) -> list[Duel]:
        profile_or_404(s, pid)
        q = select(Duel).where(Duel.profile_id == pid)
        if derived is not None:
            q = q.where(Duel.derived == derived)
        return list(s.exec(q.order_by(col(Duel.created_at)).limit(limit)))

    # ---------------- ratings, likes, rankings (projections of synced records) ----------------
    @app.get("/api/profiles/{pid}/ratings")
    def ratings(pid: str, s: SessionDep):
        profile_or_404(s, pid)
        return {r.title_id: r.stars for r in s.exec(select(Rating).where(Rating.profile_id == pid))}

    @app.get("/api/profiles/{pid}/likes")
    def likes(pid: str, s: SessionDep) -> list[str]:
        profile_or_404(s, pid)
        return [x.title_id for x in s.exec(select(Like).where(Like.profile_id == pid))]

    @app.get("/api/profiles/{pid}/watched")
    def watched(pid: str, s: SessionDep) -> list[str]:
        profile_or_404(s, pid)
        return [x.title_id for x in s.exec(select(Watched).where(Watched.profile_id == pid))]

    @app.get("/api/profiles/{pid}/rankings")
    def rankings(pid: str, s: SessionDep):
        profile_or_404(s, pid)
        rows = s.exec(select(Ranking).where(Ranking.profile_id == pid).order_by(col(Ranking.position))).all()
        kinds = {t.id: t.kind for t in s.exec(select(Title).where(col(Title.id).in_([r.title_id for r in rows])))}
        out: dict[str, list[str]] = {"movie": [], "tv": []}
        for r in rows:
            k = kinds.get(r.title_id) or ("tv" if r.title_id.endswith("-tv") else "movie")
            out[k].append(r.title_id)
        return out

    # ---------------- preference model ----------------
    @app.post("/api/predict")
    def predict(body: PredictIn, s: SessionDep):
        profile_or_404(s, body.profile_id)
        ms = model_service()
        fit = ms.fit(s, body.profile_id)
        if fit is None:
            return {"ready": False, "message": "Rank or rate a few titles first.", "predictions": []}
        ranking = ms.ranking_by_kind(s, body.profile_id)
        wanted = list(dict.fromkeys(body.title_ids + (body.pool or []) + ranking["movie"] + ranking["tv"]))
        sc = ms.score_ids(s, fit, wanted)
        preds = []
        for t in body.title_ids:
            if t not in sc:
                preds.append({"id": t, "score": None})
                continue
            k = ms.kind_of(s, t)
            ranked = [x for x in ranking[k] if x != t and x in sc]
            p = {
                "id": t,
                "score": sc[t],
                "kind": k,
                "rank_position": sum(1 for x in ranked if sc[x] > sc[t]),
                "of": len(ranked),
            }
            if body.pool is not None:
                p["pool_position"] = sum(1 for x in body.pool if x != t and x in sc and sc[x] > sc[t])
            preds.append(p)
        return {
            "ready": True,
            "trained_on": {"duels": fit.n_duels, "ratings": fit.n_ratings, "titles": len(fit.ids)},
            "predictions": preds,
        }

    @app.get("/api/recommendations")
    def recommendations(
        s: SessionDep,
        profile_id: str,
        kind: str = Query("all", pattern="^(all|movie|tv)$"),
        limit: int = Query(24, ge=1, le=100),
        from_year: int = 0,
        exclude: str = "",
    ):
        profile_or_404(s, profile_id)
        items = model_service().recommend(s, profile_id, kind, limit, from_year, {x for x in exclude.split(",") if x})
        return {"ready": bool(items) or model_service().fit(s, profile_id) is not None, "items": items}

    # ---------------- sync ----------------
    @app.post("/api/sync")
    def sync(body: SyncIn, s: SessionDep) -> SyncOut:
        profile_or_404(s, body.profile_id)
        return apply_sync(s, body)

    # ---------------- Letterboxd import ----------------
    @app.post("/api/import/letterboxd")
    async def import_letterboxd(body: LetterboxdIn):
        raw: dict[str, bytes] = {}
        total = 0
        for name, b64 in body.files.items():
            try:
                raw[name] = base64.b64decode(b64, validate=True)
            except (binascii.Error, ValueError):
                raise HTTPException(422, f"{name} isn't valid base64.") from None
            total += len(raw[name])
        if total > MAX_IMPORT_BYTES:
            raise HTTPException(413, "That export is too large (20 MB max).")
        try:
            films = letterboxd.parse_files(raw)
        except Exception:  # noqa: BLE001 - any broken zip/csv is the user's file, not a server error
            raise HTTPException(
                422, "Couldn't read that file. Upload the ZIP from Letterboxd → Settings → Data → Export."
            ) from None
        if not films:
            raise HTTPException(422, "No films found. Expected ratings.csv, watched.csv, likes/films.csv or diary.csv.")
        films = films[:MAX_IMPORT_FILMS]
        tmdb_ok = bool(settings.tmdb_api_key) and body.match

        async def search(params: dict[str, str]) -> list[dict]:
            try:
                up, _ = await client.get("search/movie", {**params, "include_adult": "false"})
            except HTTPException as e:  # retries exhausted / no key upstream
                raise LookupError(e.status_code) from None
            if up.status != 200:
                raise LookupError(up.status)
            return (up.body or {}).get("results", []) if isinstance(up.body, dict) else []

        out, tmdb_failed = [], False
        for f in films:
            if tmdb_ok and not tmdb_failed:
                try:
                    out.append((await letterboxd.match_film(f, search)).to_json())
                    continue
                except LookupError:
                    tmdb_failed = True  # stop calling TMDB, return the rest unmatched
            out.append(letterboxd.Match(f, None, 0.0).to_json())
        stats = {
            "films": len(out),
            "rated": sum(1 for f in films if f.rating is not None),
            "liked": sum(1 for f in films if f.liked),
            "matched": sum(1 for m in out if not m["needs_review"]),
            "review": sum(1 for m in out if m["needs_review"]),
        }
        message = None
        if not tmdb_ok:
            message = "TMDB isn't configured on this server, so films are imported by title and year without posters."
        elif tmdb_failed:
            message = "TMDB stopped responding part-way, so some films are imported by title and year only."
        return {"tmdb": tmdb_ok and not tmdb_failed, "message": message, "stats": stats, "films": out}

    @app.post("/api/import/letterboxd/comparisons")
    def letterboxd_comparisons(body: dict[str, float]):
        """Pairwise comparisons implied by star ratings: {title id: stars} → [[winner, loser], …]."""
        rated = [(k, float(v)) for k, v in body.items() if isinstance(v, int | float) and 0.5 <= v <= 5]
        return {"comparisons": letterboxd.implied_comparisons(rated)}

    # ---------------- taste match ----------------
    @app.post("/api/taste")
    def taste(body: TasteIn):
        from model.taste import ProfileData, taste_match

        try:
            a, b = ProfileData.from_json(body.a), ProfileData.from_json(body.b)
        except (ValueError, TypeError, AttributeError, KeyError) as e:
            raise HTTPException(422, str(e) or "Not a Reel Rank profile file.") from None
        ms = model_service()
        return taste_match(a, b, genres_of=ms.genres_of, watch_together=ms.watch_together(a, b))

    app.include_router(make_router(lambda: client))
    app.include_router(tv.make_router(settings.imdb_dir, lambda: client))
    return app
