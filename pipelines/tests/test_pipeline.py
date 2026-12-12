from __future__ import annotations

import os
import time

import duckdb
import httpx

from pipelines.imdb.build import build
from pipelines.imdb.changepoints import run_all
from pipelines.imdb.download import FILES, download, fresh
from pipelines.tests.synth import write_episodes, write_tsvs


def test_build_keeps_rated_numbered_series_episodes(tmp_path):
    write_tsvs(tmp_path)
    r = build(tmp_path, tmp_path / "episodes.parquet", memory_limit="500MB")
    c = r["counts"]
    assert c["series + mini-series (title.basics)"] == 2
    assert c["rated, numbered episodes written"] == 24 + 5  # one unrated per show, the unnumbered row dropped
    assert c["series with ≥ 20 rated episodes"] == 1
    rows = duckdb.sql(
        f"SELECT parent, season, episode, series_title, episode_title, rating FROM '{tmp_path / 'episodes.parquet'}' ORDER BY parent, season, episode LIMIT 2"
    ).fetchall()
    assert rows[0] == ("tt1000001", 1, 1, "Show A", "Ep 0", 7.5)


def test_run_all_writes_show_summaries(tmp_path):
    write_episodes(tmp_path)
    r = run_all(tmp_path / "episodes.parquet", tmp_path / "shows.parquet", workers=1)
    assert r["shows"] == 3  # the 8-episode show is below the 20-episode minimum
    got = {
        row[0]: row
        for row in duckdb.sql(
            f"SELECT imdb_id, n_shifts, decline, summary FROM '{tmp_path / 'shows.parquet'}'"
        ).fetchall()
    }
    assert got["tt9000001"][1] >= 1 and got["tt9000001"][2] > 1.0
    assert got["tt9000002"][1] == 0 and got["tt9000002"][3].startswith("Remarkably steady")
    assert "rose" in got["tt9000004"][3]


def test_download_skips_fresh_files_and_fetches_stale_ones(tmp_path):
    calls = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append(req.url.path)
        return httpx.Response(200, content=b"gzdata")

    client = httpx.Client(transport=httpx.MockTransport(handler))
    assert download(tmp_path, client) == FILES
    assert download(tmp_path, client) == []  # all fresh
    old = time.time() - 8 * 24 * 3600
    os.utime(tmp_path / FILES[0], (old, old))
    assert not fresh(tmp_path / FILES[0])
    assert download(tmp_path, client) == [FILES[0]]
    assert len(calls) == 4 and (tmp_path / FILES[0]).read_bytes() == b"gzdata"
