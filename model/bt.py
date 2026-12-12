"""Bradley–Terry preference model with a content-feature prior.

Each title i has a latent score

    s_i = b_i + w · x_i + β · liked_i

where x_i are its content features, w is shared across titles (what the user likes in general), b_i is a per-title
offset (what the features can't explain) and β is a small bonus for liked titles. The probability that i beats j is
σ(s_i − s_j). We fit by minimising the weighted logistic loss over comparisons plus L2 penalties:

    L = Σ_k c_k · log(1 + exp(−(s_win − s_lose)))  +  λ_b/2 ‖b‖²  +  λ_w/2 ‖w‖²  +  λ_β/2 β²

Comparisons are every duel (weight 1) plus soft pairs implied by star ratings (weight grows with the star gap).
For an unseen title b = 0, so its score is w · x: the feature prior is what predicts where new titles land.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from scipy.optimize import minimize
from scipy.special import expit


@dataclass
class Comparisons:
    win: np.ndarray  # index of the preferred title
    lose: np.ndarray
    weight: np.ndarray

    @classmethod
    def empty(cls) -> Comparisons:
        z = np.zeros(0, dtype=np.int64)
        return cls(z, z.copy(), np.zeros(0))

    def __len__(self) -> int:
        return len(self.win)

    def concat(self, other: Comparisons) -> Comparisons:
        return Comparisons(
            np.concatenate([self.win, other.win]),
            np.concatenate([self.lose, other.lose]),
            np.concatenate([self.weight, other.weight]),
        )


def duel_comparisons(duels: list[tuple[str, str]], index: dict[str, int], weight: float = 1.0) -> Comparisons:
    pairs = [(index[w], index[lo]) for w, lo in duels if w in index and lo in index and w != lo]
    if not pairs:
        return Comparisons.empty()
    a = np.asarray(pairs, dtype=np.int64)
    return Comparisons(a[:, 0], a[:, 1], np.full(len(a), weight))


def star_comparisons(
    ratings: dict[str, int], index: dict[str, int], weight: float = 0.3, max_pairs: int = 4000, seed: int = 0
) -> Comparisons:
    """Soft comparisons from stars: a title rated higher beats one rated lower, more confidently the bigger the gap."""
    items = [(index[t], r) for t, r in ratings.items() if t in index]
    pairs = [(i, j, ri - rj) for i, ri in items for j, rj in items if ri - rj >= 2]
    if not pairs:
        return Comparisons.empty()
    if len(pairs) > max_pairs:
        rng = np.random.default_rng(seed)
        pairs = [pairs[k] for k in rng.choice(len(pairs), max_pairs, replace=False)]
    a = np.asarray(pairs, dtype=np.float64)
    return Comparisons(a[:, 0].astype(np.int64), a[:, 1].astype(np.int64), weight * np.minimum(1.0, a[:, 2] / 4.0))


@dataclass
class BTModel:
    lam_b: float = 1.0
    lam_w: float = 3.0
    lam_like: float = 4.0
    use_offsets: bool = True
    w: np.ndarray = field(default_factory=lambda: np.zeros(0))
    b: np.ndarray = field(default_factory=lambda: np.zeros(0))
    beta: float = 0.0
    n_iter: int = 0

    # ---------- objective ----------
    def _unpack(self, theta: np.ndarray, n: int, d: int) -> tuple[np.ndarray, np.ndarray, float]:
        w = theta[:d]
        b = theta[d : d + n] if self.use_offsets else np.zeros(n)
        beta = theta[-1]
        return w, b, float(beta)

    def loss_grad(
        self, theta: np.ndarray, X: np.ndarray, comps: Comparisons, liked: np.ndarray
    ) -> tuple[float, np.ndarray]:
        n, d = X.shape
        w, b, beta = self._unpack(theta, n, d)
        s = b + X @ w + beta * liked
        m = s[comps.win] - s[comps.lose]
        c = comps.weight
        loss = float(np.sum(c * np.logaddexp(0.0, -m)))
        g_m = -c * expit(-m)  # dL/dm
        g_s = np.zeros(n)
        np.add.at(g_s, comps.win, g_m)
        np.add.at(g_s, comps.lose, -g_m)
        g_w = X.T @ g_s + self.lam_w * w
        g_beta = float(g_s @ liked) + self.lam_like * beta
        loss += 0.5 * self.lam_w * float(w @ w) + 0.5 * self.lam_like * beta * beta
        parts = [g_w]
        if self.use_offsets:
            loss += 0.5 * self.lam_b * float(b @ b)
            parts.append(g_s + self.lam_b * b)
        parts.append(np.array([g_beta]))
        return loss, np.concatenate(parts)

    def n_params(self, n: int, d: int) -> int:
        return d + (n if self.use_offsets else 0) + 1

    # ---------- fitting ----------
    def fit(self, X: np.ndarray, comps: Comparisons, liked: np.ndarray | None = None, maxiter: int = 300) -> BTModel:
        n, d = X.shape
        liked = np.zeros(n) if liked is None else np.asarray(liked, dtype=np.float64)
        theta0 = np.zeros(self.n_params(n, d))
        if len(comps) == 0:
            self.w, self.b, self.beta = np.zeros(d), np.zeros(n), 0.0
            return self
        res = minimize(
            self.loss_grad,
            theta0,
            args=(X.astype(np.float64), comps, liked),
            jac=True,
            method="L-BFGS-B",
            options={"maxiter": maxiter},
        )
        self.w, self.b, self.beta = self._unpack(res.x, n, d)
        self.b = np.array(self.b)
        self.n_iter = int(res.nit)
        return self

    # ---------- prediction ----------
    def scores(self, X: np.ndarray, liked: np.ndarray | None = None) -> np.ndarray:
        """Scores for the titles the model was fitted on (offsets included)."""
        s = X @ self.w + (self.b if len(self.b) == len(X) else 0.0)
        return s + (self.beta * liked if liked is not None else 0.0)

    def predict_score(self, x: np.ndarray, offset: float = 0.0) -> float:
        """Score of any title from its features (b = 0 for a title the model has never seen)."""
        return float(x @ self.w + offset)

    @staticmethod
    def predict_rank_position(score: float, ranking_scores: np.ndarray) -> int:
        """0-based position a title with this score would take in a ranking (sorted best first) of known scores."""
        return int(np.sum(np.asarray(ranking_scores) > score))

    def contributions(self, x: np.ndarray) -> np.ndarray:
        return self.w * x
