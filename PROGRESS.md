# Progress

## Phase 1: Restructure + React port
- [x] SPEC.md (v1 features documented from index.html), PROGRESS.md, DECISIONS.md, Makefile, GitHub Actions CI
- [x] `git mv index.html legacy/index.html`; Export JSON button (all `reelrank-*` data except the TMDB key, versioned)
- [x] `/web` Vite + React + TypeScript port: duels with binary insertion and star buckets, separate film/TV rankings, quick stars, likes, notes, ranked list (drag, arrows), poster wall + filters, detail sheet + poster picker, search/add + manual form, Discover (For you, TMDB lists, collections), stats, header actions, undo toasts
- [x] v1 CSS ported verbatim (`web/src/styles/app.css`); generated poster art ported
- [x] IndexedDB repository (diff-only writes); Import from v1 (`reelrank-export.json` or a bare v1 state)
- [x] TMDB client calling `/api/tmdb/*` only; deterministic mock adapter for dev and tests
- [x] Vitest: ranking (fast-check property tests), migration, storage, TMDB client, recommendations; Playwright e2e smoke (incl. a real v1 export imported into v2)

## Phase 2: Backend + TMDB proxy + sync
- [ ] FastAPI + SQLModel tables (profiles, titles, duels, ratings, likes, rankings)
- [ ] TMDB proxy: TTL cache, token bucket, retries, 503 without key, recorded fixtures
- [ ] Local-first sync: per-record LWW with change log
- [ ] Duel logging + derived duels from v1 rankings
- [ ] Dockerfile, docker-compose, .env.example
- [ ] API tests (endpoints, limiter, TTL, sync conflicts)

## Phase 3: Preference model
- [ ] Content features + cached MiniLM embeddings
- [ ] Bradley–Terry with feature prior (+ stars, likes); predict_score / predict_rank_position
- [ ] 200 synthetic users via the real insertion process
- [ ] bench/eval_model.py → bench/MODEL.md (τ, pairwise accuracy, baselines, learning curves)
- [ ] Model-guided galloping insertion + duel savings report
- [ ] /api/predict, /api/recommendations wired into web (TMDB fallback)
- [ ] Model math tests (gradient check, parameter recovery)

## Phase 4: IMDb TV deep-dive
- [ ] Download + DuckDB → Parquet pipeline; bench/IMDB.md
- [ ] PELT + BIC changepoints, consistency score
- [ ] 10-show validation (docs/changepoint-validation.md)
- [ ] TV endpoints + TMDB→IMDb mapping
- [ ] Web deep-dive tab (heatmap, line chart, summary) + leaderboard
- [ ] Tests on synthetic episodes

## Phase 5: Letterboxd import + taste match
- [ ] ZIP/CSV import, fuzzy matcher, review screen, implied comparisons
- [ ] 300-film benchmark, precision ≥ 97% (bench/LETTERBOXD.md)
- [ ] Taste match page + profile JSON export/import
- [ ] Tests (CSV edge cases, matcher, maths)

## Phase 6: Deploy + polish
- [ ] GitHub Pages demo mode
- [ ] docker compose verified
- [ ] Screenshots + duel GIF
- [ ] README, docs/RESUME.md
- [ ] CI green, final PROGRESS

## Notes for next session
- Run everything with `make install && make test` (web) — Python targets activate once `api/requirements.txt` exists.
- `make e2e` needs a Chromium; in sandboxes without Playwright's download, set `PW_CHROME=/usr/bin/google-chrome`.
- The web app uses the mock TMDB adapter when `VITE_TMDB_MOCK=1` (default for `make dev` until the API exists). In Phase 2 point dev at the API via the Vite proxy (`/api` → `http://127.0.0.1:8000`).
- Duel answers are made in `AppStore.duelPick()` (web/src/lib/store.ts); that is the place to emit duel log events in Phase 2.
