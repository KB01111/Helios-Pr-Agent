import {
  Archive,
  BookOpen,
  Brain,
  Buildings,
  Check,
  Checks,
  Clock,
  DownloadSimple,
  FileMagnifyingGlass,
  Flask,
  Gauge,
  GitMerge,
  List,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  Pulse,
  ShieldCheck,
  ShieldWarning,
  Sparkle,
  Stack,
  Trash,
  TreeStructure,
  UploadSimple,
  Warning,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { PageTitle } from "@/components/page";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CodeChip,
  ConfirmDialog,
  CopyButton,
  Dialog,
  Empty,
  ErrorBox,
  FeaturePreviewBadge,
  Field,
  FilterBar,
  Input,
  KpiCard,
  PageSkeleton,
  ProgressBar,
  SectionCard,
  SegmentedControl,
  Select,
  Spinner,
  StatusPill,
  Switch,
  Tabs,
  Textarea,
  cn,
  relTime,
  useAction,
  useToast,
} from "@/components/ui";
import { isValidRepo, useApi, useQuery, type Analytics, type MemoryEntry, type MemoryList } from "@/lib/api";
import { navigate, useSearchParam } from "@/lib/router";

const KIND_LABEL: Record<MemoryEntry["kind"], string> = {
  learning: "learning",
  dismissed_pattern: "dismissed pattern",
  repo_fact: "repo fact",
  incident: "incident",
};

const KIND_TONE: Record<MemoryEntry["kind"], "info" | "neutral" | "warning" | "danger"> = {
  learning: "info",
  dismissed_pattern: "neutral",
  repo_fact: "warning",
  incident: "danger",
};

type ConfidenceBand = "all" | "high" | "medium" | "low";
type WorkspaceMode = "rules" | "recall" | "hygiene";
type MemoryScope = "repo" | "org";

function normalizeConfidence(c: number): number {
  if (!Number.isFinite(c)) return 0;
  return Math.max(0, Math.min(100, Math.round(c <= 1 ? c * 100 : c)));
}

function confidenceTone(pct: number): "success" | "info" | "warning" | "neutral" {
  if (pct >= 80) return "success";
  if (pct >= 50) return "info";
  if (pct >= 30) return "warning";
  return "neutral";
}

function globToRegExp(glob: string): RegExp {
  let g = glob.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
  if (!g || g === "**" || g === "**/*" || g === "*") return /^.*$/;
  if (g.endsWith("/")) g = `${g}**`;
  let out = "^";
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === "*") {
      if (g[i + 1] === "*") {
        if (g[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += "$";
  return new RegExp(out, "i");
}

function globMatchesPath(glob: string, filePath: string): boolean {
  const cleanPath = filePath.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
  if (!cleanPath) return false;
  try {
    return globToRegExp(glob).test(cleanPath);
  } catch {
    return false;
  }
}

function samplePathFromGlob(glob: string): string {
  const g = glob.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
  if (!g || g === "**" || g === "**/*" || g === "*") return "src/index.ts";
  return g
    .replace(/\*\*\//g, "core/")
    .replace(/\*\*/g, "handler.ts")
    .replace(/\*\.([a-z0-9]+)/gi, "example.$1")
    .replace(/\*/g, "sample")
    .replace(/\?/g, "a");
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_./-]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !["the", "and", "for", "with", "that", "from", "this", "must", "never", "always", "should", "when"].includes(w));
}

function jaccardSimilarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  const union = sa.size + sb.size - inter;
  return union > 0 ? inter / union : 0;
}

const ORG_SHARED_PREVIEW_RULES = [
  {
    id: "org-1",
    kind: "learning" as const,
    text: "Never log raw JWTs, OAuth tokens, API keys, or unredacted Authorization headers in structured application logs.",
    scope_globs: ["**/*auth*", "**/middleware/**", "api/**"],
    confidence: 0.98,
    blocking: true,
    enforcement: "Enforced across org",
    reposCovered: "All connected repos",
  },
  {
    id: "org-2",
    kind: "learning" as const,
    text: "All SQL queries and database lookups must use parameterized bindings; string interpolation in queries is disallowed.",
    scope_globs: ["**/*.sql", "**/db/**", "**/repositories/**"],
    confidence: 0.96,
    blocking: true,
    enforcement: "Enforced across org",
    reposCovered: "All connected repos",
  },
  {
    id: "org-3",
    kind: "repo_fact" as const,
    text: "Public HTTP endpoints must validate request payloads at the boundary and return structured error envelopes with stable error codes.",
    scope_globs: ["**/routes/**", "**/handlers/**", "**/controllers/**"],
    confidence: 0.91,
    blocking: false,
    enforcement: "Inherited (overridable)",
    reposCovered: "Backend & API repos",
  },
  {
    id: "org-4",
    kind: "incident" as const,
    text: "Webhook consumers must verify HMAC signatures with constant-time comparison before parsing JSON bodies.",
    scope_globs: ["**/webhook*", "**/hooks/**"],
    confidence: 0.95,
    blocking: true,
    enforcement: "Enforced across org",
    reposCovered: "All connected repos",
  },
];

export default function MemoryPage() {
  const api = useApi();
  const q = useQuery(async () => {
    const [agents, appRepos] = await Promise.allSettled([api.agents(), api.appRepos()]);
    if (agents.status === "rejected") throw agents.reason;
    const set = new Set<string>();
    agents.value.forEach((a) => a.target_repos.forEach((r) => set.add(r)));
    if (appRepos.status === "fulfilled") appRepos.value.repositories.forEach((r) => set.add(r.full_name));
    return [...set].sort();
  });
  const [repo, setRepo] = useSearchParam("repo");
  const [typed, setTyped] = useState("");
  const [scope, setScope] = useState<MemoryScope>("repo");

  const repos = useMemo(() => {
    const base = q.data ?? [];
    if (repo && isValidRepo(repo) && !base.includes(repo)) return [repo, ...base].sort();
    return base;
  }, [q.data, repo]);

  const current = repo || repos[0] || "";
  const openTyped = (e: FormEvent) => {
    e.preventDefault();
    const r = typed.trim();
    if (!isValidRepo(r)) return;
    setRepo(r);
    setTyped("");
  };

  if (q.loading && !q.data) return <PageSkeleton cards={4} />;

  return (
    <div className="grid gap-6">
      <PageTitle
        eyebrow="Intelligence"
        title="Repo memory"
        description="Conventions, architecture facts, incidents, and dismissed false-positive patterns remembered across every pull request review."
        actions={
          <>
            {current && (
              <Button variant="outline" size="sm" onClick={() => navigate(`/wiki?repo=${encodeURIComponent(current)}`)}>
                <BookOpen /> Repo Wiki
              </Button>
            )}
            <form onSubmit={openTyped} className="flex gap-1.5">
              <Input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder="owner/name"
                aria-label="Open a repository"
                aria-invalid={!!typed && !isValidRepo(typed)}
                className="w-40"
              />
              <Button type="submit" variant="outline" disabled={!isValidRepo(typed)}>
                Open
              </Button>
            </form>
            <Select value={current} onChange={(e) => setRepo(e.target.value)} aria-label="Repository" className="min-w-52">
              {!repos.length && <option value="">No repositories</option>}
              {repos.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
          </>
        }
        meta={
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              value={scope}
              onChange={setScope}
              items={[
                { value: "repo", label: "Repository memory", icon: <Brain /> },
                { value: "org", label: "Org-wide shared memory", icon: <Buildings /> },
              ]}
            />
            {scope === "org" && <FeaturePreviewBadge label="Org inheritance · Preview" />}
          </div>
        }
      />

      {q.error ? (
        <ErrorBox error={q.error} onRetry={q.reload} />
      ) : scope === "org" ? (
        <OrgSharedMemoryPreview currentRepo={current} onSwitchToRepo={() => setScope("repo")} />
      ) : current ? (
        <RepoMemory repo={current} key={current} />
      ) : (
        <Card>
          <Empty title="No repository selected" icon={<Brain />}>
            Type an <code>owner/name</code> above to open its memory, or enable a repository on the Repositories page.
          </Empty>
        </Card>
      )}
    </div>
  );
}

function OrgSharedMemoryPreview({ currentRepo, onSwitchToRepo }: { currentRepo: string; onSwitchToRepo: () => void }) {
  return (
    <div className="grid gap-5">
      <Card className="flex flex-wrap items-center justify-between gap-4 border-primary/25 p-5">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
            <Buildings className="size-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold tracking-tight text-foreground">Org-wide shared memory</h2>
              <FeaturePreviewBadge label="Preview" />
            </div>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
              Define security baselines, compliance policies, and architectural conventions once at the organization level and inherit them automatically
              across every repository{currentRepo ? ` including ${currentRepo}` : ""}.
            </p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={onSwitchToRepo}>
          Back to repository memory
        </Button>
      </Card>

      <SectionCard
        title="Inherited organization standards"
        description="Illustrative preview of how organization-level rules cascade alongside repository-scoped learnings."
        icon={<ShieldCheck />}
        badge={<FeaturePreviewBadge label="Upcoming" tone="info" />}
        padded={false}
      >
        <ul className="divide-y divide-border/70">
          {ORG_SHARED_PREVIEW_RULES.map((rule) => {
            const pct = normalizeConfidence(rule.confidence);
            return (
              <li key={rule.id} className="grid gap-2.5 px-5 py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p className="max-w-3xl text-sm leading-relaxed text-foreground">{rule.text}</p>
                  <Badge tone={rule.blocking ? "accent" : "info"}>{rule.enforcement}</Badge>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge tone={KIND_TONE[rule.kind]}>{KIND_LABEL[rule.kind]}</Badge>
                  {rule.blocking && <Badge tone="danger">blocking</Badge>}
                  {rule.scope_globs.map((g) => (
                    <CodeChip key={g}>{g}</CodeChip>
                  ))}
                  <Badge tone="success" className="font-mono tabular-nums">
                    {pct}% confidence
                  </Badge>
                  <span className="text-muted-foreground">Applies to: {rule.reposCovered}</span>
                </div>
              </li>
            );
          })}
        </ul>
      </SectionCard>
    </div>
  );
}

interface RepoMemoryData {
  memory: MemoryList;
  analytics: Analytics | null;
}

function RepoMemory({ repo }: { repo: string }) {
  const api = useApi();
  const toast = useToast();
  const q = useQuery<RepoMemoryData>(async () => {
    const [memRes, anaRes] = await Promise.allSettled([api.memory(repo), api.analytics(repo)]);
    if (memRes.status === "rejected") throw memRes.reason;
    return {
      memory: memRes.value,
      analytics: anaRes.status === "fulfilled" ? anaRes.value : null,
    };
  }, [repo]);
  const { busy, run } = useAction();

  // Workspace mode & view states
  const [mode, setMode] = useState<WorkspaceMode>("rules");
  const [show, setShow] = useState<"active" | "pending" | "archived">("active");
  const [kindFilter, setKindFilter] = useState<"all" | MemoryEntry["kind"]>("all");
  const [confFilter, setConfFilter] = useState<ConfidenceBand>("all");
  const [viewLayout, setViewLayout] = useState<"list" | "grouped">("list");
  const [search, setSearch] = useState("");

  // Bulk selection state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);

  // Create form state
  const [text, setText] = useState("");
  const [kind, setKind] = useState<MemoryEntry["kind"]>("learning");
  const [globs, setGlobs] = useState("**");
  const [blocking, setBlocking] = useState(false);

  // Recall Simulator state
  const [recallPath, setRecallPath] = useState("");
  const [recallSnippet, setRecallSnippet] = useState("");
  const [recallIncludePending, setRecallIncludePending] = useState(true);

  // Dialog states
  const [editing, setEditing] = useState<MemoryEntry | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<MemoryEntry | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importJson, setImportJson] = useState("");
  const [mdPreview, setMdPreview] = useState<string | null>(null);

  // Clear stale selections when switching status tabs or repo
  useEffect(() => {
    setSelectedIds([]);
  }, [show, repo]);

  const act = async <T,>(key: string, fn: () => Promise<T>, ok: string) => {
    const done = (await run(key, fn, ok)) !== undefined;
    if (done) await q.reload();
    return done;
  };

  const openMd = async () => {
    const out = await run("md", () => api.memoryMarkdown(repo));
    if (out) setMdPreview(out.markdown);
  };

  const downloadFile = (content: string, filename: string, mime: string) => {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const a = Object.assign(document.createElement("a"), { href: url, download: filename });
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportJson = () => {
    const payload = (q.data?.memory.items ?? []).map(({ kind: k, text: t, scope_globs, blocking: b, status, confidence }) => ({
      kind: k,
      text: t,
      scope_globs,
      blocking: b,
      status,
      confidence,
    }));
    downloadFile(JSON.stringify(payload, null, 2), `${repo.replace("/", "-")}-memory.json`, "application/json");
    toast(`Exported ${payload.length} entries as JSON`);
  };

  const approveAllPending = async (pendingItems: MemoryEntry[]) => {
    const ok = await run(
      "approve-all",
      async () => {
        for (const item of pendingItems) await api.approveMemory(repo, item.id);
        return true;
      },
      `Approved ${pendingItems.length} pending entr${pendingItems.length === 1 ? "y" : "ies"}`,
    );
    if (ok) {
      setSelectedIds([]);
      await q.reload();
    }
  };

  if (q.loading && !q.data) return <Spinner label={`Loading memory for ${repo}…`} />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;

  const items = q.data!.memory.items;
  const profile = q.data!.memory.profile;
  const analytics = q.data!.analytics;

  const counts = { active: 0, pending: 0, archived: 0 };
  items.forEach((m) => counts[m.status]++);
  const activeItems = items.filter((m) => m.status === "active");
  const pendingItems = items.filter((m) => m.status === "pending");
  const blockingActiveCount = activeItems.filter((m) => m.blocking).length;

  const confPool = activeItems.length ? activeItems : items;
  const avgConfidence = confPool.length
    ? Math.round(confPool.reduce((acc, m) => acc + normalizeConfidence(m.confidence), 0) / confPool.length)
    : null;
  const highConfCount = confPool.filter((m) => normalizeConfidence(m.confidence) >= 80).length;
  const totalHits = items.reduce((acc, m) => acc + m.hits, 0);

  const visible = items.filter((m) => {
    if (m.status !== show) return false;
    if (kindFilter !== "all" && m.kind !== kindFilter) return false;
    const pct = normalizeConfidence(m.confidence);
    if (confFilter === "high" && pct < 80) return false;
    if (confFilter === "medium" && (pct < 50 || pct >= 80)) return false;
    if (confFilter === "low" && pct >= 50) return false;
    if (!search.trim()) return true;
    const needle = search.trim().toLowerCase();
    return (
      m.text.toLowerCase().includes(needle) ||
      m.scope_globs.some((g) => g.toLowerCase().includes(needle)) ||
      m.source.toLowerCase().includes(needle)
    );
  });

  const visibleIdSet = new Set(visible.map((m) => m.id));
  const selectedVisible = visible.filter((m) => selectedIds.includes(m.id));
  const selectedPending = selectedVisible.filter((m) => m.status === "pending");
  const selectedArchivable = selectedVisible.filter((m) => m.status !== "archived");
  const allVisibleSelected = visible.length > 0 && selectedVisible.length === visible.length;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds((prev) => prev.filter((id) => !visibleIdSet.has(id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...visible.map((m) => m.id)])]);
    }
  };

  const bulkApprove = async () => {
    if (!selectedPending.length) return;
    const ok = await run(
      "bulk-approve",
      async () => {
        for (const item of selectedPending) await api.approveMemory(repo, item.id);
        return true;
      },
      `Approved ${selectedPending.length} selected entr${selectedPending.length === 1 ? "y" : "ies"}`,
    );
    if (ok) {
      setSelectedIds([]);
      await q.reload();
    }
  };

  const bulkArchive = async () => {
    if (!selectedArchivable.length) return;
    const ok = await run(
      "bulk-archive",
      async () => {
        for (const item of selectedArchivable) await api.patchMemory(repo, item.id, { status: "archived" });
        return true;
      },
      `Archived ${selectedArchivable.length} selected entr${selectedArchivable.length === 1 ? "y" : "ies"}`,
    );
    if (ok) {
      setSelectedIds([]);
      await q.reload();
    }
  };

  const bulkDelete = async () => {
    if (!selectedVisible.length) return;
    const ok = await run(
      "bulk-delete",
      async () => {
        for (const item of selectedVisible) await api.deleteMemory(repo, item.id);
        return true;
      },
      `Deleted ${selectedVisible.length} selected entr${selectedVisible.length === 1 ? "y" : "ies"}`,
    );
    if (ok) {
      setConfirmBulkDelete(false);
      setSelectedIds([]);
      await q.reload();
    }
  };

  const groupedVisible = (() => {
    const map = new Map<string, MemoryEntry[]>();
    for (const m of visible) {
      const key = m.scope_globs[0] || "**";
      const arr = map.get(key) ?? [];
      arr.push(m);
      map.set(key, arr);
    }
    return [...map.entries()].sort((a, b) => {
      if (a[0] === "**") return -1;
      if (b[0] === "**") return 1;
      return b[1].length - a[1].length;
    });
  })();

  const openInRecall = (entry: MemoryEntry) => {
    setRecallPath(samplePathFromGlob(entry.scope_globs[0] || "**"));
    setMode("recall");
  };

  return (
    <>
      {/* Live Memory Health & Signal KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <KpiCard
          label="Active learnings"
          value={counts.active}
          hint={blockingActiveCount > 0 ? `${blockingActiveCount} blocking merge` : `${totalHits} total rule hits`}
          icon={<Brain />}
          tone="info"
          onClick={() => {
            setMode("rules");
            setShow("active");
          }}
        />
        <KpiCard
          label="Pending approvals"
          value={counts.pending}
          hint={counts.pending > 0 ? "Click to review & approve" : "Queue is clear"}
          icon={<Checks />}
          tone={counts.pending > 0 ? "warning" : "success"}
          delta={counts.pending > 0 ? { label: "Needs triage", tone: "warning" } : undefined}
          onClick={() => {
            setMode("rules");
            setShow("pending");
          }}
        />
        <KpiCard
          label="Avg confidence"
          value={avgConfidence !== null ? `${avgConfidence}%` : "—"}
          hint={confPool.length ? `${highConfCount}/${confPool.length} high confidence (≥80%)` : "No entries scored yet"}
          icon={<Gauge />}
          tone={avgConfidence !== null && avgConfidence >= 80 ? "success" : "accent"}
        />
        <KpiCard
          label="Review signal rate"
          value={
            analytics?.findings.signal_rate !== null && analytics?.findings.signal_rate !== undefined
              ? `${analytics.findings.signal_rate}%`
              : "—"
          }
          hint={
            analytics
              ? `${analytics.findings.by_source.memory ?? 0} memory findings · ${analytics.findings.total} total`
              : "Populates after PR reviews"
          }
          icon={<Pulse />}
          tone="success"
        />
        <KpiCard
          label="Bootstrap freshness"
          value={profile?.bootstrapped_at ? relTime(profile.bootstrapped_at) : "Not synced"}
          hint={
            profile?.languages?.length
              ? `${profile.languages.slice(0, 2).join(", ")}${profile.frameworks?.length ? ` · ${profile.frameworks[0]}` : ""}`
              : "Bootstrap docs to seed facts"
          }
          icon={<Clock />}
          tone={profile?.bootstrapped_at ? "neutral" : "warning"}
          onClick={() => void act("boot", () => api.bootstrapMemory(repo), "Bootstrapped rules from repo docs")}
        />
      </div>

      {/* Mode Switcher + Repo Actions Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={mode}
          onChange={setMode}
          items={[
            { value: "rules", label: "Rules & learnings", count: items.length, icon: <Brain /> },
            { value: "recall", label: "Test recall", icon: <Flask /> },
            { value: "hygiene", label: "Hygiene & conflicts", icon: <ShieldWarning /> },
          ]}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            busy={busy === "boot"}
            onClick={() => act("boot", () => api.bootstrapMemory(repo), "Bootstrapped rules from repo docs")}
          >
            <Sparkle /> Bootstrap docs
          </Button>
          <Button size="sm" variant="ghost" busy={busy === "md"} onClick={openMd}>
            <DownloadSimple /> memory.md
          </Button>
          <Button size="sm" variant="ghost" onClick={exportJson} title="Export JSON">
            Export
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setImportOpen(true)} title="Import JSON">
            <UploadSimple /> Import
          </Button>
        </div>
      </div>

      {/* MODE 1: RULES & LEARNINGS (Full CRUD + Confidence + Bulk Triage + Grouped View) */}
      {mode === "rules" && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_21.5rem]">
          <Card className="overflow-hidden">
            <CardHeader
              title={repo}
              description={
                profile?.languages?.length
                  ? `Detected: ${profile.languages.join(", ")}${profile.frameworks?.length ? ` · ${profile.frameworks.join(", ")}` : ""}`
                  : "Bootstrap from CONTRIBUTING.md, AGENTS.md, or manifests to auto-seed repo facts."
              }
              icon={<Brain />}
              actions={
                <SegmentedControl
                  value={viewLayout}
                  onChange={setViewLayout}
                  items={[
                    { value: "list", label: "List", icon: <List /> },
                    { value: "grouped", label: "By scope", icon: <TreeStructure /> },
                  ]}
                />
              }
            />

            {/* Status Tabs + Search + Kind & Confidence Filters */}
            <div className="grid gap-3 border-b border-border/80 bg-surface-subtle/50 px-4 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Tabs
                  value={show}
                  onChange={setShow}
                  items={[
                    { value: "active", label: "Active", count: counts.active },
                    { value: "pending", label: "Pending", count: counts.pending },
                    { value: "archived", label: "Archived", count: counts.archived },
                  ]}
                />
                {show === "pending" && pendingItems.length > 1 && (
                  <Button size="xs" busy={busy === "approve-all"} onClick={() => approveAllPending(pendingItems)}>
                    <Checks /> Approve all ({pendingItems.length})
                  </Button>
                )}
              </div>

              <FilterBar className="border-0 bg-transparent p-0">
                <div className="relative min-w-48 flex-1">
                  <MagnifyingGlass className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search rules, globs, or source…"
                    className="pl-9"
                  />
                </div>
                <Select
                  value={kindFilter}
                  onChange={(e) => setKindFilter(e.target.value as "all" | MemoryEntry["kind"])}
                  aria-label="Filter by kind"
                >
                  <option value="all">All kinds</option>
                  {Object.entries(KIND_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
                <Select
                  value={confFilter}
                  onChange={(e) => setConfFilter(e.target.value as ConfidenceBand)}
                  aria-label="Filter by confidence"
                >
                  <option value="all">Any confidence</option>
                  <option value="high">High (≥ 80%)</option>
                  <option value="medium">Medium (50–79%)</option>
                  <option value="low">Low (&lt; 50%)</option>
                </Select>
              </FilterBar>

              {/* Bulk Selection & Triage Bar */}
              {visible.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-muted-foreground select-none hover:text-foreground">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      aria-label="Select all visible entries"
                      className="size-3.5 rounded border-border accent-primary"
                    />
                    <span>
                      {selectedVisible.length > 0
                        ? `${selectedVisible.length} of ${visible.length} selected`
                        : `Select all visible (${visible.length})`}
                    </span>
                  </label>

                  {selectedVisible.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {selectedPending.length > 0 && (
                        <Button size="xs" variant="primary" busy={busy === "bulk-approve"} onClick={bulkApprove}>
                          <Check /> Approve ({selectedPending.length})
                        </Button>
                      )}
                      {selectedArchivable.length > 0 && (
                        <Button size="xs" variant="outline" busy={busy === "bulk-archive"} onClick={bulkArchive}>
                          <Archive /> Archive ({selectedArchivable.length})
                        </Button>
                      )}
                      <Button size="xs" variant="destructive" onClick={() => setConfirmBulkDelete(true)}>
                        <Trash /> Delete ({selectedVisible.length})
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => setSelectedIds([])}>
                        Clear
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Memory Entry List or Grouped-by-Scope View */}
            {visible.length === 0 ? (
              <Empty title={items.some((m) => m.status === show) ? "No entries match your filter" : `No ${show} entries yet`} icon={<Brain />}>
                {show === "active" && !items.length
                  ? "Add a rule on the right, bootstrap from docs, or mention @pr-agent remember in a PR."
                  : "Try clearing your search, kind, or confidence filter."}
              </Empty>
            ) : viewLayout === "list" ? (
              <ul className="divide-y divide-border/70">
                {visible.map((m) => (
                  <MemoryRow
                    key={m.id}
                    entry={m}
                    checked={selectedIds.includes(m.id)}
                    onToggle={() => toggleSelect(m.id)}
                    busy={busy}
                    onApprove={() => act(`ok:${m.id}`, () => api.approveMemory(repo, m.id), "Approved")}
                    onEdit={() => setEditing(m)}
                    onArchive={() => act(`ar:${m.id}`, () => api.patchMemory(repo, m.id, { status: "archived" }), "Archived")}
                    onRestore={() => act(`re:${m.id}`, () => api.patchMemory(repo, m.id, { status: "active" }), "Restored")}
                    onDelete={() => setConfirmDelete(m)}
                    onTestRecall={() => openInRecall(m)}
                  />
                ))}
              </ul>
            ) : (
              <div className="divide-y divide-border/80">
                {groupedVisible.map(([groupGlob, entries]) => (
                  <div key={groupGlob}>
                    <div className="flex items-center justify-between gap-2 bg-surface-subtle/45 px-4 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        <TreeStructure className="size-3.5 text-muted-foreground" />
                        <CodeChip tone={groupGlob === "**" ? "neutral" : "info"}>{groupGlob}</CodeChip>
                        <span className="text-muted-foreground">{groupGlob === "**" ? "Repository-wide" : "Scoped rules"}</span>
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{entries.length}</span>
                    </div>
                    <ul className="divide-y divide-border/70">
                      {entries.map((m) => (
                        <MemoryRow
                          key={m.id}
                          entry={m}
                          checked={selectedIds.includes(m.id)}
                          onToggle={() => toggleSelect(m.id)}
                          busy={busy}
                          onApprove={() => act(`ok:${m.id}`, () => api.approveMemory(repo, m.id), "Approved")}
                          onEdit={() => setEditing(m)}
                          onArchive={() => act(`ar:${m.id}`, () => api.patchMemory(repo, m.id, { status: "archived" }), "Archived")}
                          onRestore={() => act(`re:${m.id}`, () => api.patchMemory(repo, m.id, { status: "active" }), "Restored")}
                          onDelete={() => setConfirmDelete(m)}
                          onTestRecall={() => openInRecall(m)}
                        />
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Teach the Agent Form Card */}
          <Card className="h-fit lg:sticky lg:top-20">
            <CardHeader title="Teach the agent" description="New rules apply immediately to future reviews on matching paths." icon={<Plus />} />
            <form
              className="grid gap-3.5 p-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!text.trim()) return;
                const scope_globs = globs
                  .split(",")
                  .map((g) => g.trim())
                  .filter(Boolean);
                void act(
                  "add",
                  () => api.addMemory(repo, { kind, text: text.trim(), scope_globs: scope_globs.length ? scope_globs : ["**"], blocking }),
                  "Saved to repo memory",
                ).then((done) => done && setText(""));
              }}
            >
              <Field label="Rule or convention">
                <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Never log raw request bodies in api/ handlers." maxLength={2000} />
              </Field>
              <Field label="Kind">
                <Select value={kind} onChange={(e) => setKind(e.target.value as MemoryEntry["kind"])}>
                  {Object.entries(KIND_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Applies to" hint="Comma-separated file globs (e.g. backend/**, **/*.py)">
                <Input value={globs} onChange={(e) => setGlobs(e.target.value)} className="font-mono text-xs" />
              </Field>
              <label className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface-subtle/60 px-3 py-2.5 text-xs">
                <span>Blocks merge readiness when violated</span>
                <Switch checked={blocking} onChange={setBlocking} label="Blocking" />
              </label>
              <Button type="submit" disabled={!text.trim()} busy={busy === "add"}>
                <Plus /> Add to memory
              </Button>
            </form>
          </Card>
        </div>
      )}

      {/* MODE 2: RECALL SIMULATOR ("Test Recall") */}
      {mode === "recall" && (
        <RecallSimulator
          repo={repo}
          items={items}
          filePath={recallPath}
          setFilePath={setRecallPath}
          snippet={recallSnippet}
          setSnippet={setRecallSnippet}
          includePending={recallIncludePending}
          setIncludePending={setRecallIncludePending}
          onEdit={(entry) => setEditing(entry)}
        />
      )}

      {/* MODE 3: MEMORY HYGIENE & CONFLICT RADAR */}
      {mode === "hygiene" && (
        <HygieneRadar
          repo={repo}
          items={items}
          busy={busy}
          onEdit={(entry) => setEditing(entry)}
          onArchive={(entry) => void act(`ar:${entry.id}`, () => api.patchMemory(repo, entry.id, { status: "archived" }), "Archived")}
          onDelete={(entry) => setConfirmDelete(entry)}
        />
      )}

      {/* Dialogs (100% preserved) */}
      {editing && (
        <EditMemoryDialog
          entry={editing}
          busy={busy === `edit:${editing.id}`}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            const ok = await act(`edit:${editing.id}`, () => api.patchMemory(repo, editing.id, patch), "Memory updated");
            if (ok) setEditing(null);
          }}
        />
      )}

      <ConfirmDialog
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        onConfirm={async () => {
          if (!confirmDelete) return;
          const ok = await act(`rm:${confirmDelete.id}`, () => api.deleteMemory(repo, confirmDelete.id), "Memory deleted");
          if (ok) setConfirmDelete(null);
        }}
        title="Delete memory entry?"
        description={confirmDelete?.text}
        confirmLabel="Delete"
        destructive
        busy={confirmDelete ? busy === `rm:${confirmDelete.id}` : false}
      />

      <ConfirmDialog
        open={confirmBulkDelete}
        onClose={() => setConfirmBulkDelete(false)}
        onConfirm={bulkDelete}
        title={`Delete ${selectedVisible.length} selected memor${selectedVisible.length === 1 ? "y" : "ies"}?`}
        description="This permanently removes the selected entries from repository memory and cannot be undone."
        confirmLabel={`Delete ${selectedVisible.length}`}
        destructive
        busy={busy === "bulk-delete"}
      />

      <Dialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={`Import memory into ${repo}`}
        description="Paste a JSON array of memory entries (exported from another repo or backup)."
        wide
      >
        <form
          className="grid gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const parsed = JSON.parse(importJson);
              const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : null;
              if (!list) throw new Error("Expected a JSON array of memory entries.");
              const ok = await act("import", () => api.importMemory(repo, list), `Imported memory entries`);
              if (ok) {
                setImportJson("");
                setImportOpen(false);
              }
            } catch (err) {
              toast((err as Error).message, "error");
            }
          }}
        >
          <Textarea
            value={importJson}
            onChange={(e) => setImportJson(e.target.value)}
            placeholder='[{"kind": "learning", "text": "Use parameterized SQL queries", "scope_globs": ["backend/**"], "blocking": true}]'
            className="min-h-44 font-mono text-xs"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setImportOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!importJson.trim()} busy={busy === "import"}>
              <UploadSimple /> Import entries
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={mdPreview !== null}
        onClose={() => setMdPreview(null)}
        title={`${repo} · .pr-agent/memory.md`}
        description="Commit this file to .pr-agent/memory.md to share memory with GitHub Actions-lite workflows."
        wide
      >
        <div className="grid gap-3">
          <pre className="max-h-80 overflow-auto rounded-lg border border-border/80 bg-surface-subtle/75 p-3.5 font-mono text-xs whitespace-pre-wrap">
            {mdPreview ?? ""}
          </pre>
          <div className="flex flex-wrap justify-end gap-2">
            <CopyButton text={mdPreview ?? ""} label="Copy Markdown" />
            <Button
              onClick={() => {
                if (mdPreview !== null) downloadFile(mdPreview, `${repo.replace("/", "-")}-memory.md`, "text/markdown");
              }}
            >
              <DownloadSimple /> Download .md
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

function MemoryRow({
  entry: m,
  checked,
  onToggle,
  busy,
  onApprove,
  onEdit,
  onArchive,
  onRestore,
  onDelete,
  onTestRecall,
}: {
  entry: MemoryEntry;
  checked: boolean;
  onToggle: () => void;
  busy: string | null;
  onApprove: () => void;
  onEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onDelete: () => void;
  onTestRecall: () => void;
}) {
  const pct = normalizeConfidence(m.confidence);
  const cTone = confidenceTone(pct);

  return (
    <li className={cn("flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-surface-subtle/45", checked && "bg-primary/5")}>
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        aria-label={`Select memory: ${m.text.slice(0, 48)}`}
        className="mt-1 size-3.5 shrink-0 cursor-pointer rounded border-border accent-primary"
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-relaxed break-words text-foreground">{m.text}</p>

        {/* Metadata + Scope Globs + Confidence Meter */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <Badge tone={KIND_TONE[m.kind] ?? "info"}>{KIND_LABEL[m.kind] ?? m.kind}</Badge>
          {m.blocking && <Badge tone="danger">blocking</Badge>}
          {m.scope_globs.map((g) => (
            <CodeChip key={g} copyText={g}>
              {g}
            </CodeChip>
          ))}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-muted-foreground">
          {/* Confidence meter */}
          <div className="inline-flex items-center gap-1.5" title={`Confidence score: ${pct}%`}>
            <div className="w-14">
              <ProgressBar value={pct} max={100} tone={cTone} className="h-1.5" />
            </div>
            <span className="font-mono font-medium tabular-nums text-foreground/85">{pct}%</span>
          </div>
          <span>source: {m.source}</span>
          <span className="font-mono tabular-nums">
            {m.hits} hit{m.hits === 1 ? "" : "s"}
          </span>
          <span>{relTime(m.created_at)}</span>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1">
        {m.status === "pending" && (
          <Button size="xs" busy={busy === `ok:${m.id}`} onClick={onApprove}>
            <Check /> Approve
          </Button>
        )}
        <Button size="xs" variant="ghost" aria-label="Test in recall simulator" title="Test in Recall Simulator" onClick={onTestRecall}>
          <Flask />
        </Button>
        <Button size="xs" variant="ghost" aria-label="Edit" title="Edit entry" onClick={onEdit}>
          <PencilSimple />
        </Button>
        {m.status !== "archived" ? (
          <Button size="xs" variant="ghost" aria-label="Archive" title="Archive" busy={busy === `ar:${m.id}`} onClick={onArchive}>
            <Archive />
          </Button>
        ) : (
          <Button size="xs" variant="ghost" busy={busy === `re:${m.id}`} onClick={onRestore}>
            Restore
          </Button>
        )}
        <Button size="xs" variant="ghost" aria-label="Delete" title="Delete" onClick={onDelete}>
          <Trash />
        </Button>
      </div>
    </li>
  );
}

function RecallSimulator({
  repo,
  items,
  filePath,
  setFilePath,
  snippet,
  setSnippet,
  includePending,
  setIncludePending,
  onEdit,
}: {
  repo: string;
  items: MemoryEntry[];
  filePath: string;
  setFilePath: (v: string) => void;
  snippet: string;
  setSnippet: (v: string) => void;
  includePending: boolean;
  setIncludePending: (v: boolean) => void;
  onEdit: (m: MemoryEntry) => void;
}) {
  const samplePaths = useMemo(() => {
    const out = new Set<string>();
    for (const m of items) {
      if (m.status === "archived") continue;
      for (const g of m.scope_globs) {
        if (g !== "**" && g !== "*") out.add(samplePathFromGlob(g));
        if (out.size >= 5) break;
      }
      if (out.size >= 5) break;
    }
    if (!out.size) {
      out.add("src/auth/jwt.ts");
      out.add("backend/api/routes.py");
      out.add("web/src/App.tsx");
    }
    return [...out];
  }, [items]);

  const effectivePath = filePath.trim();
  const snippetTokens = useMemo(() => tokenize(snippet), [snippet]);

  const candidates = useMemo(
    () => items.filter((m) => m.status === "active" || (includePending && m.status === "pending")),
    [items, includePending],
  );

  const matches = useMemo(() => {
    if (!effectivePath && !snippetTokens.length) return [];
    const results: {
      entry: MemoryEntry;
      matchedGlobs: string[];
      matchedKeywords: string[];
      isGlobalOnly: boolean;
      score: number;
    }[] = [];

    for (const entry of candidates) {
      const matchedGlobs = effectivePath ? entry.scope_globs.filter((g) => globMatchesPath(g, effectivePath)) : [];
      const entryTokens = new Set(tokenize(`${entry.text} ${entry.scope_globs.join(" ")}`));
      const matchedKeywords = snippetTokens.filter((t) => entryTokens.has(t));

      const globHit = effectivePath ? matchedGlobs.length > 0 : true;
      const kwHit = snippetTokens.length > 0 ? matchedKeywords.length > 0 : false;

      if (!globHit && !kwHit) continue;
      if (!effectivePath && !kwHit) continue;

      const isGlobalOnly = matchedGlobs.length > 0 && matchedGlobs.every((g) => g === "**" || g === "*" || g === "**/*");
      const specificityBoost = matchedGlobs.length > 0 && !isGlobalOnly ? 40 : matchedGlobs.length > 0 ? 15 : 0;
      const score = specificityBoost + matchedKeywords.length * 14 + (entry.blocking ? 20 : 0) + normalizeConfidence(entry.confidence) * 0.25;

      results.push({
        entry,
        matchedGlobs,
        matchedKeywords: [...new Set(matchedKeywords)].slice(0, 6),
        isGlobalOnly,
        score,
      });
    }

    return results.sort((a, b) => b.score - a.score);
  }, [candidates, effectivePath, snippetTokens]);

  return (
    <div className="grid gap-5 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <SectionCard
        title="Recall Simulator"
        description="Test which live repo memory rules fire for a modified file path or diff excerpt."
        icon={<Flask />}
        badge={<FeaturePreviewBadge label="Semantic · Preview" tone="info" />}
      >
        <div className="grid gap-4">
          <p className="rounded-lg border border-info/25 bg-info/8 p-3 text-xs leading-relaxed text-foreground/90">
            Glob and keyword matching runs live against <span className="font-mono">{repo}</span>'s real rules right now. Embedding-based semantic recall
            for fuzzy diff matching is coming soon.
          </p>

          <Field label="Changed file path" hint="Matches against each rule's scope_globs.">
            <Input
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="e.g. src/auth/jwt.ts"
              className="font-mono text-xs"
            />
          </Field>

          <div className="flex flex-wrap gap-1.5">
            {samplePaths.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setFilePath(p)}
                className="cursor-pointer rounded-md border border-border/80 bg-surface-subtle px-2 py-1 font-mono text-[11px] text-foreground/85 transition-colors hover:border-primary/40 hover:text-foreground"
              >
                {p}
              </button>
            ))}
          </div>

          <Field label="Optional diff or code snippet" hint="Boosts rules whose text shares keywords with the changed code.">
            <Textarea
              value={snippet}
              onChange={(e) => setSnippet(e.target.value)}
              placeholder="Paste a hunk or symbol names (e.g. sql query, logger.info, token)…"
              className="min-h-24 font-mono text-xs"
            />
          </Field>

          <label className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface-subtle/50 px-3 py-2 text-xs">
            <span>Include pending approvals in simulation</span>
            <Switch checked={includePending} onChange={setIncludePending} label="Include pending" />
          </label>
        </div>
      </SectionCard>

      <SectionCard
        title="Matched review rules"
        description={
          effectivePath || snippetTokens.length
            ? `${matches.length} of ${candidates.length} candidate rule${candidates.length === 1 ? "" : "s"} would inject into the reviewer prompt.`
            : "Enter a file path or paste a diff snippet on the left to simulate recall."
        }
        icon={<FileMagnifyingGlass />}
        badge={
          (effectivePath || snippetTokens.length > 0) && (
            <StatusPill tone={matches.length > 0 ? "success" : "neutral"}>
              {matches.length} rule{matches.length === 1 ? "" : "s"} fired
            </StatusPill>
          )
        }
        padded={false}
      >
        {!effectivePath && !snippetTokens.length ? (
          <Empty title="Ready to test rule recall" icon={<Flask />}>
            Pick one of the sample file paths on the left or type any path from <span className="font-mono">{repo}</span> to preview exactly which
            conventions, facts, and blocking checks fire during a PR review.
          </Empty>
        ) : matches.length === 0 ? (
          <Empty title="No memory rules matched this input" icon={<FileMagnifyingGlass />}>
            No active{includePending ? " or pending" : ""} rules matched <code>{effectivePath || "your snippet"}</code>. Add a path-scoped rule in the
            Rules tab if you want PR Agent to enforce conventions here.
          </Empty>
        ) : (
          <ul className="divide-y divide-border/70">
            {matches.map(({ entry, matchedGlobs, matchedKeywords, isGlobalOnly }) => {
              const pct = normalizeConfidence(entry.confidence);
              return (
                <li key={entry.id} className="grid gap-2.5 px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="max-w-3xl text-sm leading-relaxed text-foreground">{entry.text}</p>
                    <Button size="xs" variant="ghost" onClick={() => onEdit(entry)} title="Edit rule">
                      <PencilSimple /> Edit
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <Badge tone={KIND_TONE[entry.kind]}>{KIND_LABEL[entry.kind]}</Badge>
                    {entry.blocking && <Badge tone="danger">blocking</Badge>}
                    {entry.status === "pending" && <Badge tone="warning">pending</Badge>}
                    <Badge tone={confidenceTone(pct)} className="font-mono tabular-nums">
                      {pct}% conf
                    </Badge>
                    {matchedGlobs.map((g) => (
                      <CodeChip key={g} tone={isGlobalOnly ? "neutral" : "accent"}>
                        matched: {g}
                      </CodeChip>
                    ))}
                    {matchedKeywords.map((kw) => (
                      <Badge key={kw} tone="info">
                        keyword: {kw}
                      </Badge>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

function HygieneRadar({
  repo,
  items,
  busy,
  onEdit,
  onArchive,
  onDelete,
}: {
  repo: string;
  items: MemoryEntry[];
  busy: string | null;
  onEdit: (m: MemoryEntry) => void;
  onArchive: (m: MemoryEntry) => void;
  onDelete: (m: MemoryEntry) => void;
}) {
  const nonArchived = useMemo(() => items.filter((m) => m.status !== "archived"), [items]);

  // Real local heuristic checks over loaded entries
  const duplicatePairs = useMemo(() => {
    const pairs: { a: MemoryEntry; b: MemoryEntry; similarity: number }[] = [];
    const tokensById = new Map(nonArchived.map((m) => [m.id, tokenize(m.text)]));
    for (let i = 0; i < nonArchived.length; i++) {
      for (let j = i + 1; j < nonArchived.length; j++) {
        const a = nonArchived[i];
        const b = nonArchived[j];
        const sim = jaccardSimilarity(tokensById.get(a.id) ?? [], tokensById.get(b.id) ?? []);
        if (sim >= 0.45) {
          pairs.push({ a, b, similarity: Math.round(sim * 100) });
        }
      }
    }
    return pairs.sort((x, y) => y.similarity - x.similarity).slice(0, 6);
  }, [nonArchived]);

  const lowConfidenceEntries = useMemo(
    () => nonArchived.filter((m) => normalizeConfidence(m.confidence) < 60),
    [nonArchived],
  );

  const staleZeroHitEntries = useMemo(() => {
    const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
    return nonArchived.filter((m) => {
      const ts = new Date(m.created_at).getTime();
      return m.hits === 0 && Number.isFinite(ts) && ts < cutoff;
    });
  }, [nonArchived]);

  const pruningCandidates = useMemo(
    () => [...new Map([...lowConfidenceEntries, ...staleZeroHitEntries].map((m) => [m.id, m])).values()],
    [lowConfidenceEntries, staleZeroHitEntries],
  );

  return (
    <div className="grid gap-5">
      {/* Upcoming Automated Hygiene Banner */}
      <div className="grid gap-3 md:grid-cols-3">
        {[
          {
            icon: GitMerge,
            title: "Automatic duplicate merging",
            detail: "Consolidate overlapping PR learnings into a single canonical rule with combined hit telemetry.",
            liveCount: `${duplicatePairs.length} candidate pair${duplicatePairs.length === 1 ? "" : "s"} detected locally`,
          },
          {
            icon: Warning,
            title: "Contradiction detection",
            detail: "Flag mutually conflicting path conventions before they cause noisy or oscillating review comments.",
            liveCount: "LLM contradiction pass coming soon",
          },
          {
            icon: Stack,
            title: "Stale learning decay",
            detail: "Gradually lower confidence on zero-hit rules whose target paths have been refactored or removed.",
            liveCount: `${staleZeroHitEntries.length} zero-hit rule${staleZeroHitEntries.length === 1 ? "" : "s"} > 14d old`,
          },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <Card key={card.title} className="grid gap-2.5 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex size-8 items-center justify-center rounded-lg border border-border/80 bg-surface-subtle text-primary">
                  <Icon className="size-4" />
                </div>
                <FeaturePreviewBadge label="Preview" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">{card.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{card.detail}</p>
              </div>
              <div className="border-t border-border/70 pt-2 font-mono text-[11px] text-muted-foreground">{card.liveCount}</div>
            </Card>
          );
        })}
      </div>

      {/* Real Client-Side Hygiene Audit */}
      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard
          title="Potential overlaps"
          description={`Client-side token similarity scan across ${nonArchived.length} entries in ${repo}.`}
          icon={<GitMerge />}
          badge={<Badge tone={duplicatePairs.length ? "warning" : "success"}>{duplicatePairs.length} found</Badge>}
        >
          {duplicatePairs.length ? (
            <div className="grid gap-3">
              {duplicatePairs.map(({ a, b, similarity }) => (
                <div key={`${a.id}-${b.id}`} className="grid gap-2.5 rounded-xl border border-warning/30 bg-warning/6 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone="warning" className="font-mono tabular-nums">
                      ~{similarity}% token overlap
                    </Badge>
                    <div className="flex gap-1">
                      <Button size="xs" variant="outline" onClick={() => onEdit(a)}>
                        Edit first
                      </Button>
                      <Button size="xs" variant="ghost" busy={busy === `ar:${b.id}`} onClick={() => onArchive(b)}>
                        Archive duplicate
                      </Button>
                    </div>
                  </div>
                  <div className="grid gap-1.5">
                    <p className="rounded-md border border-border/70 bg-card p-2 text-foreground">{a.text}</p>
                    <p className="rounded-md border border-border/70 bg-card p-2 text-foreground/85">{b.text}</p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Empty title="No overlapping rules detected" icon={<ShieldCheck />}>
              All active and pending entries in <span className="font-mono">{repo}</span> have distinct wording.
            </Empty>
          )}
        </SectionCard>

        <SectionCard
          title="Low-confidence & stale candidates"
          description="Entries scoring below 60% confidence or with zero hits after 14 days."
          icon={<ShieldWarning />}
          badge={<Badge tone={pruningCandidates.length ? "info" : "success"}>{pruningCandidates.length}</Badge>}
        >
          {pruningCandidates.length ? (
            <ul className="divide-y divide-border/70">
              {pruningCandidates.slice(0, 8).map((m) => {
                const pct = normalizeConfidence(m.confidence);
                return (
                  <li key={m.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs leading-relaxed text-foreground">{m.text}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {pct < 60 && (
                          <Badge tone="warning" className="font-mono tabular-nums">
                            {pct}% conf
                          </Badge>
                        )}
                        {m.hits === 0 && <Badge tone="neutral">0 hits</Badge>}
                        <span className="text-[11px] text-muted-foreground">{relTime(m.created_at)}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button size="xs" variant="ghost" aria-label="Edit" onClick={() => onEdit(m)}>
                        <PencilSimple />
                      </Button>
                      <Button size="xs" variant="ghost" aria-label="Archive" busy={busy === `ar:${m.id}`} onClick={() => onArchive(m)}>
                        <Archive />
                      </Button>
                      <Button size="xs" variant="ghost" aria-label="Delete" onClick={() => onDelete(m)}>
                        <Trash />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty title="Memory health looks sharp" icon={<ShieldCheck />}>
              No low-confidence or stale zero-hit rules need pruning right now.
            </Empty>
          )}
        </SectionCard>
      </div>
    </div>
  );
}

function EditMemoryDialog({
  entry,
  busy,
  onClose,
  onSave,
}: {
  entry: MemoryEntry;
  busy: boolean;
  onClose: () => void;
  onSave: (patch: Partial<MemoryEntry>) => Promise<void>;
}) {
  const [text, setText] = useState(entry.text);
  const [kind, setKind] = useState<MemoryEntry["kind"]>(entry.kind);
  const [globs, setGlobs] = useState(entry.scope_globs.join(", "));
  const [blocking, setBlocking] = useState(entry.blocking);

  return (
    <Dialog open onClose={onClose} title="Edit memory entry">
      <form
        className="grid gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          const scope_globs = globs
            .split(",")
            .map((g) => g.trim())
            .filter(Boolean);
          void onSave({ text: text.trim(), kind, scope_globs: scope_globs.length ? scope_globs : ["**"], blocking });
        }}
      >
        <Field label="Rule or fact">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} />
        </Field>
        <Field label="Kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value as MemoryEntry["kind"])}>
            {Object.entries(KIND_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Applies to" hint="Comma-separated globs">
          <Input value={globs} onChange={(e) => setGlobs(e.target.value)} className="font-mono text-xs" />
        </Field>
        <label className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface-subtle/60 px-3 py-2 text-xs">
          <span>Blocks merge readiness when violated</span>
          <Switch checked={blocking} onChange={setBlocking} label="Blocking" />
        </label>
        <div className="flex justify-end gap-2 border-t border-border/80 pt-3">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!text.trim()} busy={busy}>
            Save changes
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
