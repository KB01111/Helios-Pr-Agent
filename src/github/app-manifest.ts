/**
 * One-click GitHub App Manifest creation flow:
 *   1. `GET /setup/github-app` renders a single button that submits a pre-filled
 *      GitHub App manifest directly to `https://github.com/settings/apps/new`.
 *   2. GitHub creates the private App with exact permissions/events/webhook URL and
 *      redirects to `GET /setup/github-app/callback?code=...`.
 *   3. The callback exchanges `code` via `POST /app-manifests/{code}/conversions`
 *      and displays the one-time setup commands (never persisted to D1 or logs).
 */

export interface GitHubAppManifest {
  name: string;
  url: string;
  hook_attributes: {
    url: string;
    active: boolean;
  };
  redirect_url: string;
  public: boolean;
  default_permissions: Record<string, "read" | "write">;
  default_events: string[];
}

export function buildGitHubAppManifest(publicBaseUrl: string, appName = "Helios PR Guardian"): GitHubAppManifest {
  const base = publicBaseUrl.replace(/\/+$/, "");
  return {
    name: appName,
    url: "https://github.com/KB01111/helios-xbox-pr-agent",
    hook_attributes: {
      url: `${base}/webhook`,
      active: true,
    },
    redirect_url: `${base}/setup/github-app/callback`,
    public: false,
    default_permissions: {
      contents: "read",
      pull_requests: "write",
      issues: "write",
      checks: "write",
      metadata: "read",
    },
    // Note: GitHub automatically delivers `installation` and `installation_repositories`
    // to every GitHub App and rejects them if listed in `default_events`.
    default_events: [
      "pull_request",
      "issue_comment",
      "push",
      "repository",
    ],
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderGitHubAppSetupPage(publicBaseUrl: string): Response {
  const manifest = buildGitHubAppManifest(publicBaseUrl);
  const manifestJson = JSON.stringify(manifest);

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Create Helios PR Guardian GitHub App</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 48px auto; padding: 0 20px; background: #0d1117; color: #e6edf3; line-height: 1.55; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 28px; }
    h1 { margin-top: 0; font-size: 1.5rem; }
    code { background: #21262d; padding: 2px 6px; border-radius: 6px; font-size: 0.9em; }
    ul { padding-left: 20px; }
    button { background: #238636; color: #fff; border: 0; padding: 12px 20px; border-radius: 8px; font-size: 1rem; font-weight: 600; cursor: pointer; margin-top: 12px; }
    button:hover { background: #2ea043; }
    .muted { color: #8b949e; font-size: 0.9rem; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Create Helios PR Guardian GitHub App</h1>
    <p>Click below to create your private GitHub App with all required permissions, webhook URL, and auto-sync events pre-configured:</p>
    <ul>
      <li><strong>Webhook URL:</strong> <code>${escapeHtml(manifest.hook_attributes.url)}</code></li>
      <li><strong>Permissions:</strong> Contents (Read), Pull Requests (Write), Issues (Write), Checks (Write)</li>
      <li><strong>Events:</strong> <code>pull_request</code>, <code>issue_comment</code>, <code>push</code>, <code>repository</code> (plus automatic <code>installation</code> / <code>installation_repositories</code> auto-onboarding)</li>
    </ul>
    <form action="https://github.com/settings/apps/new" method="post">
      <input type="hidden" name="manifest" value="${escapeHtml(manifestJson)}" />
      <button type="submit">Create GitHub App on GitHub →</button>
    </form>
    <p class="muted">After you approve on GitHub, you'll be redirected back here with your App ID, Webhook Secret, Private Key download, and direct Install link.</p>
  </div>
</body>
</html>`;

  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function handleGitHubAppCallback(code: string): Promise<Response> {
  if (!code.trim()) {
    return new Response("Missing ?code= parameter from GitHub.", { status: 400 });
  }

  const res = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(code.trim())}/conversions`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "helios-pr-agent/1",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return new Response(
      `GitHub App manifest conversion failed (HTTP ${res.status}): ${errText}\n\nReturn to /setup/github-app to start a fresh conversion.`,
      { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
  }

  const app = (await res.json()) as {
    id: number;
    slug: string;
    name: string;
    html_url: string;
    webhook_secret: string;
    pem: string;
  };

  const installUrl = `https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new`;
  const pemBase64 = btoa(app.pem);

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>GitHub App Created — ${escapeHtml(app.name)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 820px; margin: 40px auto; padding: 0 20px; background: #0d1117; color: #e6edf3; line-height: 1.55; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 28px; }
    pre { background: #0b0f14; border: 1px solid #30363d; padding: 14px; border-radius: 8px; overflow-x: auto; font-size: 0.88rem; }
    a.btn { display: inline-block; background: #238636; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-weight: 600; margin: 8px 8px 8px 0; }
    a.btn.secondary { background: #1f6feb; }
    .warn { background: #3b2600; border: 1px solid #9e6a03; padding: 12px 16px; border-radius: 8px; margin: 16px 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>✅ GitHub App Created: ${escapeHtml(app.name)}</h1>
    <p><strong>App ID:</strong> <code>${app.id}</code> &middot; <strong>Slug:</strong> <code>${escapeHtml(app.slug)}</code></p>
    <div class="warn">
      <strong>One-time credentials:</strong> Save the private key now — this Worker does NOT store your PEM or webhook secret in D1 or logs.
    </div>
    <p>
      <a class="btn" href="data:application/x-pem-file;base64,${pemBase64}" download="${escapeHtml(app.slug)}.private-key.pem">1. Download Private Key (.pem)</a>
      <a class="btn secondary" href="${escapeHtml(installUrl)}" target="_blank" rel="noopener">2. Install App on KB01111/helios →</a>
    </p>
    <h3>3. Upload App Secrets to Cloudflare (PowerShell)</h3>
    <pre>cd &lt;path-to-this-repo&gt;
"${app.id}" | npx wrangler secret put GITHUB_APP_ID
"${escapeHtml(app.webhook_secret)}" | npx wrangler secret put GITHUB_WEBHOOK_SECRET
Get-Content -Raw "$HOME\\Downloads\\${escapeHtml(app.slug)}.private-key.pem" | npx wrangler secret put GITHUB_APP_PRIVATE_KEY</pre>
    <p>Once installed on <code>KB01111/helios</code> (or any future repo), the Worker automatically registers and indexes the repository and runs reviews + Check Runs under your new GitHub App identity.</p>
  </div>
</body>
</html>`;

  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
