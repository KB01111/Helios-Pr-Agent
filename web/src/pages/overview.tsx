import { AlertTriangle, CheckCircle2, CircleSlash, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { PageTitle } from "@/components/page";
import { Badge, Button, Card, CardHeader, ErrorBox, Spinner } from "@/components/ui";
import { useApi, useQuery } from "@/lib/api";
import { navigate } from "@/lib/router";

function Status({ ok, label, detail }: { ok: boolean | null; label: string; detail?: ReactNode }) {
  const Icon = ok === null ? CircleSlash : ok ? CheckCircle2 : AlertTriangle;
  return (
    <div className="flex items-start gap-3 px-5 py-3">
      <Icon className={ok === null ? "mt-0.5 size-4 text-muted-foreground" : ok ? "mt-0.5 size-4 text-success" : "mt-0.5 size-4 text-warning"} />
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {detail && <p className="text-xs break-words text-muted-foreground">{detail}</p>}
      </div>
    </div>
  );
}

function Stat({ label, value, to }: { label: string; value: ReactNode; to: string }) {
  return (
    <button onClick={() => navigate(to)} className="rounded-xl border bg-card p-4 text-left shadow-xs transition-colors hover:bg-accent">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    </button>
  );
}

export default function OverviewPage() {
  const api = useApi();
  const q = useQuery(async () => {
    const [health, status, app, agents, inbox, runs] = await Promise.allSettled([
      api.health(),
      api.configStatus(),
      api.appHealth(),
      api.agents(),
      api.inbox(),
      api.runs(50),
    ]);
    const v = <T,>(r: PromiseSettledResult<T>) => (r.status === "fulfilled" ? r.value : null);
    const err = [health, status].find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    if (err) throw err.reason;
    return { health: v(health), status: v(status), app: v(app), agents: v(agents), inbox: v(inbox), runs: v(runs) };
  });

  if (q.loading && !q.data) return <Spinner />;
  if (q.error) return <ErrorBox error={`Backend: ${q.error}`} onRetry={q.reload} />;
  const { health, status, app, agents, inbox, runs } = q.data!;
  const repos = new Set((agents ?? []).flatMap((a) => a.target_repos));
  const blocked = (inbox?.items ?? []).filter((p) => p.band === "blocked").length;
  const queued = (runs ?? []).filter((r) => r.status === "queued").length;
  const llmOk = status ? status[status.llm_provider as "openrouter"]?.configured ?? status.openrouter.configured : null;

  return (
    <>
      <PageTitle
        title="Overview"
        description="Health of the cloud PR agent and what it is working on."
        actions={
          <Button variant="outline" onClick={q.reload} busy={q.loading}>
            <RefreshCw /> Refresh
          </Button>
        }
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Repositories covered" value={repos.size} to="/repos" />
        <Stat label="Agents" value={agents?.length ?? "—"} to="/agents" />
        <Stat label="Open PRs (blocked)" value={inbox ? `${inbox.items.length} (${blocked})` : "—"} to="/inbox" />
        <Stat label="Runs awaiting approval" value={runs ? queued : "—"} to="/runs" />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Backend" description={health ? `Model ${health.model}` : undefined} />
          <div className="divide-y">
            <Status ok={!!health?.ok} label="API reachable" detail={health ? `store: ${health.store}` : undefined} />
            <Status ok={status?.auth_required ?? null} label="API token required" detail={status?.auth_required ? "Backend only accepts the dashboard's token." : "Set BACKEND_API_TOKEN on the backend: it is open to anyone."} />
            <Status ok={status?.redis.configured ?? null} label="Persistent store (Redis)" detail={status?.redis.mode} />
            <Status ok={llmOk} label={`LLM provider: ${status?.llm_provider ?? "?"}`} detail={status?.model} />
          </div>
        </Card>
        <Card>
          <CardHeader
            title="GitHub App"
            description={app?.name ? `${app.name}${app.slug ? ` (@${app.slug})` : ""}` : undefined}
            actions={
              <Button size="sm" variant="outline" onClick={() => navigate("/settings")}>
                Manage
              </Button>
            }
          />
          <div className="divide-y">
            <Status ok={app ? app.configured : null} label="Credentials" detail={status ? `auth mode: ${status.github.auth_mode}` : undefined} />
            <Status ok={app ? !!app.installations?.length : null} label="Installations" detail={app?.installations?.map((i) => `${i.account} (${i.repository_selection})`).join(", ") || "none yet"} />
            <Status ok={app ? app.ok : null} label="Webhook & permissions" detail={app?.webhook_url} />
          </div>
          {!!app?.problems?.length && (
            <ul className="space-y-1 border-t px-5 py-3 text-xs text-warning">
              {app.problems.map((p) => (
                <li key={p}>• {p}</li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {!!status?.settings.errors.length && (
        <Card className="mt-6 border-warning/40">
          <CardHeader title="Settings errors" />
          <ul className="space-y-1 px-5 py-3 text-sm">
            {status.settings.errors.map((e) => (
              <li key={e}>
                <Badge tone="warning">error</Badge> {e}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
