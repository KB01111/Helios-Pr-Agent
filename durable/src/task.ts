import { defineTask } from "@earendil-works/pi-durable";
import type { BackendClient } from "./backend.ts";

export interface DispatchInput {
  readonly runId: string;
  /** Epoch ms after which the job is abandoned and the backend is told to fail the run. */
  readonly deadline: number;
}

export type DispatchState = { readonly phase: "ensure"; readonly errors: number };

export type DispatchResult = { readonly status: "done" | "failed" | "missing" | "gave_up" | "aborted" };

export interface DispatchTuning {
  /** Delay between checks while the backend is executing the run. */
  readonly pollMs: number;
  /** Consecutive transport failures tolerated before giving up. */
  readonly maxErrors: number;
  /** Backoff after transport failure number `errors` (1-based). */
  readonly backoffMs: (errors: number) => number;
}

export const DEFAULT_TUNING: DispatchTuning = {
  pollMs: 5_000,
  maxErrors: 12,
  backoffMs: (errors) => Math.min(5_000 * 2 ** (errors - 1), 5 * 60_000),
};

export const DISPATCH_TASK_NAME = "pragent.dispatch-run";

/**
 * One durable task per PR Agent run. It owns *delivery*, not the review itself: it keeps asking the backend to make
 * sure the run is executing until the run is terminal, and survives restarts of either side. The backend's `ensure` is
 * idempotent and lease based, so a replayed phase never starts a second review.
 */
export function createDispatchTask(backend: BackendClient, tuning: DispatchTuning = DEFAULT_TUNING) {
  return defineTask<DispatchInput, DispatchState, DispatchResult>({
    name: DISPATCH_TASK_NAME,
    version: 1,
    initial: () => ({ phase: "ensure", errors: 0 }),
    phases: {
      ensure: async (task, runtime, context) => {
        const { runId, deadline } = task.input;
        const errors = task.state.checkpoint.errors;
        const done = (result: DispatchResult) =>
          runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);

        if (runtime.now() >= deadline) {
          await backend.giveUp(runId, "durable job exceeded its deadline").catch(() => undefined);
          return done({ status: "gave_up" });
        }

        let state;
        try {
          state = await backend.ensure(runId);
        } catch {
          const next = errors + 1;
          if (next >= tuning.maxErrors) {
            await backend.giveUp(runId, "backend unreachable from the durable worker").catch(() => undefined);
            return done({ status: "gave_up" });
          }
          return runtime.sleepUntil(runtime.now() + tuning.backoffMs(next), { phase: "ensure", errors: next }, context);
        }

        switch (state) {
          case "done":
            return done({ status: "done" });
          case "failed":
            return done({ status: "failed" });
          case "missing":
            return done({ status: "missing" });
          default: // started | running | busy: look again shortly
            return runtime.sleepUntil(runtime.now() + tuning.pollMs, { phase: "ensure", errors: 0 }, context);
        }
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { status: "aborted" } } }), context),
  });
}
