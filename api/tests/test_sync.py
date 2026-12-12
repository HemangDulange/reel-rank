from __future__ import annotations

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st


def push(c, profile, client, changes, since=0):
    r = c.post("/api/sync", json={"profile_id": profile, "client_id": client, "since": since, "changes": changes})
    assert r.status_code == 200, r.text
    return r.json()


def meta(key, value, t, deleted=False):
    return {"entity": "meta", "key": key, "value": value, "updated_at": t, "deleted": deleted}


def test_newer_write_wins_older_is_stale(app_client, profile):
    assert push(app_client, profile, "phone", [meta("heat-1995", {"r": 6}, 100)])["accepted"] == 1
    out = push(app_client, profile, "laptop", [meta("heat-1995", {"r": 8}, 90)])  # made earlier, synced later
    assert (out["accepted"], out["stale"]) == (0, 1)
    assert app_client.get(f"/api/profiles/{profile}/ratings").json() == {"heat-1995": 6}
    assert push(app_client, profile, "laptop", [meta("heat-1995", {"r": 9}, 110)])["accepted"] == 1
    assert app_client.get(f"/api/profiles/{profile}/ratings").json() == {"heat-1995": 9}


def test_equal_timestamps_break_ties_by_client_id(app_client, profile):
    push(app_client, profile, "b-client", [meta("x", {"r": 4}, 50)])
    assert push(app_client, profile, "a-client", [meta("x", {"r": 2}, 50)])["stale"] == 1
    assert push(app_client, profile, "c-client", [meta("x", {"r": 10}, 50)])["accepted"] == 1
    assert app_client.get(f"/api/profiles/{profile}/ratings").json() == {"x": 10}


def test_same_record_resent_is_idempotent(app_client, profile):
    ch = [meta("x", {"r": 4}, 50)]
    push(app_client, profile, "a", ch)
    assert push(app_client, profile, "a", ch)["stale"] == 1


def test_delete_tombstones_propagate(app_client, profile):
    push(app_client, profile, "a", [meta("x", {"r": 4, "l": True}, 50)])
    push(app_client, profile, "a", [meta("x", None, 60, deleted=True)])
    assert app_client.get(f"/api/profiles/{profile}/ratings").json() == {}
    assert app_client.get(f"/api/profiles/{profile}/likes").json() == []
    pulled = push(app_client, profile, "b", [])["changes"]
    assert [(c["key"], c["deleted"]) for c in pulled] == [("x", True)]
    # a stale resurrect from another device loses to the tombstone
    assert push(app_client, profile, "b", [meta("x", {"r": 8}, 55)])["stale"] == 1


def test_pull_since_cursor_excludes_own_writes(app_client, profile):
    a1 = push(app_client, profile, "a", [meta("x", {"r": 4}, 1), meta("y", {"w": True}, 1)])
    assert a1["changes"] == []  # own writes are not echoed back
    b1 = push(app_client, profile, "b", [], since=0)
    assert {c["key"] for c in b1["changes"]} == {"x", "y"}
    push(app_client, profile, "a", [meta("z", {"l": True}, 2)])
    b2 = push(app_client, profile, "b", [], since=b1["cursor"])
    assert [c["key"] for c in b2["changes"]] == ["z"]
    assert b2["cursor"] > b1["cursor"]


def test_overwritten_records_are_returned_once_at_their_newest_value(app_client, profile):
    for t, r in [(1, 2), (2, 4), (3, 6)]:
        push(app_client, profile, "a", [meta("x", {"r": r}, t)])
    got = push(app_client, profile, "b", [])["changes"]
    assert [(c["key"], c["value"]) for c in got] == [("x", {"r": 6})]


def test_duels_append_only_and_flow_to_other_devices(app_client, profile):
    duel = {"entity": "duel", "key": "u1", "value": {"w": "a", "l": "b", "at": 5}, "updated_at": 5}
    derived = {
        "entity": "duel",
        "key": "derived:movie:a>c",
        "value": {"w": "a", "l": "c", "derived": True},
        "updated_at": 6,
    }
    assert push(app_client, profile, "phone", [duel, derived])["accepted"] == 2
    assert push(app_client, profile, "laptop", [duel])["stale"] == 1  # same duel id twice is ignored
    assert push(app_client, profile, "phone", [{**duel, "key": "bad", "value": {"w": "a", "l": "a"}}])["stale"] == 1
    duels = app_client.get(f"/api/profiles/{profile}/duels").json()
    assert {(d["id"], d["derived"], d["source"]) for d in duels} == {
        ("u1", False, "duel"),
        ("derived:movie:a>c", True, "derived"),
    }
    assert {c["key"] for c in push(app_client, profile, "laptop", [])["changes"]} == {"u1", "derived:movie:a>c"}


def test_two_devices_editing_offline_converge(app_client, profile):
    phone = [
        meta("a", {"r": 2}, 10),
        meta("b", {"r": 4}, 30),
        {"entity": "kv", "key": "order", "value": ["a", "b"], "updated_at": 30},
    ]
    laptop = [
        meta("a", {"r": 8}, 20),
        meta("b", {"r": 6}, 25),
        {"entity": "kv", "key": "order", "value": ["b", "a"], "updated_at": 20},
    ]
    p = push(app_client, profile, "phone", phone)
    lap = push(app_client, profile, "laptop", laptop)
    assert (p["accepted"], lap["accepted"], lap["stale"]) == (3, 1, 2)
    assert app_client.get(f"/api/profiles/{profile}/ratings").json() == {"a": 8, "b": 4}
    assert app_client.get(f"/api/profiles/{profile}/rankings").json()["movie"] == ["a", "b"]
    # the phone pulls the laptop's winning record
    assert [(c["key"], c["value"]) for c in push(app_client, profile, "phone", [], since=p["cursor"])["changes"]] == [
        ("a", {"r": 8})
    ]


write = st.tuples(
    st.sampled_from(["c1", "c2", "c3"]), st.sampled_from(["k1", "k2"]), st.integers(0, 20), st.integers(1, 10)
)


@settings(max_examples=60, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(writes=st.lists(write, min_size=1, max_size=25))
def test_server_converges_to_max_timestamp_then_client(app_client, writes):
    pid = app_client.post("/api/profiles", json={"name": "prop"}).json()["id"]
    for client, key, t, r in writes:
        push(app_client, pid, client, [meta(key, {"r": r}, t)])
    expected = {}
    for client, key, t, r in writes:
        if key not in expected or (t, client) > expected[key][0]:
            expected[key] = ((t, client), r)
    assert app_client.get(f"/api/profiles/{pid}/ratings").json() == {k: v[1] for k, v in expected.items()}
