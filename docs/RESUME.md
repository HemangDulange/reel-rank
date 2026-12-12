# Reel Rank: resume and LinkedIn text

All numbers come from the benchmarks in this repo ([bench/MODEL.md](../bench/MODEL.md), [bench/IMDB.md](../bench/IMDB.md),
[bench/LETTERBOXD.md](../bench/LETTERBOXD.md)).

## Resume bullets

**Reel Rank** — full-stack film & TV ranking app · React, TypeScript, FastAPI, DuckDB, NumPy/SciPy · [github.com/HemangDulange/reel-rank](https://github.com/HemangDulange/reel-rank) · [live demo](https://hemangdulange.github.io/reel-rank/)

- Built a per-user Bradley–Terry preference model with a 557-feature content prior (incl. MiniLM text embeddings) that ranks unseen titles at Kendall τ 0.444 / 72.2% pairwise accuracy across 200 simulated users (vs 0.054 for a popularity baseline), and used its predictions to cut duels per ranked title by 10–14%.
- Engineered a DuckDB pipeline that turns IMDb's 10.1M episode rows into a 15 MB Parquet table in 11 s, then runs vote-weighted PELT changepoint detection with a modified-BIC penalty on 9,967 shows in 150 s on 2 cores (1.8 GB peak), recovering 9 of 10 known quality drops with a 2.7% false-alarm rate.
- Shipped a local-first React/TypeScript + FastAPI app with IndexedDB sync, a rate-limited TMDB proxy, and a Letterboxd importer whose fuzzy matcher reaches 100% precision and 99% recall on a 300-film benchmark of remakes and foreign titles; covered by 155 automated tests, Docker Compose, and GitHub Actions CI/Pages.

## LinkedIn project description

Reel Rank is a film and TV ranking app where you answer quick "which do you like more?" duels and a personal Bradley–Terry model learns your taste, guiding the next duels and recommending unseen titles with a reason. It also detects where TV shows changed in quality from IMDb episode ratings (PELT changepoints over 9,967 shows), imports Letterboxd histories, and scores taste compatibility between friends; built with React/TypeScript, FastAPI, DuckDB and NumPy, with a live in-browser demo.
