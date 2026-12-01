import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { AuthError, frontendApiFromPublishableKey, isAllowed, verifySession, type AuthEnv } from "./auth";
import { listBackends, pickBackend } from "./backends";
import { completeManifest } from "./github-app";
import { isAllowedRoute } from "./routes";

const HOST = "epic-blowfish-2097.clerk.accounts.dev";
const PK = `pk_test_${btoa(`${HOST}$`)}`;
const ISS = `https://${HOST}`;
const ORIGIN = "https://dash.example.dev";

let priv: CryptoKey;
let pub: CryptoKey;
beforeAll(async () => {
  ({ privateKey: priv, publicKey: pub } = await generateKeyPair("RS256"));
  await exportJWK(pub);
});

const env = (over: Partial<AuthEnv> = {}): AuthEnv => ({ CLERK_PUBLISHABLE_KEY: PK, ALLOWED_USER_IDS: "user_ok", ...over });

async function token(claims: Record<string, unknown> = {}, opts: { iss?: string; exp?: string; key?: CryptoKey } = {}) {
  return new SignJWT({ azp: ORIGIN, ...claims })
    .setProtectedHeader({ alg: "RS256" })
    .setSubject((claims.sub as string) ?? "user_ok")
    .setIssuer(opts.iss ?? ISS)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "2m")
    .sign(opts.key ?? priv);
}

const req = (tok?: string, origin = ORIGIN) =>
  new Request(`${origin}/api/agents`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });

describe("frontendApiFromPublishableKey", () => {
  it("decodes the Clerk Frontend API host", () => {
    expect(frontendApiFromPublishableKey(PK)).toBe(HOST);
  });
  it("rejects garbage", () => {
    expect(() => frontendApiFromPublishableKey("sk_live_abc")).toThrow();
    expect(() => frontendApiFromPublishableKey("")).toThrow();
  });
});

describe("verifySession", () => {
  it("accepts a valid allowlisted session", async () => {
    const s = await verifySession(req(await token()), env(), pub);
    expect(s).toEqual({ userId: "user_ok", orgId: null, authorized: true });
  });

  it("marks signed-in but non-allowlisted users as unauthorized", async () => {
    const s = await verifySession(req(await token({ sub: "user_other" })), env(), pub);
    expect(s.authorized).toBe(false);
  });

  it("fails closed with an empty allowlist", async () => {
    const s = await verifySession(req(await token()), env({ ALLOWED_USER_IDS: "" }), pub);
    expect(s.authorized).toBe(false);
  });

  it("allows members of an allowlisted org (v2 and v1 claims)", async () => {
    const e = env({ ALLOWED_USER_IDS: "", ALLOWED_ORG_IDS: "org_1" });
    expect((await verifySession(req(await token({ sub: "user_x", o: { id: "org_1" } })), e, pub)).authorized).toBe(true);
    expect((await verifySession(req(await token({ sub: "user_x", org_id: "org_1" })), e, pub)).authorized).toBe(true);
    expect((await verifySession(req(await token({ sub: "user_x", o: { id: "org_2" } })), e, pub)).authorized).toBe(false);
  });

  it.each([
    ["missing header", () => Promise.resolve(undefined)],
    ["wrong issuer", () => token({}, { iss: "https://evil.clerk.accounts.dev" })],
    ["expired", () => token({}, { exp: "-1m" })],
  ])("rejects %s", async (_n, mk) => {
    await expect(verifySession(req(await mk()), env(), pub)).rejects.toBeInstanceOf(AuthError);
  });

  it("rejects a token signed by another key", async () => {
    const other = await generateKeyPair("RS256");
    await expect(verifySession(req(await token({}, { key: other.privateKey })), env(), pub)).rejects.toThrow(/invalid/);
  });

  it("rejects a token minted for a different origin", async () => {
    const tok = await token({ azp: "https://evil.example" });
    await expect(verifySession(req(tok), env(), pub)).rejects.toThrow(/different origin/);
    const ok = await verifySession(req(tok), env({ AUTHORIZED_PARTIES: "https://evil.example" }), pub);
    expect(ok.authorized).toBe(true);
  });
});

describe("isAllowed", () => {
  it("trims csv entries", () => {
    expect(isAllowed({ CLERK_PUBLISHABLE_KEY: PK, ALLOWED_USER_IDS: " a , user_b " }, "user_b", null)).toBe(true);
  });
});

describe("isAllowedRoute", () => {
  it.each([
    ["GET", "/agents"],
    ["PUT", "/agents/default-reviewer-a1b2c3"],
    ["GET", "/github-app/repositories"],
    ["POST", "/repos/octo/api/pulls/12/review"],
    ["POST", "/repos/octo/api/pulls/12/findings/0123456789abcdef/state"],
    ["PATCH", "/repos/octo/my.repo/memory/mem_123"],
  ])("allows %s %s", (m, p) => expect(isAllowedRoute(m, p)).toBe(true));

  it.each([
    ["POST", "/webhooks/github"],
    ["POST", "/events/ticket"],
    ["GET", "/events/stream"],
    ["DELETE", "/runs/abc"],
    ["GET", "/repos/octo/../x/config"],
    ["GET", "/repos/octo%2Fx/y/config"],
    ["POST", "/decisions/sweep"],
    ["GET", "/agents/a/b"],
  ])("blocks %s %s", (m, p) => expect(isAllowedRoute(m, p)).toBe(false));
});

describe("pickBackend", () => {
  const both = { BACKEND_URL: "https://a.dev", BACKEND_API_TOKEN: "t1", BACKUP_BACKEND_URL: "https://b.dev/", BACKUP_BACKEND_API_TOKEN: "t2" };
  it("defaults to primary and honours the requested backend", () => {
    expect(pickBackend(both)?.id).toBe("primary");
    expect(pickBackend(both, "backup")).toMatchObject({ id: "backup", url: "https://b.dev", token: "t2" });
  });
  it("falls back to the first backend that has a token", () => {
    expect(pickBackend({ ...both, BACKEND_API_TOKEN: "" })?.id).toBe("backup");
  });
  it("ignores unknown ids, missing urls and non-https urls", () => {
    expect(pickBackend({ BACKEND_URL: "http://evil.dev", BACKEND_API_TOKEN: "x" })).toBeNull();
    expect(pickBackend({ BACKEND_URL: "https://a.dev", BACKEND_API_TOKEN: "x" }, "backup")?.id).toBe("primary");
    expect(listBackends({})).toEqual([]);
  });
});

describe("completeManifest", () => {
  const backend = { id: "backup", label: "Backup", url: "https://b.dev", token: "tok", ready: true } as const;
  const app = { id: 7, slug: "my-app", name: "My App", html_url: "https://github.com/apps/my-app", pem: "PEM", webhook_secret: "whs" };
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

  it("converts the code and stores the credentials on the backend", async () => {
    const calls: { url: string; body?: string; auth?: string | null }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string, auth: new Headers(init?.headers).get("Authorization") });
      return ok(url.includes("api.github.com") ? app : {});
    }) as unknown as typeof fetch;
    const r = await completeManifest("abc12345", backend, f);
    expect(r).toMatchObject({ slug: "my-app", install_url: "https://github.com/apps/my-app/installations/new" });
    expect(JSON.stringify(r)).not.toContain("PEM");
    expect(calls[1].url).toBe("https://b.dev/config/settings");
    expect(calls[1].auth).toBe("Bearer tok");
    expect(JSON.parse(calls[1].body!).values).toEqual({ GITHUB_APP_ID: "7", GITHUB_APP_SLUG: "my-app", GITHUB_APP_PRIVATE_KEY: "PEM", GITHUB_APP_WEBHOOK_SECRET: "whs" });
  });

  it("rejects bad codes and reports a backend that refuses the credentials", async () => {
    await expect(completeManifest("../x", backend)).rejects.toThrow(/invalid manifest code/);
    const f = (async (url: string) => (url.includes("api.github.com") ? ok(app) : new Response("no", { status: 409 }))) as unknown as typeof fetch;
    await expect(completeManifest("abc12345", backend, f)).rejects.toThrow(/refused its credentials/);
  });
});
