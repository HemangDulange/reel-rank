"""Serving the preference model: per-profile fits (cached), predictions and the own recommender."""

from __future__ import annotations

import threading
from dataclasses import dataclass

import numpy as np
from sqlmodel import Session, col, func, select

from model.bt import BTModel, duel_comparisons, star_comparisons
from model.features import Embedder, FeatureBuilder, TitleMeta, catalog_features

from .models import Duel, Like, Ranking, Rating, Title, Watched

# tuned on synthetic users (bench/MODEL.md)
LAM_B, LAM_W, STAR_WEIGHT = 1.0, 3.0, 0.1

# numeric features read differently depending on which side of average the title is: (above, below)
GROUP_LABELS = {
    "rating": ("highly rated", "less acclaimed"),
    "popularity": ("popular", "under the radar"),
    "votes": ("widely seen", "a hidden gem"),
    "runtime": ("longer", "shorter"),
    "tv": ("a series", "a film"),
}


@dataclass
class Fit:
    model: BTModel
    ids: list[str]
    index: dict[str, int]
    X: np.ndarray
    scores: np.ndarray
    n_duels: int
    n_ratings: int


class ModelService:
    def __init__(self, embedder: Embedder | None = None):
        titles, X, fb = catalog_features()
        self.fb = FeatureBuilder(stats=fb.stats, embedder=embedder or Embedder())
        self.cat_titles = titles
        self.cat_X = X
        self.cat_row = {t.id: i for i, t in enumerate(titles)}
        self.cat_by_tmdb = {(t.kind, t.tmdb_id): i for i, t in enumerate(titles) if t.tmdb_id}
        self._cache: dict[str, tuple[tuple, Fit]] = {}
        self._lock = threading.Lock()

    # ---------- features ----------
    def _meta_from_db(self, t: Title) -> TitleMeta:
        m = t.meta or {}
        return TitleMeta(
            id=t.id,
            title=t.title,
            year=t.year,
            kind=t.kind,
            genres=[g for g in m.get("g", []) if isinstance(g, int)],
            runtime=m.get("runtime"),
            popularity=m.get("pop"),
            vote_average=m.get("va"),
            vote_count=m.get("vc") or (50 if m.get("va") else None),
            people=m.get("people", []),
            keywords=m.get("kw", []),
            overview=m.get("ov") or "",
            tmdb_id=t.tmdb_id,
        )

    def features(self, s: Session, ids: list[str]) -> tuple[list[str], np.ndarray]:
        """Feature rows for the ids we know anything about (catalogue first, then the titles table)."""
        rows: list[np.ndarray | None] = [None] * len(ids)
        missing: list[int] = []
        for k, i in enumerate(ids):
            if i in self.cat_row:
                rows[k] = self.cat_X[self.cat_row[i]]
            else:
                missing.append(k)
        if missing:
            db = {t.id: t for t in s.exec(select(Title).where(col(Title.id).in_([ids[k] for k in missing])))}
            metas, where = [], []
            for k in missing:
                t = db.get(ids[k])
                if t is None:
                    continue
                cat = self.cat_by_tmdb.get((t.kind, t.tmdb_id)) if t.tmdb_id else None
                if cat is not None:
                    rows[k] = self.cat_X[cat]
                else:
                    metas.append(self._meta_from_db(t))
                    where.append(k)
            if metas:
                X = self.fb.matrix(metas)
                for k, x in zip(where, X, strict=True):
                    rows[k] = x
        kept = [(i, r) for i, r in zip(ids, rows, strict=True) if r is not None]
        if not kept:
            return [], np.zeros((0, self.fb.dim))
        return [i for i, _ in kept], np.stack([r for _, r in kept])

    # ---------- fitting ----------
    def _signature(self, s: Session, pid: str) -> tuple:
        def stats(model, ts):
            return tuple(s.exec(select(func.count(), func.max(ts)).where(model.profile_id == pid)).one())

        return (
            stats(Duel, Duel.created_at)
            + stats(Rating, Rating.updated_at)
            + stats(Like, Like.updated_at)
            + stats(Ranking, Ranking.position)
        )

    def fit(self, s: Session, pid: str) -> Fit | None:
        sig = self._signature(s, pid)
        with self._lock:
            hit = self._cache.get(pid)
            if hit and hit[0] == sig:
                return hit[1]
        duels = [(d.winner_id, d.loser_id) for d in s.exec(select(Duel).where(Duel.profile_id == pid))]
        ratings = {r.title_id: r.stars for r in s.exec(select(Rating).where(Rating.profile_id == pid))}
        liked = {x.title_id for x in s.exec(select(Like).where(Like.profile_id == pid))}
        ranked = [
            r.title_id for r in s.exec(select(Ranking).where(Ranking.profile_id == pid).order_by(col(Ranking.position)))
        ]
        if not duels and len(ratings) < 2:
            return None
        universe = list(dict.fromkeys([*ranked, *ratings, *liked, *(x for d in duels for x in d)]))
        ids, X = self.features(s, universe)
        if len(ids) < 2:
            return None
        index = {t: i for i, t in enumerate(ids)}
        comps = duel_comparisons(duels, index).concat(star_comparisons(ratings, index, weight=STAR_WEIGHT))
        if len(comps) == 0:
            return None
        lv = np.array([1.0 if t in liked else 0.0 for t in ids])
        model = BTModel(lam_b=LAM_B, lam_w=LAM_W).fit(X, comps, lv)
        fit = Fit(model, ids, index, X, model.scores(X, lv), len(duels), len(ratings))
        with self._lock:
            self._cache[pid] = (sig, fit)
        return fit

    # ---------- prediction ----------
    def score_ids(self, s: Session, fit: Fit, ids: list[str]) -> dict[str, float]:
        out = {t: float(fit.scores[fit.index[t]]) for t in ids if t in fit.index}
        rest = [t for t in ids if t not in out]
        kept, X = self.features(s, rest)
        for t, x in zip(kept, X, strict=True):
            out[t] = fit.model.predict_score(x)
        return out

    def ranking_by_kind(self, s: Session, pid: str) -> dict[str, list[str]]:
        rows = s.exec(select(Ranking).where(Ranking.profile_id == pid).order_by(col(Ranking.position))).all()
        kinds = {t.id: t.kind for t in s.exec(select(Title).where(col(Title.id).in_([r.title_id for r in rows])))}
        out: dict[str, list[str]] = {"movie": [], "tv": []}
        for r in rows:
            k = kinds.get(r.title_id) or (
                self.cat_titles[self.cat_row[r.title_id]].kind if r.title_id in self.cat_row else None
            )
            out[k or ("tv" if r.title_id.endswith("-tv") else "movie")].append(r.title_id)
        return out

    def kind_of(self, s: Session, tid: str) -> str:
        if tid in self.cat_row:
            return self.cat_titles[self.cat_row[tid]].kind
        t = s.get(Title, tid)
        return t.kind if t else ("tv" if tid.endswith("-tv") else "movie")

    # ---------- explanations ----------
    def explain(
        self, fit: Fit, x: np.ndarray, top_titles: list[str], names: dict[str, str]
    ) -> tuple[list[str], list[str]]:
        c = fit.model.contributions(x)
        groups: dict[str, float] = {}
        sign: dict[str, float] = {}
        for j, v in enumerate(c):
            g = self.fb.group_of(j)
            if g:
                groups[g] = groups.get(g, 0.0) + float(v)
                sign[g] = sign.get(g, 0.0) + float(x[j])
        label = lambda g: GROUP_LABELS[g][0 if sign[g] >= 0 else 1] if g in GROUP_LABELS else g  # noqa: E731
        reasons = list(dict.fromkeys(label(g) for g, v in sorted(groups.items(), key=lambda kv: -kv[1]) if v > 0.05))[
            :2
        ]
        pos = np.maximum(c, 0)
        sims = []
        for t in top_titles:
            if t in fit.index:
                sims.append((float(pos @ np.maximum(fit.model.contributions(fit.X[fit.index[t]]), 0)), t))
        because = [names.get(t, t) for sim, t in sorted(sims, reverse=True)[:2] if sim > 0]
        return because, reasons

    def recommend(
        self,
        s: Session,
        pid: str,
        kind: str = "all",
        limit: int = 24,
        from_year: int = 0,
        exclude: set[str] | None = None,
    ) -> list[dict]:
        fit = self.fit(s, pid)
        if fit is None:
            return []
        seen = set(fit.ids) | (exclude or set())
        seen |= {w.title_id for w in s.exec(select(Watched).where(Watched.profile_id == pid))}
        seen_tmdb = {
            (t.kind, t.tmdb_id) for t in s.exec(select(Title).where(col(Title.id).in_(list(seen)))) if t.tmdb_id
        }
        seen_tmdb |= {
            (self.cat_titles[self.cat_row[t]].kind, self.cat_titles[self.cat_row[t]].tmdb_id)
            for t in seen
            if t in self.cat_row
        }
        cand = [
            i
            for i, t in enumerate(self.cat_titles)
            if t.id not in seen
            and (t.kind, t.tmdb_id) not in seen_tmdb
            and (kind == "all" or t.kind == kind)
            and (not from_year or (t.year or 0) >= from_year)
        ]
        if not cand:
            return []
        scores = self.cat_X[cand] @ fit.model.w
        order = np.argsort(-scores)[:limit]
        top = [fit.ids[i] for i in np.argsort(-fit.scores)[:30]]
        names = {t.id: t.title for t in s.exec(select(Title).where(col(Title.id).in_(top)))}
        names.update({t: self.cat_titles[self.cat_row[t]].title for t in top if t in self.cat_row})
        out = []
        for k in order:
            t = self.cat_titles[cand[k]]
            because, reasons = self.explain(fit, self.cat_X[cand[k]], top, names)
            why = (f"Because you ranked {' and '.join(because)} highly" if because else "Matches your taste") + (
                f" · {', '.join(reasons)}" if reasons else ""
            )
            out.append(
                {
                    "id": t.id,
                    "title": t.title,
                    "year": t.year,
                    "kind": t.kind,
                    "tmdb_id": t.tmdb_id,
                    "score": float(scores[k]),
                    "because": because,
                    "reasons": reasons,
                    "why": why,
                }
            )
        return out

    # ---------- profiles from files (taste match) ----------
    def _cat_index(self, p, tid: str) -> int | None:
        if tid in self.cat_row:
            return self.cat_row[tid]
        t = p.titles.get(tid) or {}
        kind = "tv" if t.get("k") == "tv" or tid.endswith("-tv") else "movie"
        return self.cat_by_tmdb.get((kind, t.get("tm"))) if t.get("tm") else None

    def genres_of(self, p, tid: str) -> list[int]:
        i = self._cat_index(p, tid)
        if i is not None:
            return list(self.cat_titles[i].genres)
        return [g for g in (p.titles.get(tid) or {}).get("g") or [] if isinstance(g, int)]

    def fit_profile(self, p) -> BTModel | None:
        """Fit the preference model on a profile file (ranking-derived comparisons + stars + likes)."""
        from model.evaluate import comps_from_ranking

        metas: list[TitleMeta] = []
        rows: list[np.ndarray] = []
        ids: list[str] = []
        for tid in p.seen():
            i = self._cat_index(p, tid)
            if i is not None:
                rows.append(self.cat_X[i])
                ids.append(tid)
            else:
                t = p.titles.get(tid) or {}
                metas.append(
                    TitleMeta(
                        id=tid,
                        title=t.get("t", ""),
                        year=t.get("y"),
                        kind="tv" if t.get("k") == "tv" else "movie",
                        genres=[g for g in t.get("g") or [] if isinstance(g, int)],
                        tmdb_id=t.get("tm"),
                    )
                )
        if metas:
            rows.extend(self.fb.matrix(metas))
            ids.extend(m.id for m in metas)
        if len(ids) < 2:
            return None
        index = {t: i for i, t in enumerate(ids)}
        comps = star_comparisons(p.ratings, index, weight=STAR_WEIGHT)
        for order in p.ranking.values():
            comps = comps.concat(comps_from_ranking([t for t in order if t in index], index))
        if len(comps) == 0:
            return None
        X = np.stack(rows)
        lv = np.array([1.0 if t in p.likes else 0.0 for t in ids])
        return BTModel(lam_b=LAM_B, lam_w=LAM_W).fit(X, comps, lv)

    def watch_together(self, a, b, limit: int = 10) -> list[dict]:
        """Catalogue titles neither has seen that both are predicted to like (both z-scores > 0.5), best minimum first."""
        from model.taste import zscores

        ma, mb = self.fit_profile(a), self.fit_profile(b)
        if ma is None or mb is None:
            return []
        seen = {a.key(t) for t in a.seen()} | {b.key(t) for t in b.seen()} | a.seen() | b.seen()

        def kinds(p) -> set[str]:
            out = set()
            for t in p.seen():
                i = self._cat_index(p, t)
                out.add(self.cat_titles[i].kind if i is not None else ("tv" if t.endswith("-tv") else "movie"))
            return out

        both = kinds(a) & kinds(b)  # two film people get films, not TV neither has rated
        cand = [
            i
            for i, t in enumerate(self.cat_titles)
            if t.kind in both
            and t.id not in seen
            and f"{t.kind}:{t.tmdb_id}" not in seen
            and (t.vote_count or 0) >= 500
        ]
        if not cand:
            return []
        za, zb = zscores(self.cat_X[cand] @ ma.w), zscores(self.cat_X[cand] @ mb.w)
        low = np.minimum(za, zb)
        out = []
        for k in np.argsort(-low):
            if low[k] <= 0.5 or len(out) >= limit:
                break
            t = self.cat_titles[cand[k]]
            out.append(
                {
                    "id": t.id,
                    "title": t.title,
                    "year": t.year,
                    "kind": t.kind,
                    "tmdb_id": t.tmdb_id,
                    "you": round(float(za[k]), 2),
                    "them": round(float(zb[k]), 2),
                }
            )
        return out
