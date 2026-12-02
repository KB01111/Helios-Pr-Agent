import { CheckCircle2, ExternalLink, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PageTitle } from "@/components/page";
import { Button, Card, CardHeader, ErrorBox, Field, Input, Spinner } from "@/components/ui";
import { getSelectedBackend, useApi, useQuery, type Api } from "@/lib/api";
import { navigate } from "@/lib/router";

const STATE_KEY = "pr-agent.app-manifest-state";
const CALLBACK = "/github-app/callback";

// Mirrors backend/github_app.py REQUIRED_PERMISSIONS / REQUIRED_EVENTS and src-tauri/src/github_app.rs.
const PERMISSIONS = { metadata: "read", contents: "read", pull_requests: "write", issues: "write", checks: "write", statuses: "write" };
const EVENTS = ["pull_request", "pull_request_review", "pull_request_review_comment", "pull_request_review_thread", "issue_comment", "check_suite", "check_run", "status", "push"];

function randomId(bytes = 16): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Posts the manifest to GitHub in a normal form submit (GitHub requires a browser POST). */
function startManifest(opts: { name: string; org: string; webhookBase: string }) {
  const state = randomId();
  try {
    sessionStorage.setItem(STATE_KEY, state);
  } catch {
    /* the callback will refuse without it, which is the safe failure */
  }
  const manifest = {
    name: opts.name,
    url: location.origin,
    hook_attributes: { url: `${opts.webhookBase}/webhooks/github`, active: true },
    redirect_url: `${location.origin}${CALLBACK}`,
    setup_url: `${location.origin}/repos?installed=1`,
    public: false,
    default_permissions: PERMISSIONS,
    default_events: EVENTS,
  };
  const org = opts.org.trim();
  const form = Object.assign(document.createElement("form"), {
    method: "post",
    action: `https://github.com/${org ? `organizations/${encodeURIComponent(org)}/` : ""}settings/apps/new?state=${state}`,
  });
  form.append(Object.assign(document.createElement("input"), { type: "hidden", name: "manifest", value: JSON.stringify(manifest) }));
  document.body.append(form);
  form.submit();
}

/** One-click App creation. Shown on Settings when the App is not set up yet. */
export function CreateAppCard({ webhookBase }: { webhookBase: string | null }) {
  const [name, setName] = useState(() => `Helios PR Agent ${randomId(2)}`);
  const [org, setOrg] = useState("");
  return (
    <Card>
      <CardHeader title="Create the GitHub App" description="One click: GitHub asks you to confirm, then the dashboard stores the credentials on this backend." />
      <form
        className="grid gap-3 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (webhookBase) startManifest({ name: name.trim(), org, webhookBase });
        }}
      >
        <Field label="App name" hint="Must be unique on GitHub">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={34} required />
        </Field>
        <Field label="Organization" hint="Leave empty to create it under your own account">
          <Input value={org} onChange={(e) => setOrg(e.target.value)} placeholder="my-org" />
        </Field>
        <p className="text-xs text-muted-foreground">
          Webhook: <code>{webhookBase ? `${webhookBase}/webhooks/github` : "this backend has no public URL configured"}</code>
        </p>
        <div>
          <Button type="submit" disabled={!webhookBase || !name.trim()}>
            <Plus /> Create on GitHub
          </Button>
        </div>
      </form>
    </Card>
  );
}

// One exchange per page load: the code is single-use, and StrictMode/remounts must not spend it twice.
let inflight: ReturnType<typeof finish> | null = null;

async function finish(api: Api) {
  const p = new URLSearchParams(location.search);
  const code = p.get("code") ?? "";
  const state = p.get("state") ?? "";
  let expected: string | null = null;
  try {
    expected = sessionStorage.getItem(STATE_KEY);
    sessionStorage.removeItem(STATE_KEY);
  } catch {
    /* fall through to the refusal below */
  }
  if (!code || !expected || state !== expected) {
    throw new Error("This page must be opened by GitHub after you create the App from Settings. Start again from Settings.");
  }
  return api.completeAppManifest(code);
}

/** GitHub redirects here with ?code&state; the Worker finishes the exchange. */
export default function GithubAppCallback() {
  const api = useApi();
  const q = useQuery(() => (inflight ??= finish(api)));
  // useQuery may re-run on remount; the code is single-use, so strip it from the URL once it is read.
  const cleaned = useRef(false);
  useEffect(() => {
    if (!cleaned.current && (q.data || q.error)) {
      cleaned.current = true;
      history.replaceState(null, "", CALLBACK);
    }
  }, [q.data, q.error]);

  return (
    <>
      <PageTitle title="GitHub App" description={`Finishing setup on the ${getSelectedBackend() ?? "default"} backend…`} />
      <Card className="p-6">
        {q.loading && !q.data ? (
          <Spinner label="Saving the App credentials…" />
        ) : q.error ? (
          <ErrorBox error={q.error} />
        ) : (
          q.data && (
            <div className="grid gap-4">
              <p className="flex items-center gap-2 font-medium text-success">
                <CheckCircle2 className="size-5" /> {q.data.name} is connected to the backend
              </p>
              <p className="text-sm text-muted-foreground">Last step: install it on the repositories you want reviewed. They then appear on the Repositories page.</p>
              <div className="flex flex-wrap gap-2">
                <a href={q.data.install_url}>
                  <Button>
                    Install on repositories <ExternalLink />
                  </Button>
                </a>
                <Button variant="outline" onClick={() => navigate("/repos")}>
                  Go to Repositories
                </Button>
              </div>
            </div>
          )
        )}
      </Card>
    </>
  );
}
