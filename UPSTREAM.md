# Upstream Provenance

This repository forks and adapts the portable TypeScript PR review engine from:

- **Upstream Repository:** https://github.com/antongulin/robin
- **License:** MIT (preserved in [LICENSE-ROBIN](./LICENSE-ROBIN))
- **Pinned Upstream Commit:** `7405b1eee45c3f0c94aab5c71a0c82d2405a09c3` (`upstream-robin/main`, v2.13.5+)

## Files Imported & Adapted under `src/robin/`
- **Unchanged portable core:** `diff-annotate.ts`, `diff-filter.ts`, `llm-retry.ts`, `reasoning-fallback.ts`, `input-limit.ts`, `commands.ts`, `config.ts`, `review-retry.ts`
- **Cloudflare Workers portability patches:**
  - `logger.ts` replaces `@actions/core`
  - `usage-report.ts` replaces `node:fs` usage ledger with a Workers-safe in-memory ledger
  - `request-budget.ts` & `agent-review.ts` replace `Buffer.byteLength` with `TextEncoder`
  - `llm-client.ts` replaces `node:crypto` `randomUUID` with Web `crypto.randomUUID()`
  - `llm-provider.ts` extends `isOpenCodeGoEndpoint()` to recognize both `https://opencode.ai/zen/go/v1` and `https://opencode.ai/inference/go/openai/v1`, and detects OpenRouter routed through Cloudflare AI Gateway
  - `review-tools.ts` replaces disk/tarball `fs` tools with GitHub API + Cloudflare D1 + Vectorize RAG + Microsoft Learn virtual tools
  - `prompts/review-schema.ts` & `review-parser.ts` extend findings with `evidenceLevel` and `mergeBlocking` for deterministic merge gating

## Architectural Additions Inspired by Peer Agents
- **Path-based specialist routing** (inspired by `Agent-Field/pr-af` & Helios Guardian)
- **Adversarial Evidence Verifier pass & prompt-injection fencing** (inspired by `Agent-Field/pr-af` & `OpenHands/extensions`)
- **Multi-repo registry + Cloudflare Workflows + D1 + Vectorize + OpenCode Go -> OpenRouter failover**
