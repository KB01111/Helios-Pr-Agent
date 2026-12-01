import { describe, expect, it } from "vitest";
import { verifyGitHubWebhookSignature } from "../src/github/auth";
import { extractValidDiffLines } from "../src/github/publisher";

async function signPayload(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const hex = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256=${hex}`;
}

describe("GitHub Webhook HMAC-SHA256 verification", () => {
  it("accepts valid signatures and rejects tampered payloads or bad secrets", async () => {
    const body = JSON.stringify({ action: "opened", number: 42 });
    const sig = await signPayload(body, "super-secret-webhook-key");

    expect(await verifyGitHubWebhookSignature(body, sig, "super-secret-webhook-key")).toBe(true);
    expect(await verifyGitHubWebhookSignature(body + " ", sig, "super-secret-webhook-key")).toBe(false);
    expect(await verifyGitHubWebhookSignature(body, sig, "wrong-secret")).toBe(false);
    expect(await verifyGitHubWebhookSignature(body, null, "super-secret-webhook-key")).toBe(false);
  });
});

describe("extractValidDiffLines", () => {
  it("maps only right-side added/context lines from unified patch hunks", () => {
    const patch = [
      "@@ -10,4 +10,5 @@ public class AltTabHook",
      " public void Start()",
      "-    _hook = Install();",
      "+    var hook = Install();",
      "+    if (hook == 0) throw new InvalidOperationException();",
      "     _running = true;",
    ].join("\n");

    const lines = extractValidDiffLines(patch);
    expect([...lines]).toEqual([10, 11, 12, 13]);
    expect(lines.has(9)).toBe(false);
    expect(lines.has(14)).toBe(false);
  });
});
