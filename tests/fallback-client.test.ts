import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import {
  buildProviderChain,
  FallbackLlmClient,
  resolveOpenRouterBaseUrl,
  shouldFailoverError,
} from "../src/llm/fallback-client";
import { detectLlmProvider, isOpenCodeGoEndpoint } from "../src/robin/llm-provider";

function baseEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    VECTORIZE: {} as VectorizeIndex,
    AI: {} as Ai,
    REVIEW_WORKFLOW: {} as Workflow,
    INDEX_WORKFLOW: {} as Workflow,
    OPENCODE_GO_BASE_URL: "https://opencode.ai/inference/go/openai/v1",
    OPENCODE_GO_MODEL: "deepseek-v4.1-flash",
    OPENCODE_GO_REASONING_EFFORT: "high",
    OPENROUTER_BASE_URL: "https://openrouter.ai/api/v1",
    OPENROUTER_MODEL: "deepseek/deepseek-v4.1-flash-1017",
    OPENROUTER_FREE_FALLBACK_MODEL: "openrouter/free",
    OPENROUTER_REASONING_EFFORT: "high",
    OPENCODE_GO_API_KEY: "oc_test_key",
    OPENROUTER_API_KEY: "sk-or-test-key",
    ...overrides,
  };
}

describe("OpenCode Go & OpenRouter provider detection", () => {
  it("recognizes both official OpenCode Go paths and Cloudflare AI Gateway custom paths", () => {
    expect(isOpenCodeGoEndpoint("https://opencode.ai/zen/go/v1")).toBe(true);
    expect(isOpenCodeGoEndpoint("https://opencode.ai/inference/go/openai/v1")).toBe(true);
    expect(isOpenCodeGoEndpoint("https://opencode.ai/inference/go/openai/v1/chat/completions")).toBe(true);
    expect(isOpenCodeGoEndpoint("https://gateway.ai.cloudflare.com/v1/acct/gw/custom-opencode-go")).toBe(true);
    expect(isOpenCodeGoEndpoint("https://openrouter.ai/api/v1")).toBe(false);
  });

  it("detects OpenRouter both directly and via Cloudflare AI Gateway", () => {
    expect(detectLlmProvider("https://openrouter.ai/api/v1")).toBe("openrouter");
    expect(
      detectLlmProvider("https://gateway.ai.cloudflare.com/v1/acct123/my-gw/openrouter/v1"),
    ).toBe("openrouter");
  });

  it("routes OpenRouter through Cloudflare AI Gateway when account & gateway IDs are set", () => {
    const env = baseEnv({ CF_ACCOUNT_ID: "acct123", CF_AI_GATEWAY_ID: "helios-gw" });
    expect(resolveOpenRouterBaseUrl(env)).toBe(
      "https://gateway.ai.cloudflare.com/v1/acct123/helios-gw/openrouter/v1",
    );
  });
});

describe("FallbackLlmClient", () => {
  it("builds OpenCode Go (deepseek-v4.1-flash high) -> OpenRouter (deepseek-v4.1-flash-1017 low) -> free chain", () => {
    const chain = buildProviderChain(baseEnv());
    expect(chain.map((c) => [c.slot, c.model, c.reasoningEffort, c.maxOutputTokens])).toEqual([
      ["opencode-go", "deepseek-v4.1-flash", "high", undefined],
      ["openrouter", "deepseek/deepseek-v4.1-flash-1017", "low", 4096],
      ["openrouter-free", "openrouter/free", "low", 4096],
    ]);
  });

  it("fails over stickily from OpenCode Go to OpenRouter on 429 rate limit", async () => {
    const chain = buildProviderChain(baseEnv());
    const primaryChat = vi.fn().mockRejectedValue(Object.assign(new Error("429 Too Many Requests"), { status: 429 }));
    const fallbackChat = vi.fn().mockResolvedValue({ content: '{"summary":"ok"}' });
    const freeChat = vi.fn();

    const factory = vi.fn((cfg) => ({
      chatCompletion:
        cfg.slot === "opencode-go" ? primaryChat : cfg.slot === "openrouter" ? fallbackChat : freeChat,
      chatWithTools:
        cfg.slot === "opencode-go" ? primaryChat : cfg.slot === "openrouter" ? fallbackChat : freeChat,
    }));

    const client = new FallbackLlmClient(chain, factory);

    const first = await client.chatCompletion("sys", "user", true);
    expect(first.content).toBe('{"summary":"ok"}');
    expect(client.activeState.slot).toBe("openrouter");
    expect(client.activeState.model).toBe("deepseek/deepseek-v4.1-flash-1017");
    expect(client.failovers).toHaveLength(1);
    expect(client.failovers[0].httpStatus).toBe(429);

    // Sticky: second call goes straight to OpenRouter without hitting failed OpenCode Go again
    await client.chatCompletion("sys", "user2", false);
    expect(primaryChat).toHaveBeenCalledTimes(1);
    expect(fallbackChat).toHaveBeenCalledTimes(2);
    expect(freeChat).not.toHaveBeenCalled();
  });

  it("does NOT fail over on context-length errors (lets Robin compact context instead)", () => {
    expect(shouldFailoverError(new Error("maximum context length exceeded"))).toBe(false);
    expect(shouldFailoverError(new Error("HTTP 502 Bad Gateway"))).toBe(true);
  });
});
