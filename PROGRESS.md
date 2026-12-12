# Progress

**Status: complete.** All six phases are done (2026-12-13). Live demo: https://hemangdulange.github.io/reel-rank/ (see "Before the demo goes live" below).

## Phase 1: Restructure + React port
- [x] SPEC.md (v1 features documented from index.html), PROGRESS.md, DECISIONS.md, Makefile, GitHub Actions CI
- [x] `git mv index.html legacy/index.html`; Export JSON button (all `reelrank-*` data except the TMDB key, versioned)
- [x] `/web` Vite + React + TypeScript port: duels with binary insertion and star buckets, separate film/TV rankings, quick stars, likes, notes, ranked list (drag, arrows), poster wall + filters, detail sheet + poster picker, search/add + manual form, Discover (For you, TMDB lists, collections), stats, header actions, undo toasts
- [x] v1 CSS ported verbatim (`web/src/styles/app.css`); generated poster art ported
- [x] IndexedDB repository (diff-only writes); Import from v1 (`reelrank-export.json` or a bare v1 state)
- [x] TMDB client calling `/api/tmdb/*` only; deterministic mock adapter for dev and tests
- [x] Vitest: ranking (fast-check property tests), migration, storage, TMDB client, recommendations; Playwright e2e smoke (incl. a real v1 export imported into v2)

## Phase 2: Backend + TMDB proxy + sync
- [x] FastAPI + SQLModel tables: profiles (local, profile picker), titles (TMDB id, kind, metadata cache), duels (every one kept, `derived` flag), ratings, likes, watched, rankings, sync records + change log, TMDB cache
- [x] TMDB proxy `/api/tmdb/*`: path allowlist, SQLite cache with per-path TTLs, token bucket, retries with exponential backoff + Retry-After, stale-on-error, clean 503 without key; real recorded fixtures (`api/tests/fixtures/tmdb`)
- [x] Local-first sync: IndexedDB outbox + stamps, `/api/sync` push/pull with per-record last-write-wins (ties → client id) and a change log cursor; fully offline capable
- [x] Every duel answer logged (IndexedDB → sync → `duel` table); derived duels backfilled for v1/imported rankings (1, 2, 4, … places apart, O(n log n))
- [x] `api/Dockerfile`, `web/Dockerfile` (nginx + /api proxy), `docker-compose.yml` (verified: web 200, /api proxied, 503 without key), `.env.example`
- [x] Tests: 32 pytest (every endpoint, token bucket incl. property test, cache TTL/stale, retries, sync conflicts incl. convergence property test); 28 vitest (+ outbox, LWW apply, derived duels, syncer convergence/offline); 5 Playwright incl. two browsers syncing through the real API

## Phase 3: Preference model
- [x] Content features (`model/features.py`): 27 genres, decade, bounded numeric features, kind, hashed people/keywords, 384-d MiniLM overview embedding (disk-cached; zeros if the model is unavailable)
- [x] Fixed catalogue fixture: 1,474 real titles incl. all 415 v1 titles (facts + int8 embeddings only; no overviews committed)
- [x] Bradley–Terry with feature prior (`model/bt.py`): offsets + w·x + like bonus, L2, L-BFGS with analytic gradient; stars as soft comparisons; `predict_score`, `predict_rank_position`
- [x] 200 synthetic users ranking through the app's real insertion process (`model/synthetic.py`)
- [x] `bench/eval_model.py → bench/MODEL.md`: full model τ 0.444 / 72.2% pairwise vs popularity 0.054 (ceiling 0.552); learning curves; guided insertion −10.2% duels (−13.9% without stars)
- [x] Model-guided galloping insertion in Python and in the web duel (`guideDuel`, used when the pool has ≥ 6 titles)
- [x] `/api/predict`, `/api/recommendations` (explanations from feature contributions) wired into the web app: duels gallop from the predicted spot, For you shows the model's picks with TMDB as the fallback
- [x] Tests: gradient check, parameter recovery, insertion properties (Hypothesis), features, synthetic users, model API; TS galloping property test; e2e shows model picks via the real API

## Phase 4: IMDb TV deep-dive
- [x] `pipelines/imdb`: download (7-day cache) → DuckDB (3 GB cap) → `episodes.parquet` (886,501 rated episodes, 47,530 series) in ~11 s; `make imdb` runs everything (~3 min, 1.8 GB peak); bench/IMDB.md
- [x] Changepoints for 9,967 shows (≥ 20 rated episodes): PELT (ruptures) on vote-weighted ratings, custom O(1) weighted cost, penalty chosen by modified BIC; segments, rise/drop shifts with effect sizes, consistency score; 2.7% false alarms on steady shows (plain BIC 6.0%)
- [x] Validation: 9/10 hand-checked shifts found within ±3 episodes (docs/changepoint-validation.md, the miss explained)
- [x] API: `/api/tv/{imdb_id}/episodes`, `/changepoints`, `/api/tv/leaderboard?metric=consistency|peak|decline`, `/api/tv/resolve?tmdb_id=` (TMDB external_ids via the proxy); clear 503 when the data isn't built
- [x] Web: Deep dive tab on every TV show (summary sentence, season × episode heatmap with hover details, ratings line with era means and changepoint markers) and a TV leaderboard page (from Stats)
- [x] Tests on synthetic episodes only: changepoint maths (+ Hypothesis invariants, false-alarm rate), DuckDB build on fake TSVs, downloader cache, every TV endpoint; e2e for leaderboard + deep dive

## Phase 5: Letterboxd import + taste match
- [x] `POST /api/import/letterboxd`: export ZIP or its CSVs (ratings, watched, likes/films, diary) merged per film; fuzzy TMDB matcher (normalised titles, original-title fallback, year ±1, margin-aware confidence); works without a TMDB key (rows come back unmatched and import "as typed")
- [x] Web: "Import from Letterboxd" dialog with a review screen for uncertain matches (pick a candidate, add as typed, or skip); stars/likes/watched imported in one Undo-able change; stars become implied comparisons in the duel log (O(n), same rule in Python and TS)
- [x] Benchmark: 300 rows with known TMDB ids (97 hand-written hard cases) → 100% precision on automatic matches, 99.0% recall, right film offered for every reviewed row (bench/LETTERBOXD.md)
- [x] Taste match page (`#taste`, linked from Stats): profile file export/import, compatibility score from Kendall τ / star correlation / genre overlap, "you both love", "you'll fight about", "watch together" from both fitted models (`POST /api/taste`)
- [x] Tests: CSV edge cases (BOM, half stars, comma decimals, missing years, unicode NFC/NFD, bad values, Hypothesis round trip), matcher cases + fixture precision, comparisons parity, taste maths (Kendall vs brute force, symmetry, bounds), endpoints with and without a key, e2e for both flows

## Phase 6: Deploy + polish
- [x] Demo mode (`npm run build:demo`, `make demo`): no backend, the built-in 120 films with a sample profile (70 ranked, 95 rated, 12 liked), model scores, 60 explained recommendations and a taste match precomputed by the real backend (`make demo-data` → web/src/demo/demo.json, 46 KB, titles/years/genres only), drawn posters, mock TMDB, no IMDb data (the TV views show a note linking to the screenshots); e2e checks it makes no API or third-party requests
- [x] `.github/workflows/pages.yml` builds the demo with base `/reel-rank/`, checks the bundle has no TMDB image paths or IMDb ids, deploys to GitHub Pages
- [x] `docker compose up` verified: both images build, web on :8080 serves the app and proxies `/api` (health, Letterboxd import without a key, taste match, TV leaderboard with local IMDb data)
- [x] Screenshots (`make screenshots`): duel, ranked list, poster wall, recommendations with reasons, TV deep dive (heatmap + changepoints), TV leaderboard, taste match, plus a 43-frame duel GIF (Playwright frames → ffmpeg palette) in docs/screenshots/
- [x] README (pitch, demo link, GIF, benchmark numbers, Mermaid architecture, model and changepoint explainers, v1 → v2, quickstart, structure, stack) and docs/RESUME.md
- [x] CI green with no warnings; final PROGRESS

## Before the demo goes live
- One-time setting the sessions can't change: GitHub → Settings → Pages → Source: **GitHub Actions**. Then re-run the "Pages demo" workflow (Actions tab → Pages demo → Run workflow). Until then that workflow's deploy step fails; CI is unaffected.

## Future ideas
- Re-check the Letterboxd matcher on a real export with a TMDB key (the benchmark uses an offline stand-in for TMDB search).
- Run `make bench` with Hemang's own export at data/me/reelrank-export.json to report real-user model accuracy.
- Active learning: choose duel opponents by expected information gain instead of the binary-search midpoint.
- Changepoints on vote *counts* as well as ratings (audience drop-off), and per-season "jump the shark" summaries.
- Taste match for groups (movie night for 3–6 people) and a shareable link instead of swapping files.
- A small public catalogue API for the demo so recommendations refresh as the sample profile changes.
- Mobile-first duel gestures (swipe left/right) and a PWA install for offline use.

## Notes for next session
- Phase 6: `make demo-data` rebuilds the demo profile and precomputed model output; `make screenshots` regenerates docs/screenshots (needs `make imdb` for the TV shots). Playwright configs: `playwright.config.ts` (full app), `playwright.demo.config.ts` (Pages build), `playwright.shots.config.ts` (screenshots).
- Phase 5: rebuild the matcher fixture with `python -m bench.build_letterboxd_fixture` and the report with `python -m bench.eval_letterboxd`. The fixture's search index is an offline stand-in for TMDB search (api/tests/lb_index.py), so real-world precision should be re-checked once with a key and a real export at data/me/.
- Phase 4: `make imdb` needs ~300 MB of downloads into data/cache/imdb (gitignored). The API reads `IMDB_DIR` (default data/cache/imdb). The Pages demo must NOT include any of it (Phase 6).
- Phase 3: re-run `make bench` after model changes (≈1 min). Hemang's own numbers appear in bench/MODEL.md once `data/me/reelrank-export.json` exists (export from the app).
- The catalogue fixture is rebuilt with `TMDB_API_KEY=… python -m model.scripts.build_catalog` (overviews go to data/cache only).
- `make install && make lint && make test && make e2e` runs everything (e2e starts the real API on :8010 and the web build on :4173). In sandboxes without Playwright's browser download set `PW_CHROME=/usr/bin/google-chrome`.
- `make dev` runs the API (:8000) and Vite (:5173, `/api` proxied). Without a TMDB key the proxy answers 503 and the UI degrades (search/lists show friendly errors). `VITE_TMDB_MOCK=1` forces the mock adapter.
- Training data for Phase 3: `duel` table (`derived` flag, `source`), `rating`, `like`, `ranking`, and `title.meta` (g, va, ov, pp) uploaded by the web app via `POST /api/titles`. The JSON export now carries duels under `reelrank-duels-v2`.
- In TLS-intercepting sandboxes, build images with `--secret id=extra_ca,src=<ca bundle>` (optional secret in both Dockerfiles).
