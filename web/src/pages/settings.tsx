import { CheckCircle2, ExternalLink, KeyRound, PlugZap } from "lucide-react";
import { useEffect, useState } from "react";
import { PageTitle } from "@/components/page";
import { Badge, Button, Card, CardHeader, ErrorBox, Field, Input, Select, Spinner, Textarea, useAction } from "@/components/ui";
import { getSelectedBackend, useApi, useQuery } from "@/lib/api";
import { CreateAppCard } from "./github-app";

const PROVIDERS = [
  { id: "openrouter", label: "OpenRouter", key: "OPENROUTER_API_KEY" },
  { id: "commandcode", label: "Command Code", key: "COMMANDCODE_API_KEY" },
  { id: "opencode_go", label: "OpenCode Go", key: "OPENCODE_GO_API_KEY" },
];

const SECRET_LABELS: Record<string, string> = {
  OPENROUTER_API_KEY: "OpenRouter API key",
  COMMANDCODE_API_KEY: "Command Code API key",
  OPENCODE_GO_API_KEY: "OpenCode Go API key",
  GITHUB_TOKEN: "GitHub personal access token (fallback)",
  GITHUB_WEBHOOK_SECRET: "Repository webhook secret",
  GITHUB_APP_PRIVATE_KEY: "GitHub App private key (PEM)",
  GITHUB_APP_WEBHOOK_SECRET: "GitHub App webhook secret",
  UPSTASH_BOX_API_KEY: "Upstash Box API key",
  VERCEL_TOKEN: "Vercel token",
};

const TESTS = ["github", "redis", "openrouter", "commandcode", "opencode_go", "vercel", "upstash_box"];

export default function SettingsPage() {
  const api = useApi();
  const q = useQuery(() => api.settings());
  const app = useQuery(() => api.appHealth());
  const me = useQuery(() => api.me());
  const { busy, run } = useAction();
  const [provider, setProvider] = useState("openrouter");
  const [model, setModel] = useState("");
  const [appId, setAppId] = useState("");
  const [appSlug, setAppSlug] = useState("");
  const [secret, setSecret] = useState({ key: "OPENROUTER_API_KEY", value: "" });
  const [hookBase, setHookBase] = useState("");
  const [tests, setTests] = useState<Record<string, { ok?: boolean; detail?: string }>>({});

  useEffect(() => {
    if (!q.data) return;
    const v = q.data.values;
    setProvider(v.LLM_PROVIDER || "openrouter");
    setModel(v.LLM_MODEL || "");
    setAppId(v.GITHUB_APP_ID || "");
    setAppSlug(v.GITHUB_APP_SLUG || "");
  }, [q.data]);

  const save = async (values: Record<string, string | null>, msg: string) => {
    const out = await run("save", () => api.saveSettings(values), msg);
    if (out) q.setData(out);
    return !!out;
  };

  const test = async (p: string) => {
    const out = await run(`test:${p}`, () => api.testProvider(p));
    if (out) setTests((t) => ({ ...t, [p]: { ok: !!out.ok, detail: String(out.details ?? out.detail ?? out.error ?? out.message ?? (out.ok ? "ok" : "failed")) } }));
  };

  if (q.loading && !q.data) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  const s = q.data!;

  return (
    <>
      <PageTitle title="Settings" description="Stored on the backend (secrets encrypted) and applied without a redeploy." />
      {!s.persistent && (
        <p className="mb-4 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          The backend has no Redis store, so settings saved here are lost on restart. Configure Upstash Redis on the backend first.
        </p>
      )}
      {s.errors.map((e) => (
        <ErrorBox key={e} error={e} />
      ))}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="AI model" description="Provider and model used for reviews." />
          <form
            className="grid gap-3 p-5"
            onSubmit={(e) => {
              e.preventDefault();
              void save({ LLM_PROVIDER: provider, LLM_MODEL: model.trim() || null }, "Model saved");
            }}
          >
            <Field label="Provider">
              <Select value={provider} onChange={(e) => setProvider(e.target.value)}>
                {PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} {s.secrets[p.key]?.set ? "" : "(no key)"}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Model" hint="Empty = backend default">
              <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="thinkingmachines/inkling-2-small:free" />
            </Field>
            <div>
              <Button type="submit" busy={busy === "save"}>
                Save
              </Button>
            </div>
          </form>
        </Card>

        <Card>
          <CardHeader title="Secrets" description="Write-only: values are never shown again." />
          <div className="divide-y">
            {Object.entries(s.secrets).map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-2 px-5 py-2 text-sm">
                <span className="flex items-center gap-2">
                  <KeyRound className="size-3.5 text-muted-foreground" /> {SECRET_LABELS[k] ?? k}
                </span>
                <span className="flex gap-1">
                  {v.set ? <Badge tone="success">set</Badge> : <Badge>not set</Badge>}
                  {v.cloud && <Badge tone="info">dashboard</Badge>}
                </span>
              </div>
            ))}
          </div>
          <form
            className="grid gap-3 border-t p-5"
            onSubmit={(e) => {
              e.preventDefault();
              void save({ [secret.key]: secret.value.trim() || null }, secret.value.trim() ? "Secret saved" : "Secret removed").then((ok) => ok && setSecret((x) => ({ ...x, value: "" })));
            }}
          >
            <Field label="Set or replace a secret" hint="Leave the value empty to remove a secret saved from here.">
              <Select value={secret.key} onChange={(e) => setSecret({ key: e.target.value, value: "" })}>
                {Object.keys(s.secrets).map((k) => (
                  <option key={k} value={k}>
                    {SECRET_LABELS[k] ?? k}
                  </option>
                ))}
              </Select>
            </Field>
            {secret.key === "GITHUB_APP_PRIVATE_KEY" ? (
              <Textarea value={secret.value} onChange={(e) => setSecret((x) => ({ ...x, value: e.target.value }))} placeholder="-----BEGIN RSA PRIVATE KEY-----" autoComplete="off" spellCheck={false} />
            ) : (
              <Input type="password" value={secret.value} onChange={(e) => setSecret((x) => ({ ...x, value: e.target.value }))} autoComplete="off" />
            )}
            <div>
              <Button type="submit" busy={busy === "save"}>
                Save secret
              </Button>
            </div>
          </form>
        </Card>

        {app.data && !app.data.ok && (me.data?.backends ?? []).length > 0 && (app.data.problems ?? []).some((p) => /credentials are not set/i.test(p)) && (
          <CreateAppCard
            webhookBase={(() => {
              const list = me.data?.backends ?? [];
              const chosen = getSelectedBackend();
              return (list.find((b) => b.id === chosen) ?? list.find((b) => b.id === me.data?.defaultBackend) ?? list[0])?.url ?? null;
            })()}
          />
        )}

        <Card>
          <CardHeader
            title="GitHub App"
            description={app.data?.name ? `${app.data.name}${app.data.slug ? ` · @${app.data.slug}` : ""}` : "Credentials used to review and post checks."}
            actions={
              app.data?.html_url && (
                <a href={app.data.html_url} target="_blank" rel="noreferrer">
                  <Button size="sm" variant="outline">
                    Open <ExternalLink />
                  </Button>
                </a>
              )
            }
          />
          <div className="grid gap-3 p-5">
            {app.loading && !app.data ? (
              <Spinner />
            ) : app.data?.ok ? (
              <p className="flex items-center gap-2 text-sm text-success">
                <CheckCircle2 className="size-4" /> Healthy · webhook {app.data.webhook_url}
              </p>
            ) : (
              <ul className="space-y-1 text-sm text-warning">
                {(app.data?.problems ?? [app.error ?? "unknown"]).map((p) => (
                  <li key={p}>• {p}</li>
                ))}
              </ul>
            )}
            <form
              className="grid gap-3 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                void save({ GITHUB_APP_ID: appId.trim() || null, GITHUB_APP_SLUG: appSlug.trim() || null }, "GitHub App saved").then((ok) => { if (ok) void app.reload(); });
              }}
            >
              <Field label="App id">
                <Input value={appId} onChange={(e) => setAppId(e.target.value)} inputMode="numeric" />
              </Field>
              <Field label="App slug">
                <Input value={appSlug} onChange={(e) => setAppSlug(e.target.value)} />
              </Field>
              <div className="sm:col-span-2">
                <Button type="submit" variant="outline" busy={busy === "save"}>
                  Save App id
                </Button>
              </div>
            </form>
            <form
              className="grid gap-2 border-t pt-3"
              onSubmit={(e) => {
                e.preventDefault();
                void run("hook", () => api.fixWebhook(hookBase.trim()), "Webhook URL updated").then((ok) => { if (ok) void app.reload(); });
              }}
            >
              <Field label="Point the App's webhook at" hint="Your backend or the edge Worker in cloudflare-worker/ (…/webhooks/github is appended).">
                <Input value={hookBase} onChange={(e) => setHookBase(e.target.value)} placeholder="https://helios-pr-agent-edge.you.workers.dev" type="url" />
              </Field>
              <div>
                <Button type="submit" variant="outline" disabled={!hookBase.startsWith("https://")} busy={busy === "hook"}>
                  Fix webhook URL
                </Button>
              </div>
            </form>
          </div>
        </Card>

        <Card>
          <CardHeader title="Connectivity" description="Live checks run on the backend. Nothing secret is returned." />
          <div className="divide-y">
            {TESTS.map((p) => (
              <div key={p} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm">
                <span className="font-medium">{p}</span>
                <span className="flex min-w-0 items-center gap-2">
                  {tests[p] && (
                    <Badge tone={tests[p].ok ? "success" : "danger"} className="max-w-56 truncate" title={tests[p].detail}>
                      {tests[p].detail}
                    </Badge>
                  )}
                  <Button size="sm" variant="outline" busy={busy === `test:${p}`} onClick={() => test(p)}>
                    <PlugZap /> Test
                  </Button>
                </span>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}
