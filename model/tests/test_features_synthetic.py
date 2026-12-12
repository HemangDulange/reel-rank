from __future__ import annotations

import numpy as np

from model.evaluate import kendall_and_accuracy, pair_metrics
from model.features import EMB_DIM, Embedder, FeatureBuilder, TitleMeta, catalog_features, load_catalog
from model.synthetic import make_user, simulate_ranking
from model.text import film_id, slug


def test_ids_match_the_web_app():
    assert slug("8½") == "81-2"
    assert film_id("The Godfather", 1972) == "the-godfather-1972"
    assert film_id("Panchayat", 2020, "tv") == "panchayat-2020-tv"
    assert film_id("Mystery", None) == "mystery-x"


def test_catalog_fixture_covers_v1_titles():
    titles, emb = load_catalog()
    ids = {t.id for t in titles}
    assert len(titles) > 1000 and emb.shape == (len(titles), EMB_DIM)
    assert {"the-godfather-1972", "sholay-1975", "se7en-1995", "81-2-1963", "wall-e-2008"} <= ids
    assert np.allclose(np.linalg.norm(emb[np.linalg.norm(emb, axis=1) > 0], axis=1), 1.0, atol=1e-5)


def test_feature_vectors(tmp_path):
    fb = FeatureBuilder(embedder=Embedder(cache_dir=tmp_path))
    t = TitleMeta(
        id="x",
        year=1972,
        genres=[80, 18],
        runtime=175,
        popularity=80,
        vote_average=8.7,
        vote_count=20000,
        people=[1158, 3084],
        keywords=[818],
    )
    v = fb.vector(t, np.zeros(EMB_DIM))
    assert v.shape == (fb.dim,)
    on = [fb.names[j] for j in np.nonzero(v[:40])[0]]
    assert "genre:Crime" in on and "genre:Drama" in on and "decade:1970s" in on
    assert np.array_equal(v, fb.vector(t, np.zeros(EMB_DIM)))  # deterministic hashing
    missing = fb.vector(TitleMeta(id="y"), np.zeros(EMB_DIM))
    assert missing[fb.names.index("runtime?")] == 1 and missing[fb.names.index("rating?")] == 1
    assert fb.group_of(fb.names.index("genre:Crime")) == "Crime" and fb.group_of(fb.story.start) == "stories like it"


def test_embedder_without_text_or_model_is_zero(tmp_path):
    e = Embedder(cache_dir=tmp_path, model_name="definitely/not-a-model")
    out = e.embed(["", "some overview"])
    assert out.shape == (2, EMB_DIM) and not out.any()


def test_synthetic_users_are_deterministic_and_rank_through_duels():
    titles, X, fb = catalog_features()
    kinds = {t.id: t.kind for t in titles}
    a = simulate_ranking(make_user(7, titles, X, fb), kinds)
    b = simulate_ranking(make_user(7, titles, X, fb), kinds)
    assert a.order == b.order and a.duels == b.duels
    assert 50 <= len(a.watched) <= 300 and sorted(a.order) == sorted(a.watched)
    pos = {t: i for i, t in enumerate(a.order)}
    assert all(pos[w] < pos[lo] for w, lo in a.duels)
    assert a.prefer("the-godfather-1972", "sholay-1975") == a.prefer("the-godfather-1972", "sholay-1975")
    assert a.prefer("the-godfather-1972", "sholay-1975") != a.prefer("sholay-1975", "the-godfather-1972")


def test_pair_metrics():
    c, d, t = pair_metrics(np.array([3.0, 2.0, 1.0, 1.0]), np.array([0, 1, 2, 3]), np.zeros(4))
    assert (c, d, t) == (5, 0, 1)
    tau, acc = kendall_and_accuracy(c, d, t)
    assert tau == 5 / 6 and acc == 5.5 / 6
    c, d, t = pair_metrics(np.array([1.0, 2.0]), np.array([0, 1]), np.array([0, 1]))  # different kinds: no pairs
    assert (c, d, t) == (0, 0, 0)
