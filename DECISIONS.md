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
