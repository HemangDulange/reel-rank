# Reel Rank v2: specification

Reel Rank is a personal film and TV ranking app that learns your taste. You rank titles through head-to-head duels; a preference model learned from those duels predicts where unseen titles would rank, powers its own recommendations and cuts the number of duels needed. v2 adds IMDb-powered TV deep-dives (episode heatmaps and "where the show changed" detection), Letterboxd import and taste matching between two people.

v1 (the original single-file app, kept at [`legacy/index.html`](legacy/index.html), first commit `28ac979`) is the baseline: **v2 keeps every v1 feature and v1's visual style.**

---

## 1. v1 baseline (documented from `legacy/index.html`)

### 1.1 Data and storage
- Everything lives in the browser's `localStorage`:
  - `reelrank-v1`: the ranking state `P = {v: 1, m, order, custom, removed}`.
    - `m[id] = {r, l, w, n}`: rating in half stars (1–10), liked, watched, note. Empty metas are deleted.
    - `order`: one array of ranked ids; films and TV shows share it and are filtered by kind.
    - `custom`: titles the user added (`{id, t, y, d, k?: 'tv', tm?}`).
    - `removed`: built-in titles the user deleted.
  - `reelrank-tmdb-v1`: per-title TMDB match and poster cache: `{tm, k, pp, ov, g, va}` or `{none, at}`, plus `lock` (user's pick) and `pin` (`'drawn'` or an image URL).
  - `reelrank-recs-v1`: TMDB recommendation lists per seed (`movie:123 -> {at, r: [...]}`, newest 60 kept).
  - `reelrank-hidden-v1`: titles marked "Not interested".
  - `reelrank-poster-mode`: `real` or `drawn`.
  - `reelrank-tmdb-key`: the user's TMDB key (asked for on first load, never exported).
  - `reelrank-posters-v1`: the older Wikipedia-era poster cache; hand-picked posters are migrated as pins.
- Optional account storage through `window.claude` (`db.doc('data/users/<uid>/reelrank')`) when the page runs inside Claude; falls back to localStorage.
- Ids: `slug(title) + '-' + year` (`x` when the year is unknown), plus `-tv` for shows. `slug` lowercases, NFKD-normalises and turns non-word runs into `-`.
- 120 built-in films (`FILMS`) and 7 curated Discover collections (`COLLECTIONS`, 439 entries).

### 1.2 Ranking (Ranking tab)
- **Duel panel**: picks the next unranked title (seen ones first, preferring the kind on screen) and asks "Have you seen it?". "Seen it, rank it" / "Not seen" / quick stars.
- **Binary insertion**: each "Which do you like more?" pick halves the window. Progress bar, "about N more picks", "Skip this one". Posters are preloaded before a pair is shown.
- **Separate film and TV rankings** sharing one `order` array; a "Films / TV shows" switch appears once a show is on the list. An untouched duel switches to the kind on screen.
- **Star buckets**: a rated title is only compared with ranked titles of the same kind and the same stars. A title with unique stars goes in directly ("Ready to place", "Place it") above the first title with fewer stars.
- **Ranked list**: number within its kind, small poster, title/year/stars/heart; drag handle (pointer drag), ▲/▼ (move within its kind), ✕ (take out of ranking); clicking a title opens the detail sheet.
- **Undo** (40 levels) for every change; toasts confirm actions ("Ranked X at #3 of your films").

### 1.3 Films tab (poster wall)
- Filters: search (title or director), type (films / TV / both), show (all, watched, not watched, liked, ranked, not ranked yet), decade, sort (my ranking, my rating, newest, oldest, A–Z).
- Cards: poster (+ `#n` / `TV #n` badge), stars, heart or "watched". "Add a film" button.

### 1.4 Detail sheet
- Large poster, "Wrong poster?" picker (TMDB multi-search results; "Use drawn art"; "Back to automatic"; picks are locked), "Open on TMDB", plot (TMDB overview), year · type · director/creator (fetched once if missing).
- Half-star rating control (click left half for a half star, arrows, tap again to clear), Like, Mark watched (rated/ranked titles always count as watched), Rank it / Remove from ranking (#n), note (saved after typing stops), Delete from my list.

### 1.5 Add a film or show
- Live TMDB search (films + TV) 350 ms after typing stops; results show poster, title, year, type and "Seen it" / "Add" / "On your list" / "✓ Seen"; Enter adds the top result; friendly offline/error messages.
- Manual form fallback ("Can't find it? Add manually"): title, director, type, year.

### 1.6 Discover tab
- Chips: For you, Trending this week, Popular films, Top rated films, In cinemas (India), Popular Indian films, Popular TV, Top rated TV, then the 7 collections (with counts).
- Cards: "Seen it" (adds as watched) and "+ List"; on-list titles show quick stars (seen) or "On your list" + "Seen it"; "Load more" (up to 25 pages); "Hide titles already on my list"; "Add all not yet on my list" with a confirm dialog (one undo); "N seen titles are waiting to be ranked. Rank them".
- **For you**: TMDB recommendations for the user's ~20 strongest titles (weighted by rank position, stars and likes), scored by agreement across seeds × a genre taste profile × vote quality; explanations ("Because you ranked Se7en and Zodiac"); filters (films/TV/both; any year, 2000+, 2010+, 2020+); ✕ "Not interested".

### 1.7 Stats tab
- Ratings histogram (½ to 5 stars), watched-by-decade bars (watched/total), top five films and top five shows.

### 1.8 Header and global behaviour
- Figures: films/titles, watched, ranked, average stars, liked. Save status, "Posters: x/y loaded" while lookups run, Undo, Copy my ranking (clipboard, with a select-all fallback dialog), Refresh posters (keeps locked picks), Posters: Real / Drawn.
- Generated poster art (palette + shapes from a hash of the id) under every real poster; failed images fall back to the art.
- TMDB request queue: 4 concurrent, 180 per rolling minute (background stops at 150; user clicks jump the queue), survives reloads; fails fast offline and never caches network failures as "not found".
- Responsive down to 375 px; reduced-motion respected; keyboard and screen-reader labels throughout.
- **Export JSON** (added in Phase 1): downloads every `reelrank-*` value except the key as `reelrank-export.json` (`{format: 'reelrank-export', version: 1, app, exportedAt, data}`).

---

## 2. v2 architecture

```
legacy/      v1 index.html (frozen, plus Export JSON)
web/         Vite + React + TypeScript app (v1 ported; IndexedDB local-first)
api/         FastAPI + SQLite (SQLModel): profiles, titles, duels, ratings, sync, TMDB proxy, model serving, TV deep-dive
model/       features, Bradley–Terry preference model, synthetic users, guided insertion
pipelines/imdb/  IMDb dataset download + DuckDB → Parquet + changepoints
bench/       benchmark scripts and their reports (MODEL.md, IMDB.md, LETTERBOXD.md)
docs/        design notes, validation write-ups, screenshots, RESUME.md
```

- **Secrets**: TMDB is called only by the backend with `TMDB_API_KEY` from the environment (`.env`, never committed). Without a key the proxy answers 503 with a clear message and every feature degrades gracefully. Tests use recorded fixtures/mocks only.
- **Data rules**: IMDb datasets are downloaded at build time into `data/cache/` (gitignored) and never committed or shipped in the public demo. Model evaluation uses synthetic users and, if present, `data/me/reelrank-export.json` (gitignored).
- **Limits**: 2 CPU cores, < 4 GB RAM, no GPU; DuckDB for anything over 1M rows.

## 3. Phases

### Phase 1: Restructure + React port
- `legacy/index.html` with an Export JSON button; everything else in v1 unchanged.
- `/web`: every v1 feature above in React + TypeScript with v1's CSS ported verbatim.
- Storage: IndexedDB behind a typed repository (`meta`, `titles`, `kv`, `posters`, `recs`, `hidden` stores; diff-only writes). "Import from v1" migrates `reelrank-export.json` (or a bare v1 state).
- TMDB: one client module calling `/api/tmdb/*`; a deterministic mock adapter in dev (`VITE_TMDB_MOCK=1`) and tests.
- Tests: Vitest (ranking incl. property tests, migration, storage, TMDB client, recommendations) and Playwright end-to-end smoke tests.

### Phase 2: Backend + TMDB proxy + sync
- FastAPI + SQLite (SQLModel): profiles (local, no passwords, profile picker), titles (TMDB id, kind, metadata cache), duels (winner, loser, timestamp; every duel kept), ratings, likes, rankings.
- `/api/tmdb/*` proxy: SQLite response cache with TTL, token-bucket rate limiter, retries with backoff, 503 + message when no key. Recorded real-shaped fixtures for tests.
- Sync: web stays local-first and syncs when the backend is reachable: per-record last-write-wins with a change log; fully offline capable.
- Duel logging from the web app; derived duels backfilled from v1 rankings (flagged `derived`).
- Dockerfile (api), docker-compose (api + web), `.env.example` with only `TMDB_API_KEY=`.

### Phase 3: Preference model
- Content features: genres (multi-hot), decade, runtime, popularity, vote average, hashed top cast/crew, keywords, 384-d MiniLM overview embedding (CPU, cached).
- Bradley–Terry with a feature prior: score = per-title offset + w·features, L2-regularised logistic regression on duel pairs; stars as soft extra comparisons; likes as a small bonus. `predict_score`, `predict_rank_position`.
- 200 synthetic users with hidden utilities, ranking 50–300 titles through the real insertion process on a fixed fixture catalogue.
- `bench/eval_model.py → bench/MODEL.md`: 20% hold-out, Kendall τ and pairwise accuracy vs random, popularity, content-only and full model; learning curves; Hemang's own data if present.
- Model-guided galloping insertion: fewer duels per title with no loss of accuracy.
- `/api/predict`, `/api/recommendations` with feature-contribution explanations; wired into the web app with TMDB recommendations as the fallback.

### Phase 4: IMDb TV deep-dive
- Pipeline: download `title.basics`, `title.episode`, `title.ratings` (cached 7 days) → DuckDB → Parquet of every series' episodes with ratings; counts and runtime in `bench/IMDB.md`.
- Changepoints (shows with ≥ 20 rated episodes): PELT on vote-weighted ratings with a BIC-chosen penalty; segments, shift episodes, rise/drop with effect size; consistency score.
- Validation on 10 well-known shows (`docs/changepoint-validation.md`), hit rate within ±3 episodes.
- API: `/api/tv/{imdb_id}/episodes`, `/changepoints`, `/api/tv/leaderboard?metric=consistency|peak|decline`; TMDB→IMDb ids via `external_ids`.
- Web: "Deep dive" tab on TV detail (season × episode heatmap, line chart with changepoints, one-sentence summary) and a leaderboard page.

### Phase 5: Letterboxd import + taste match
- Import the Letterboxd ZIP or its CSVs; fuzzy TMDB matching (normalised titles, year ±1, original-title fallback) with a review screen for low-confidence matches; import stars, likes, watched; stars become implied comparisons.
- 300-film matching benchmark (remakes, same-title films, foreign titles) in `bench/LETTERBOXD.md`, precision ≥ 97%.
- Taste match between two profiles: Kendall τ on co-ranked titles, rating correlation, genre overlap, "you both love", "you'll fight about", "watch together"; compatibility score; profile JSON export/import.

### Phase 6: Deploy + polish
- GitHub Pages demo (no backend): bundled sample profile (~120 titles), precomputed predictions, TMDB-free metadata, placeholder posters; no IMDb data (deep-dive shows a note and screenshots).
- `docker compose up` runs the full app; Playwright screenshots and a duel GIF; README with numbers, architecture diagram and explanations; `docs/RESUME.md`; CI green.
