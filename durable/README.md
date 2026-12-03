# Pi Durable worker

Crash-safe delivery of PR Agent runs, built on [Pi Durable](https://earendil.com/posts/pi-durable/)
(`@earendil-works/pi-durable`).

## Why

The backend queues review runs in an in-memory thread pool. A restart or deploy loses every queued
run, and the reaper then marks them failed. With this worker, each run is a durable task stored in
SQLite. If the backend, the worker, or the host restarts, the task resumes and keeps going until the
run is finished.

## What it does and does not do

- It owns **delivery**. For each run it repeatedly calls the backend's
  `POST /internal/durable/runs/{id}/ensure` until the run is terminal, sleeping between checks and
  backing off when the backend is unreachable.
- It does **not** run the review. The pipeline stays in the Python backend, so no LLM call, key or
  prompt lives here, and the worker costs nothing per run.
- `ensure` is idempotent and lease-based, so a replayed phase never starts a second review. The
  executing backend thread refreshes the lease, so a crashed run is picked up again within
  `DURABLE_RUN_LEASE_S` (default 120 s).
- If the worker is unreachable when a run is queued, the backend falls back to its in-process pool
  instead of dropping the run. Leave `PI_DURABLE_URL` unset to turn the whole feature off.

## Always-correct configuration

- **One-file deploy:** `deploy/docker-compose.yml` runs Redis, the backend and this worker with every
  cross-service value *derived*: `REDIS_URL`, `PI_DURABLE_URL`, `BACKEND_URL`, and the shared
  `PI_DURABLE_TOKEN` are declared once. You only supply `REDIS_PASSWORD` and `PI_DURABLE_TOKEN`
  (`openssl rand -hex 24`); compose refuses to start without them. Redis is not published.
- **Self-checking:** the worker verifies at boot, then every 30 s, that it can reach the backend and
  that the token is accepted, and logs the exact problem. `GET /healthz` reports `backend: ok |
  unauthorized | unreachable`. The backend's `GET /config/status` has a `doctor` section that detects
  a wrong URL or token, an unreachable worker, a missing or dead Redis, and half-configured durable
  settings, each with a fix. The same report is logged at backend startup.
- **No duplicated settings:** the run deadline (`PI_DURABLE_MAX_AGE_S`) lives only on the backend and
  is sent with each job.

## Run it

```bash
cd durable
npm ci
PI_DURABLE_TOKEN=... BACKEND_URL=http://localhost:8000 npm start
```

Then set `PI_DURABLE_URL=http://localhost:8787` and the same `PI_DURABLE_TOKEN` on the backend.

Needs Node 22.19+ (runs the TypeScript directly, no build step). In a container, mount a
persistent volume at `/data`: the SQLite file there is the durable state. Keep **one** worker
instance per database file.

## API (bearer `PI_DURABLE_TOKEN`)

| Route | Purpose |
|---|---|
| `GET /healthz` | liveness (no auth) |
| `POST /v1/runs` `{run_id}` | enqueue a run; a repeat for a live run is a no-op |
| `POST /v1/runs/{id}/cancel` | stop delivering a run (the backend run is left alone) |
| `GET /v1/stats` | live / sleeping / running job counts |

`@earendil-works/pi-durable` is marked experimental by its authors and its API can change between
releases, so the version is pinned in `package-lock.json`. Upgrade it deliberately and run
`npm test`.

## Tests

```bash
npm run typecheck && npm test
```

The restart test closes the worker mid-job, reopens the same SQLite file and checks the job
finishes on the new process.
