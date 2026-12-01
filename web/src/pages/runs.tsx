import { useUser } from "@clerk/react";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { PageTitle } from "@/components/page";
import { Badge, Button, Card, Dialog, Empty, ErrorBox, Select, Spinner, relTime, useAction } from "@/components/ui";
import { useApi, useQuery, type Run } from "@/lib/api";

const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "info" | "neutral"> = {
  succeeded: "success",
  completed: "success",
  done: "success",
  queued: "warning",
  approved: "info",
  running: "info",
  failed: "danger",
  error: "danger",
};

export default function RunsPage() {
  const api = useApi();
  const { user } = useUser();
  const q = useQuery(() => api.runs(200));
  const { busy, run } = useAction();
  const [status, setStatus] = useState("");
  const [detail, setDetail] = useState<Run | null>(null);

  const rows = (q.data ?? []).filter((r) => !status || r.status === status);
  const statuses = Array.from(new Set((q.data ?? []).map((r) => r.status))).sort();
  const approver = user?.primaryEmailAddress?.emailAddress ?? user?.username ?? user?.id ?? "dashboard";

  return (
    <>
      <PageTitle
        title="Runs"
        description="Every review the agent started. Queued runs wait for approval when autonomy requires it."
        actions={
          <>
            <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter">
              <option value="">All statuses</option>
              {statuses.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
            <Button variant="outline" onClick={q.reload} busy={q.loading}>
              <RefreshCw /> Refresh
            </Button>
          </>
        }
      />
      <Card>
        {q.loading && !q.data ? (
          <Spinner />
        ) : q.error ? (
          <ErrorBox error={q.error} onRetry={q.reload} />
        ) : !rows.length ? (
          <Empty title="No runs" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Pull request</th>
                  <th className="px-2 py-2.5 font-medium">Agent</th>
                  <th className="px-2 py-2.5 font-medium">Status</th>
                  <th className="px-2 py-2.5 font-medium">Created</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr key={r.run_id} className="hover:bg-muted/40">
                    <td className="px-4 py-2.5">
                      <a href={`https://github.com/${r.repo}/pull/${r.pr_number}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">
                        {r.repo}#{r.pr_number}
                      </a>
                      <span className="ml-2 font-mono text-xs text-muted-foreground">{String(r.sha ?? "").slice(0, 7)}</span>
                    </td>
                    <td className="px-2 py-2.5 text-muted-foreground">{r.agent_id}</td>
                    <td className="px-2 py-2.5">
                      <Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{r.status}</Badge>
                    </td>
                    <td className="px-2 py-2.5 text-muted-foreground" title={r.created_at}>
                      {relTime(r.created_at)}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-1.5">
                        {r.status === "queued" && (
                          <Button size="sm" busy={busy === r.run_id} onClick={async () => (await run(r.run_id, () => api.approveRun(r.run_id, approver), "Run approved")) && q.reload()}>
                            Approve
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => setDetail(r)}>
                          Details
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Dialog open={!!detail} onClose={() => setDetail(null)} title={`Run ${detail?.run_id ?? ""}`} wide>
        <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">{detail ? JSON.stringify(detail, null, 2) : ""}</pre>
      </Dialog>
    </>
  );
}
