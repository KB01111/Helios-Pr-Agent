import type { Env } from "./env";
import {
  resolveRepoProfile,
  STATIC_REPO_REGISTRY,
  upsertRepoProfile,
  type RepoProfile,
} from "./config/repos";
import { handleGitHubAppCallback, renderGitHubAppSetupPage } from "./github/app-manifest";
import { resolveGitHubToken, verifyGitHubWebhookSignature } from "./github/auth";
import { GitHubClient } from "./github/client";
import { deleteRepositoryIndex } from "./knowledge/rag";
import { hasRequiredPermission } from "./robin/commands";
import { PrReviewWorkflow } from "./workflows/review-workflow";
import { RepoIndexWorkflow } from "./workflows/index-workflow";

export { PrReviewWorkflow, RepoIndexWorkflow };

const DEFAULT_REPO_SLUG = "KB01111/helios";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function isAuthorizedAdmin(request: Request, env: Env): boolean {
  const expected = env.ADMIN_API_TOKEN?.trim();
  if (!expected) return false;
  const header = request.headers.get("Authorization") ?? "";
  return header === `Bearer ${expected}`;
}

function parseRepoSlug(fullName: string): { owner: string; repo: string } | null {
  const parts = fullName.trim().split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { owner: parts[0], repo: parts[1] };
}

function detectCommentCommand(body: string, allowedCommands: string[]): "review" | "summary" | null {
  const firstLine = body.trim().split(/\r?\n/, 1)[0]?.trim().toLowerCase() ?? "";
  const token = firstLine.split(/\s+/, 1)[0] ?? "";
  if (!token) return null;
  if (token === "/summary" && allowedCommands.includes("/summary")) return "summary";
  if (allowedCommands.includes(token)) return "review";
  return null;
}

interface WebhookRepoItem {
  full_name?: string;
  default_branch?: string;
}

async function onboardInstalledRepos(
  env: Env,
  repos: WebhookRepoItem[],
  installationId?: number,
): Promise<Array<{ repo: string; instanceId: string }>> {
  const triggered: Array<{ repo: string; instanceId: string }> = [];
  for (const item of repos) {
    if (!item.full_name) continue;
    const slug = parseRepoSlug(item.full_name);
    if (!slug) continue;

    // Fetch exact default branch if webhook payload omitted it
    let defaultBranch = item.default_branch;
    if (!defaultBranch) {
      const staticHit = STATIC_REPO_REGISTRY[item.full_name.toLowerCase()];
      defaultBranch = staticHit?.defaultBranch ?? "main";
    }

    await upsertRepoProfile(env, {
      fullName: item.full_name,
      enabled: true,
      defaultBranch,
    });

    const instance = await env.INDEX_WORKFLOW.create({
      params: {
        owner: slug.owner,
        repo: slug.repo,
        branch: defaultBranch,
        installationId,
        fullReindex: false,
      },
    });
    triggered.push({ repo: item.full_name, instanceId: instance.id });
  }
  return triggered;
}

async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const rawBody = await request.text();
  const webhookSecret = env.GITHUB_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    return jsonResponse({ error: "GITHUB_WEBHOOK_SECRET is not configured" }, 500);
  }

  const signature = request.headers.get("X-Hub-Signature-256");
  const valid = await verifyGitHubWebhookSignature(rawBody, signature, webhookSecret);
  if (!valid) {
    return jsonResponse({ error: "Invalid webhook signature" }, 401);
  }

  const eventName = request.headers.get("X-GitHub-Event") ?? "";
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid JSON payload" }, 400);
  }

  if (eventName === "ping") {
    return jsonResponse({ ok: true, event: "ping" });
  }

  const installationId = (payload.installation as { id?: number } | undefined)?.id;

  // 0A. GitHub App installation lifecycle — auto-register & auto-index installed repos
  if (eventName === "installation") {
    const action = typeof payload.action === "string" ? payload.action : "";
    const repos = (payload.repositories as WebhookRepoItem[] | undefined) ?? [];
    if (action === "created") {
      const triggered = await onboardInstalledRepos(env, repos, installationId);
      return jsonResponse({ accepted: true, event: "installation.created", indexed: triggered }, 202);
    }
    if (action === "deleted" || action === "suspend") {
      for (const item of repos) {
        if (!item.full_name) continue;
        await env.DB.prepare("UPDATE repos SET enabled = 0, updated_at = datetime('now') WHERE lower(full_name) = ?")
          .bind(item.full_name.toLowerCase())
          .run()
          .catch(() => undefined);
      }
      return jsonResponse({ ok: true, event: `installation.${action}`, disabled: repos.length });
    }
    return jsonResponse({ ignored: true, event: `installation.${action}` });
  }

  // 0B. GitHub App repositories added/removed — auto-onboard future repos with zero config
  if (eventName === "installation_repositories") {
    const action = typeof payload.action === "string" ? payload.action : "";
    const added = (payload.repositories_added as WebhookRepoItem[] | undefined) ?? [];
    const removed = (payload.repositories_removed as WebhookRepoItem[] | undefined) ?? [];
    const triggered = added.length > 0 ? await onboardInstalledRepos(env, added, installationId) : [];

    for (const item of removed) {
      if (!item.full_name) continue;
      await env.DB.prepare("UPDATE repos SET enabled = 0, updated_at = datetime('now') WHERE lower(full_name) = ?")
        .bind(item.full_name.toLowerCase())
        .run()
        .catch(() => undefined);
    }

    return jsonResponse(
      { accepted: true, event: `installation_repositories.${action}`, indexed: triggered, removed: removed.length },
      202,
    );
  }

  const repository = payload.repository as
    | { full_name?: string; owner?: { login?: string }; name?: string; default_branch?: string }
    | undefined;
  const fullName = repository?.full_name;
  const owner = repository?.owner?.login;
  const repo = repository?.name;

  if (!fullName || !owner || !repo) {
    return jsonResponse({ ignored: true, reason: "Missing repository metadata" });
  }

  // 0C. Repository renamed — automatically migrate D1/Vectorize records & re-index under new slug
  if (eventName === "repository" && payload.action === "renamed") {
    const oldName = (payload.changes as { repository?: { name?: { from?: string } } } | undefined)?.repository?.name
      ?.from;
    const oldFullName = oldName ? `${owner}/${oldName}` : null;
    if (oldFullName && oldFullName.toLowerCase() !== fullName.toLowerCase()) {
      await deleteRepositoryIndex(env, oldFullName).catch(() => undefined);
      await env.DB.prepare("UPDATE repos SET enabled = 0, updated_at = datetime('now') WHERE lower(full_name) = ?")
        .bind(oldFullName.toLowerCase())
        .run()
        .catch(() => undefined);
    }
    const defaultBranch = repository.default_branch || "master";
    await upsertRepoProfile(env, { fullName, enabled: true, defaultBranch });
    const instance = await env.INDEX_WORKFLOW.create({
      params: { owner, repo, branch: defaultBranch, installationId, fullReindex: true },
    });
    return jsonResponse(
      { accepted: true, event: "repository.renamed", from: oldFullName, to: fullName, instanceId: instance.id },
      202,
    );
  }

  const profile = await resolveRepoProfile(env, fullName);
  if (!profile) {
    return jsonResponse({ ignored: true, reason: `Repository ${fullName} is not registered or disabled` });
  }

  // 1. Auto-reindex on push to default branch
  if (eventName === "push") {
    const ref = typeof payload.ref === "string" ? payload.ref : "";
    if (ref === `refs/heads/${profile.defaultBranch}`) {
      const instance = await env.INDEX_WORKFLOW.create({
        params: { owner, repo, branch: profile.defaultBranch, installationId },
      });
      return jsonResponse({ accepted: true, workflow: "index", instanceId: instance.id, repo: fullName }, 202);
    }
    return jsonResponse({ ignored: true, reason: `Push to ${ref} is not default branch ${profile.defaultBranch}` });
  }

  // 2. Pull request lifecycle events
  if (eventName === "pull_request") {
    const action = typeof payload.action === "string" ? payload.action : "";
    const pr = payload.pull_request as { number?: number; draft?: boolean } | undefined;
    if (!pr?.number) return jsonResponse({ ignored: true, reason: "Missing pull_request.number" });

    if (!profile.autoReview) {
      return jsonResponse({ ignored: true, reason: "autoReview disabled for this repo (use slash command)" });
    }
    if (!["opened", "reopened", "synchronize", "ready_for_review"].includes(action)) {
      return jsonResponse({ ignored: true, reason: `Ignored pull_request action: ${action}` });
    }
    if (pr.draft && profile.ignoreDrafts) {
      return jsonResponse({ ignored: true, reason: "Draft PR ignored" });
    }

    const runId = crypto.randomUUID();
    const triggerType = action === "synchronize" ? "pr_synchronize" : "pr_opened";
    const instance = await env.REVIEW_WORKFLOW.create({
      id: runId,
      params: { runId, owner, repo, prNumber: pr.number, installationId, triggerType, mode: "review" },
    });
    return jsonResponse(
      { accepted: true, workflow: "review", runId, instanceId: instance.id, repo: fullName, prNumber: pr.number },
      202,
    );
  }

  // 3. Slash command triggers in PR comments (`/review`, `/helios`, `/summary`)
  if (eventName === "issue_comment" && payload.action === "created") {
    const issue = payload.issue as { number?: number; pull_request?: unknown } | undefined;
    const comment = payload.comment as { body?: string; user?: { login?: string; type?: string } } | undefined;
    if (!issue?.number || !issue.pull_request || !comment?.body) {
      return jsonResponse({ ignored: true, reason: "Not a pull request comment" });
    }
    if (comment.user?.type === "Bot") {
      return jsonResponse({ ignored: true, reason: "Ignoring bot comment" });
    }

    const cmd = detectCommentCommand(comment.body, profile.triggerCommands);
    if (!cmd) {
      return jsonResponse({ ignored: true, reason: "No matching slash command" });
    }

    // Security gate: only repo collaborators with write/maintain/admin permission can trigger paid LLM reviews
    const actor = comment.user?.login ?? "";
    const token = await resolveGitHubToken(env, owner, repo, installationId);
    const github = new GitHubClient(token);
    const permission = await github.getCollaboratorPermission(owner, repo, actor);
    if (!hasRequiredPermission(permission, "write")) {
      return jsonResponse({ ignored: true, reason: `Actor ${actor} lacks write permission (${permission})` }, 403);
    }

    const runId = crypto.randomUUID();
    const instance = await env.REVIEW_WORKFLOW.create({
      id: runId,
      params: {
        runId,
        owner,
        repo,
        prNumber: issue.number,
        installationId,
        triggerType: "comment_command",
        mode: cmd,
        force: true,
      },
    });
    return jsonResponse(
      { accepted: true, workflow: "review", command: cmd, runId, instanceId: instance.id },
      202,
    );
  }

  return jsonResponse({ ignored: true, event: eventName });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const publicBaseUrl = env.APP_PUBLIC_URL?.trim() || `${url.protocol}//${url.host}`;

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse({
        ok: true,
        service: "helios-xbox-pr-agent",
        githubAuthMode: env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY ? "github-app" : "pat",
        primaryModel: env.OPENCODE_GO_MODEL,
        primaryReasoning: env.OPENCODE_GO_REASONING_EFFORT,
        fallbackModel: env.OPENROUTER_MODEL,
        configuredStaticRepos: Object.values(STATIC_REPO_REGISTRY).map((r) => r.fullName),
      });
    }

    // One-click GitHub App Manifest setup & callback
    if (request.method === "GET" && url.pathname === "/setup/github-app") {
      return renderGitHubAppSetupPage(publicBaseUrl);
    }
    if (request.method === "GET" && url.pathname === "/setup/github-app/callback") {
      return await handleGitHubAppCallback(url.searchParams.get("code") ?? "");
    }

    if (request.method === "POST" && url.pathname === "/webhook") {
      return await handleWebhook(request, env);
    }

    // Admin endpoints (protected by `Authorization: Bearer <ADMIN_API_TOKEN>`)
    if (url.pathname.startsWith("/admin/")) {
      if (!isAuthorizedAdmin(request, env)) {
        return jsonResponse({ error: "Unauthorized admin request" }, 401);
      }

      if (request.method === "GET" && url.pathname === "/admin/repos") {
        const dbRows = await env.DB.prepare(
          "SELECT full_name, enabled, default_branch, auto_review, last_indexed_sha, last_indexed_at FROM repos ORDER BY full_name",
        )
          .all()
          .catch(() => ({ results: [] }));
        return jsonResponse({
          staticRepos: Object.values(STATIC_REPO_REGISTRY).map((r) => ({
            fullName: r.fullName,
            defaultBranch: r.defaultBranch,
            autoReview: r.autoReview,
            enableMicrosoftLearn: r.enableMicrosoftLearn,
          })),
          d1Repos: dbRows.results ?? [],
        });
      }

      if (request.method === "POST" && url.pathname === "/admin/repos") {
        const body = (await request.json()) as Partial<RepoProfile> & { fullName?: string };
        if (!body.fullName || !parseRepoSlug(body.fullName)) {
          return jsonResponse({ error: 'Invalid "fullName"; expected "owner/repo"' }, 400);
        }
        const saved = await upsertRepoProfile(env, { ...body, fullName: body.fullName });
        return jsonResponse({ ok: true, repo: saved });
      }

      if (request.method === "POST" && url.pathname === "/admin/reindex") {
        const body = (await request.json().catch(() => ({}))) as {
          repo?: string;
          branch?: string;
          fullReindex?: boolean;
        };
        const slug = parseRepoSlug(body.repo ?? DEFAULT_REPO_SLUG);
        if (!slug) return jsonResponse({ error: 'Invalid "repo"; expected "owner/repo"' }, 400);

        const instance = await env.INDEX_WORKFLOW.create({
          params: {
            owner: slug.owner,
            repo: slug.repo,
            branch: body.branch,
            fullReindex: Boolean(body.fullReindex),
          },
        });
        return jsonResponse({ accepted: true, workflow: "index", instanceId: instance.id, repo: `${slug.owner}/${slug.repo}` }, 202);
      }

      if (request.method === "POST" && url.pathname === "/admin/review") {
        const body = (await request.json()) as {
          repo?: string;
          prNumber?: number;
          mode?: "review" | "summary";
          force?: boolean;
        };
        const slug = parseRepoSlug(body.repo ?? DEFAULT_REPO_SLUG);
        if (!slug || !body.prNumber || !Number.isInteger(body.prNumber)) {
          return jsonResponse({ error: 'Expected { "repo": "owner/repo", "prNumber": 123 }' }, 400);
        }
        const runId = crypto.randomUUID();
        const instance = await env.REVIEW_WORKFLOW.create({
          id: runId,
          params: {
            runId,
            owner: slug.owner,
            repo: slug.repo,
            prNumber: body.prNumber,
            triggerType: "manual",
            mode: body.mode ?? "review",
            force: body.force ?? true,
          },
        });
        return jsonResponse({ accepted: true, workflow: "review", runId, instanceId: instance.id }, 202);
      }

      if (request.method === "GET" && url.pathname === "/admin/runs") {
        const rows = await env.DB.prepare(
          "SELECT id, repo, pr_number, head_sha, status, verdict, provider_used, model_used, failover_reason, findings_high, findings_medium, verified_pruned, review_url, created_at FROM review_runs ORDER BY created_at DESC LIMIT 25",
        )
          .all()
          .catch(() => ({ results: [] }));
        return jsonResponse({ runs: rows.results ?? [] });
      }
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};
