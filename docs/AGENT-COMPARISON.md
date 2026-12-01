# Open-Source PR Review Agent Comparison (Cloudflare Workers + OpenCode Go / OpenRouter)

This document summarizes our source-level audit of 7 open-source PR review agents evaluated for **`KB01111/helios-xbox`** (and future repositories) running on **Cloudflare's Free Tier** with **OpenCode Go (`deepseek-v4.1-flash`, high thinking)** and **OpenRouter (`deepseek/deepseek-v4.1-flash-1017`, high thinking)** fallback.

## Side-by-Side Comparison

| Agent | Stack / License | CF Workers Free Tier Fit | OpenCode Go + OpenRouter | Multi-Turn Repo Investigation | Diff Line Accuracy | Structured Findings | Multi-Repo Fit |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`antongulin/robin`** *(Chosen Baseline)* | TypeScript / MIT (4 runtime deps) | **Best (~85% directly portable)** — only disk tools + Actions entrypoint needed CF adapters | **First-class for both** (`x-opencode-session`, flat `reasoning_effort`, `reasoning_content` replay, OpenRouter stall detect + fallbacks) | **Yes** — bounded tool loop (`read_file`, `grep`, `list_files`), history budgeting, compaction, JSON repair | **Excellent** (5-char new-file diff line annotation + hunk validation) | **High** (strict JSON schema + markdown fallback) | **Excellent** via GitHub App + D1 registry |
| `OpenHands/extensions` (`plugins/pr-review`) | Python / OpenHands SDK + GH Actions | **Incompatible** (requires Python container/runner + bash + `gh` CLI) | Partial (LiteLLM; no OpenCode Go session handling) | **Yes** (full coding agent + sub-agents) | Good | **Very high** (3-part material bar, linked issues, prompt-injection fence) | Per-repo GH Actions workflow |
| `Agent-Field/pr-af` | Go + Docker + AgentField control plane | **Incompatible** (Go daemon + Docker + local checkout; 35–50 min reviews) | Model-flexible; no native OpenCode Go session lifecycle | **Yes (deepest)** — dynamic specialist harnesses + AST + adversary | Very good | **Best-in-class** (specialist planning + adversarial verification) | Self-hosted Docker API |
| `The-PR-Agent/pr-agent` | Python >=3.12 / MIT (FastAPI, LiteLLM, GitPython, tiktoken) | **Incompatible** (Python + C extensions + GitPython; needs VM/container) | Via LiteLLM; custom config needed for OpenCode Go | Partial (hunk expansion, not multi-turn tools) | Very good (`unidiff`) | Good (broad commands, higher baseline noise) | Native Python GitHub App |
| `openai/codex-action` | JS/TS wrapper around native `codex` CLI | **Incompatible** (GH Actions runner + bubblewrap sandbox + OpenAI API key) | **No** (OpenAI API only) | Yes (full Codex CLI) | Prompt-dependent | Prompt-dependent (`--output-schema`) | Per-repo GH Actions workflow |
| `mattzcarey/shippie` (`code-review-gpt`) | TypeScript / MIT (`@flue/runtime`, Node >=22.19) | **Poor** (`review.ts` hard-depends on `node:child_process` `git diff`, `node:fs`, `local()` sandbox) | OpenRouter yes; no OpenCode Go wire handling | Yes (local checkout only) | Good (`git diff -U0`) | Good | Action / local Node server |
| `presubmit/ai-reviewer` | TypeScript / MIT (Vercel AI SDK + `@langchain/core`) | **Moderate** (heavier bundle; no disk deps) | OpenRouter yes; no OpenCode Go quirks | **No** (single-shot per hunk) | Good | Moderate | Action / CLI |

## Why We Forked `antongulin/robin` + Ported the Best Ideas from `PR-AF` & `OpenHands`

1. **Zero container/server cost**: `antongulin/robin`'s core engine runs natively inside Cloudflare Workers + Cloudflare Workflows on the **$0 Free Tier**.
2. **Exact wire compatibility with OpenCode Go & OpenRouter**: Upstream Robin already handles `x-opencode-session`, flat `reasoning_effort` vs OpenRouter's `reasoning: { effort, exclude: true }`, `reasoning_content` replay during tool turns, and SSE stall detection.
3. **Best-of-breed architectural upgrades layered on top**:
   - From **PR-AF / Helios Guardian**: Path-based **Specialist Routing** (`src/config/specialists.ts`) + **Adversarial Evidence Verifier** (`src/review/verifier.ts`) + deterministic **`PASS` / `REVIEW` / `BLOCK` Merge Gate** (`src/review/merge-gate.ts`).
   - From **OpenHands PR Review**: Linked issue context, existing PR review thread deduplication, auto-loading repo `AGENTS.md` / `CLAUDE.md`, and strict prompt-injection fencing around untrusted PR/issue text.
   - **Cloudflare-native RAG & Windows docs**: Virtual repo tools (`src/robin/review-tools.ts`) backed by D1 + Vectorize (`@cf/baai/bge-base-en-v1.5`) + live free Microsoft Learn API lookup (`search_microsoft_learn`) — without ever executing untrusted PR code.
