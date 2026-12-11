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
