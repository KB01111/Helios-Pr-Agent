import { AlertTriangle, ExternalLink, FileCog, Lock, Plus, RefreshCw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { PageTitle } from "@/components/page";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorBox, Field, Input, Select, Spinner, useAction } from "@/components/ui";
import { isValidRepo, useApi, useQuery, type Agent, type Api } from "@/lib/api";

const NEW_AGENT = "__new__";

/** Default agent created the first time a repo is enabled with no agents yet. */
const DEFAULT_AGENT: Partial<Agent> = {
  name: "Default reviewer",
  trigger: "on_commit",
  runtime_mode: "review_only",
  profile: "chill",
  merge_gate: "advisory",
  score_threshold: 85,
  memory_enabled: true,
  chat_enabled: true,
  autofix: "suggest",
  target_repos: [],
};

export function starterConfig(profile: "chill" | "assertive" = "chill") {
  return `# PR Agent configuration — read from the base branch of each PR.
profile: ${profile}            # chill = fewer, higher-confidence comments; assertive = more
merge_gate: advisory      # off | advisory (neutral check) | required (fails below threshold)
score_threshold: 85

auto_review:
  enabled: true
  drafts: false
  ignore_title_keywords: ["WIP", "do not review"]

path_filters:
  exclude: ["**/*.lock", "dist/**", "**/*.min.js"]

path_instructions:
  - path: "**/*.test.*"
    instructions: "Focus on missing edge cases; do not nitpick style."

memory:
  enabled: true
  auto_approve: false

chat:
  enabled: true
`;
}

/** Repos the agent manages are the union of every agent's target_repos. */
async function setRepos(api: Api, agents: Agent[], repos: string[], agentId: string, enable: boolean): Promise<true> {
  if (enable) {
    let agent = agents.find((a) => a.id === agentId);
    if (!agent) agent = await api.createAgent({ ...DEFAULT_AGENT, target_repos: [] });
    const next = Array.from(new Set([...agent.target_repos, ...repos]));
    await api.updateAgent({ ...agent, target_repos: next });
    return true;
  }
  const drop = new Set(repos.map((r) => r.toLowerCase()));
  for (const a of agents) {
    const next = a.target_repos.filter((r) => !drop.has(r.toLowerCase()));
    if (next.length !== a.target_repos.length) await api.updateAgent({ ...a, target_repos: next });
  }
  return true;
}

export default function ReposPage() {
  const api = useApi();
  const { busy, run } = useAction();
  const q = useQuery(async () => {
    const [app, agents] = await Promise.all([api.appRepos(), api.agents()]);
    return { app, agents };
  });
  const [filter, setFilter] = useState("");
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [agentId, setAgentId] = useState<string>("");
  const [manual, setManual] = useState("");
  const [configFor, setConfigFor] = useState<string | null>(null);

  const rows = useMemo(() => {
    if (!q.data) return [];
    const { app, agents } = q.data;
    const byRepo = new Map<string, { name: string; private?: boolean; archived?: boolean; url?: string; branch?: string | null; installed: boolean }>();
    for (const r of app.repositories) {
      byRepo.set(r.full_name.toLowerCase(), { name: r.full_name, private: r.private, archived: r.archived, url: r.html_url, branch: r.default_branch, installed: true });
    }
    for (const a of agents) {
      for (const r of a.target_repos) {
        if (!byRepo.has(r.toLowerCase())) byRepo.set(r.toLowerCase(), { name: r, installed: false, url: `https://github.com/${r}` });
      }
    }
    return [...byRepo.values()]
      .map((r) => ({ ...r, agents: agents.filter((a) => a.target_repos.some((t) => t.toLowerCase() === r.name.toLowerCase())) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [q.data]);

  if (q.loading && !q.data) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  const { app, agents } = q.data!;
  const target = agentId || agents[0]?.id || NEW_AGENT;
  const visible = rows.filter((r) => r.name.toLowerCase().includes(filter.toLowerCase()) && (!onlyEnabled || r.agents.length));
  const enabledCount = rows.filter((r) => r.agents.length).length;

  const toggle = (name: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(name)) n.delete(name);
      else n.add(name);
      return n;
    });

  const apply = async (repos: string[], enable: boolean) => {
    const ok = await run(
      `${enable ? "on" : "off"}:${repos.join(",")}`,
      () => setRepos(api, agents, repos, target, enable),
      `${enable ? "Enabled" : "Disabled"} ${repos.length === 1 ? repos[0] : `${repos.length} repositories`}`,
    );
    if (ok !== undefined) {
      setSelected(new Set());
      await q.reload();
    }
  };

  return (
    <>
      <PageTitle
        title="Repositories"
        description={`${enabledCount} of ${rows.length} repositories reviewed by the agent.`}
        actions={
          <>
            <Button variant="outline" onClick={q.reload} busy={q.loading}>
              <RefreshCw /> Refresh
            </Button>
            {app.install_url && (
              <a href={app.install_url} target="_blank" rel="noreferrer">
                <Button>
                  <Plus /> Add repositories on GitHub <ExternalLink />
                </Button>
              </a>
            )}
          </>
        }
      />

      {!app.configured && (
        <Card className="mb-4 border-warning/40 p-4 text-sm">
          <p className="font-medium">No GitHub App on the backend yet.</p>
          <p className="mt-1 text-muted-foreground">
            Create one with the desktop app's Cloud setup (step 3) or save the App id and private key under Settings. You can still list
            repositories manually below when the backend uses a personal access token.
          </p>
        </Card>
      )}
      {app.problems.map((p) => (
        <p key={p} className="mb-2 flex items-center gap-2 text-sm text-warning">
          <AlertTriangle className="size-4" /> {p}
        </p>
      ))}

      <Card className="mb-4">
        <div className="flex flex-col gap-3 p-4 lg:flex-row lg:items-end">
          <div className="relative flex-1">
            <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input placeholder="Filter repositories" value={filter} onChange={(e) => setFilter(e.target.value)} className="pl-8" />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={onlyEnabled} onChange={(e) => setOnlyEnabled(e.target.checked)} /> Enabled only
          </label>
          <Field label="Enable with agent">
            <Select value={target} onChange={(e) => setAgentId(e.target.value)} className="min-w-48">
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
              <option value={NEW_AGENT}>+ New “Default reviewer” agent</option>
            </Select>
          </Field>
          <div className="flex gap-2">
            <Button disabled={!selected.size} busy={busy?.startsWith("on:")} onClick={() => apply([...selected], true)}>
              Enable {selected.size || ""}
            </Button>
            <Button variant="outline" disabled={!selected.size} busy={busy?.startsWith("off:")} onClick={() => apply([...selected], false)}>
              Disable
            </Button>
          </div>
        </div>
      </Card>

      <Card>
        {visible.length === 0 ? (
          <Empty title={rows.length ? "No repositories match" : "No repositories yet"}>
            Install the GitHub App on more repositories with <b>Add repositories on GitHub</b>, then refresh.
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b text-left text-xs text-muted-foreground">
                <tr>
                  <th className="w-10 px-4 py-2.5">
                    <input
                      type="checkbox"
                      aria-label="Select all"
                      checked={visible.length > 0 && visible.every((r) => selected.has(r.name))}
                      onChange={(e) => setSelected(e.target.checked ? new Set(visible.map((r) => r.name)) : new Set())}
                    />
                  </th>
                  <th className="px-2 py-2.5 font-medium">Repository</th>
                  <th className="px-2 py-2.5 font-medium">Agents</th>
                  <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {visible.map((r) => (
                  <tr key={r.name} className="hover:bg-muted/40">
                    <td className="px-4 py-2.5">
                      <input type="checkbox" aria-label={`Select ${r.name}`} checked={selected.has(r.name)} onChange={() => toggle(r.name)} />
                    </td>
                    <td className="px-2 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <a href={r.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">
                          {r.name}
                        </a>
                        {r.private && <Lock className="size-3.5 text-muted-foreground" aria-label="private" />}
                        {r.archived && <Badge>archived</Badge>}
                        {!r.installed && app.configured && <Badge tone="warning">App not installed</Badge>}
                      </div>
                    </td>
                    <td className="px-2 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {r.agents.length ? r.agents.map((a) => <Badge key={a.id} tone="success">{a.name}</Badge>) : <span className="text-muted-foreground">—</span>}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" variant="ghost" onClick={() => setConfigFor(r.name)} aria-label={`Config for ${r.name}`}>
                          <FileCog />
                        </Button>
                        {r.agents.length ? (
                          <Button size="sm" variant="outline" busy={busy === `off:${r.name}`} onClick={() => apply([r.name], false)}>
                            Disable
                          </Button>
                        ) : (
                          <Button size="sm" busy={busy === `on:${r.name}`} onClick={() => apply([r.name], true)}>
                            Enable
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="mt-4">
        <CardHeader title="Add a repository by name" description="For repositories reached with the backend's personal access token instead of the GitHub App." />
        <form
          className="flex flex-col gap-2 p-4 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            const repo = manual.trim();
            if (!isValidRepo(repo)) return;
            void apply([repo], true).then(() => setManual(""));
          }}
        >
          <Input placeholder="owner/name" value={manual} onChange={(e) => setManual(e.target.value)} aria-invalid={!!manual && !isValidRepo(manual)} />
          <Button type="submit" disabled={!isValidRepo(manual)} busy={busy === `on:${manual.trim()}`}>
            Enable
          </Button>
        </form>
      </Card>

      <RepoConfigDialog repo={configFor} branch={rows.find((r) => r.name === configFor)?.branch ?? null} onClose={() => setConfigFor(null)} />
    </>
  );
}

function RepoConfigDialog({ repo, branch, onClose }: { repo: string | null; branch: string | null; onClose: () => void }) {
  const api = useApi();
  const q = useQuery(async () => (repo ? api.repoConfig(repo) : null), [repo]);
  const yaml = starterConfig();
  const createUrl = repo
    ? `https://github.com/${repo}/new/${encodeURIComponent(branch || "main")}?filename=.pragent.yaml&value=${encodeURIComponent(yaml)}`
    : "#";
  return (
    <Dialog open={!!repo} onClose={onClose} title={`${repo ?? ""} · review config`} wide>
      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={q.reload} />
      ) : q.data ? (
        <div className="grid gap-4 text-sm">
          <p>
            {q.data.source === "repo" ? (
              <>
                <Badge tone="success">.pragent.yaml found</Badge> The agent uses the repository's own configuration (from the default branch).
              </>
            ) : (
              <>
                <Badge>defaults</Badge> No <code>.pragent.yaml</code> on the default branch, so agent settings and built-in defaults apply.
              </>
            )}
          </p>
          <div>
            <p className="mb-1 font-medium">Effective config</p>
            <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs">{JSON.stringify(q.data.config, null, 2)}</pre>
          </div>
          {q.data.source !== "repo" && (
            <div>
              <p className="mb-1 font-medium">Starter .pragent.yaml</p>
              <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs">{yaml}</pre>
              <div className="mt-3 flex flex-wrap gap-2">
                <a href={createUrl} target="_blank" rel="noreferrer">
                  <Button>
                    Commit on GitHub <ExternalLink />
                  </Button>
                </a>
                <Button variant="outline" onClick={() => void navigator.clipboard.writeText(yaml)}>
                  Copy
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}
