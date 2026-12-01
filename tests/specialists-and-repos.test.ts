import { describe, expect, it } from "vitest";
import { selectSpecialistsForFiles } from "../src/config/specialists";
import {
  parseInRepoConfigYaml,
  resolveRepoProfile,
  STATIC_REPO_REGISTRY,
} from "../src/config/repos";
import type { Env } from "../src/env";

describe("Specialist routing", () => {
  it("activates only correctness for a pure theme change (no Win32 or GPU overhead)", () => {
    const result = selectSpecialistsForFiles(["src/Helios.Library/ConsoleTheme.cs"], "feat: tweak palette");
    expect(result.prType).toBe("feature");
    expect(result.specialists.map((s) => s.id)).toEqual(["correctness"]);
  });

  it("activates Windows API, Concurrency, and Security for Win32 hook changes", () => {
    const result = selectSpecialistsForFiles(
      ["src/Helios.Launcher/Windows/AltTabHook.cs"],
      "fix: prevent hook leak on sleep",
    );
    expect(result.prType).toBe("bugfix");
    const ids = result.specialists.map((s) => s.id);
    expect(ids).toContain("windows_api");
    expect(ids).toContain("concurrency_storage");
    expect(ids).toContain("security");
    expect(ids).not.toContain("game_bar_uwp");
  });

  it("activates Game Bar UWP & Xbox Manifest lenses for widget edits", () => {
    const result = selectSpecialistsForFiles(["src/Helios.GameBarWidget/HomePage.xaml.cs"]);
    const ids = result.specialists.map((s) => s.id);
    expect(ids).toContain("game_bar_uwp");
    expect(ids).toContain("xbox_manifest");
  });

  it("supports future Rust components cleanly", () => {
    const result = selectSpecialistsForFiles(["native/helios-input/src/lib.rs"]);
    const ids = result.specialists.map((s) => s.id);
    expect(ids).toContain("rust_ffi");
    expect(ids).toContain("security");
  });
});

describe("Multi-repo configuration registry", () => {
  it("pre-configures KB01111/helios with deep knowledge & Microsoft Learn enabled", async () => {
    const fakeEnv = {
      DB: {
        prepare: () => ({
          bind: () => ({ first: async () => null }),
        }),
      },
    } as unknown as Env;

    const profile = await resolveRepoProfile(fakeEnv, "KB01111/helios");
    expect(profile).not.toBeNull();
    expect(profile?.defaultBranch).toBe("master");
    expect(profile?.enableMicrosoftLearn).toBe(true);
    expect(profile?.knowledgeConstitution).toContain("KB01111.HeliosLauncher_5kwfp535vx8rc");
    expect(Object.keys(STATIC_REPO_REGISTRY)).toContain("kb01111/helios");
  });

  it("loads dynamically registered future repos from D1", async () => {
    const fakeEnv = {
      DB: {
        prepare: () => ({
          bind: () => ({
            first: async () => ({
              full_name: "KB01111/future-rust-app",
              enabled: 1,
              default_branch: "main",
              auto_review: 1,
              ignore_drafts: 0,
              config_json: JSON.stringify({
                enableMicrosoftLearn: false,
                llm: { primaryModel: "deepseek-v4-pro" },
              }),
              knowledge_md: "# Custom Rust App Rules",
            }),
          }),
        }),
      },
    } as unknown as Env;

    const profile = await resolveRepoProfile(fakeEnv, "kb01111/future-rust-app");
    expect(profile).not.toBeNull();
    expect(profile?.defaultBranch).toBe("main");
    expect(profile?.ignoreDrafts).toBe(false);
    expect(profile?.llm?.primaryModel).toBe("deepseek-v4-pro");
    expect(profile?.knowledgeConstitution).toBe("# Custom Rust App Rules");
  });

  it("parses optional in-repo .github/pr-agent.yml overrides", () => {
    const parsed = parseInRepoConfigYaml(`
auto-review: true
ignore-drafts: false
model: deepseek-v4.1-flash
reasoning-effort: max
max-turns: 10
ignore-patterns:
  - "generated/**"
  - "**/*.snap"
`);
    expect(parsed.autoReview).toBe(true);
    expect(parsed.ignoreDrafts).toBe(false);
    expect(parsed.llm?.primaryModel).toBe("deepseek-v4.1-flash");
    expect(parsed.llm?.primaryReasoningEffort).toBe("max");
    expect(parsed.llm?.maxTurns).toBe(10);
    expect(parsed.ignorePatterns).toEqual(["generated/**", "**/*.snap"]);
  });
});
