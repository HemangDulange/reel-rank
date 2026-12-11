# Reel Rank

A personal film and TV ranking app: rank titles through head-to-head duels, rate with stars, and get recommendations based on your own top picks.

## v1 (this commit)

The original single-file version (`index.html`): pairwise duel ranking, separate movie and TV rankings, star ratings, TMDB posters, search and recommendations, and stats. Data is stored in the browser's localStorage.

To run it, open `index.html` in a browser. On first load it asks for a TMDB API key (free at https://www.themoviedb.org/settings/api); the key is kept only in your browser and never committed to this repo.

## Roadmap

v2 turns this into a full-stack app with a learned personal preference model, IMDb-powered TV show deep-dives, Letterboxd import and taste matching. See `PROGRESS.md` once it exists.
