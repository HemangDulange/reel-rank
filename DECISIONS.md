# Decisions

One line each: what was decided and why.

## Phase 1
- **Kept v1's `P` shape as v2's ranking state** (`{v, m, order, custom, removed}`): makes v1 import lossless and keeps the ported logic identical.
- **One `order` array for films and TV** (filtered by kind), as in v1: drag/arrow moves only swap within a kind, so the shared array never mixes rankings.
- **Exported everything `reelrank-*` except `reelrank-tmdb-key`** from v1: the key is a secret and must never leave the browser.
- **v2 export uses the same `reelrank-export` v1 format**: one importer handles v1 and v2 files and the model can read either.
- **IndexedDB stores per entity (meta, titles, kv, posters, recs, hidden) with diff-only writes**: Phase 2's per-record last-write-wins sync needs record-level granularity.
- **Hand-written IndexedDB wrapper instead of a library (idb/Dexie)**: ~150 lines, no dependency, fully typed, easy to test with fake-indexeddb.
- **A small external store (`useSyncExternalStore`) instead of Redux/Zustand**: v1's logic ports almost line for line into one class; views just re-render on change.
- **Did not port v1's `window.claude` account storage**: it only works inside Claude artifacts; Phase 2's backend sync replaces it.
- **v1 CSS ported verbatim plus a tiny v2.css** (toast Undo button only): guarantees the same look; visual check showed v1 and v2 render identically.
- **TMDB client never calls TMDB directly; `/api/tmdb/*` only**: the key must live only in the backend.
- **Kept the client-side request queue (4 concurrent, 180/min)** even though the backend will rate-limit too: protects the backend and keeps v1's "user clicks jump the queue" behaviour.
- **Mock adapter returns `poster_path: null`**: dev and tests need no network and show the drawn art.
- **Toast gets an Undo button** ("undo toasts" in the brief): v1 only had the header Undo.
- **Playwright uses system Chrome via `PW_CHROME` when set**: the sandbox cannot download Playwright browsers; CI installs Chromium normally.

## Phase 2
- **Sync is record-based (meta, title, kv, poster, hidden, duel) with LWW on client timestamps, ties broken by client id**: matches the IndexedDB stores, and the deterministic tie-break makes every replica converge (property-tested on both sides).
- **Server keeps the current record per key plus an append-only change log; pull returns current values changed since the cursor, excluding the caller's own writes**: compact pulls and no echo.
- **Duels are append-only sync records keyed by id**: comparisons never conflict; re-sending is idempotent.
- **Ratings/likes/watched/rankings are server-side projections updated as records arrive**: the model and API query normal tables instead of JSON blobs.
- **Derived duels pair each ranked title with the ones 1, 2, 4, 8… places below it (per kind)**: O(n log n) comparisons that fully determine the order and span all distances, instead of O(n²) all-pairs.
- **Derived duels get deterministic ids (`derived:a>b`)**: backfilling twice (or on two devices) can't duplicate them.
- **Profiles are local and passwordless; the first profile chosen adopts the browser's existing data, others get their own IndexedDB database**: no data loss on first link, clean separation between people sharing a machine.
- **Linking queues every record with its existing stamp; imports re-stamp everything "now"**: older local data loses to newer server data on first link, while an explicit import wins.
- **TMDB proxy: path allowlist + client `api_key` stripped**: the proxy can't be used as an open relay and the key never leaves the server.
- **Per-path cache TTLs (search 1 day, details 7, recommendations 3, lists 6 h, external ids 30) and stale-on-error**: TMDB outages and missing keys degrade to cached data.
- **Token bucket 20 req/s burst 20, waits up to 5 s then 429**: comfortably under TMDB's ~50 req/s.
- **Recorded real TMDB responses once with the key from the user's earlier Reel Rank setup, held only in the shell environment**: tests need real shapes; the key was scrubbed (asserted) and never written to the repo. Tests never touch the network.
- **`httpx2` in dev requirements**: Starlette 1.x's TestClient warns without it; keeps the test run warning-free.
- **nginx serves the web build and proxies `/api` in compose**: one origin, no CORS needed in the container setup.
- **Optional BuildKit secret `extra_ca` in both Dockerfiles**: lets images build behind TLS-intercepting proxies without baking a CA into the image.
- **CI runs one job with Node + Python**: the e2e suite starts the real API, so both toolchains are needed together.

## Phase 3
- **Catalogue fixture = real TMDB facts (ids, year, genres, runtime, popularity, votes, cast/crew/keyword ids) + int8 MiniLM embeddings, recorded once**: realistic features for synthetic users and recommendations; overview text is not redistributed (only its embedding).
- **All 415 v1 titles are in the catalogue under the app's ids**: real exports and the web app's titles get features without any lookup.
- **Feature hashing (64 signed buckets) for people and keywords**: fixed-size vectors whatever ids appear; signed hashing keeps collisions unbiased.
- **Numeric features squashed with 2·tanh(z/2)**: with little data the linear model extrapolated on outliers (obscure films with very few votes scored highest); bounding them fixed recommendations and slightly improved hold-out accuracy.
- **Stars become soft comparisons (pairs ≥ 1 star apart, weight grows with the gap, ≤ 4,000 sampled); likes are a learned scalar bonus**: uses all the signal the app collects without letting stars overwhelm duels.
- **Hyperparameters tuned on 24 separate synthetic users** (λ_b = 1.0, λ_w = 3.0, star weight = 0.1); the API uses the same values.
- **Synthetic users answer duels with a fixed-per-pair noisy oracle**: repeatable, so binary and guided insertion are compared on identical preferences.
- **A "ceiling" row (true content taste) in MODEL.md**: makes τ interpretable; the full model gets ~80% of the way from popularity to the ceiling.
- **Galloping starts with step 1 and is used only for pools ≥ 6**: larger first steps and smaller pools saved fewer duels in simulation. It costs a measurable but tiny amount of final accuracy (τ −0.005 ± 0.002), reported honestly rather than claimed as zero: early questions against close neighbours are the noisiest.
- **Explanations: top positive feature groups (direction-aware labels like "a hidden gem" vs "widely seen") + the user's top-ranked titles whose positive contributions overlap most**: readable and faithful to the linear model.
- **Model fits are cached per profile, keyed on duel/rating/like/ranking counts and timestamps**: predictions are instant until the data changes.
- **Recommendation candidates come from the catalogue**: they have full features without TMDB; the web filters out titles already on the list and falls back to TMDB recommendations when the model isn't available.
- **torch from PyTorch's CPU wheel index**: PyPI's default Linux torch pulls GBs of CUDA packages; there is no GPU.

## Phase 4
- **DuckDB reads the gzipped TSVs directly and writes one zstd Parquet (15 MB)**: no intermediate CSVs; 10 s and 1.8 GB peak RSS for 10M episode rows, under the 4 GB budget.
- **Episodes kept only if rated, numbered (season > 0) and belonging to a tvSeries/tvMiniSeries**: specials and unnumbered entries would break air order.
- **Votes weight episodes by log(1 + votes), normalised to mean 1**: popular episodes count more, but a finale's vote spike can't dominate and a 3-vote outlier barely matters.
- **Custom ruptures cost on prefix sums**: O(1) per segment so PELT over ~10k shows takes ~2.5 minutes on 2 cores.
- **Penalty picked by modified BIC (Zhang & Siegmund) instead of plain BIC**: plain BIC flagged a shift in 6–11% of simulated steady shows; mBIC halves that with the same 9/10 validation hits. It is still a BIC criterion, as the brief asked.
- **Minimum segment of 5 episodes**: shorter "eras" are blips; it lowered false alarms (3.3% → 2.7%) with no validation loss.
- **Validation targets fixed from critical consensus before scoring; season-level consensus → the season's first episode**: honest benchmark; the Westworld miss is reported as a miss.
- **Leaderboards only include shows with ≥ 50,000 total votes**: otherwise obscure shows with three raters fill the top.
- **Changepoints for a single show are computed on request; leaderboards read the precomputed shows table**: always consistent with the current detector, and the expensive all-shows pass runs offline.
- **Spawned (not forked) worker processes**: DuckDB keeps threads alive; forking a threaded process can deadlock.
- **Deep dive charts are hand-written SVG, no chart library**: tiny bundle, v1's look, and the heatmap/line are simple.
- **Leaderboard lives on its own route linked from Stats, not a fifth tab**: five tabs don't fit a 375 px phone header.
- **Tests and e2e use generated IMDb-shaped data only**: IMDb files are never committed.

## Phase 5
- **Parsing and matching run on the backend**: TMDB may only be called from the server, and Python's csv/zipfile handle the export directly; the browser sends the files base64-encoded (no multipart dependency).
- **Films are merged by normalised name + year, not by Letterboxd URI**: diary.csv links to diary entries, the other files to the film, so URIs don't line up.
- **Rating precedence: ratings.csv over the newest diary entry**: ratings.csv holds the current rating; old diary entries can be stale.
- **A lone `films.csv` is treated as likes**: uploading CSVs individually drops the `likes/` folder, and no other export file has that name.
- **Benchmark against an offline TMDB-search stand-in built from the model catalogue + hand-added remakes/foreign films**: the overnight sessions have no key; the stand-in reproduces TMDB's token matching, exact year filter and popularity order. Real precision may be lower; to re-check with a key.
- **Confidence = 65% best score + 35% margin over the runner-up**: two near-equal candidates (a remake with no year) must go to review rather than be guessed; precision matters more than saving a click.
- **A large vote-count gap widens the margin**: TMDB has obscure same-title, same-year entries (a 3-vote "Crash", 2004) that would otherwise block obvious matches.
- **A sequel number on one side counts as a different title**: "Toy Story" vs "Toy Story 3" must not look like a subtitle variant.
- **Unmatched rows default to "add as typed", not skip**: the user's stars are kept even without TMDB data; posters can be fixed later with the poster picker.
- **Implied comparisons: each title beats two titles from each of the next two lower star levels**: linear in the history size (a full O(n²) set for 2,000 films would swamp real duels); same rule in Python and TS, checked by a parity test.
- **Taste match runs on profile files, not server profiles**: friends don't need accounts on the same server; the file has no notes or poster data.
- **Titles are linked across profiles by slug id or TMDB id (union-find)**: one person's copy may have a TMDB id and the other's not.
- **Each component is shrunk toward 0.5 with 5 pseudo-observations**: two co-rated films shouldn't produce a 100% match.
- **Weights 0.4 ranking / 0.3 stars / 0.3 genres**: rankings are the richest signal; renormalised when a component is missing.
- **"Watch together" = catalogue titles with ≥ 500 votes where both people's predicted z-scores exceed 0.5**: both must be predicted to like it, not just the average.

## Phase 6
- **The demo is the same app built with `VITE_DEMO=1`, not a separate site**: every screen stays real; only `/api/predict` and `/api/recommendations` are answered from bundled output, and sync is off.
- **Demo data is generated by the real backend in-process (bench/build_demo.py)**: the precomputed scores, reasons and taste match are exactly what the full app would show for that profile.
- **The sample profile comes from a hidden utility (vote average + genre tastes + noise) over the 120 built-in films**: it looks like a real person's ranking, and leaves 25 seen-but-unranked films so the duel has work to do.
- **Demo recommendations are fixed at build time**: a static site can't refit the model; the demo bar says what needs the full app.
- **Drawn posters and the TMDB mock in the demo**: no TMDB images or key in a public bundle; the Pages workflow greps the bundle for TMDB image paths and IMDb ids before deploying.
- **The demo's TV views show a note linking to the screenshots**: IMDb data can't be redistributed.
- **One screenshot of a single show's deep dive is committed**: it illustrates the feature (a picture of 73 episode ratings), not the dataset; no IMDb files or tables are in the repo.
- **"Watch together" only suggests kinds both people have rated**: two film-only profiles were being offered TV series that neither model knows anything about.
- **Screenshots and the GIF come from a Playwright spec (`make screenshots`)**: reproducible after UI changes; the GIF is 43 frames at 3 fps through an ffmpeg palette (158 KB).
- **The GitHub Pages source must be switched to "GitHub Actions" by the repo owner**: the session's token can't change repository settings.
- **Removed the unused `api/app/routes` package**: an empty leftover from Phase 2.
