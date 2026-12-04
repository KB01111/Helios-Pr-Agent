import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { BackendClient, EnsureState } from "../src/backend.ts";
import { openRunner } from "../src/runner.ts";
import { createApi } from "../src/server.ts";

const tuning = { pollMs: 20, maxErrors: 3, backoffMs: () => 20 };

function fakeBackend(script: (runId: string, call: number) => EnsureState | Error, giveUpFailures = 0) {
  const calls = new Map<string, number>();
  const giveUps: string[] = [];
  let failuresLeft = giveUpFailures;
  const client: BackendClient = {
    async ensure(runId) {
      const n = (calls.get(runId) ?? 0) + 1;
      calls.set(runId, n);
      const out = script(runId, n);
      if (out instanceof Error) throw out;
      return out;
    },
    async giveUp(runId) {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error("backend still down");
      }
      giveUps.push(runId);
    },
    async check() {
      return "ok";
    },
  };
  return { client, calls, giveUps };
}

async function until(check: () => Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
}

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), "pi-durable-"));
  return { path: join(dir, "d.sqlite"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("polls until the backend reports the run done", async () => {
  const db = tmpDb();
  const backend = fakeBackend((_id, n) => (n < 3 ? "running" : "done"));
  const runner = await openRunner({ storage: await openNodeSqliteStorage(db.path), backend: backend.client, tuning });
  try {
    await runner.submit("run-1");
    await until(async () => (await runner.stats()).live === 0);
    assert.equal(backend.calls.get("run-1"), 3);
    assert.deepEqual(backend.giveUps, []);
  } finally {
    await runner.close();
    db.cleanup();
  }
});

test("a repeated submit for a live run is a duplicate", async () => {
  const db = tmpDb();
  const backend = fakeBackend(() => "running");
  const runner = await openRunner({ storage: await openNodeSqliteStorage(db.path), backend: backend.client, tuning });
  try {
    const first = await runner.submit("run-dup");
    const second = await runner.submit("run-dup");
    assert.equal(second.duplicate, true);
    assert.equal(second.taskId, first.taskId);
    assert.equal(await runner.cancel("run-dup"), true);
    await until(async () => (await runner.stats()).live === 0);
  } finally {
    await runner.close();
    db.cleanup();
  }
});

test("a job survives a restart of the worker and finishes on the next process", async () => {
  const db = tmpDb();
  const down = fakeBackend(() => "running");
  const first = await openRunner({ storage: await openNodeSqliteStorage(db.path), backend: down.client, tuning });
  await first.submit("run-crash");
  await until(async () => (down.calls.get("run-crash") ?? 0) >= 1);
  await first.close(); // the process goes away with the job unfinished

  const up = fakeBackend(() => "done");
  const second = await openRunner({ storage: await openNodeSqliteStorage(db.path), backend: up.client, tuning });
  try {
    await until(async () => (await second.stats()).live === 0);
    assert.ok((up.calls.get("run-crash") ?? 0) >= 1, "the reopened worker resumed the job");
  } finally {
    await second.close();
    db.cleanup();
  }
});

test("gives up and tells the backend after repeated transport errors", async () => {
  const db = tmpDb();
  const backend = fakeBackend(() => new Error("connection refused"));
  const runner = await openRunner({ storage: await openNodeSqliteStorage(db.path), backend: backend.client, tuning });
  try {
    await runner.submit("run-down");
    await until(async () => (await runner.stats()).live === 0);
    assert.deepEqual(backend.giveUps, ["run-down"]);
    assert.equal(backend.calls.get("run-down"), 3);
  } finally {
    await runner.close();
    db.cleanup();
  }
});

test("a failed give-up notification is retried until the backend accepts it", async () => {
  const db = tmpDb();
  const backend = fakeBackend(() => new Error("connection refused"), 2);
  const runner = await openRunner({ storage: await openNodeSqliteStorage(db.path), backend: backend.client, tuning });
  try {
    await runner.submit("run-retry-giveup");
    await until(async () => (await runner.stats()).live === 0);
    assert.deepEqual(backend.giveUps, ["run-retry-giveup"], "the run is eventually failed on the backend, not left queued");
  } finally {
    await runner.close();
    db.cleanup();
  }
});

test("the job deadline comes from the backend's max_age_s and is clamped", async () => {
  const db = tmpDb();
  const backend = fakeBackend(() => "running");
  let clock = 1_000_000;
  const runner = await openRunner({
    storage: await openNodeSqliteStorage(db.path),
    backend: backend.client,
    tuning,
    now: () => clock,
  });
  const server = createApi(runner, "s3cret", () => "ok");
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  try {
    const headers = { authorization: "Bearer s3cret", "content-type": "application/json" };
    const post = (run_id: string, max_age_s: number) =>
      fetch(`http://127.0.0.1:${port}/v1/runs`, { method: "POST", headers, body: JSON.stringify({ run_id, max_age_s }) });
    assert.equal((await post("short-job", 5)).status, 202); // clamped up to 60 s
    await until(async () => (backend.calls.get("short-job") ?? 0) >= 1);
    clock += 61_000; // past the clamped deadline: the worker tells the backend to fail it
    await until(async () => backend.giveUps.includes("short-job"));
    const health = await (await fetch(`http://127.0.0.1:${port}/healthz`)).json();
    assert.deepEqual(health, { ok: true, backend: "ok" });
  } finally {
    server.close();
    await runner.close();
    db.cleanup();
  }
});

test("the http api requires the bearer token and validates run ids", async () => {
  const db = tmpDb();
  const backend = fakeBackend(() => "done");
  const runner = await openRunner({ storage: await openNodeSqliteStorage(db.path), backend: backend.client, tuning });
  const server = createApi(runner, "s3cret");
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  const call = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, init);
  try {
    assert.equal((await call("/healthz")).status, 200);
    assert.equal((await call("/v1/stats")).status, 401);
    const headers = { authorization: "Bearer s3cret", "content-type": "application/json" };
    const bad = await call("/v1/runs", { method: "POST", headers, body: JSON.stringify({ run_id: "../x" }) });
    assert.equal(bad.status, 400);
    const ok = await call("/v1/runs", { method: "POST", headers, body: JSON.stringify({ run_id: "run-http" }) });
    assert.equal(ok.status, 202);
  } finally {
    server.close();
    await runner.close();
    db.cleanup();
  }
  assert.throws(() => createApi(runner, ""), /PI_DURABLE_TOKEN/);
});
