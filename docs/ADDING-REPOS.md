# Adding Future Repositories

This Worker is **multi-repo by design**. Every repository shares the same Cloudflare Worker, D1 database, and Vectorize index with strict `repo`-scoped isolation (zero cross-repo RAG leakage).

## Option 1: Add Dynamically via Admin API (No Redeploy Needed)

1. Install your GitHub App on the new repository (or add a webhook pointing to `https://<your-worker>.workers.dev/webhook`).
2. Register the repository in D1:
   ```powershell
   curl -X POST https://<your-worker>.workers.dev/admin/repos `
     -H "Authorization: Bearer <ADMIN_API_TOKEN>" `
     -H "Content-Type: application/json" `
     -d '{
       "fullName": "KB01111/my-next-repo",
       "defaultBranch": "main",
       "autoReview": true,
       "ignoreDrafts": true,
       "enableMicrosoftLearn": false,
       "enforceMergeGate": true,
       "knowledgeConstitution": "# My Next Repo\nFocus on API contracts, SQL migrations, and auth boundaries.",
       "llm": {
         "primaryModel": "deepseek-v4.1-flash",
         "primaryReasoningEffort": "high",
         "fallbackModel": "deepseek/deepseek-v4.1-flash-1017"
       }
     }'
   ```
3. Kick off the initial Vectorize + D1 knowledge index:
   ```powershell
   curl -X POST https://<your-worker>.workers.dev/admin/reindex `
     -H "Authorization: Bearer <ADMIN_API_TOKEN>" `
     -H "Content-Type: application/json" `
     -d '{"repo":"KB01111/my-next-repo","fullReindex":true}'
   ```

## Option 2: Commit a Static Profile in Code

1. Create a knowledge file under `src/knowledge/profiles/<repo-name>.ts`.
2. Add an entry to `STATIC_REPO_REGISTRY` in `src/config/repos.ts`.
3. Run `npm run deploy`.

## Option 3: Per-Repository `.github/pr-agent.yml` + `AGENTS.md`

Any registered repository can also place a `.github/pr-agent.yml` (on its base branch) to customize behavior without touching the Worker:

```yaml
auto-review: true
ignore-drafts: true
enforce-merge-gate: true
model: deepseek-v4.1-flash
reasoning-effort: high
fallback-model: deepseek/deepseek-v4.1-flash-1017
max-turns: 8
ignore-patterns:
  - "generated/**"
  - "**/*.snap"
```

If the repository has an `AGENTS.md` or `CLAUDE.md` on its base branch, the reviewer automatically loads it as additional guidance.
