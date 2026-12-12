"""Letterboxd import: parse an export (ZIP or its CSVs) and match each film to TMDB.

Letterboxd's export has ratings.csv, watched.csv, likes/films.csv, diary.csv (and more), all with
`Date, Name, Year, Letterboxd URI` (+ `Rating` for ratings/diary, in half stars 0.5–5). We merge them into one row per
film (keyed by URI, else name + year): latest rating, liked, watched.

Matching uses TMDB's movie search through the proxy:
  1. search with the release year, 2. without the year, 3. with the part before a colon/dash.
Candidates are scored on normalised-title similarity (TMDB title and original title; accents, punctuation, '&' and
leading articles normalised; roman numerals and digit spellings unified) and year distance, with a small popularity
tie-break. Confidence combines the best score and its margin over the runner-up (where a large vote-count gap
widens the margin); below CONFIDENT the film goes to
the review screen with the alternatives.
"""

from __future__ import annotations

import csv
import difflib
import io
import math
import re
import unicodedata
import zipfile
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass, field

CONFIDENT = 0.75
ROMAN = {"ii": "2", "iii": "3", "iv": "4", "v": "5", "vi": "6", "vii": "7", "viii": "8", "ix": "9", "x": "10"}
WORDS = {"one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "seven": "7", "ten": "10"}
ARTICLES = ("the ", "a ", "an ", "le ", "la ", "les ", "el ", "il ", "der ", "die ", "das ")


# ---------------- parsing ----------------
@dataclass
class LbFilm:
    name: str
    year: int | None
    uri: str = ""
    rating: float | None = None  # stars, 0.5–5
    liked: bool = False
    watched: bool = False
    watched_date: str = ""

    @property
    def key(self) -> str:
        # not the URI: diary.csv links to the diary entry, the other files to the film
        return f"{unicodedata.normalize('NFC', self.name).casefold()}|{self.year or ''}"


def _year(s: str | None) -> int | None:
    m = re.search(r"\d{4}", s or "")
    y = int(m.group()) if m else None
    return y if y and 1870 <= y <= 2100 else None


def _rating(s: str | None) -> float | None:
    try:
        r = float((s or "").strip().replace(",", "."))
    except ValueError:
        return None
    return r if 0.5 <= r <= 5 and abs(r * 2 - round(r * 2)) < 1e-9 else None


def _rows(text: str) -> list[dict[str, str]]:
    text = text.lstrip("﻿")
    return [{(k or "").strip(): (v or "").strip() for k, v in row.items()} for row in csv.DictReader(io.StringIO(text))]


def parse_files(files: dict[str, bytes]) -> list[LbFilm]:
    """files: name → content. Accepts a whole export ZIP and/or individual CSVs."""
    texts: dict[str, str] = {}
    for name, data in files.items():
        if name.lower().endswith(".zip") or data[:2] == b"PK":
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                for info in z.infolist():
                    if info.filename.lower().endswith(".csv"):
                        texts[info.filename.lower()] = z.read(info).decode("utf-8", errors="replace")
        else:
            texts[name.lower()] = data.decode("utf-8", errors="replace")

    films: dict[str, LbFilm] = {}

    def get(row: dict[str, str]) -> LbFilm | None:
        name = row.get("Name", "")
        if not name:
            return None
        f = LbFilm(
            name=unicodedata.normalize("NFC", name), year=_year(row.get("Year")), uri=row.get("Letterboxd URI", "")
        )
        return films.setdefault(f.key, f)

    def kind(path: str) -> str:
        base = path.rsplit("/", 1)[-1]
        # likes/films.csv; uploaded on its own the folder is lost, but no other export file is called films.csv
        if base == "films.csv" and ("likes" in path or "/" not in path):
            return "likes"
        return base.removesuffix(".csv")

    # diary first (oldest → newest), then ratings.csv, which holds each film's current rating
    for path in sorted(texts, key=lambda p: {"diary": 0, "watched": 1, "likes": 2, "ratings": 3}.get(kind(p), 9)):
        k = kind(path)
        if k not in {"diary", "watched", "likes", "ratings"}:
            continue
        rows = _rows(texts[path])
        if k == "diary":
            rows.sort(key=lambda r: r.get("Watched Date") or r.get("Date") or "")
        for row in rows:
            f = get(row)
            if f is None:
                continue
            if k in ("watched", "diary", "ratings"):
                f.watched = True
                f.watched_date = max(f.watched_date, row.get("Watched Date") or row.get("Date") or "")
            if k == "likes":
                f.liked = True
            if k in ("ratings", "diary") and (r := _rating(row.get("Rating"))) is not None:
                f.rating = r
    return list(films.values())


# ---------------- matching ----------------
def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", (s or "").lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.replace("&", " and ").replace("½", " 1/2")
    s = re.sub(r"[·•*'’`]", "", s)
    s = re.sub(r"[^a-z0-9/ ]+", " ", s)
    words = [ROMAN.get(w, WORDS.get(w, w)) for w in s.split()]
    return " ".join(words)


def strip_article(s: str) -> str:
    for a in ARTICLES:
        if s.startswith(a):
            return s[len(a) :]
    return s


def title_sim(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    na, nb = norm(a), norm(b)
    if na == nb:
        return 1.0
    sa, sb = strip_article(na), strip_article(nb)
    if sa == sb or sa.replace(" ", "") == sb.replace(" ", ""):
        return 0.97
    # a sequel number on one side only ("Toy Story" vs "Toy Story 3") is a different film
    if re.fullmatch(re.escape(sa) + r" \d{1,2}", sb) or re.fullmatch(re.escape(sb) + r" \d{1,2}", sa):
        return 0.75
    r = difflib.SequenceMatcher(None, sa, sb).ratio()
    # a subtitle on one side only ("Birdman" vs "Birdman or (The Unexpected Virtue of Ignorance)")
    if sb.startswith(sa + " ") or sa.startswith(sb + " "):
        r = max(r, 0.85)
    return r


@dataclass
class Candidate:
    tmdb_id: int
    title: str
    original_title: str
    year: int | None
    poster_path: str | None
    score: float
    popularity: float = 0.0
    votes: int = 0


@dataclass
class Match:
    film: LbFilm
    best: Candidate | None
    confidence: float
    alternatives: list[Candidate] = field(default_factory=list)

    @property
    def needs_review(self) -> bool:
        return self.best is None or self.confidence < CONFIDENT

    def to_json(self) -> dict:
        return {
            "film": asdict(self.film),
            "best": asdict(self.best) if self.best else None,
            "confidence": round(self.confidence, 3),
            "needs_review": self.needs_review,
            "alternatives": [asdict(c) for c in self.alternatives],
        }


def score_candidate(f: LbFilm, r: dict) -> Candidate:
    year = _year(r.get("release_date"))
    sim = max(title_sim(f.name, r.get("title", "")), title_sim(f.name, r.get("original_title", "")))
    s = sim
    if f.year and year:
        d = abs(f.year - year)
        s -= 0.0 if d == 0 else 0.08 if d == 1 else 0.25 + 0.03 * min(d, 20)
    elif f.year or year:
        s -= 0.1
    pop = math.log1p(float(r.get("vote_count") or 0))
    s += 0.01 * min(pop, 10) / 10
    return Candidate(
        r["id"],
        r.get("title", ""),
        r.get("original_title", ""),
        year,
        r.get("poster_path"),
        s,
        float(r.get("popularity") or 0),
        int(r.get("vote_count") or 0),
    )


Search = Callable[[dict[str, str]], Awaitable[list[dict]]]


def queries(f: LbFilm) -> list[dict[str, str]]:
    q = [{"query": f.name, "primary_release_year": str(f.year)}] if f.year else []
    q.append({"query": f.name})
    head = re.split(r"\s*[:–—-]\s+", f.name)[0]
    if head != f.name and len(head) >= 3:
        q.append({"query": head})
    return q


async def match_film(f: LbFilm, search: Search) -> Match:
    seen: dict[int, Candidate] = {}
    for params in queries(f):
        for r in (await search(params))[:20]:
            if "id" in r and r["id"] not in seen:
                seen[r["id"]] = score_candidate(f, r)
        top = sorted(seen.values(), key=lambda c: -c.score)
        if top and top[0].score >= 0.95 and (len(top) == 1 or top[0].score - top[1].score >= 0.08):
            break  # confident already: skip the broader searches
    ranked = sorted(seen.values(), key=lambda c: -c.score)
    if not ranked or ranked[0].score < 0.5:
        return Match(f, None, 0.0, ranked[:4])
    best = ranked[0]
    if len(ranked) > 1:
        # an exact tie with an obscure namesake (a 3-vote short called "Crash", 2004) is settled by votes
        vote_gap = math.log10((best.votes + 1) / (ranked[1].votes + 1)) / 2
        margin = best.score - ranked[1].score + 0.15 * min(max(vote_gap, 0.0), 1.0)
    else:
        margin = 0.3
    confidence = max(0.0, min(1.0, 0.65 * min(best.score, 1.0) + 0.35 * min(margin / 0.3, 1.0) * min(best.score, 1.0)))
    return Match(f, best, confidence, ranked[1:4])


def implied_comparisons(rated: list[tuple[str, float]], per_level: int = 2) -> list[tuple[str, str]]:
    """Comparisons implied by star ratings, O(n): each film beats `per_level` films from each of the next two lower
    rating levels (deterministic picks), so the model learns from a Letterboxd history immediately."""
    levels: dict[float, list[str]] = {}
    for tid, r in rated:
        levels.setdefault(r, []).append(tid)
    order = sorted(levels, reverse=True)
    out: list[tuple[str, str]] = []
    for i, lv in enumerate(order):
        for lower in order[i + 1 : i + 3]:
            losers = sorted(levels[lower])
            for j, w in enumerate(sorted(levels[lv])):
                for k in range(min(per_level, len(losers))):
                    out.append((w, losers[(j + k) % len(losers)]))
    return out
