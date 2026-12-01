// GitHub App manifest flow, finished server-side.
//
// The browser sends the user to GitHub with a manifest; GitHub redirects back
// with a one-time `code`. The Worker trades that code for the App's credentials
// (private key + webhook secret) and stores them on the selected backend, so the
// private key never reaches the browser and is never returned from this API.
import type { Backend } from "./backends";

const CODE_RE = /^[A-Za-z0-9_-]{8,128}$/;

export interface CompleteResult {
  slug: string;
  name: string;
  html_url: string;
  install_url: string;
}

export class ManifestError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

export async function completeManifest(code: unknown, backend: Backend, fetchFn: typeof fetch = fetch): Promise<CompleteResult> {
  if (typeof code !== "string" || !CODE_RE.test(code)) throw new ManifestError("invalid manifest code", 400);
  if (!backend.url || !backend.token) throw new ManifestError(`the ${backend.label.toLowerCase()} backend has no API token configured on the Worker`, 503);

  const conv = await fetchFn(`https://api.github.com/app-manifests/${code}/conversions`, {
    method: "POST",
    headers: { Accept: "application/vnd.github+json", "User-Agent": "pr-agent-dashboard", "X-GitHub-Api-Version": "2022-11-28" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!conv.ok) {
    throw new ManifestError(
      conv.status === 404 ? "GitHub no longer recognises this code (it is single-use and expires after an hour). Start again." : `GitHub refused the manifest code (HTTP ${conv.status})`,
      conv.status === 404 ? 410 : 502,
    );
  }
  const app = (await conv.json()) as { id?: number; slug?: string; name?: string; html_url?: string; pem?: string; webhook_secret?: string };
  if (!app.id || !app.slug || !app.pem || !app.webhook_secret) throw new ManifestError("GitHub returned an incomplete App");

  const save = await fetchFn(`${backend.url}/config/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${backend.token}` },
    body: JSON.stringify({
      values: {
        GITHUB_APP_ID: String(app.id),
        GITHUB_APP_SLUG: app.slug,
        GITHUB_APP_PRIVATE_KEY: app.pem,
        GITHUB_APP_WEBHOOK_SECRET: app.webhook_secret,
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!save.ok) {
    throw new ManifestError(
      `The App "${app.slug}" was created on GitHub, but the ${backend.label.toLowerCase()} backend refused its credentials (HTTP ${save.status}). Delete the App at ${app.html_url} and try again.`,
    );
  }
  return {
    slug: app.slug,
    name: app.name ?? app.slug,
    html_url: app.html_url ?? `https://github.com/apps/${app.slug}`,
    install_url: `https://github.com/apps/${app.slug}/installations/new`,
  };
}
