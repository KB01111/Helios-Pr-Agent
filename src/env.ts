/**
 * Cloudflare Worker environment bindings and secrets.
 */
export interface Env {
  // Bindings
  DB: D1Database;
  VECTORIZE: VectorizeIndex;
  AI: Ai;
  REVIEW_WORKFLOW: Workflow;
  INDEX_WORKFLOW: Workflow;

  // Vars (wrangler.jsonc)
  OPENCODE_GO_BASE_URL: string;
  OPENCODE_GO_MODEL: string;
  OPENCODE_GO_REASONING_EFFORT: string;

  OPENROUTER_BASE_URL: string;
  OPENROUTER_MODEL: string;
  OPENROUTER_FREE_FALLBACK_MODEL?: string;
  OPENROUTER_REASONING_EFFORT: string;

  CF_ACCOUNT_ID?: string;
  CF_AI_GATEWAY_ID?: string;

  DEFAULT_AGENT_MAX_TURNS?: string;
  ENABLE_EVIDENCE_VERIFIER?: string;
  APP_PUBLIC_URL?: string;

  // Secrets (`wrangler secret put ...`)
  OPENCODE_GO_API_KEY?: string;
  OPENROUTER_API_KEY?: string;

  GITHUB_WEBHOOK_SECRET?: string;
  // Option A (Recommended): GitHub App credentials
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  // Option B (Fallback / Quick start): Fine-grained Personal Access Token
  GITHUB_TOKEN?: string;

  // Protects `/admin/*` endpoints (reindex, register repo, status)
  ADMIN_API_TOKEN?: string;
}
