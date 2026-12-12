"""Builds the GitHub Pages demo data: web/src/demo/demo.json.

    python -m bench.build_demo

A sample profile over the 120 built-in films (a made-up viewer who loves sci-fi and crime, is lukewarm on musicals
and romance), generated from a hidden utility so the ranking looks like a real person's. The real backend (in
process, in-memory database, no TMDB key) then precomputes what the demo can't ask a server for: model scores for
every built-in film (guided duels), "For you" recommendations with explanations, and a taste match with a second
sample viewer. Metadata is titles, years and genres only; nothing from IMDb.
"""

from __future__ import annotations

import json
import random
import re
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from api.app.config import Settings
from api.app.db import make_engine
from api.app.main import create_app
from model.text import film_id

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "src" / "demo" / "demo.json"
LOVES = {878: 1.0, 80: 0.8, 53: 0.5, 9648: 0.4}  # sci-fi, crime, thriller, mystery
MEH = {10402: -0.9, 10749: -0.7, 10751: -0.4}  # music, romance, family


def films() -> list[tuple[str, int, str]]:
    src = (ROOT / "web" / "src" / "data" / "catalog.ts").read_text(encoding="utf-8")
    m = re.search(r"export const FILMS: Row\[\] = (\[.*?\]);\n", src, re.S)
    return [tuple(x) for x in json.loads(m.group(1))]


def utility(genres: list[int], va: float, rng: random.Random, prefs: dict[int, float], noise: float) -> float:
    return 0.9 * (va - 7.5) + sum(prefs.get(g, 0.0) for g in genres) + rng.gauss(0, noise)


def profile(
    ids: list[str], cat: dict, rng: random.Random, prefs: dict[int, float], n_rank: int, n_rate: int, noise=0.6
):
    u = {i: utility(cat[i]["g"], cat[i].get("va") or 7.0, rng, prefs, noise) for i in ids}
    seen = rng.sample(ids, n_rank + n_rate)
    ranked = sorted(seen[:n_rank], key=lambda i: -u[i])
    rated = seen  # everything seen gets stars (like most v1 users)
    vals = np.array([u[i] for i in rated])
    qs = np.quantile(vals, [0.06, 0.15, 0.3, 0.45, 0.6, 0.75, 0.88, 0.95])
    m = {}
    for i in rated:
        r = int(np.searchsorted(qs, u[i])) + 2  # 2..10 half stars
        m[i] = {"r": min(10, r), "w": True}
    for i in sorted(rated, key=lambda i: -u[i])[:12]:
        m[i]["l"] = True
    return ranked, m, u


def main() -> None:
    cat = {c["id"]: c for c in json.loads((ROOT / "model" / "fixtures" / "catalog.json").read_text(encoding="utf-8"))}
    base = films()
    ids = [film_id(t, y) for t, y, _ in base]
    missing = [i for i in ids if i not in cat]
    assert not missing, missing
    rng = random.Random(2026)
    ranked, meta, _ = profile(ids, cat, rng, {**LOVES, **MEH}, n_rank=70, n_rate=25)
    state = {"v": 1, "m": meta, "order": ranked, "custom": [], "removed": []}

    friend_prefs = {878: 0.9, 80: 0.5, 18: 0.4, 16: 0.6, 53: 0.3, 10749: -0.3}
    f_ranked, f_meta, _ = profile(ids, cat, random.Random(7), friend_prefs, n_rank=60, n_rate=20, noise=0.8)

    settings = Settings(tmdb_api_key="", database_url="sqlite:///:memory:")
    app = create_app(settings, make_engine(settings.database_url))
    with TestClient(app) as c:
        pid = c.post("/api/profiles", json={"name": "Demo"}).json()["id"]
        changes = [{"entity": "meta", "key": k, "value": v, "updated_at": 1} for k, v in meta.items()]
        changes.append({"entity": "kv", "key": "order", "value": ranked, "updated_at": 1})
        pairs = []
        for i in range(len(ranked)):
            gap = 1
            while i + gap < len(ranked):
                pairs.append((ranked[i], ranked[i + gap]))
                gap *= 2
        changes += [
            {"entity": "duel", "key": f"derived:{w}>{lo}", "value": {"w": w, "l": lo, "derived": True}, "updated_at": 1}
            for w, lo in pairs
        ]
        r = c.post("/api/sync", json={"profile_id": pid, "client_id": "demo", "changes": changes})
        assert r.status_code == 200, r.text
        pred = c.post("/api/predict", json={"profile_id": pid, "title_ids": ids}).json()
        assert pred["ready"], pred
        scores = {p["id"]: round(p["score"], 4) for p in pred["predictions"] if p["score"] is not None}
        recs = c.get(f"/api/recommendations?profile_id={pid}&limit=60&kind=movie").json()["items"]

        def pfile(name, rk, mt):
            used = set(rk) | set(mt)
            return {
                "format": "reelrank-profile",
                "version": 1,
                "name": name,
                "exportedAt": "2026-12-12T00:00:00Z",
                "titles": [
                    {"id": i, "t": cat[i]["t"], "y": cat[i]["y"], "tm": cat[i]["tm"], "g": cat[i]["g"]}
                    for i in sorted(used)
                ],
                "ranking": {"movie": rk, "tv": []},
                "ratings": {i: v["r"] / 2 for i, v in mt.items() if v.get("r")},
                "likes": [i for i, v in mt.items() if v.get("l")],
                "watched": [i for i, v in mt.items() if v.get("w")],
            }

        me, friend = pfile("You", ranked, meta), pfile("Asha", f_ranked, f_meta)
        taste = c.post("/api/taste", json={"a": me, "b": friend}).json()

    for x in recs:
        x["score"] = round(x["score"], 4)
        x["genres"] = cat[x["id"]]["g"] if x["id"] in cat else []
    genres = {i: cat[i]["g"] for i in ids}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(
        json.dumps(
            {"state": state, "scores": scores, "recs": recs, "genres": genres, "friend": friend, "taste": taste},
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )
    print(
        f"{len(ranked)} ranked, {len(meta)} rated, {len(recs)} recs, taste {taste['compatibility']}, {OUT.stat().st_size // 1024} KB"
    )


if __name__ == "__main__":
    main()
