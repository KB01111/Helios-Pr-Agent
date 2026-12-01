/**
 * Workers-safe in-memory replacement for upstream Robin's `usage-report.ts`
 * (zero `node:fs` / `node:os` / `node:path` dependencies).
 */
export type AttemptTrigger =
  | "initial"
  | "outer-empty-retry"
  | "outer-error-retry"
  | "compatibility-retry"
  | "retry"
  | "rate_limit"
  | "compatibility"
  | "reasoning_fallback"
  | "timeout";

export interface UsageContext {
  phase?: string;
  turn?: number;
  label?: string;
  [key: string]: unknown;
}

export type CompatibilityAdjustment = "reasoning" | "temperature" | "response-format" | "output-limit";

export interface UsageAttempt {
  logicalCall: number;
  outerAttempt: number;
  compatibilityAttempt: number;
  trigger: AttemptTrigger;
  context?: UsageContext;
  startedAt: number;
  finishedAt?: number;
  outcome?: string;
  adjustment?: CompatibilityAdjustment | null;
  model?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  error?: string;
}

export class UsageLedger {
  private callCounter = 0;
  readonly attempts: UsageAttempt[] = [];

  startCall(): number {
    return ++this.callCounter;
  }

  begin(
    context: UsageContext | undefined,
    logicalCall: number,
    outerAttempt: number,
    compatibilityAttempt: number,
    trigger: AttemptTrigger,
    _meta?: Record<string, unknown>,
  ): UsageAttempt {
    const attempt: UsageAttempt = {
      logicalCall,
      outerAttempt,
      compatibilityAttempt,
      trigger,
      context,
      startedAt: Date.now(),
    };
    this.attempts.push(attempt);
    return attempt;
  }

  capture(record: UsageAttempt | undefined, payload: unknown): void {
    if (!record || !payload || typeof payload !== "object") return;
    const data = payload as {
      model?: unknown;
      usage?: {
        prompt_tokens?: unknown;
        completion_tokens?: unknown;
        total_tokens?: unknown;
      };
    };
    if (typeof data.model === "string" && data.model.trim()) {
      record.model = data.model;
    }
    if (data.usage && typeof data.usage === "object") {
      if (typeof data.usage.prompt_tokens === "number") record.promptTokens = data.usage.prompt_tokens;
      if (typeof data.usage.completion_tokens === "number") record.completionTokens = data.usage.completion_tokens;
      if (typeof data.usage.total_tokens === "number") record.totalTokens = data.usage.total_tokens;
    }
  }

  received(_record: UsageAttempt | undefined): void {
    // No-op hook preserved for upstream LLMClient compatibility.
  }

  captureError(record: UsageAttempt | undefined, err: unknown): void {
    if (!record) return;
    record.error = err instanceof Error ? err.message : String(err);
  }

  finish(
    record: UsageAttempt | undefined,
    outcome: string,
    adjustment: CompatibilityAdjustment | null,
  ): void {
    if (!record) return;
    record.outcome = outcome;
    record.adjustment = adjustment;
    record.finishedAt = Date.now();
  }
}
