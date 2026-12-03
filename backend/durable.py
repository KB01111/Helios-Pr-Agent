"""Bridge to the Pi Durable worker (``durable/``): crash-safe delivery of PR Agent runs.

Without this, a run lives only in this process: ``enqueue_dispatch`` hands it to an in-memory thread pool, so a
restart or deploy loses every queued run (the reaper then marks it failed). With ``PI_DURABLE_URL`` and
``PI_DURABLE_TOKEN`` set, the job is persisted to the shared store and handed to a durable worker that keeps
asking this backend to *ensure* the run is executing until it is terminal, surviving restarts of either side.

The worker never runs a review. It owns delivery; the review pipeline stays here. Everything is idempotent:
``claim`` is a lease, so a replayed ``ensure`` can never start a second concurrent execution of a run.

Unset (the default) -> ``enabled()`` is False and the legacy in-process path is used unchanged.
"""
from __future__ import annotations

import hmac
import logging
import os
import threading
import time
import uuid
from typing import Any

import httpx

try:
    import store
except ImportError:  # pragma: no cover - `uvicorn backend.main:app` from repo root
    from backend import store as store  # type: ignore[no-redef]

log = logging.getLogger("pr-agent.durable")

JOB_TTL_S = 7 * 24 * 3600
SUBMIT_TIMEOUT_S = 5.0
# A staged job that was never accepted by the worker (process died in between) is re-submitted after this long.
ORPHAN_AFTER_S = 60
# Unique per process so a lease can be told apart from one left by a crashed predecessor.
INSTANCE_ID = uuid.uuid4().hex


def _url() -> str:
    """Normalised worker URL: a bare ``host:port`` gets ``http://`` so a missing scheme is not a silent failure."""
    raw = os.getenv("PI_DURABLE_URL", "").strip().rstrip("/")
    if raw and "://" not in raw:
        raw = f"http://{raw}"
    return raw


def _token() -> str:
    return os.getenv("PI_DURABLE_TOKEN", "").strip()


def enabled() -> bool:
    return bool(_url() and _token())


def worker_url() -> str:
    return _url()


def worker_token() -> str:
    return _token()


def lease_seconds() -> int:
    """Short on purpose: the executing thread refreshes it, so a crashed run is picked up within this window."""
    try:
        return max(15, min(int(os.getenv("DURABLE_RUN_LEASE_S", "120")), 3600))
    except ValueError:
        return 120


def max_age_seconds() -> int:
    """How long the worker keeps a job alive before it gives up; the reaper must not fail a queued run sooner."""
    try:
        return max(60, int(os.getenv("PI_DURABLE_MAX_AGE_S", str(6 * 3600))))
    except ValueError:
        return 6 * 3600


def job_key(run_id: str) -> str:
    return f"durablejob:{run_id}"


def _submitted_key(run_id: str) -> str:
    return f"durablesub:{run_id}"


def _lease_key(run_id: str) -> str:
    return f"durablelease:{run_id}"


def verify_token(header: str | None) -> bool:
    """Constant-time check of the worker's bearer token. Fails closed when no token is configured."""
    token = _token()
    if not token:
        return False
    try:
        return hmac.compare_digest((header or "").strip().encode(), f"Bearer {token}".encode())
    except (UnicodeEncodeError, TypeError):
        return False


def stage(run_id: str, agent_cfg: dict[str, Any], pr: dict[str, Any]) -> None:
    """Persist what ``ensure`` needs to execute the run after any restart."""
    store.rset_json(job_key(run_id), {"agent_cfg": agent_cfg, "pr": pr, "staged_at": time.time()}, ex=JOB_TTL_S)


def load(run_id: str) -> tuple[dict[str, Any], dict[str, Any]] | None:
    job = store.rget_json(job_key(run_id))
    if not isinstance(job, dict) or not isinstance(job.get("agent_cfg"), dict) or not isinstance(job.get("pr"), dict):
        return None
    return job["agent_cfg"], job["pr"]


def has_job(run_id: str) -> bool:
    return isinstance(store.rget_json(job_key(run_id)), dict)


def discard(run_id: str) -> None:
    for key in (job_key(run_id), _submitted_key(run_id), _lease_key(run_id)):
        try:
            store.rdelete(key)
        except Exception as exc:
            log.warning("could not clear %s: %s", key, exc)


def submit(run_id: str) -> bool:
    """Hand a staged job to the worker. True only when the worker durably accepted it."""
    try:
        resp = httpx.post(
            f"{_url()}/v1/runs",
            # The deadline travels with the job, so the worker needs no matching setting of its own.
            json={"run_id": run_id, "max_age_s": max_age_seconds()},
            headers={"Authorization": f"Bearer {_token()}"},
            timeout=SUBMIT_TIMEOUT_S,
        )
        resp.raise_for_status()
    except Exception as exc:
        log.warning("durable worker did not accept run=%s: %s", run_id, exc)
        return False
    store.rset(_submitted_key(run_id), "1", ex=JOB_TTL_S)
    return True


def dispatch(agent_cfg: dict[str, Any], pr: dict[str, Any], run_id: str) -> bool:
    """Stage and submit. False means the caller must fall back to in-process dispatch (and the job is cleared)."""
    try:
        stage(run_id, agent_cfg, pr)
    except Exception as exc:
        log.warning("could not stage run=%s for the durable worker: %s", run_id, exc)
        return False
    if submit(run_id):
        return True
    discard(run_id)  # a local fallback must not be re-run by the orphan sweep or a late ensure
    return False


def claim(run_id: str) -> bool:
    """Take the execution lease. False while another live execution holds it."""
    return bool(store.rset(_lease_key(run_id), INSTANCE_ID, ex=lease_seconds(), nx=True))


def lease_alive(run_id: str) -> bool:
    """True while an executing thread is refreshing the lease (a crashed one lets it expire)."""
    return bool(store.rget(_lease_key(run_id)))


def release(run_id: str) -> None:
    try:
        store.rdelete(_lease_key(run_id))
    except Exception as exc:
        log.warning("could not release lease for run=%s: %s", run_id, exc)


class Heartbeat:
    """Keeps the lease alive while this process executes the run; stops (and releases) on exit."""

    def __init__(self, run_id: str) -> None:
        self._run_id = run_id
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._beat, name=f"durable-lease-{run_id[:8]}", daemon=True)

    def _beat(self) -> None:
        interval = max(5.0, lease_seconds() / 3)
        while not self._stop.wait(interval):
            try:
                store.rset(_lease_key(self._run_id), INSTANCE_ID, ex=lease_seconds())
            except Exception as exc:
                log.warning("lease heartbeat failed for run=%s: %s", self._run_id, exc)

    def __enter__(self) -> "Heartbeat":
        self._thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self._stop.set()
        release(self._run_id)


def resubmit_orphans() -> int:
    """Re-submit staged jobs the worker never accepted (the process died between staging and submitting)."""
    if not enabled():
        return 0
    count = 0
    try:
        keys = store.rkeys("durablejob:*")
    except Exception as exc:
        log.warning("orphan scan failed: %s", exc)
        return 0
    for key in keys:
        run_id = key.split(":", 1)[1]
        job = store.rget_json(key)
        if not isinstance(job, dict) or store.rget(_submitted_key(run_id)):
            continue
        if time.time() - float(job.get("staged_at") or 0) < ORPHAN_AFTER_S:
            continue
        run = store.rget_json(f"run:{run_id}")
        if not isinstance(run, dict) or run.get("status") != "queued":
            store.rdelete(key)
            continue
        if submit(run_id):
            count += 1
    return count
