// PR Agent dashboard Worker.
//
//   browser ──(Clerk session JWT)──> /api/*  ──(BACKEND_API_TOKEN)──> FastAPI backend
//                                                ──(BACKUP_BACKEND_API_TOKEN)──> backup backend (worker/backends.ts)
//
// * Static assets (the React SPA) are served by Workers Static Assets; only
//   /api/* runs this code (`run_worker_first` in wrangler.jsonc).
// * The backend API token lives only here as a Worker secret. The browser never
//   sees it; it proves who it is with a Clerk session instead.
// * Only allowlisted Clerk users / orgs get through, and only to an explicit
//   list of backend routes (worker/routes.ts).
import { AuthError, verifySession, type AuthEnv } from "./auth";
import { BACKEND_HEADER, listBackends, pickBackend, type BackendEnv } from "./backends";
import { autoConfigureGitHubApp, completeManifest, ManifestError } from "./github-app";
import { isAllowedRoute, timeoutFor } from "./routes";

export interface Env extends AuthEnv, BackendEnv {
  ASSETS: Fetcher;
}

const MAX_BODY_BYTES = 1024 * 1024;

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...SECURITY_HEADERS, ...extra },
  });
}

async function proxy(request: Request, env: Env, path: string, userId: string): Promise<Response> {
  const backend = pickBackend(env, request.headers.get(BACKEND_HEADER));
  if (!backend?.url) return json({ detail: "no backend is configured on the dashboard Worker (BACKEND_URL)" }, 503);
  const secretName = backend.id === "primary" ? "BACKEND_API_TOKEN" : "BACKUP_BACKEND_API_TOKEN";

  const url = new URL(request.url);
  const headers = new Headers({ Accept: "application/json", "X-PR-Agent-Dashboard-User": userId });
  if (backend.token) headers.set("Authorization", `Bearer ${backend.token}`);

  let body: ArrayBuffer | undefined;
  if (request.method !== "GET" && request.method !== "DELETE") {
    const declared = Number(request.headers.get("Content-Length") ?? "0");
    if (declared > MAX_BODY_BYTES) return json({ detail: "request body too large" }, 413);
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY_BYTES) return json({ detail: "request body too large" }, 413);
    headers.set("Content-Type", "application/json");
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${backend.url}${path}${url.search}`, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutFor(path)),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return json({ detail: `${backend.label.toLowerCase()} backend ${timedOut ? "timed out" : "unreachable"}` }, timedOut ? 504 : 502);
  }

  const out = new Headers(SECURITY_HEADERS);
  out.set("Content-Type", upstream.headers.get("Content-Type") ?? "application/json");
  // A 401 from the backend means the Worker's token is wrong, not the user's session.
  if (upstream.status === 401) {
    const detail = backend.token
      ? `the ${backend.label.toLowerCase()} backend rejected the dashboard's ${secretName}`
      : `${secretName} is not set on the dashboard Worker (npx wrangler secret put ${secretName})`;
    return json({ detail }, 502);
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api".length) || "/";

  // Public: lets the SPA boot without the key baked into the build.
  if (path === "/public-config" && request.method === "GET") {
    return json({ clerkPublishableKey: env.CLERK_PUBLISHABLE_KEY ?? "" }, 200, { "Cache-Control": "public, max-age=300" });
  }

  let session;
  try {
    session = await verifySession(request, env);
  } catch (err) {
    if (err instanceof AuthError) return json({ detail: err.message }, err.status);
    return json({ detail: (err as Error).message || "auth misconfigured" }, 500);
  }

  if (path === "/me" && request.method === "GET") {
    const backends = session.authorized ? listBackends(env).map(({ id, label, ready, url }) => ({ id, label, ready, url })) : [];
    return json({
      userId: session.userId,
      orgId: session.orgId,
      authorized: session.authorized,
      backends,
      defaultBackend: session.authorized ? (pickBackend(env)?.id ?? null) : null,
    });
  }
  if (!session.authorized) {
    return json({ detail: `user ${session.userId} is not on the dashboard allowlist` }, 403);
  }
  if (path === "/github-app/manifest/complete" && request.method === "POST") {
    const backend = pickBackend(env, request.headers.get(BACKEND_HEADER));
    if (!backend) return json({ detail: "no backend is configured on the dashboard Worker" }, 503);
    try {
      const body = (await request.json().catch(() => ({}))) as { code?: unknown };
      return json(await completeManifest(body.code, backend));
    } catch (err) {
      if (err instanceof ManifestError) return json({ detail: err.message }, err.status);
      return json({ detail: "could not complete the GitHub App setup" }, 502);
    }
  }
  if (path === "/github-app/auto-setup" && request.method === "POST") {
    const backend = pickBackend(env, request.headers.get(BACKEND_HEADER));
    if (!backend) return json({ detail: "no backend is configured on the dashboard Worker" }, 503);
    try {
      const body = (await request.json().catch(() => ({}))) as { force_webhook?: boolean; enable_repos?: boolean };
      return json(
        await autoConfigureGitHubApp(backend, {
          forceWebhook: Boolean(body.force_webhook),
          enableRepos: Boolean(body.enable_repos),
        }),
      );
    } catch (err) {
      if (err instanceof ManifestError) return json({ detail: err.message }, err.status);
      return json({ detail: "could not auto-configure the GitHub App" }, 502);
    }
  }
  if (!isAllowedRoute(request.method, path)) return json({ detail: "not found" }, 404);
  return proxy(request, env, path, session.userId);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
