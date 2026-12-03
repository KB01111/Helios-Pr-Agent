// Typed client for the dashboard Worker's /api proxy (which forwards to the FastAPI backend).
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/react";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type TokenGetter = () => Promise<string | null>;

export type BackendId = "primary" | "backup";
const BACKEND_KEY = "pr-agent.backend";

/** Backend the user picked in the sidebar (per browser). null = the Worker's default. */
export function getSelectedBackend(): BackendId | null {
  try {
    const v = localStorage.getItem(BACKEND_KEY);
    return v === "primary" || v === "backup" ? v : null;
  } catch {
    return null;
  }
}

export function selectBackend(id: BackendId): void {
  try {
    localStorage.setItem(BACKEND_KEY, id);
  } catch {
    /* private mode: the choice just won't stick */
  }
  window.location.reload();
}

async function request<T>(getToken: TokenGetter, method: string, path: string, body?: unknown): Promise<T> {
  const token = await getToken();
  if (!token) throw new ApiError("Not signed in", 401);
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(getSelectedBackend() ? { "X-PR-Agent-Backend": getSelectedBackend()! } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const detail = (data as { detail?: unknown } | null)?.detail;
    const msg =
      typeof detail === "string"
        ? detail
        : Array.isArray(detail)
          ? detail.map((d: { msg?: string; loc?: unknown[] }) => `${(d.loc ?? []).slice(1).join(".")}: ${d.msg}`).join("; ")
          : `HTTP ${res.status}`;
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

export type Api = ReturnType<typeof makeApi>;

export function repoPath(repo: string): string {
  const [owner, name] = repo.split("/");
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

export function isValidRepo(repo: string): boolean {
  const m = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/.exec(repo.trim());
  return !!m && ![".", ".."].includes(m[1]) && ![".", ".."].includes(m[2]);
}

function makeApi(getToken: TokenGetter) {
  const get = <T>(p: string) => request<T>(getToken, "GET", p);
  const send = <T>(m: string, p: string, b?: unknown) => request<T>(getToken, m, p, b ?? {});
  const del = <T>(p: string) => request<T>(getToken, "DELETE", p);
  return {
    me: () => get<Me>("/me"),
    health: () => get<Health>("/health"),
    configStatus: () => get<ConfigStatus>("/config/status"),
    settings: () => get<CloudSettings>("/config/settings"),
    saveSettings: (values: Record<string, string | null>) => send<CloudSettings>("PUT", "/config/settings", { values }),
    testProvider: (provider: string) => send<Record<string, unknown>>("POST", "/config/test", { provider }),
    appHealth: () => get<AppHealth>("/github-app/health"),
    appRepos: () => get<AppRepos>("/github-app/repositories"),
    completeAppManifest: (code: string) =>
      send<{ slug: string; name: string; html_url: string; install_url: string; agent_created?: boolean }>("POST", "/github-app/manifest/complete", { code }),
    autoSetupGitHubApp: (opts?: { force_webhook?: boolean; enable_repos?: boolean }) =>
      send<AutoSetupResult>("POST", "/github-app/auto-setup", opts ?? {}),
    fixWebhook: (base_url: string) => send<{ url: string }>("POST", "/github-app/webhook", { base_url }),
    quota: () => get<Quota>("/quota"),
    analytics: (repo?: string) => get<Analytics>(`/analytics${repo ? `?repo=${encodeURIComponent(repo)}` : ""}`),

    agents: () => get<Agent[]>("/agents"),
    createAgent: (a: Partial<Agent>) => send<Agent>("POST", "/agents", a),
    updateAgent: (a: Agent) => send<Agent>("PUT", `/agents/${encodeURIComponent(a.id)}`, a),
    deleteAgent: (id: string) => del<{ deleted: string }>(`/agents/${encodeURIComponent(id)}`),

    runs: (limit = 100) => get<Run[]>(`/runs?limit=${limit}`),
    approveRun: (id: string, approved_by: string) =>
      send<Run>("POST", `/runs/${encodeURIComponent(id)}/approve`, { approved_by }),

    inbox: (repo?: string, state = "open") =>
      get<{ items: InboxPR[] }>(`/prs/inbox?state=${state}${repo ? `&repo=${encodeURIComponent(repo)}` : ""}`),
    readiness: (repo: string, pr: number) => get<PullReadiness>(`${repoPath(repo)}/pulls/${pr}/readiness`),
    recompute: (repo: string, pr: number) => send<{ report: ReadinessReport }>("POST", `${repoPath(repo)}/pulls/${pr}/readiness/recompute`),
    review: (repo: string, pr: number, force_full = false) =>
      send<ManualReview>("POST", `${repoPath(repo)}/pulls/${pr}/review`, { force_full }),
    setFinding: (repo: string, pr: number, fp: string, state: "dismissed" | "resolved" | "open", reason?: string) =>
      send<{ finding: Finding }>("POST", `${repoPath(repo)}/pulls/${pr}/findings/${fp}/state`, { state, reason }),

    repoConfig: (repo: string) => get<RepoConfig>(`${repoPath(repo)}/config`),
    repoPulls: (repo: string, state: "open" | "closed" | "all" = "open") =>
      get<{ repo: string; items: RepoPull[] }>(`${repoPath(repo)}/pulls?state=${state}`),
    memory: (repo: string) => get<MemoryList>(`${repoPath(repo)}/memory`),
    addMemory: (repo: string, m: Partial<MemoryEntry>) => send<MemoryEntry>("POST", `${repoPath(repo)}/memory`, m),
    importMemory: (repo: string, items: Partial<MemoryEntry>[]) =>
      send<{ imported: number; skipped?: number }>("POST", `${repoPath(repo)}/memory/import`, { items }),
    patchMemory: (repo: string, id: string, m: Partial<MemoryEntry>) =>
      send<MemoryEntry>("PATCH", `${repoPath(repo)}/memory/${encodeURIComponent(id)}`, m),
    deleteMemory: (repo: string, id: string) => del<unknown>(`${repoPath(repo)}/memory/${encodeURIComponent(id)}`),
    approveMemory: (repo: string, id: string) =>
      send<MemoryEntry>("POST", `${repoPath(repo)}/memory/${encodeURIComponent(id)}/approve`),
    bootstrapMemory: (repo: string) =>
      send<{ created: MemoryEntry[]; skipped: number }>("POST", `${repoPath(repo)}/memory/bootstrap`),
    memoryMarkdown: (repo: string) => get<{ markdown: string }>(`${repoPath(repo)}/memory/markdown`),
  };
}

export function useApi(): Api {
  const { getToken } = useAuth();
  const ref = useRef(getToken);
  ref.current = getToken;
  const [api] = useState(() => makeApi(() => ref.current()));
  return api;
}

/** Load data with reload + error state. */
export function useQuery<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    try {
      const out = await loadRef.current();
      if (id === seq.current) {
        setData(out);
        setError(null);
      }
    } catch (e) {
      if (id === seq.current) setError((e as Error).message);
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void reload(), deps);
  return { data, error, loading, reload, setData };
}

/* ---------------------------------------------------------------- types */

export interface BackendInfo {
  id: BackendId;
  label: string;
  /** URL and token are both configured on the Worker */
  ready: boolean;
  /** Public base URL of the backend (not secret) */
  url: string | null;
}

export interface Me {
  userId: string;
  orgId: string | null;
  authorized: boolean;
  backends?: BackendInfo[];
  defaultBackend?: BackendId | null;
}

export interface Health {
  ok: boolean;
  store: string;
  redis_source?: string;
  model: string;
}

export interface ConfigStatus {
  settings: { persistent: boolean; encryption: boolean; cloud_keys: string[]; errors: string[] };
  github: {
    webhook_secret_set: boolean;
    token_set: boolean;
    app_configured: boolean;
    app_webhook_secret_set: boolean;
    app_slug: string | null;
    auth_mode: string;
  };
  redis: { configured: boolean; mode: string };
  openrouter: { configured: boolean };
  commandcode: { configured: boolean };
  opencode_go: { configured: boolean };
  llm_provider: string;
  model: string;
  auth_required: boolean;
}

export interface CloudSettings {
  persistent: boolean;
  encryption: boolean;
  values: Record<string, string>;
  cloud_keys: string[];
  secrets: Record<string, { set: boolean; cloud: boolean }>;
  errors: string[];
}

export interface AppHealth {
  configured: boolean;
  ok: boolean;
  problems: string[];
  slug?: string;
  name?: string;
  html_url?: string;
  webhook_url?: string;
  installations?: { id: number; account: string; repository_selection: string; suspended: boolean }[];
}

export interface AppRepo {
  full_name: string;
  private: boolean;
  archived: boolean;
  default_branch: string | null;
  html_url: string;
  installation_id: number;
  account: string;
}

export interface AppRepos {
  configured: boolean;
  install_url: string | null;
  repositories: AppRepo[];
  problems: string[];
}

export interface AutoSetupResult {
  configured: boolean;
  ok: boolean;
  slug: string | null;
  name: string | null;
  webhook_fixed: boolean;
  webhook_url: string | null;
  agent_created: boolean;
  agent_name: string | null;
  installed_count: number;
  newly_enabled: string[];
  total_enabled: number;
  install_url: string | null;
  problems: string[];
}

export function activeBackendUrl(me: Me | null | undefined): string | null {
  const list = me?.backends ?? [];
  if (!list.length) return null;
  const chosen = getSelectedBackend();
  return (list.find((b) => b.id === chosen) ?? list.find((b) => b.id === me?.defaultBackend) ?? list[0])?.url ?? null;
}

export interface Quota {
  upstash_box: { used: number; limit: number; remaining: number };
  vercel_sandbox: { used: number; limit: number; remaining: number };
}

export type Trigger = "on_commit" | "on_label" | "manual";

export interface Agent {
  id: string;
  name: string;
  system_prompt: string;
  target_repos: string[];
  trigger: Trigger;
  trigger_label: string | null;
  runtime_mode: "review_only" | "interactive" | "ephemeral";
  profile: "chill" | "assertive";
  memory_enabled: boolean;
  merge_gate: "off" | "advisory" | "required";
  score_threshold: number;
  path_instructions: { path: string; instructions: string }[];
  tools: string[];
  chat_enabled: boolean;
  autofix: "off" | "suggest" | "stacked" | "push";
}

export interface Run {
  run_id: string;
  agent_id: string;
  repo: string;
  pr_number: number;
  sha: string;
  action: string;
  status: string;
  created_at: string;
  approved_by?: string;
  logs?: string[];
  [k: string]: unknown;
}

export type Band = "ready" | "ready_with_nits" | "needs_work" | "blocked";

export interface InboxPR {
  repo: string;
  pr_number: number;
  title: string;
  url: string;
  author: string;
  score: number;
  band: Band;
  blockers_count: number;
  top_blockers: string[];
  findings_counts: { critical: number; major: number; minor: number; nit: number };
  updated_at: string;
  merge_gate: string;
  score_threshold: number;
}

export interface ReadinessReport {
  score: number;
  band: Band;
  items: { kind: "blocker" | "should_fix" | "nice_to_have"; code: string; text: string; url?: string | null; done: boolean }[];
  computed_at?: string;
}

export interface Finding {
  fingerprint: string;
  file: string;
  start_line: number;
  end_line: number;
  side?: "LEFT" | "RIGHT";
  severity: "critical" | "major" | "minor" | "nit";
  category: string;
  title: string;
  body?: string;
  suggestion_patch?: string | null;
  confidence?: number;
  source?: "llm" | "tool" | "memory";
  learning_ids?: string[];
  state: "open" | "resolved" | "dismissed" | "outdated";
  url?: string | null;
}

export interface PreMergeCheckResult {
  name: string;
  mode: "warning" | "error";
  passed: boolean;
  detail?: string;
}

export interface LinkedIssueResult {
  number: number;
  title: string;
  url?: string | null;
  addressed: "yes" | "partial" | "no";
  evidence?: string;
}

export interface PullReadiness {
  report: ReadinessReport | null;
  findings: Finding[];
  activity_stale?: boolean;
  pre_merge_checks?: PreMergeCheckResult[];
  linked_issues?: LinkedIssueResult[];
}

export interface RepoPull {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  author: string;
  url: string;
  head_ref: string;
  base_ref: string;
  updated_at: string;
}

export interface Analytics {
  repo: string | null;
  prs: {
    total: number;
    open: number;
    merged: number;
    avg_score: number | null;
    bands: Record<Band, number>;
  };
  findings: {
    total: number;
    by_severity: Record<"critical" | "major" | "minor" | "nit", number>;
    by_category: Record<string, number>;
    by_state: Record<"open" | "resolved" | "dismissed" | "outdated", number>;
    by_source: Record<"llm" | "tool" | "memory", number>;
    signal_rate: number | null;
  };
  memory: {
    total: number;
    by_status: Record<"active" | "pending" | "archived", number>;
    by_kind: Record<MemoryEntry["kind"], number>;
    top_learnings: { id: string; repo: string; kind: string; text: string; hits: number; blocking: boolean }[];
  };
  runs: {
    total: number;
    completed: number;
    failed: number;
    queued: number;
    running: number;
  };
}

export interface ManualReview {
  status: string;
  findings_count?: number;
  summary?: string;
  readiness?: ReadinessReport | null;
}

export interface RepoConfig {
  repo: string;
  config: Record<string, unknown>;
  source: "repo" | "default";
}

export interface MemoryEntry {
  id: string;
  kind: "learning" | "dismissed_pattern" | "repo_fact" | "incident";
  text: string;
  scope_globs: string[];
  source: string;
  confidence: number;
  blocking: boolean;
  status: "active" | "pending" | "archived";
  hits: number;
  created_at: string;
}

export interface MemoryList {
  repo: string;
  items: MemoryEntry[];
  profile?: { languages?: string[]; frameworks?: string[]; bootstrapped_at?: string } | null;
}
