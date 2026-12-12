# Reel Rank

**Rank films and TV by answering "which do you like more?", and let a personal preference model learn your taste from every answer.** Reel Rank turns a few seconds of duels into a full ranking, explains its recommendations ("because you ranked *Se7en* and *Chinatown* highly"), finds the exact episode where a TV show lost its way, imports your Letterboxd history, and tells you how compatible your taste is with a friend's.

**Live demo: https://hemangdulange.github.io/reel-rank/** (runs entirely in your browser with a sample profile; no account, no server)

![Ranking a film through duels](docs/screenshots/duel.gif)

## Headline numbers

| | |
|---|---|
| Preference model, held-out titles (200 simulated users) | **Kendall τ 0.444 / 72.2% pairwise accuracy**, vs 0.054 for a popularity baseline and 0.374 for content features alone ([bench/MODEL.md](bench/MODEL.md)) |
| Model-guided duels | **10–14% fewer comparisons** per inserted title, final ranking accuracy within 0.005 τ ([bench/MODEL.md](bench/MODEL.md)) |
| IMDb pipeline | **10.1M episode rows → 886k rated episodes of 47.5k series** in 11 s with DuckDB; changepoints for **9,967 shows in 150 s**, 1.8 GB peak RAM on 2 cores ([bench/IMDB.md](bench/IMDB.md)) |
| Changepoint detector | **9 / 10** known quality shifts found within ±3 episodes; **2.7%** false alarms on steady shows ([docs/changepoint-validation.md](docs/changepoint-validation.md)) |
| Letterboxd → TMDB matching (300-film benchmark with remakes and foreign titles) | **100% precision, 99.0% recall** on automatic matches; the right film is offered for every reviewed row ([bench/LETTERBOXD.md](bench/LETTERBOXD.md)) |
| Tests | 105 Python (pytest + Hypothesis), 40 TypeScript (Vitest + fast-check), 10 Playwright end-to-end |

## Screenshots

| | |
|---|---|
| ![Ranked list and duel](docs/screenshots/ranked-list.png) | ![Poster wall](docs/screenshots/poster-wall.png) |
| Your ranking next to the current duel | The poster wall (drawn posters; real TMDB posters in the full app) |
| ![Recommendations with explanations](docs/screenshots/recommendations.png) | ![Taste match](docs/screenshots/taste-match.png) |
| "For you": picked by your own model, each with a reason | Taste match with a friend |
| ![TV deep dive](docs/screenshots/tv-deep-dive.png) | ![TV leaderboard](docs/screenshots/tv-leaderboard.png) |
| TV deep dive: episode heatmap and the detected quality drop | Leaderboards: most consistent, highest peaks, biggest drops |

## What it does

- **Duel ranking.** Pick the better of two titles; binary insertion places each new title in about log₂(n) picks. Stars split titles into buckets so you only compare like with like. Drag to fine-tune, undo anything.
- **A preference model per person.** Every duel is stored. A Bradley–Terry model with a content prior learns your taste and (a) starts each new duel near where it predicts the title belongs, (b) recommends unseen titles with a plain-English reason.
- **TV deep dive.** For any show with 20+ rated episodes: a season × episode heatmap, the rating line with detected "eras", and a one-line verdict such as *"Quality dropped from 8.4 to 4.1 starting S06E01."* Plus leaderboards of the most consistent shows and the biggest drops.
- **Letterboxd import.** Upload the export ZIP; films are matched to TMDB, uncertain ones go to a review screen, and your stars become comparisons the model learns from immediately.
- **Taste match.** Swap a small profile file with a friend: compatibility score, what you both love, what you'll argue about, and what to watch together.
- **Local-first.** Everything works offline in IndexedDB; with the backend running, data syncs between devices (last-writer-wins per record).

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (React + TypeScript)"]
    UI["Duels · ranking · discover<br/>deep dive · taste match"]
    IDB[("IndexedDB<br/>titles, stars, duels, outbox")]
    UI <--> IDB
  end
  subgraph API["FastAPI backend"]
    Sync["Sync<br/>(last-writer-wins per record)"]
    Proxy["TMDB proxy<br/>cache · rate limit · retries"]
    Model["Preference model<br/>Bradley–Terry + features"]
    TV["TV endpoints"]
    LB["Letterboxd import<br/>+ taste match"]
    DB[("SQLite<br/>profiles, duels, ratings")]
    Sync --> DB
    Model --> DB
    LB --> Proxy
    LB --> Model
  end
  subgraph Offline["Offline jobs"]
    Pipe["IMDb pipeline<br/>DuckDB → Parquet → PELT"]
    Emb["MiniLM embeddings<br/>(CPU, cached)"]
  end
  IDB <-->|outbox / pull| Sync
  UI -->|/api/tmdb/*| Proxy
  UI -->|predict · recommendations| Model
  UI --> TV
  UI --> LB
  Proxy -->|key from .env| TMDB(["TMDB API"])
  IMDb(["IMDb datasets"]) --> Pipe --> TV
  Emb --> Model
```

The Pages demo is the same web app built with `VITE_DEMO=1`: no backend, a sample profile, and model output precomputed by the real backend at build time.

## How the preference model works

Imagine every title has a hidden "how much I like it" number, its *strength*. Bradley–Terry says: when you compare A and B, the chance you pick A is

  P(A beats B) = 1 / (1 + e^−(s_A − s_B))

So if A's strength is a lot higher, you almost always pick A; if they're close, it's a coin flip. Fitting the model means finding the strengths that make your actual answers most likely.

Plain Bradley–Terry can only score titles you've already compared. Reel Rank writes each strength as

  s = (personal offset) + w · (title features) + β · liked

The **features** describe the title: genres, decade, film or TV, runtime, popularity and rating, cast and crew, keywords, and a 384-dimensional sentence embedding of the plot (all-MiniLM-L6-v2, on CPU). The weights **w** are *your* taste: how much you like crime, the 1970s, a particular director. Because unseen titles have features too, the model can score them, which is what powers recommendations and guided duels. The **offset** captures what features can't ("I just love this one"), and is pulled toward zero (L2 regularisation) so it only moves when your duels insist.

Stars become soft comparisons (a 5-star film "beats" a 3-star one, with a small weight), likes add a bonus, and the whole thing is a regularised logistic regression solved with L-BFGS in milliseconds. Gradients are checked numerically and the fitter recovers known parameters in tests.

To guide a duel, the model predicts the new title's position and **gallops** outward from there (compare at ±1, ±2, ±4… then binary search), which costs fewer picks when the guess is good and at most about twice as many when it's bad.

## How changepoints are found

A show's episodes, in air order, form a noisy series of ratings. The question is where the *average* quality changes.

1. **Weights.** Each episode counts by log(1 + votes), so a 3-vote special barely matters and a finale's vote spike can't dominate.
2. **Search.** PELT (Pruned Exact Linear Time, via `ruptures`) finds the segmentation that minimises the weighted squared error of each segment around its own mean, plus a penalty per extra segment. A custom cost on prefix sums makes each segment cost O(1). Segments must be at least 5 episodes long.
3. **How many shifts?** Run PELT over a grid of penalties and keep the answer with the best **modified BIC** (Zhang & Siegmund), which penalises extra changepoints more honestly than plain BIC: false alarms on simulated steady shows fell from 6.0% to 2.7%.
4. **Report.** Each shift gets its size (old mean → new mean) and an effect size (difference ÷ pooled spread); the summary sentence describes the largest one. Consistency = 1 / (1 + weighted variance).

The detector was checked against 10 shifts fixed in advance from critical consensus (*Game of Thrones* S8, *The Office* after Michael, *House of Cards* S6, …): 9 found within ±3 episodes. The miss (*Westworld*) is documented.

## From v1 to v2

v1 ([commit 28ac979](https://github.com/HemangDulange/reel-rank/commit/28ac979)) was a single 1,100-line HTML file: duel ranking over 120 films, stars, TMDB posters, Wikipedia fallbacks, recommendations, all in localStorage, with the TMDB key typed into the browser.

v2 keeps every v1 feature and the look (the original lives on in [`legacy/`](legacy/index.html), now with an "Export JSON" button, and v2 imports that file losslessly) and rebuilds it as:

- a **React + TypeScript** app with an IndexedDB repository, undo, and offline-first sync;
- a **FastAPI** backend that owns the TMDB key (the browser never sees it), with caching, a token-bucket rate limiter and retries;
- a **learned model** instead of TMDB's generic "similar titles", every duel logged so it keeps improving;
- an **IMDb data pipeline** (DuckDB, Parquet) with statistical changepoint detection;
- **Letterboxd import** and **taste match**;
- benchmarks for every claim, 155 automated tests, Docker, CI and a static demo.

## Quickstart

```bash
git clone https://github.com/HemangDulange/reel-rank.git
cd reel-rank
make install                 # Python venv (.venv) + npm packages
cp .env.example .env         # then put your free TMDB key after TMDB_API_KEY=
make dev                     # API on :8000, web on http://localhost:5173
```

Or with Docker:

```bash
cp .env.example .env
docker compose up --build    # web on http://localhost:8080, API on :8000
```

Without a TMDB key everything still works: titles get drawn posters, and Letterboxd films are imported by title and year.

Optional extras:

```bash
make imdb          # download IMDb's public datasets (~300 MB, personal non-commercial use) and build the TV data, ~3 min
make bench         # re-run the model, IMDb and Letterboxd benchmarks
make test          # Python + TypeScript tests;  make e2e for Playwright;  make lint
make demo          # build the backend-free GitHub Pages demo into web/dist
make screenshots   # regenerate docs/screenshots (needs make imdb)
```

## Project structure

```
api/          FastAPI app: TMDB proxy, sync, model, TV, Letterboxd and taste endpoints (+ tests)
model/        Features, Bradley–Terry model, guided insertion, synthetic users, taste match (+ tests)
pipelines/    IMDb download → DuckDB → Parquet, PELT changepoints, validation (+ synthetic test data)
bench/        Benchmarks and their reports: MODEL.md, IMDB.md, LETTERBOXD.md; demo data builder
web/          React + TypeScript app (src/), Vitest unit tests, Playwright e2e/ e2e-demo/ shots/
legacy/       v1, unchanged apart from Export JSON
docs/         Changepoint validation, screenshots, resume notes
data/         Local only (gitignored): SQLite database, IMDb cache, embedding cache, your exports
```

Design notes live in [SPEC.md](SPEC.md), every judgement call with its reason in [DECISIONS.md](DECISIONS.md), and the build log in [PROGRESS.md](PROGRESS.md).

## Tech stack

**Frontend:** React 18, TypeScript, Vite, IndexedDB, hand-written SVG charts · **Backend:** Python 3.11, FastAPI, SQLModel/SQLite, httpx · **Model:** NumPy, SciPy (L-BFGS), scikit-learn, sentence-transformers (MiniLM, CPU) · **Data:** DuckDB, Parquet (pyarrow), ruptures · **Testing:** pytest, Hypothesis, Vitest, fast-check, Playwright · **Ops:** Docker Compose, GitHub Actions (CI + Pages), Makefile, ruff

## Data and licences

Film and TV metadata and posters come from [TMDB](https://www.themoviedb.org/) (this product uses the TMDB API but is not endorsed or certified by TMDB). Episode ratings come from [IMDb's non-commercial datasets](https://developer.imdb.com/non-commercial-datasets/) and are downloaded on your machine for personal use; they are never committed or included in the public demo.
