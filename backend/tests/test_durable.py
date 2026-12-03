"""Pi Durable bridge: staging, the idempotent ensure lease, internal auth, fallback and reaper behaviour."""
import secrets
import time

import pytest
from fastapi.testclient import TestClient

import durable
import main
import store

RUN = "run123abc"
AGENT = {"id": "a1", "name": "a1", "runtime_mode": "review_only"}
PR = {"repo": "o/r", "pr_number": 7}
TOKEN = secrets.token_hex(8)
AUTH = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture()
def env(monkeypatch):
    monkeypatch.setenv("PI_DURABLE_URL", "http://worker.invalid")
    monkeypatch.setenv("PI_DURABLE_TOKEN", TOKEN)
    monkeypatch.delenv("BACKEND_API_TOKEN", raising=False)
    store._MEM.clear()
    store.rset_json(f"run:{RUN}", {"run_id": RUN, "status": "queued", "created_at": main._now_iso(), "logs": []})
    started = []
    # Executing a run would call the real pipeline; record the hand-off instead.
    monkeypatch.setattr(main, "_run_with_lease", lambda agent, pr, run_id: started.append(run_id))
    return {"client": TestClient(main.app), "started": started}


def stage():
    durable.stage(RUN, AGENT, PR)


def test_disabled_without_url_or_token(monkeypatch):
    monkeypatch.delenv("PI_DURABLE_URL", raising=False)
    monkeypatch.setenv("PI_DURABLE_TOKEN", TOKEN)
    assert durable.enabled() is False
    assert durable.verify_token(f"Bearer {TOKEN}") is True  # token alone verifies; enabled() gates the endpoints
    monkeypatch.delenv("PI_DURABLE_TOKEN")
    assert durable.verify_token("Bearer ") is False  # no configured token -> fails closed


def test_enqueue_dispatch_uses_the_worker_when_it_accepts(env, monkeypatch):
    calls = []
    monkeypatch.setattr(durable, "submit", lambda run_id: calls.append(run_id) or True)
    monkeypatch.setattr(main, "_enqueue_local", lambda *a: pytest.fail("must not run in-process"))
    main.enqueue_dispatch(AGENT, PR, RUN)
    assert calls == [RUN]
    assert durable.load(RUN) == (AGENT, PR)


def test_enqueue_dispatch_falls_back_in_process_and_clears_the_job(env, monkeypatch):
    local = []
    monkeypatch.setattr(durable, "submit", lambda run_id: False)
    monkeypatch.setattr(main, "_enqueue_local", lambda a, p, r: local.append(r))
    main.enqueue_dispatch(AGENT, PR, RUN)
    assert local == [RUN]
    assert durable.load(RUN) is None  # a late ensure must not run it a second time


def test_enqueue_dispatch_is_unchanged_when_disabled(env, monkeypatch):
    monkeypatch.delenv("PI_DURABLE_URL")
    local = []
    monkeypatch.setattr(main, "_enqueue_local", lambda a, p, r: local.append(r))
    monkeypatch.setattr(durable, "dispatch", lambda *a: pytest.fail("durable must not be touched"))
    main.enqueue_dispatch(AGENT, PR, RUN)
    assert local == [RUN]


def test_ensure_requires_the_durable_token(env):
    c = env["client"]
    assert c.post(f"/internal/durable/runs/{RUN}/ensure").status_code == 401
    assert c.post(f"/internal/durable/runs/{RUN}/ensure", headers={"Authorization": "Bearer nope"}).status_code == 401
    # the general API token is not accepted here
    monkey = {"Authorization": "Bearer something-else"}
    assert c.post(f"/internal/durable/runs/{RUN}/ensure", headers=monkey).status_code == 401


def test_ensure_is_503_when_not_configured(env, monkeypatch):
    monkeypatch.delenv("PI_DURABLE_URL")
    assert env["client"].post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH).status_code == 503


def test_ensure_rejects_a_malformed_run_id(env):
    assert env["client"].post("/internal/durable/runs/bad%20id/ensure", headers=AUTH).status_code == 400


def test_ensure_claims_once_then_reports_running(env):
    stage()
    c = env["client"]
    assert c.post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH).json() == {"state": "started"}
    assert env["started"] == [RUN]
    # the lease is held, so a replay (worker restart, retry) never starts a second execution
    assert c.post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH).json() == {"state": "running"}
    assert env["started"] == [RUN]


def test_ensure_restarts_a_run_whose_lease_expired(env):
    stage()
    c = env["client"]
    c.post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH)
    store.rdelete(f"durablelease:{RUN}")  # the executing process died; its heartbeat stopped
    store.rset_json(f"run:{RUN}", {"run_id": RUN, "status": "running", "logs": []})
    assert c.post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH).json() == {"state": "started"}
    assert env["started"] == [RUN, RUN]


@pytest.mark.parametrize(
    "status,expected",
    [("completed", "done"), ("skipped", "done"), ("failed", "failed")],
)
def test_ensure_reports_terminal_runs(env, status, expected):
    stage()
    store.rset_json(f"run:{RUN}", {"run_id": RUN, "status": status})
    assert env["client"].post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH).json() == {"state": expected}
    assert env["started"] == []


def test_ensure_missing_run_or_payload(env):
    c = env["client"]
    assert c.post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH).json() == {"state": "missing"}  # no payload
    store._MEM.clear()
    assert c.post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH).json() == {"state": "missing"}  # no run


def test_ensure_reports_busy_when_the_local_queue_is_full(env, monkeypatch):
    stage()
    monkeypatch.setattr(main, "_pending_runs", main._MAX_PENDING_RUNS)
    assert env["client"].post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH).json() == {"state": "busy"}
    assert store.rget(f"durablelease:{RUN}") is None  # released so the next poll can claim it


def test_give_up_fails_the_run_and_clears_the_job(env):
    stage()
    r = env["client"].post(f"/internal/durable/runs/{RUN}/give-up", headers=AUTH, json={"reason": "worker deadline"})
    assert r.status_code == 200
    record = store.rget_json(f"run:{RUN}")
    assert record["status"] == "failed"
    assert any("worker deadline" in line for line in record["logs"])
    assert durable.load(RUN) is None


def test_give_up_leaves_a_finished_run_alone(env):
    stage()
    store.rset_json(f"run:{RUN}", {"run_id": RUN, "status": "completed", "logs": []})
    env["client"].post(f"/internal/durable/runs/{RUN}/give-up", headers=AUTH, json={})
    assert store.rget_json(f"run:{RUN}")["status"] == "completed"


def test_heartbeat_refreshes_and_releases_the_lease(monkeypatch):
    monkeypatch.setenv("DURABLE_RUN_LEASE_S", "15")
    assert durable.claim(RUN) is True
    assert durable.claim(RUN) is False
    with durable.Heartbeat(RUN):
        assert store.rget(f"durablelease:{RUN}") == durable.INSTANCE_ID
    assert store.rget(f"durablelease:{RUN}") is None


def test_orphaned_staged_run_is_resubmitted_once_old_enough(env, monkeypatch):
    submitted = []
    monkeypatch.setattr(durable, "submit", lambda run_id: submitted.append(run_id) or True)
    stage()
    assert durable.resubmit_orphans() == 0  # too fresh: the original submit may still be in flight
    job = store.rget_json(f"durablejob:{RUN}")
    job["staged_at"] = time.time() - 600
    store.rset_json(f"durablejob:{RUN}", job)
    assert durable.resubmit_orphans() == 1
    assert submitted == [RUN]
    store.rset(f"durablesub:{RUN}", "1")  # accepted by the worker: never resubmitted again
    assert durable.resubmit_orphans() == 0


def test_reaper_spares_queued_runs_owned_by_the_worker(env):
    from datetime import datetime, timedelta, timezone

    two_hours_ago = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    other = "otherrun1"
    store.rset_json(f"run:{RUN}", {"run_id": RUN, "status": "queued", "created_at": two_hours_ago, "logs": []})
    store.rset_json(f"run:{other}", {"run_id": other, "status": "queued", "created_at": two_hours_ago, "logs": []})
    stage()  # only RUN is owned by the durable worker
    main._reap_stale_queued_runs()
    assert store.rget_json(f"run:{other}")["status"] == "failed"  # in-process only: lost on restart, so reaped
    assert store.rget_json(f"run:{RUN}")["status"] == "queued"  # the worker is still delivering it


def test_reaper_still_fails_a_worker_owned_run_past_the_workers_own_deadline(env):
    from datetime import datetime, timedelta, timezone

    ancient = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    store.rset_json(f"run:{RUN}", {"run_id": RUN, "status": "queued", "created_at": ancient, "logs": []})
    stage()
    main._reap_stale_queued_runs()
    assert store.rget_json(f"run:{RUN}")["status"] == "failed"  # a dead worker cannot strand a run forever


def test_ensure_does_not_rerun_a_run_that_finished_between_the_read_and_the_claim(env, monkeypatch):
    stage()
    # The run completes right after ensure's first status read: the stale read still says "running".
    store.rset_json(f"run:{RUN}", {"run_id": RUN, "status": "running", "logs": []})
    real_claim = durable.claim

    def claim_after_finish(run_id):
        store.rset_json(f"run:{run_id}", {"run_id": run_id, "status": "completed", "logs": []})
        return real_claim(run_id)

    monkeypatch.setattr(durable, "claim", claim_after_finish)
    assert env["client"].post(f"/internal/durable/runs/{RUN}/ensure", headers=AUTH).json() == {"state": "done"}
    assert env["started"] == []
    assert store.rget(f"durablelease:{RUN}") is None  # released, not leaked


def test_reaper_spares_a_long_running_run_whose_lease_is_alive(env):
    from datetime import datetime, timedelta, timezone

    started = (datetime.now(timezone.utc) - timedelta(hours=3)).isoformat()
    store.rset_json(f"run:{RUN}", {"run_id": RUN, "status": "running", "started_at": started, "logs": []})
    stage()
    durable.claim(RUN)  # the executing thread's heartbeat is keeping this alive
    main._reap_stale_queued_runs()
    assert store.rget_json(f"run:{RUN}")["status"] == "running"
    durable.release(RUN)  # the executor died: the lease lapses and the reaper may fail it
    main._reap_stale_queued_runs()
    assert store.rget_json(f"run:{RUN}")["status"] == "failed"
