import type { Env } from "../env";
import { HELIOS_XBOX_KNOWLEDGE } from "../knowledge/profiles/helios-xbox";

export interface RepoLlmOverride {
  primaryModel?: string;
  primaryReasoningEffort?: string;
  fallbackModel?: string;
  fallbackReasoningEffort?: string;
  freeFallbackModel?: string;
  maxTurns?: number;
  enableEvidenceVerifier?: boolean;
}

export interface RepoProfile {
  /** Canonical "owner/repo" identifier (case-insensitive lookup, stored normalized). */
  fullName: string;
  enabled: boolean;
  defaultBranch: string;
  /** Auto-review when PRs are opened, reopened, synchronized, or marked ready for review. */
  autoReview: boolean;
  ignoreDrafts: boolean;
  /** Slash commands accepted in PR comments (e.g. ["/review", "/helios", "/summary"]). */
  triggerCommands: string[];
  /** Glob-like path patterns excluded from review diffs (matched via Robin's diff-filter). */
  ignorePatterns: string[];
  /** High-scrutiny paths highlighted to the reviewer. */
  highScrutinyPaths: string[];
  /** Optional GitHub Actions / Check Run names to summarize into the review context. */
  ciCheckNames: string[];
  /** Allow the agent to query Microsoft Learn public docs API (great for Windows/.NET repos). */
  enableMicrosoftLearn: boolean;
  /** Whether P0/high mergeBlocking findings trigger REQUEST_CHANGES + action_required check run. */
  enforceMergeGate: boolean;
  /** Repo-specific engineering constitution (injected into system prompt). */
  knowledgeConstitution: string;
  /** Optional LLM overrides for this repository (inherits global wrangler.jsonc defaults when unset). */
  llm?: RepoLlmOverride;
}

/**
 * Default template used when onboarding a new repository via `/admin/repos`
 * without specifying every field.
 */
export function createDefaultRepoProfile(fullName: string, defaultBranch = "main"): RepoProfile {
  return {
    fullName,
    enabled: true,
    defaultBranch,
    autoReview: true,
    ignoreDrafts: true,
    triggerCommands: ["/review", "/summary", "/robin"],
    ignorePatterns: [
      "**/package-lock.json",
      "**/pnpm-lock.yaml",
      "**/yarn.lock",
      "**/dist/**",
      "**/bin/**",
      "**/obj/**",
      "**/*.min.js",
      "**/*.min.css",
    ],
    highScrutinyPaths: [".github/workflows/**"],
    ciCheckNames: [],
    enableMicrosoftLearn: false,
    enforceMergeGate: true,
    knowledgeConstitution: `You are a senior software engineer reviewing pull requests for ${fullName}.
Prioritize functional correctness, edge cases, security, concurrency safety, and regressions over cosmetic style nits.
Verify every non-trivial finding against surrounding code using your repository tools before reporting it.`,
  };
}

/**
 * Built-in static repository registry.
 * Add future repositories here OR dynamically via `POST /admin/repos` (persisted in D1).
 */
export const STATIC_REPO_REGISTRY: Record<string, RepoProfile> = {
  "kb01111/helios": {
    fullName: "KB01111/helios",
    enabled: true,
    defaultBranch: "master",
    autoReview: true,
    ignoreDrafts: true,
    triggerCommands: ["/review", "/helios", "/summary", "/robin"],
    ignorePatterns: [
      "src/Helios.Launcher/Assets/**/*.png",
      "src/Helios.Launcher/Assets/**/*.ico",
      "src/Helios.Launcher/Assets/**/*.wav",
      "assets/**/*.svg",
      "**/bin/**",
      "**/obj/**",
      "**/Cargo.lock",
      "docs/superpowers/plans/**",
    ],
    highScrutinyPaths: [
      "src/Helios.Launcher/Package.appxmanifest",
      "src/Helios.GameBarWidget/Package.appxmanifest",
      "src/Helios.Launcher/CustomCapability.SCCD",
      "src/Helios.Launcher/Windows/**",
      "src/Helios.Launcher/Graphics/**",
      "src/Helios.Launcher/App.xaml.cs",
      "src/Helios.Launcher/MainWindow.xaml.cs",
      "src/Helios.Launcher/Dashboard.*.cs",
      "src/Helios.Library/LibraryStore.cs",
      "src/Helios.Library/GameEntry.cs",
      "src/Helios.Library/LaunchRequest.cs",
      "src/Helios.Library/GamingHomeState.cs",
      "src/Helios.Library/OverlayPolicy.cs",
      "src/Helios.Library/AppSwitcher.cs",
      "src/Helios.GameBarWidget/**",
      "scripts/Install-Helios.ps1",
      ".github/workflows/**",
    ],
    ciCheckNames: ["windows", "Windows build and tests"],
    enableMicrosoftLearn: true,
    enforceMergeGate: true,
    knowledgeConstitution: HELIOS_XBOX_KNOWLEDGE,
  },
};

export function normalizeRepoKey(fullName: string): string {
  return fullName.trim().toLowerCase();
}

/**
 * Resolves a repository's effective configuration by merging:
 * 1. Built-in `STATIC_REPO_REGISTRY` (if present)
 * 2. Dynamic D1 `repos` table row (if present — allows configuring new repos without redeploying!)
 * Returns `null` if the repository is not registered or disabled.
 */
export async function resolveRepoProfile(
  env: Env,
  fullName: string,
  options: { includeDisabled?: boolean } = {},
): Promise<RepoProfile | null> {
  const key = normalizeRepoKey(fullName);
  const staticProfile = STATIC_REPO_REGISTRY[key];

  let dbRow: {
    full_name: string;
    enabled: number;
    default_branch: string;
    auto_review: number;
    ignore_drafts: number;
    config_json: string;
    knowledge_md: string | null;
  } | null = null;

  try {
    dbRow = await env.DB.prepare(
      "SELECT full_name, enabled, default_branch, auto_review, ignore_drafts, config_json, knowledge_md FROM repos WHERE lower(full_name) = ?",
    )
      .bind(key)
      .first();
  } catch {
    // D1 may not be migrated yet in local tests; gracefully fall back to static registry
  }

  if (!staticProfile && !dbRow) return null;

  const base: RepoProfile = staticProfile
    ? { ...staticProfile }
    : createDefaultRepoProfile(dbRow!.full_name, dbRow!.default_branch);

  if (dbRow) {
    let overrides: Partial<RepoProfile> = {};
    try {
      overrides = JSON.parse(dbRow.config_json || "{}") as Partial<RepoProfile>;
    } catch {
      overrides = {};
    }
    const merged: RepoProfile = {
      ...base,
      ...overrides,
      fullName: dbRow.full_name || base.fullName,
      enabled: dbRow.enabled === 1,
      defaultBranch: dbRow.default_branch || base.defaultBranch,
      autoReview: dbRow.auto_review === 1,
      ignoreDrafts: dbRow.ignore_drafts === 1,
      knowledgeConstitution: dbRow.knowledge_md?.trim()
        ? dbRow.knowledge_md
        : overrides.knowledgeConstitution || base.knowledgeConstitution,
      llm: { ...base.llm, ...overrides.llm },
    };
    if (!options.includeDisabled && !merged.enabled) return null;
    return merged;
  }

  if (!options.includeDisabled && !base.enabled) return null;
  return base;
}

/**
 * Registers or updates a repository dynamically in D1 so new repos can be added
 * without modifying code or redeploying the Worker.
 */
export async function upsertRepoProfile(
  env: Env,
  input: Partial<RepoProfile> & { fullName: string },
): Promise<RepoProfile> {
  const existing = await resolveRepoProfile(env, input.fullName, { includeDisabled: true });
  const base = existing ?? createDefaultRepoProfile(input.fullName, input.defaultBranch ?? "main");
  const merged: RepoProfile = {
    ...base,
    ...input,
    llm: { ...base.llm, ...input.llm },
  };

  const configExtras = {
    triggerCommands: merged.triggerCommands,
    ignorePatterns: merged.ignorePatterns,
    highScrutinyPaths: merged.highScrutinyPaths,
    ciCheckNames: merged.ciCheckNames,
    enableMicrosoftLearn: merged.enableMicrosoftLearn,
    enforceMergeGate: merged.enforceMergeGate,
    llm: merged.llm,
  };

  await env.DB.prepare(
    `INSERT INTO repos (full_name, enabled, default_branch, auto_review, ignore_drafts, config_json, knowledge_md, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(full_name) DO UPDATE SET
       enabled = excluded.enabled,
       default_branch = excluded.default_branch,
       auto_review = excluded.auto_review,
       ignore_drafts = excluded.ignore_drafts,
       config_json = excluded.config_json,
       knowledge_md = excluded.knowledge_md,
       updated_at = datetime('now')`,
  )
    .bind(
      merged.fullName,
      merged.enabled ? 1 : 0,
      merged.defaultBranch,
      merged.autoReview ? 1 : 0,
      merged.ignoreDrafts ? 1 : 0,
      JSON.stringify(configExtras),
      merged.knowledgeConstitution,
    )
    .run();

  return merged;
}

/**
 * Parses lightweight optional overrides from an in-repo `.github/pr-agent.yml`
 * (flat YAML keys / simple string lists — zero YAML dependency required on Workers).
 */
export function parseInRepoConfigYaml(yamlText: string): Partial<RepoProfile> {
  const result: Partial<RepoProfile> = {};
  const lines = yamlText.replace(/\r\n/g, "\n").split("\n");
  let activeListKey: "ignorePatterns" | "highScrutinyPaths" | "triggerCommands" | "ciCheckNames" | null = null;
  const lists: Record<string, string[]> = {};

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trimEnd();
    if (!line.trim()) continue;

    if (activeListKey && /^\s+-\s+(.+)$/.test(line)) {
      const val = line.replace(/^\s+-\s+/, "").trim().replace(/^["']|["']$/g, "");
      if (val) {
        lists[activeListKey] = lists[activeListKey] ?? [];
        lists[activeListKey].push(val);
      }
      continue;
    }

    activeListKey = null;
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim().toLowerCase();
    const val = kv[2].trim().replace(/^["']|["']$/g, "");

    if (key === "auto-review" || key === "auto_review") {
      if (val === "true" || val === "false") result.autoReview = val === "true";
    } else if (key === "ignore-drafts" || key === "ignore_drafts") {
      if (val === "true" || val === "false") result.ignoreDrafts = val === "true";
    } else if (key === "enforce-merge-gate" || key === "enforce_merge_gate") {
      if (val === "true" || val === "false") result.enforceMergeGate = val === "true";
    } else if (key === "enable-microsoft-learn" || key === "enable_microsoft_learn") {
      if (val === "true" || val === "false") result.enableMicrosoftLearn = val === "true";
    } else if (key === "model") {
      if (val) result.llm = { ...result.llm, primaryModel: val };
    } else if (key === "reasoning-effort" || key === "reasoning_effort") {
      if (val) result.llm = { ...result.llm, primaryReasoningEffort: val };
    } else if (key === "fallback-model" || key === "fallback_model") {
      if (val) result.llm = { ...result.llm, fallbackModel: val };
    } else if (key === "max-turns" || key === "max_turns") {
      const n = Number(val);
      if (Number.isInteger(n) && n >= 1 && n <= 20) result.llm = { ...result.llm, maxTurns: n };
    } else if (!val) {
      if (key === "ignore-patterns" || key === "skip-paths") activeListKey = "ignorePatterns";
      else if (key === "high-scrutiny-paths") activeListKey = "highScrutinyPaths";
      else if (key === "trigger-commands") activeListKey = "triggerCommands";
      else if (key === "ci-check-names") activeListKey = "ciCheckNames";
    }
  }

  if (lists.ignorePatterns?.length) result.ignorePatterns = lists.ignorePatterns;
  if (lists.highScrutinyPaths?.length) result.highScrutinyPaths = lists.highScrutinyPaths;
  if (lists.triggerCommands?.length) result.triggerCommands = lists.triggerCommands;
  if (lists.ciCheckNames?.length) result.ciCheckNames = lists.ciCheckNames;
  return result;
}
