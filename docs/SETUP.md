# Setup & Deployment Guide (Cloudflare Free Tier)

Everything runs on **$0 free tiers** (no credit card required — we use D1 + Vectorize + Workflows + Workers AI instead of R2).

## 1. Provision Cloudflare Resources (One-Time)

```powershell
# 1. Create D1 SQLite database
npx wrangler d1 create helios-pr-agent-db
# -> Copy the returned `database_id` into `wrangler.jsonc`

# 2. Create Vectorize index (768 dims for @cf/baai/bge-base-en-v1.5) + repo metadata filter
npx wrangler vectorize create helios-pr-agent-index --dimensions=768 --metric=cosine
npx wrangler vectorize create-metadata-index helios-pr-agent-index --property-name=repo --type=string

# 3. Apply D1 schema migrations
npm run db:migrate:remote
```

## 2. Optional: Enable Cloudflare AI Gateway (Free Observability)

1. In Cloudflare Dashboard -> **AI -> AI Gateway**, create a gateway (e.g., `helios-pr-agent`).
2. Put your `CF_ACCOUNT_ID` and `CF_AI_GATEWAY_ID` in `wrangler.jsonc` `vars` — OpenRouter traffic will automatically route through AI Gateway with free logs, caching, and latency metrics.

## 3. Set Cloudflare Secrets

```powershell
# Primary LLM (OpenCode Go — defaults to deepseek-v4.1-flash @ high thinking)
npx wrangler secret put OPENCODE_GO_API_KEY

# Fallback LLM (OpenRouter — defaults to deepseek/deepseek-v4.1-flash-1017 @ high thinking)
npx wrangler secret put OPENROUTER_API_KEY

# GitHub Webhook signing secret (generate any random 32-byte hex string)
npx wrangler secret put GITHUB_WEBHOOK_SECRET

# Admin bearer token for `/admin/*` endpoints (reindex, register new repos, inspect runs)
npx wrangler secret put ADMIN_API_TOKEN
```

### GitHub Credentials (Choose Option A or Option B)

**Option A — One-Click Private GitHub App (Recommended, Free, Bot Identity + Check Runs + Auto-Sync):**
1. Open **`https://<your-worker>.workers.dev/setup/github-app`** in your browser and click **Create GitHub App on GitHub**.
2. GitHub creates the private App with all required permissions (`contents: read`, `pull_requests: write`, `issues: write`, `checks: write`) and events (`pull_request`, `issue_comment`, `push`, `repository`, plus automatic `installation` / `installation_repositories`), then redirects back with:
   - A **Download Private Key (`.pem`)** button
   - A direct **Install App** link
   - Copy-paste PowerShell commands for `GITHUB_APP_ID`, `GITHUB_WEBHOOK_SECRET`, and `GITHUB_APP_PRIVATE_KEY`
3. Once installed on your target repository (e.g. `KB01111/helios` or any future repo), the App automatically registers the repo in D1, indexes its files into Vectorize, handles future renames automatically, and keeps the index updated on every push to the default branch.

**Option B — Quick Start with Fine-Grained PAT + Repo Webhook:**
1. Create a Fine-Grained PAT scoped to your target repo (`Contents: Read`, `Pull requests: Read & Write`, `Issues: Read & Write`) and run:
   ```powershell
   npx wrangler secret put GITHUB_TOKEN
   ```
2. Add a Repository Webhook pointing to `https://<your-worker>.workers.dev/webhook` (`application/json`, secret = `GITHUB_WEBHOOK_SECRET`, events: `Pull requests`, `Issue comments`, `Pushes`).

## 4. Deploy & Run Initial Knowledge Index

```powershell
npm run deploy

# Verify health
curl https://<your-worker>.workers.dev/health

# Index target repo into D1 + Vectorize (automatic once GitHub App is installed)
npx wrangler workflows trigger repo-index-workflow --params '{\"owner\":\"KB01111\",\"repo\":\"helios\",\"fullReindex\":true}'
```

From that point on, every push to `master` incrementally re-indexes only changed files, and every PR opened/updated (or `/review`, `/helios`, `/summary` comment) triggers a full multi-turn review with automatic OpenCode Go -> OpenRouter failover.
