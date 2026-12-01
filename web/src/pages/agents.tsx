import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { PageTitle } from "@/components/page";
import { Badge, Button, Card, Dialog, Empty, ErrorBox, Field, Input, Select, Spinner, Switch, Textarea, useAction } from "@/components/ui";
import { isValidRepo, useApi, useQuery, type Agent } from "@/lib/api";

const BLANK: Agent = {
  id: "",
  name: "",
  system_prompt: "",
  target_repos: [],
  trigger: "on_commit",
  trigger_label: null,
  runtime_mode: "review_only",
  profile: "chill",
  memory_enabled: true,
  merge_gate: "advisory",
  score_threshold: 85,
  path_instructions: [],
  tools: [],
  chat_enabled: true,
  autofix: "suggest",
};

export default function AgentsPage() {
  const api = useApi();
  const q = useQuery(() => api.agents());
  const { busy, run } = useAction();
  const [editing, setEditing] = useState<Agent | null>(null);

  const remove = async (a: Agent) => {
    if (!confirm(`Delete agent “${a.name}”? Its repositories stop being reviewed by it.`)) return;
    if (await run(`del:${a.id}`, () => api.deleteAgent(a.id), "Agent deleted")) await q.reload();
  };

  return (
    <>
      <PageTitle
        title="Agents"
        description="Each agent reviews its repositories with its own profile, trigger and merge gate."
        actions={
          <Button onClick={() => setEditing({ ...BLANK })}>
            <Plus /> New agent
          </Button>
        }
      />
      {q.loading && !q.data ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={q.reload} />
      ) : !q.data?.length ? (
        <Card>
          <Empty title="No agents yet">Create one, or enable a repository on the Repositories page to get a default reviewer.</Empty>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {q.data.map((a) => (
            <Card key={a.id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="truncate font-semibold">{a.name}</h2>
                  <p className="truncate font-mono text-xs text-muted-foreground">{a.id}</p>
                </div>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" aria-label="Edit" onClick={() => setEditing({ ...BLANK, ...a })}>
                    <Pencil />
                  </Button>
                  <Button size="sm" variant="ghost" aria-label="Delete" busy={busy === `del:${a.id}`} onClick={() => remove(a)}>
                    <Trash2 />
                  </Button>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <Badge tone="info">{a.trigger === "on_label" ? `label: ${a.trigger_label}` : a.trigger.replace("_", " ")}</Badge>
                <Badge>{a.profile}</Badge>
                <Badge tone={a.merge_gate === "required" ? "warning" : "neutral"}>gate: {a.merge_gate} ≥{a.score_threshold}</Badge>
                {a.memory_enabled && <Badge>memory</Badge>}
                {a.chat_enabled && <Badge>chat</Badge>}
                <Badge>autofix: {a.autofix}</Badge>
              </div>
              <p className="mt-3 text-sm text-muted-foreground">
                {a.target_repos.length ? `${a.target_repos.length} repo${a.target_repos.length > 1 ? "s" : ""}: ${a.target_repos.slice(0, 4).join(", ")}${a.target_repos.length > 4 ? "…" : ""}` : "No repositories"}
              </p>
            </Card>
          ))}
        </div>
      )}
      {editing && <AgentEditor initial={editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), void q.reload())} />}
    </>
  );
}

function AgentEditor({ initial, onClose, onSaved }: { initial: Agent; onClose: () => void; onSaved: () => void }) {
  const api = useApi();
  const { busy, run } = useAction();
  const [a, setA] = useState<Agent>(initial);
  const [repos, setRepos] = useState(initial.target_repos.join("\n"));
  const [tools, setTools] = useState(initial.tools.join(", "));
  const set = <K extends keyof Agent>(k: K, v: Agent[K]) => setA((x) => ({ ...x, [k]: v }));

  const repoList = repos.split(/[\s,]+/).map((r) => r.trim()).filter(Boolean);
  const badRepos = repoList.filter((r) => !isValidRepo(r));
  const isNew = !initial.id;
  const valid = a.name.trim() && !badRepos.length && (a.trigger !== "on_label" || a.trigger_label?.trim());

  const save = async () => {
    const body: Agent = {
      ...a,
      name: a.name.trim(),
      target_repos: Array.from(new Set(repoList)),
      tools: tools.split(/[\s,]+/).map((t) => t.trim().toLowerCase()).filter(Boolean),
      trigger_label: a.trigger === "on_label" ? (a.trigger_label ?? "").trim() : null,
      path_instructions: a.path_instructions.filter((p) => p.path.trim() && p.instructions.trim()),
    };
    const out = await run("save", () => (isNew ? api.createAgent(body) : api.updateAgent(body)), isNew ? "Agent created" : "Agent saved");
    if (out) onSaved();
  };

  return (
    <Dialog open onClose={onClose} title={isNew ? "New agent" : `Edit ${initial.name}`} wide>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void save();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input value={a.name} onChange={(e) => set("name", e.target.value)} required maxLength={80} />
          </Field>
          <Field label="Trigger">
            <Select value={a.trigger} onChange={(e) => set("trigger", e.target.value as Agent["trigger"])}>
              <option value="on_commit">Every push to a PR</option>
              <option value="on_label">When a label is added</option>
              <option value="manual">Manual only</option>
            </Select>
          </Field>
          {a.trigger === "on_label" && (
            <Field label="Trigger label">
              <Input value={a.trigger_label ?? ""} onChange={(e) => set("trigger_label", e.target.value)} placeholder="ai-review" />
            </Field>
          )}
          <Field label="Review profile" hint="chill = fewer, higher-confidence comments">
            <Select value={a.profile} onChange={(e) => set("profile", e.target.value as Agent["profile"])}>
              <option value="chill">chill</option>
              <option value="assertive">assertive</option>
            </Select>
          </Field>
          <Field label="Merge gate" hint="required = failing check below the threshold">
            <Select value={a.merge_gate} onChange={(e) => set("merge_gate", e.target.value as Agent["merge_gate"])}>
              <option value="off">off</option>
              <option value="advisory">advisory</option>
              <option value="required">required</option>
            </Select>
          </Field>
          <Field label={`Score threshold: ${a.score_threshold}`}>
            <input type="range" min={0} max={100} value={a.score_threshold} onChange={(e) => set("score_threshold", Number(e.target.value))} className="accent-primary" />
          </Field>
          <Field label="Autofix">
            <Select value={a.autofix} onChange={(e) => set("autofix", e.target.value as Agent["autofix"])}>
              <option value="off">off</option>
              <option value="suggest">suggestion blocks</option>
              <option value="stacked">stacked fix PR</option>
              <option value="push">push to PR branch</option>
            </Select>
          </Field>
          <Field label="Runtime">
            <Select value={a.runtime_mode} onChange={(e) => set("runtime_mode", e.target.value as Agent["runtime_mode"])}>
              <option value="review_only">review only</option>
              <option value="interactive">interactive</option>
              <option value="ephemeral">ephemeral sandbox</option>
            </Select>
          </Field>
        </div>
        <div className="flex flex-wrap gap-6 text-sm">
          <label className="flex items-center gap-2">
            <Switch checked={a.memory_enabled} onChange={(v) => set("memory_enabled", v)} label="Repo memory" /> Repo memory
          </label>
          <label className="flex items-center gap-2">
            <Switch checked={a.chat_enabled} onChange={(v) => set("chat_enabled", v)} label="@pr-agent chat" /> @pr-agent chat
          </label>
        </div>
        <Field label="Repositories" hint={badRepos.length ? <span className="text-destructive">Invalid: {badRepos.join(", ")}</span> : "owner/name, one per line"}>
          <Textarea value={repos} onChange={(e) => setRepos(e.target.value)} placeholder="octo/api" />
        </Field>
        <Field label="Tools" hint="Linters/scanners to run, comma-separated (e.g. ruff, eslint)">
          <Input value={tools} onChange={(e) => setTools(e.target.value)} />
        </Field>
        <Field label="Extra instructions">
          <Textarea value={a.system_prompt} onChange={(e) => set("system_prompt", e.target.value)} placeholder="Anything the reviewer should always keep in mind." />
        </Field>
        <div className="grid gap-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Path instructions</span>
            <Button type="button" size="sm" variant="outline" onClick={() => set("path_instructions", [...a.path_instructions, { path: "", instructions: "" }])}>
              <Plus /> Add
            </Button>
          </div>
          {a.path_instructions.map((p, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[12rem_1fr_auto]">
              <Input placeholder="src/**/*.ts" value={p.path} onChange={(e) => set("path_instructions", a.path_instructions.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)))} />
              <Input placeholder="Instructions" value={p.instructions} onChange={(e) => set("path_instructions", a.path_instructions.map((x, j) => (j === i ? { ...x, instructions: e.target.value } : x)))} />
              <Button type="button" size="sm" variant="ghost" aria-label="Remove" onClick={() => set("path_instructions", a.path_instructions.filter((_, j) => j !== i))}>
                <Trash2 />
              </Button>
            </div>
          ))}
        </div>
        <div className="flex justify-end gap-2 border-t pt-4">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!valid} busy={busy === "save"}>
            {isNew ? "Create agent" : "Save"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
