"""Letterboxd import: CSV/ZIP parsing edge cases, the matcher, implied comparisons and the endpoints."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import zipfile
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi.testclient import TestClient
from hypothesis import given
from hypothesis import strategies as st

from api.app.letterboxd import CONFIDENT, LbFilm, implied_comparisons, match_film, norm, parse_files, title_sim

from .conftest import FakeTmdb, build
from .lb_index import SimIndex, load_films

HEAD = "Date,Name,Year,Letterboxd URI"


def csv(*rows: str, rating: bool = False) -> bytes:
    return ("\n".join([HEAD + (",Rating" if rating else ""), *rows]) + "\n").encode()


def zipped(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for n, b in files.items():
            z.writestr(n, b)
    return buf.getvalue()


# ---------------- parsing ----------------
def test_parse_zip_merges_all_files():
    data = zipped(
        {
            "ratings.csv": csv(
                "2024-01-02,Parasite,2019,https://boxd.it/a,4.5",
                "2024-01-03,Heat,1995,https://boxd.it/b,3",
                rating=True,
            ),
            "watched.csv": csv("2024-01-01,Parasite,2019,https://boxd.it/a", "2024-02-01,Alien,1979,https://boxd.it/c"),
            "likes/films.csv": csv("2024-01-05,Heat,1995,https://boxd.it/b"),
            "diary.csv": b"Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n"
            b"2024-01-02,Alien,1979,https://boxd.it/x,2,,,2023-12-30\n",
            "reviews.csv": csv("2024-01-02,Ignored,2000,https://boxd.it/z"),
        }
    )
    films = {f.name: f for f in parse_files({"letterboxd-export.zip": data})}
    assert set(films) == {"Parasite", "Heat", "Alien"}
    assert films["Parasite"].rating == 4.5 and films["Parasite"].watched and not films["Parasite"].liked
    assert films["Heat"].liked and films["Heat"].rating == 3
    assert films["Alien"].rating == 2 and films["Alien"].watched_date == "2024-02-01"


def test_ratings_csv_wins_over_older_diary_entries():
    files = {
        "diary.csv": b"Date,Name,Year,Letterboxd URI,Rating,Watched Date\n"
        b"2020-01-01,Heat,1995,u1,2,2020-01-01\n2021-01-01,Heat,1995,u2,3,2021-01-01\n",
        "ratings.csv": csv("2022-01-01,Heat,1995,https://boxd.it/h,4", rating=True),
    }
    (f,) = parse_files(files)
    assert f.rating == 4


def test_half_stars_missing_years_unicode_bom_and_bad_values():
    data = (
        "﻿" + HEAD + ",Rating\n"
        "2024-01-01,Amélie,2001,u1,0.5\n"
        "2024-01-01,Spirited Away,,u2,2.5\n"
        '2024-01-01,"Crouching Tiger, Hidden Dragon",2000,u3,5\n'
        "2024-01-01,기생충,2019,u4,\n"
        "2024-01-01,Broken,abc,u5,7\n"
        "2024-01-01,Weird,1999,u6,2.3\n"
        "2024-01-01,,2000,u7,3\n"
    ).encode()
    films = {f.name: f for f in parse_files({"ratings.csv": data})}
    assert films["Amélie"].rating == 0.5
    assert films["Spirited Away"].year is None and films["Spirited Away"].rating == 2.5
    assert films["Crouching Tiger, Hidden Dragon"].rating == 5
    assert films["기생충"].rating is None and films["기생충"].watched
    assert films["Broken"].year is None and films["Broken"].rating is None  # out-of-range rating dropped
    assert films["Weird"].rating is None  # not a half-star step
    assert "" not in films


def test_nfd_names_are_normalised_and_merge():
    import unicodedata

    nfd = unicodedata.normalize("NFD", "Amélie")
    films = parse_files(
        {"watched.csv": csv(f"2024-01-01,{nfd},2001,"), "likes/films.csv": csv("2024-01-01,Amélie,2001,")}
    )
    assert len(films) == 1 and films[0].liked and films[0].watched


def test_semicolon_free_comma_decimal_rating():
    (f,) = parse_files({"ratings.csv": (b'Date,Name,Year,Letterboxd URI,Rating\n2024-01-01,Heat,1995,u,"3,5"\n')})
    assert f.rating == 3.5


@given(
    st.lists(
        st.tuples(
            st.text(min_size=1, max_size=30).filter(lambda s: s.strip() and "\x00" not in s),
            st.one_of(st.none(), st.integers(1870, 2100)),
            st.sampled_from([None, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]),
        ),
        max_size=20,
    )
)
def test_parse_round_trips_any_titles(rows):
    import csv as pycsv

    buf = io.StringIO()
    w = pycsv.writer(buf)
    w.writerow(["Date", "Name", "Year", "Letterboxd URI", "Rating"])
    for i, (n, y, r) in enumerate(rows):
        w.writerow(["2024-01-01", n, y or "", f"https://boxd.it/{i}", r if r is not None else ""])
    films = parse_files({"ratings.csv": buf.getvalue().encode()})
    keys = {LbFilm(n.strip(), y).key for n, y, _ in rows if n.strip()}
    assert len(films) == len(keys)
    for f in films:
        assert f.rating is None or (0.5 <= f.rating <= 5 and (f.rating * 2) % 1 == 0)


# ---------------- matching ----------------
def test_norm_and_title_similarity():
    assert norm("Amélie") == norm("Amelie")
    assert norm("Rocky II") == norm("Rocky 2")
    assert title_sim("Fast & Furious", "Fast and Furious") == 1.0
    assert title_sim("The Thing", "Thing") >= 0.95
    assert title_sim("Toy Story", "Toy Story 3") == 0.75
    assert title_sim("Heat", "Alien") < 0.5


def run(f: LbFilm, idx: SimIndex):
    return asyncio.run(match_film(f, idx.asearch))


def test_remake_with_year_picks_the_right_version():
    idx = SimIndex.load()
    assert run(LbFilm("Dune", 1984), idx).best.tmdb_id == 841
    assert run(LbFilm("Dune", 2021), idx).best.tmdb_id == 438631
    m = run(LbFilm("A Star Is Born", 1954), idx)
    assert m.best.tmdb_id == 3111 and not m.needs_review


def test_remake_without_year_goes_to_review_with_both_offered():
    m = run(LbFilm("Halloween", None), SimIndex.load())
    assert m.needs_review
    offered = {m.best.tmdb_id, *(c.tmdb_id for c in m.alternatives)}
    assert {948, 2082, 424139} <= offered


def test_original_title_and_off_by_one_year():
    idx = SimIndex.load()
    assert run(LbFilm("Låt den rätte komma in", 2008), idx).best.tmdb_id == 13310
    assert run(LbFilm("기생충", 2019), idx).best.tmdb_id == 496243
    m = run(LbFilm("Drive My Car", 2022), idx)
    assert m.best.tmdb_id == 758866 and not m.needs_review


def test_films_not_on_tmdb_are_never_auto_matched():
    m = run(LbFilm("Parasite Island", 2021), SimIndex.load())
    assert m.needs_review


def test_fixture_precision_at_least_97_percent():
    idx, rows = SimIndex.load(), load_films()
    assert len(rows) == 300
    auto = correct = 0
    for r in rows:
        m = run(LbFilm(r["Name"], r["Year"]), idx)
        if not m.needs_review:
            auto += 1
            correct += m.best.tmdb_id == r["truth"]
            assert r["truth"] is not None, r
    assert correct / auto >= 0.97
    assert auto / sum(1 for r in rows if r["truth"]) >= 0.9  # and most films need no review


def test_confidence_bounds():
    idx = SimIndex.load()
    for r in load_films()[:40]:
        m = run(LbFilm(r["Name"], r["Year"]), idx)
        assert 0 <= m.confidence <= 1
        assert m.needs_review == (m.best is None or m.confidence < CONFIDENT)


# ---------------- implied comparisons ----------------
def test_implied_comparisons_respect_star_order():
    rated = [("a", 5), ("b", 5), ("c", 4), ("d", 3), ("e", 3), ("f", 0.5)]
    stars = dict(rated)
    comps = implied_comparisons(rated)
    assert comps and all(stars[w] > stars[lo] for w, lo in comps)
    assert len(set(comps)) == len(comps)


@given(st.dictionaries(st.text(min_size=1, max_size=5), st.sampled_from([x / 2 for x in range(1, 11)]), max_size=60))
def test_implied_comparisons_linear_size(d):
    comps = implied_comparisons(list(d.items()))
    assert len(comps) <= 4 * len(d)
    assert all(d[w] > d[lo] for w, lo in comps)


# ---------------- endpoints ----------------
def b64(b: bytes) -> str:
    return base64.b64encode(b).decode()


class SimTmdb(FakeTmdb):
    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if self.script:
            return httpx.Response(self.script.pop(0), json={"status_message": "scripted"})
        params = {k: v[0] for k, v in parse_qs(request.url.query.decode()).items()}
        return httpx.Response(200, json={"page": 1, "results": SimIndex.load().search(params)})


@pytest.fixture
def sim_client(clock):
    fake = SimTmdb(fixtures=[])
    app, _ = build(clock, fake)
    with TestClient(app) as c:
        c.fake = fake
        yield c


EXPORT = zipped(
    {
        "ratings.csv": csv(
            "2024-01-02,Dune,2021,u1,4.5",
            "2024-01-03,Halloween,,u2,3",
            "2024-01-04,Parasite Island,2021,u3,1",
            rating=True,
        ),
        "likes/films.csv": csv("2024-01-05,Dune,2021,u1"),
    }
)


def test_import_endpoint_matches_and_flags_review(sim_client):
    r = sim_client.post("/api/import/letterboxd", json={"files": {"export.zip": b64(EXPORT)}})
    assert r.status_code == 200
    body = r.json()
    assert body["tmdb"] is True and body["stats"] == {"films": 3, "rated": 3, "liked": 1, "matched": 1, "review": 2}
    by = {m["film"]["name"]: m for m in body["films"]}
    assert by["Dune"]["best"]["tmdb_id"] == 438631 and by["Dune"]["film"]["liked"]
    assert by["Halloween"]["needs_review"] and by["Halloween"]["alternatives"]
    assert by["Parasite Island"]["needs_review"]
    # every search went through the backend proxy with the server's key
    assert all(c.url.params.get("api_key") == "test-key" for c in sim_client.fake.calls)


def test_import_with_recorded_tmdb_response(app_client):
    r = app_client.post(
        "/api/import/letterboxd", json={"files": {"ratings.csv": b64(csv("2024-01-01,Sholay,1975,u,5", rating=True))}}
    )
    (m,) = r.json()["films"]
    assert m["best"]["tmdb_id"] == 12259 and not m["needs_review"] and m["film"]["rating"] == 5


def test_import_without_key_degrades_to_unmatched(nokey_client):
    r = nokey_client.post("/api/import/letterboxd", json={"files": {"export.zip": b64(EXPORT)}})
    assert r.status_code == 200
    body = r.json()
    assert body["tmdb"] is False and "TMDB" in body["message"]
    assert all(m["best"] is None and m["needs_review"] for m in body["films"])
    assert body["stats"]["rated"] == 3


def test_import_stops_calling_tmdb_after_a_failure(sim_client):
    sim_client.fake.script = [500] * 20
    body = sim_client.post("/api/import/letterboxd", json={"files": {"export.zip": b64(EXPORT)}}).json()
    assert body["tmdb"] is False and "part-way" in body["message"]
    assert len(body["films"]) == 3


@pytest.mark.parametrize(
    ("files", "status"),
    [
        ({"x.csv": "!!!notbase64"}, 422),
        ({"x.zip": b64(b"PK\x03\x04broken")}, 422),
        ({"notes.csv": b64(b"hello\n")}, 422),
    ],
)
def test_import_rejects_bad_files(app_client, files, status):
    r = app_client.post("/api/import/letterboxd", json={"files": files})
    assert r.status_code == status and r.json()["detail"]


def test_comparisons_endpoint(app_client):
    r = app_client.post("/api/import/letterboxd/comparisons", json={"a": 5, "b": 3, "c": 4.5, "bad": 9})
    comps = r.json()["comparisons"]
    assert ["a", "c"] in comps and all("bad" not in p for p in comps)


def test_parse_files_accepts_bytes_named_without_zip_extension():
    films = parse_files({"upload": zipped({"watched.csv": csv("2024-01-01,Heat,1995,u")})})
    assert [f.name for f in films] == ["Heat"]
    assert json.dumps([f.key for f in films])


def test_likes_csv_uploaded_without_its_folder():
    (f,) = parse_files({"films.csv": csv("2024-01-01,Heat,1995,u")})
    assert f.liked and not f.watched
