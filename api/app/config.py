"""Settings from the environment (and .env). The TMDB key is only ever read here."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]


@dataclass
class Settings:
    tmdb_api_key: str = ""
    database_url: str = ""
    tmdb_base: str = "https://api.themoviedb.org/3/"
    # token bucket: TMDB allows ~50 req/s; stay well under it
    rate_per_sec: float = 20.0
    burst: int = 20
    max_wait: float = 5.0  # seconds a request may wait for a token before getting a 429
    retries: int = 3
    backoff_base: float = 0.5
    timeout: float = 10.0
    # cache lifetimes per kind of TMDB path (seconds)
    ttl: dict[str, int] = field(
        default_factory=lambda: {
            "search": 24 * 3600,
            "details": 7 * 24 * 3600,
            "recommendations": 3 * 24 * 3600,
            "lists": 6 * 3600,
            "external_ids": 30 * 24 * 3600,
            "other": 24 * 3600,
        }
    )
    imdb_dir: Path = field(default_factory=lambda: ROOT / "data" / "cache" / "imdb")
    cors_origins: list[str] = field(default_factory=lambda: ["http://localhost:5173", "http://127.0.0.1:5173"])

    @classmethod
    def from_env(cls) -> Settings:
        load_dotenv(ROOT / ".env", override=False)
        db = os.environ.get("DATABASE_URL") or f"sqlite:///{ROOT / 'data' / 'reelrank.db'}"
        s = cls(tmdb_api_key=os.environ.get("TMDB_API_KEY", "").strip(), database_url=db)
        if os.environ.get("IMDB_DIR"):
            s.imdb_dir = Path(os.environ["IMDB_DIR"])
        if os.environ.get("CORS_ORIGINS"):
            s.cors_origins = [o.strip() for o in os.environ["CORS_ORIGINS"].split(",") if o.strip()]
        return s
