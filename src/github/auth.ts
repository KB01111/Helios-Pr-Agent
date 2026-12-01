import type { Env } from "../env";

const utf8 = new TextEncoder();

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Verifies GitHub's `X-Hub-Signature-256` webhook header using Web Crypto HMAC-SHA256.
 */
export async function verifyGitHubWebhookSignature(
  payload: string,
  signatureHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader || !secret) return false;
  const match = signatureHeader.match(/^sha256=([0-9a-f]{64})$/i);
  if (!match) return false;

  const expectedBytes = hexToBytes(match[1]);
  if (!expectedBytes) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    utf8.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuffer = await crypto.subtle.sign("HMAC", key, utf8.encode(payload));
  return constantTimeEqual(new Uint8Array(sigBuffer), expectedBytes);
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? utf8.encode(input) : input;
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Wraps a PKCS#1 RSA private key (GitHub App default `BEGIN RSA PRIVATE KEY`)
 * into PKCS#8 DER so Web Crypto `importKey("pkcs8", ...)` accepts it natively.
 */
function wrapPkcs1InPkcs8(pkcs1Der: ArrayBuffer): ArrayBuffer {
  const pkcs1 = new Uint8Array(pkcs1Der);
  const encodeLen = (len: number): Uint8Array => {
    if (len < 128) return new Uint8Array([len]);
    const bytes: number[] = [];
    let n = len;
    while (n > 0) {
      bytes.unshift(n & 0xff);
      n >>= 8;
    }
    return new Uint8Array([0x80 | bytes.length, ...bytes]);
  };

  // version INTEGER 0
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  // rsaEncryption AlgorithmIdentifier OID 1.2.840.113549.1.1.1 + NULL
  const algId = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  const octLen = encodeLen(pkcs1.length);
  const octet = new Uint8Array(1 + octLen.length + pkcs1.length);
  octet[0] = 0x04;
  octet.set(octLen, 1);
  octet.set(pkcs1, 1 + octLen.length);

  const innerLen = version.length + algId.length + octet.length;
  const seqLen = encodeLen(innerLen);
  const out = new Uint8Array(1 + seqLen.length + innerLen);
  let offset = 0;
  out[offset++] = 0x30;
  out.set(seqLen, offset);
  offset += seqLen.length;
  out.set(version, offset);
  offset += version.length;
  out.set(algId, offset);
  offset += algId.length;
  out.set(octet, offset);
  return out.buffer;
}

/**
 * Mints an RS256 GitHub App JWT valid for 9 minutes using Web Crypto.
 * Supports both PKCS#8 (`BEGIN PRIVATE KEY`) and PKCS#1 (`BEGIN RSA PRIVATE KEY`).
 */
export async function createGitHubAppJwt(appId: string, privateKeyPem: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iat: now - 60,
      exp: now + 540,
      iss: appId.trim(),
    }),
  );
  const signingInput = `${header}.${payload}`;

  const rawDer = pemToArrayBuffer(privateKeyPem);
  const isPkcs1 = /BEGIN RSA PRIVATE KEY/i.test(privateKeyPem);
  const keyData = isPkcs1 ? wrapPkcs1InPkcs8(rawDer) : rawDer;

  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    keyData,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, utf8.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/**
 * Resolves a GitHub API bearer token for a repository:
 * 1. GitHub App installation token (recommended for multi-repo + bot identity).
 * 2. Fallback to `GITHUB_TOKEN` (fine-grained PAT for quick single-owner setup).
 */
export async function resolveGitHubToken(
  env: Env,
  owner: string,
  repo: string,
  installationId?: number,
): Promise<string> {
  if (env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY) {
    const jwt = await createGitHubAppJwt(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY);
    let resolvedInstallId = installationId;

    if (!resolvedInstallId) {
      const installRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/installation`,
        {
          headers: {
            Authorization: `Bearer ${jwt}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "helios-pr-agent/1",
            "X-GitHub-Api-Version": "2022-11-28",
          },
        },
      );
      if (!installRes.ok) {
        const text = await installRes.text();
        throw new Error(`Failed to resolve GitHub App installation for ${owner}/${repo}: HTTP ${installRes.status} ${text}`);
      }
      const installJson = (await installRes.json()) as { id: number };
      resolvedInstallId = installJson.id;
    }

    const tokenRes = await fetch(
      `https://api.github.com/app/installations/${resolvedInstallId}/access_tokens`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "helios-pr-agent/1",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify({ repositories: [repo] }),
      },
    );
    if (!tokenRes.ok) {
      const text = await tokenRes.text();
      throw new Error(`Failed to mint GitHub installation token: HTTP ${tokenRes.status} ${text}`);
    }
    const tokenJson = (await tokenRes.json()) as { token: string };
    return tokenJson.token;
  }

  if (env.GITHUB_TOKEN?.trim()) {
    return env.GITHUB_TOKEN.trim();
  }

  throw new Error(
    "Missing GitHub credentials: set GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY (recommended) or GITHUB_TOKEN.",
  );
}
