import { describe, expect, it } from "vitest";
import { buildGitHubAppManifest, renderGitHubAppSetupPage } from "../src/github/app-manifest";

describe("GitHub App Manifest Flow", () => {
  it("builds manifest with required permissions, webhook URL, and auto-sync events", () => {
    const manifest = buildGitHubAppManifest("https://pr-guardian.example.workers.dev/");
    expect(manifest.public).toBe(false);
    expect(manifest.hook_attributes.url).toBe("https://pr-guardian.example.workers.dev/webhook");
    expect(manifest.redirect_url).toBe("https://pr-guardian.example.workers.dev/setup/github-app/callback");
    expect(manifest.default_permissions).toEqual({
      contents: "read",
      pull_requests: "write",
      issues: "write",
      checks: "write",
      metadata: "read",
    });
    expect(manifest.default_events).toEqual([
      "pull_request",
      "issue_comment",
      "push",
      "repository",
    ]);
  });

  it("renders a valid HTML form posting manifest to GitHub", async () => {
    const res = renderGitHubAppSetupPage("https://pr-guardian.example.workers.dev");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('action="https://github.com/settings/apps/new"');
    expect(html).toContain("Create GitHub App on GitHub");
  });
});
