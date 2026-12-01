import { Archive, Check, Download, Plus, Sparkles, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { PageTitle } from "@/components/page";
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Input, Select, Spinner, Switch, Textarea, relTime, useAction } from "@/components/ui";
import { isValidRepo, useApi, useQuery, type MemoryEntry } from "@/lib/api";
import { useSearchParam } from "@/lib/router";

export default function MemoryPage() {
  const api = useApi();
  const agents = useQuery(() => api.agents());
  const [repo, setRepo] = useSearchParam("repo");
  const [typed, setTyped] = useState("");
  // Include the opened repo even if no agent targets it (memory is stored per repo regardless).
  const repos = Array.from(new Set([...(agents.data ?? []).flatMap((a) => a.target_repos), ...(repo && isValidRepo(repo) ? [repo] : [])])).sort();
  const current = repo || repos[0] || "";
  const openTyped = (e: FormEvent) => {
    e.preventDefault();
    const r = typed.trim();
    if (!isValidRepo(r)) return;
    setRepo(r);
    setTyped("");
  };

  return (
    <>
      <PageTitle
        title="Repo memory"
        description="Rules and facts the agent has learned per repository. Dismissed findings and @pr-agent remember add entries here."
        actions={
          <>
          <form onSubmit={openTyped} className="flex gap-2">
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="owner/name" aria-label="Open a repository" aria-invalid={!!typed && !isValidRepo(typed)} className="w-44" />
            <Button type="submit" variant="outline" disabled={!isValidRepo(typed)}>
              Open
            </Button>
          </form>
          <Select value={current} onChange={(e) => setRepo(e.target.value)} aria-label="Repository" className="min-w-56">
            {!repos.length && <option value="">No repositories</option>}
            {repos.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </Select>
          </>
        }
      />
      {agents.loading && !agents.data ? <Spinner /> : agents.error ? <ErrorBox error={agents.error} onRetry={agents.reload} /> : current ? <RepoMemory repo={current} key={current} /> : (
        <Card>
          <Empty title="No repository selected">Type an owner/name above to open its memory, or enable a repository on the Repositories page.</Empty>
        </Card>
      )}
    </>
  );
}

const KIND_LABEL: Record<MemoryEntry["kind"], string> = {
  learning: "learning",
  dismissed_pattern: "dismissed pattern",
  repo_fact: "repo fact",
  incident: "incident",
};

function RepoMemory({ repo }: { repo: string }) {
  const api = useApi();
  const q = useQuery(() => api.memory(repo), [repo]);
  const { busy, run } = useAction();
  const [show, setShow] = useState<"active" | "pending" | "archived">("active");
  const [text, setText] = useState("");
  const [kind, setKind] = useState<MemoryEntry["kind"]>("learning");
  const [globs, setGlobs] = useState("**");
  const [blocking, setBlocking] = useState(false);

  const act = async <T,>(key: string, fn: () => Promise<T>, ok: string) => {
    const done = (await run(key, fn, ok)) !== undefined;
    if (done) await q.reload();
    return done;
  };

  const exportMd = async () => {
    const out = await run("md", () => api.memoryMarkdown(repo));
    if (!out) return;
    const url = URL.createObjectURL(new Blob([out.markdown], { type: "text/markdown" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${repo.replace("/", "-")}-memory.md` });
    a.click();
    URL.revokeObjectURL(url);
  };

  if (q.loading && !q.data) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  const items = q.data!.items;
  const counts = { active: 0, pending: 0, archived: 0 };
  items.forEach((m) => counts[m.status]++);
  const profile = q.data!.profile;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <Card>
        <CardHeader
          title={repo}
          description={profile?.languages?.length ? `${profile.languages.join(", ")}${profile.frameworks?.length ? ` · ${profile.frameworks.join(", ")}` : ""}` : "Not bootstrapped yet"}
          actions={
            <>
              <Button size="sm" variant="outline" busy={busy === "boot"} onClick={() => act("boot", () => api.bootstrapMemory(repo), "Learned from repo docs")}>
                <Sparkles /> Bootstrap from docs
              </Button>
              <Button size="sm" variant="ghost" busy={busy === "md"} onClick={exportMd}>
                <Download /> memory.md
              </Button>
            </>
          }
        />
        <div className="flex gap-1 border-b px-4 py-2">
          {(["active", "pending", "archived"] as const).map((s) => (
            <Button key={s} size="sm" variant={show === s ? "outline" : "ghost"} onClick={() => setShow(s)}>
              {s} <span className="text-muted-foreground">{counts[s]}</span>
            </Button>
          ))}
        </div>
        <ul className="divide-y">
          {items
            .filter((m) => m.status === show)
            .map((m) => (
              <li key={m.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm break-words">{m.text}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <Badge tone="info">{KIND_LABEL[m.kind] ?? m.kind}</Badge>
                    {m.blocking && <Badge tone="danger">blocking</Badge>}
                    <span>{m.scope_globs.join(", ")}</span>
                    <span>· {m.source}</span>
                    <span>· {m.hits} hits</span>
                    <span>· {relTime(m.created_at)}</span>
                  </div>
                </div>
                <div className="flex gap-1">
                  {m.status === "pending" && (
                    <Button size="sm" busy={busy === `ok:${m.id}`} onClick={() => act(`ok:${m.id}`, () => api.approveMemory(repo, m.id), "Approved")}>
                      <Check /> Approve
                    </Button>
                  )}
                  {m.status !== "archived" ? (
                    <Button size="sm" variant="ghost" aria-label="Archive" busy={busy === `ar:${m.id}`} onClick={() => act(`ar:${m.id}`, () => api.patchMemory(repo, m.id, { status: "archived" }), "Archived")}>
                      <Archive />
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" busy={busy === `re:${m.id}`} onClick={() => act(`re:${m.id}`, () => api.patchMemory(repo, m.id, { status: "active" }), "Restored")}>
                      Restore
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Delete"
                    busy={busy === `rm:${m.id}`}
                    onClick={() => confirm("Delete this memory entry?") && act(`rm:${m.id}`, () => api.deleteMemory(repo, m.id), "Deleted")}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            ))}
          {!items.some((m) => m.status === show) && <Empty title={`No ${show} entries`} />}
        </ul>
      </Card>

      <Card className="h-fit">
        <CardHeader title="Teach the agent" />
        <form
          className="grid gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            const scope_globs = globs.split(",").map((g) => g.trim()).filter(Boolean);
            void act("add", () => api.addMemory(repo, { kind, text: text.trim(), scope_globs: scope_globs.length ? scope_globs : ["**"], blocking }), "Saved").then((done) => done && setText(""));
          }}
        >
          <Field label="Rule or fact">
            <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Never log request bodies in api/ handlers." maxLength={2000} />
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
            <Input value={globs} onChange={(e) => setGlobs(e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={blocking} onChange={setBlocking} label="Blocking" /> Blocks merge when violated
          </label>
          <Button type="submit" disabled={!text.trim()} busy={busy === "add"}>
            <Plus /> Add memory
          </Button>
        </form>
      </Card>
    </div>
  );
}
