"""Content features per title.

    genres        multi-hot over TMDB's 27 film + TV genres
    decade        one-hot, 1920s … 2020s
    numbers       standardised log runtime, log popularity, vote average, log vote count (+ missing flags)
    kind          1 for TV
    people        top cast + directors/writers/creators, feature-hashed into 64 signed buckets
    keywords      TMDB keyword ids, feature-hashed into 64 signed buckets
    story         384-d all-MiniLM-L6-v2 embedding of the overview (CPU, cached to disk)

Feature hashing keeps the vector a fixed size whatever people/keywords appear; signed hashing keeps collisions
unbiased. The standardisation constants are fixed from the catalogue so features are stable across users.
"""

from __future__ import annotations

import hashlib
import json
import zlib
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parent / "fixtures"
CACHE_DIR = ROOT / "data" / "cache" / "embeddings"

GENRES: dict[int, str] = {
    28: "Action",
    12: "Adventure",
    16: "Animation",
    35: "Comedy",
    80: "Crime",
    99: "Documentary",
    18: "Drama",
    10751: "Family",
    14: "Fantasy",
    36: "History",
    27: "Horror",
    10402: "Music",
    9648: "Mystery",
    10749: "Romance",
    878: "Science Fiction",
    10770: "TV Movie",
    53: "Thriller",
    10752: "War",
    37: "Western",
    10759: "Action & Adventure",
    10762: "Kids",
    10763: "News",
    10764: "Reality",
    10765: "Sci-Fi & Fantasy",
    10766: "Soap",
    10767: "Talk",
    10768: "War & Politics",
}
GENRE_IDS = list(GENRES)
DECADES = list(range(1920, 2030, 10))
HASH_BUCKETS = 64
EMB_DIM = 384
EMB_SCALE = 1.0


@dataclass
class TitleMeta:
    id: str
    title: str = ""
    year: int | None = None
    kind: str = "movie"
    genres: list[int] = field(default_factory=list)
    runtime: float | None = None
    popularity: float | None = None
    vote_average: float | None = None
    vote_count: int | None = None
    people: list[int] = field(default_factory=list)
    keywords: list[int] = field(default_factory=list)
    overview: str = ""
    tmdb_id: int | None = None

    @classmethod
    def from_catalog(cls, d: dict) -> TitleMeta:
        return cls(
            id=d["id"],
            title=d["t"],
            year=d["y"],
            kind=d["k"],
            genres=d["g"],
            runtime=d.get("runtime"),
            popularity=d.get("pop"),
            vote_average=d.get("va"),
            vote_count=d.get("vc"),
            people=list(d.get("cast", [])) + list(d.get("crew", [])),
            keywords=d.get("kw", []),
            tmdb_id=d.get("tm"),
        )


@lru_cache(maxsize=1)
def load_catalog() -> tuple[list[TitleMeta], np.ndarray]:
    """The fixed catalogue (facts only) and its int8-quantised overview embeddings, as float32 unit vectors."""
    rows = json.loads((FIXTURES / "catalog.json").read_text(encoding="utf-8"))
    emb = np.load(FIXTURES / "catalog_emb.npy").astype(np.float32) / 127.0
    norms = np.linalg.norm(emb, axis=1, keepdims=True)
    emb = np.where(norms > 0, emb / np.maximum(norms, 1e-9), 0.0).astype(np.float32)
    return [TitleMeta.from_catalog(r) for r in rows], emb


class Embedder:
    """MiniLM sentence embeddings with a disk cache. Falls back to zeros if the model can't be loaded."""

    def __init__(self, cache_dir: Path = CACHE_DIR, model_name: str = "sentence-transformers/all-MiniLM-L6-v2"):
        self.cache_dir, self.model_name = cache_dir, model_name
        self._model = None
        self._failed = False
        self._mem: dict[str, np.ndarray] = {}

    def _key(self, text: str) -> str:
        return hashlib.sha1(text.encode("utf-8")).hexdigest()

    def _load_model(self):
        if self._model is None and not self._failed:
            try:
                from sentence_transformers import SentenceTransformer

                self._model = SentenceTransformer(self.model_name, device="cpu")
            except Exception:  # offline, not installed, …: features degrade to zeros
                self._failed = True
        return self._model

    def embed(self, texts: list[str]) -> np.ndarray:
        out = np.zeros((len(texts), EMB_DIM), dtype=np.float32)
        todo: list[int] = []
        for i, t in enumerate(texts):
            if not t:
                continue
            k = self._key(t)
            if k in self._mem:
                out[i] = self._mem[k]
                continue
            f = self.cache_dir / f"{k}.npy"
            if f.exists():
                self._mem[k] = out[i] = np.load(f)
            else:
                todo.append(i)
        if todo and (m := self._load_model()) is not None:
            vecs = m.encode([texts[i] for i in todo], batch_size=64, normalize_embeddings=True, show_progress_bar=False)
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            for i, v in zip(todo, vecs, strict=True):
                v = np.asarray(v, dtype=np.float32)
                k = self._key(texts[i])
                np.save(self.cache_dir / f"{k}.npy", v)
                self._mem[k] = out[i] = v
        return out


def _hash_into(ids: list[int], prefix: str, buckets: int) -> np.ndarray:
    v = np.zeros(buckets, dtype=np.float32)
    for x in ids:
        h = zlib.crc32(f"{prefix}:{x}".encode())
        v[h % buckets] += 1.0 if (h >> 16) & 1 else -1.0
    n = np.linalg.norm(v)
    return v / n if n else v


@dataclass
class Stats:
    """Standardisation constants (mean, sd) for the numeric features."""

    runtime: tuple[float, float] = (4.7, 0.3)
    popularity: tuple[float, float] = (3.0, 1.0)
    vote_average: tuple[float, float] = (7.0, 0.8)
    vote_count: tuple[float, float] = (8.0, 1.5)

    @classmethod
    def from_titles(cls, titles: list[TitleMeta]) -> Stats:
        def ms(vals: list[float]) -> tuple[float, float]:
            a = np.asarray(vals, dtype=np.float64)
            return (float(a.mean()), float(a.std() or 1.0)) if len(a) else (0.0, 1.0)

        return cls(
            runtime=ms([np.log1p(t.runtime) for t in titles if t.runtime]),
            popularity=ms([np.log1p(t.popularity) for t in titles if t.popularity]),
            vote_average=ms([t.vote_average for t in titles if t.vote_average and (t.vote_count or 0) >= 10]),
            vote_count=ms([np.log1p(t.vote_count) for t in titles if t.vote_count]),
        )


class FeatureBuilder:
    """Turns TitleMeta into fixed-length vectors and names each dimension group (for explanations)."""

    def __init__(self, stats: Stats | None = None, embedder: Embedder | None = None):
        cat, _ = load_catalog()
        self.stats = stats or Stats.from_titles(cat)
        self.embedder = embedder or Embedder()
        self.groups: list[tuple[str, slice]] = []
        names: list[str] = []
        for gid in GENRE_IDS:
            names.append(f"genre:{GENRES[gid]}")
        for d in DECADES:
            names.append(f"decade:{d}s")
        names += ["runtime", "runtime?", "popularity", "rating", "rating?", "votes", "tv"]
        names += [f"people:{i}" for i in range(HASH_BUCKETS)] + [f"keywords:{i}" for i in range(HASH_BUCKETS)]
        names += [f"story:{i}" for i in range(EMB_DIM)]
        self.names = names
        self.dim = len(names)
        self.story = slice(self.dim - EMB_DIM, self.dim)

    def _numeric(self, t: TitleMeta) -> list[float]:
        s = self.stats

        def z(x: float | None, mv: tuple[float, float]) -> float:
            # standardise, then squash smoothly into (-2, 2): unchanged near average, but an outlier (a film with
            # very few votes, say) can't swamp the genre signal when the model extrapolates
            return 0.0 if x is None else float(2.0 * np.tanh((x - mv[0]) / mv[1] / 2.0))

        rt = np.log1p(t.runtime) if t.runtime else None
        pop = np.log1p(t.popularity) if t.popularity else None
        va = t.vote_average if t.vote_average and (t.vote_count or 0) >= 10 else None
        vc = np.log1p(t.vote_count) if t.vote_count else None
        return [
            z(rt, s.runtime),
            1.0 if rt is None else 0.0,
            z(pop, s.popularity),
            z(va, s.vote_average),
            1.0 if va is None else 0.0,
            z(vc, s.vote_count),
            1.0 if t.kind == "tv" else 0.0,
        ]

    def vector(self, t: TitleMeta, emb: np.ndarray | None = None) -> np.ndarray:
        g = np.zeros(len(GENRE_IDS), dtype=np.float32)
        for gid in t.genres:
            if gid in GENRES:
                g[GENRE_IDS.index(gid)] = 1.0
        d = np.zeros(len(DECADES), dtype=np.float32)
        if t.year:
            d[min(max((t.year // 10) * 10, 1920), 2020) // 10 - 192] = 1.0
        e = emb if emb is not None else self.embedder.embed([t.overview])[0]
        return np.concatenate(
            [
                g,
                d,
                np.asarray(self._numeric(t), dtype=np.float32),
                _hash_into(t.people, "p", HASH_BUCKETS),
                _hash_into(t.keywords, "k", HASH_BUCKETS),
                EMB_SCALE * np.asarray(e, dtype=np.float32),
            ]
        )

    def matrix(self, titles: list[TitleMeta], embeddings: np.ndarray | None = None) -> np.ndarray:
        if embeddings is None:
            embeddings = self.embedder.embed([t.overview for t in titles])
        return (
            np.stack([self.vector(t, embeddings[i]) for i, t in enumerate(titles)])
            if titles
            else np.zeros((0, self.dim))
        )

    def group_of(self, j: int) -> str:
        n = self.names[j]
        if n.startswith(("people:", "keywords:", "story:")):
            return {"people": "people you like", "keywords": "themes you like", "story": "stories like it"}[
                n.split(":")[0]
            ]
        if n in ("runtime?", "rating?"):
            return ""
        return n.split(":", 1)[1] if ":" in n else n


@lru_cache(maxsize=1)
def catalog_features() -> tuple[list[TitleMeta], np.ndarray, FeatureBuilder]:
    """Feature matrix for the fixed catalogue (no network, no model download)."""
    titles, emb = load_catalog()
    fb = FeatureBuilder(embedder=Embedder())
    return titles, fb.matrix(titles, emb), fb
