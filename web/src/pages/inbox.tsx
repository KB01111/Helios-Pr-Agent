import { ChevronDown, ChevronRight, ExternalLink, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import { PageTitle } from "@/components/page";
import { Badge, Button, Card, Empty, ErrorBox, Input, Select, Spinner, relTime, useAction } from "@/components/ui";
import { useApi, useQuery, type Band, type Finding, type InboxPR } from "@/lib/api";
import { useSearchParam } from "@/lib/router";

export const BAND: Record<Band, { label: string; tone: "success" | "info" | "warning" | "danger" }> = {
  ready: { label: "Ready", tone: "success" },
  ready_with_nits: { label: "Ready with nits", tone: "info" },
  needs_work: { label: "Needs work", tone: "warning" },
  blocked: { label: "Blocked", tone: "danger" },
};

const SEV_TONE = { critical: "danger", major: "warning", minor: "info", nit: "neutral" } as const;

export default function InboxPage() {
  const api = useApi();
  const [repo, setRepo] = useSearchParam("repo");
  const [state, setState] = useState("open");
  const [draft, setDraft] = useState(repo);
  const q = useQuery(() => api.inbox(repo || undefined, state), [repo, state]);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <>
      <PageTitle
        title="PR inbox"
        description="Merge readiness of pull requests across all repositories."
        actions={
          <Button variant="outline" onClick={q.reload} busy={q.loading}>
            <RefreshCw /> Refresh
          </Button>
        }
      />
      <form
        className="mb-4 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          setRepo(draft.trim());
        }}
      >
        <Input placeholder="Filter by repository (owner/name)" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => setRepo(draft.trim())} />
        <Select value={state} onChange={(e) => setState(e.target.value)}>
          <option value="open">Open</option>
          <option value="closed">Closed</option>
          <option value="all">All</option>
        </Select>
      </form>
      <Card>
        {q.loading && !q.data ? (
          <Spinner />
        ) : q.error ? (
          <ErrorBox error={q.error} onRetry={q.reload} />
        ) : !q.data?.items.length ? (
          <Empty title="Nothing in the inbox">Pull requests show up here after the agent reviews them.</Empty>
        ) : (
          <ul className="divide-y">
            {q.data.items.map((pr) => {
              const key = `${pr.repo}#${pr.pr_number}`;
              return <PrRow key={key} pr={pr} open={open === key} onToggle={() => setOpen(open === key ? null : key)} onChanged={q.reload} />;
            })}
          </ul>
        )}
      </Card>
    </>
  );
}

function PrRow({ pr, open, onToggle, onChanged }: { pr: InboxPR; open: boolean; onToggle: () => void; onChanged: () => void }) {
  const api = useApi();
  const { busy, run } = useAction();
  const band = BAND[pr.band] ?? BAND.needs_work;
  const counts = pr.findings_counts;

  return (
    <li>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-expanded={open}>
          {open ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0" />}
          <span className="w-12 shrink-0 text-right text-lg font-semibold tabular-nums">{pr.score}</span>
          <span className="min-w-0">
            <span className="block truncate font-medium">{pr.title || `PR #${pr.pr_number}`}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {pr.repo} #{pr.pr_number} · {pr.author} · {relTime(pr.updated_at)}
            </span>
          </span>
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={band.tone}>{band.label}</Badge>
          {counts.critical > 0 && <Badge tone="danger">{counts.critical} critical</Badge>}
          {counts.major > 0 && <Badge tone="warning">{counts.major} major</Badge>}
          {counts.minor + counts.nit > 0 && <Badge>{counts.minor + counts.nit} minor</Badge>}
        </div>
        <div className="flex gap-1.5">
          <Button size="sm" variant="outline" busy={busy === "review"} onClick={async () => (await run("review", () => api.review(pr.repo, pr.pr_number), "Review finished")) && onChanged()}>
            <Sparkles /> Review
          </Button>
          <Button size="sm" variant="ghost" aria-label="Recompute readiness" busy={busy === "recompute"} onClick={async () => (await run("recompute", () => api.recompute(pr.repo, pr.pr_number), "Readiness updated")) && onChanged()}>
            <RefreshCw />
          </Button>
          <a href={pr.url} target="_blank" rel="noreferrer" aria-label="Open on GitHub">
            <Button size="sm" variant="ghost">
              <ExternalLink />
            </Button>
          </a>
        </div>
      </div>
      {open && <PrDetail pr={pr} onChanged={onChanged} />}
    </li>
  );
}

function PrDetail({ pr, onChanged }: { pr: InboxPR; onChanged: () => void }) {
  const api = useApi();
  const { busy, run } = useAction();
  const q = useQuery(() => api.readiness(pr.repo, pr.pr_number), [pr.repo, pr.pr_number, pr.score]);

  const setState = async (f: Finding, state: "dismissed" | "resolved" | "open") => {
    const reason = state === "dismissed" ? prompt("Why dismiss? The agent remembers this for the repository.") ?? undefined : undefined;
    if (state === "dismissed" && reason === undefined) return;
    const ok = await run(f.fingerprint, () => api.setFinding(pr.repo, pr.pr_number, f.fingerprint, state, reason), `Finding ${state}`);
    if (ok) {
      await q.reload();
      onChanged();
    }
  };

  if (q.loading && !q.data) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  const { report, findings } = q.data!;
  return (
    <div className="grid gap-4 border-t bg-muted/30 px-4 py-4 lg:grid-cols-2">
      <div>
        <h3 className="mb-2 text-sm font-semibold">Before you merge</h3>
        {report?.items.length ? (
          <ul className="space-y-1.5 text-sm">
            {report.items.map((it) => (
              <li key={it.code + it.text} className={it.done ? "text-muted-foreground line-through" : ""}>
                <Badge tone={it.kind === "blocker" ? "danger" : it.kind === "should_fix" ? "warning" : "neutral"} className="mr-1.5">
                  {it.kind.replace("_", " ")}
                </Badge>
                {it.url ? (
                  <a href={it.url} target="_blank" rel="noreferrer" className="hover:underline">
                    {it.text}
                  </a>
                ) : (
                  it.text
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No checklist items.</p>
        )}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold">Findings ({findings.filter((f) => f.state === "open").length} open)</h3>
        <ul className="space-y-2">
          {findings.map((f) => (
            <li key={f.fingerprint} className="rounded-lg border bg-card p-3 text-sm">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={SEV_TONE[f.severity]}>{f.severity}</Badge>
                <Badge>{f.category}</Badge>
                {f.state !== "open" && <Badge tone="success">{f.state}</Badge>}
                <span className="font-medium">{f.title}</span>
              </div>
              <p className="mt-1 font-mono text-xs text-muted-foreground">
                {f.url ? (
                  <a href={f.url} target="_blank" rel="noreferrer" className="hover:underline">
                    {f.file}:{f.start_line}
                  </a>
                ) : (
                  `${f.file}:${f.start_line}`
                )}
              </p>
              <div className="mt-2 flex gap-1.5">
                {f.state === "open" ? (
                  <>
                    <Button size="sm" variant="outline" busy={busy === f.fingerprint} onClick={() => setState(f, "resolved")}>
                      Resolve
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy === f.fingerprint} onClick={() => setState(f, "dismissed")}>
                      Dismiss & teach
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="ghost" busy={busy === f.fingerprint} onClick={() => setState(f, "open")}>
                    Reopen
                  </Button>
                )}
              </div>
            </li>
          ))}
          {!findings.length && <p className="text-sm text-muted-foreground">No findings.</p>}
        </ul>
      </div>
    </div>
  );
}
