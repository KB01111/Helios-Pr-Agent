import { Show, SignIn, UserButton, useUser } from "@clerk/react";
import { Bot, Brain, FolderGit2, GitPullRequest, LayoutDashboard, Menu, PlayCircle, Settings, ShieldAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button, Card, cn, ErrorBox, Select, Spinner } from "./components/ui";
import { getSelectedBackend, selectBackend, useApi, useQuery, type BackendId, type Me } from "./lib/api";
import { navigate, useLocation } from "./lib/router";
import AgentsPage from "./pages/agents";
import GithubAppCallback from "./pages/github-app";
import InboxPage from "./pages/inbox";
import MemoryPage from "./pages/memory";
import OverviewPage from "./pages/overview";
import ReposPage from "./pages/repos";
import RunsPage from "./pages/runs";
import SettingsPage from "./pages/settings";

const NAV: { path: string; label: string; icon: typeof Bot; page: () => ReactNode }[] = [
  { path: "/", label: "Overview", icon: LayoutDashboard, page: () => <OverviewPage /> },
  { path: "/repos", label: "Repositories", icon: FolderGit2, page: () => <ReposPage /> },
  { path: "/agents", label: "Agents", icon: Bot, page: () => <AgentsPage /> },
  { path: "/inbox", label: "PR inbox", icon: GitPullRequest, page: () => <InboxPage /> },
  { path: "/runs", label: "Runs", icon: PlayCircle, page: () => <RunsPage /> },
  { path: "/memory", label: "Memory", icon: Brain, page: () => <MemoryPage /> },
  { path: "/settings", label: "Settings", icon: Settings, page: () => <SettingsPage /> },
];

export default function App() {
  return (
    <>
      <Show when="signed-out">
        <div className="grid min-h-full place-items-center bg-muted/40 p-4">
          <div className="grid justify-items-center gap-6">
            <Brand />
            <SignIn routing="hash" />
          </div>
        </div>
      </Show>
      <Show when="signed-in">
        <Gate />
      </Show>
    </>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <img src="/favicon.svg" alt="" className="size-7" />
      <span className="font-semibold tracking-tight">PR Agent</span>
    </div>
  );
}

/** Signed in with Clerk, but is this user on the Worker's allowlist? */
function Gate() {
  const api = useApi();
  const me = useQuery(() => api.me());
  if (me.loading && !me.data) return <Spinner label="Checking access…" />;
  if (me.error) return <ErrorBox error={me.error} onRetry={me.reload} />;
  if (!me.data?.authorized) return <NotAllowed userId={me.data?.userId ?? ""} />;
  return <Shell me={me.data} />;
}

function NotAllowed({ userId }: { userId: string }) {
  return (
    <div className="grid min-h-full place-items-center p-4">
      <Card className="max-w-lg p-6">
        <div className="flex items-center gap-2 text-warning">
          <ShieldAlert className="size-5" />
          <h1 className="font-semibold">Not on the allowlist</h1>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          You are signed in, but this dashboard only lets allowlisted users manage the PR agent. Add your Clerk user id to
          the Worker's <code>ALLOWED_USER_IDS</code> variable and redeploy:
        </p>
        <pre className="mt-3 overflow-x-auto rounded-md bg-muted px-3 py-2 text-sm select-all">{userId}</pre>
        <div className="mt-4 flex justify-end">
          <UserButton />
        </div>
      </Card>
    </div>
  );
}

function BackendSwitch({ me }: { me: Me }) {
  const backends = me.backends ?? [];
  if (backends.length < 2) return null;
  const chosen = getSelectedBackend();
  const current = backends.some((b) => b.id === chosen) ? chosen! : (me.defaultBackend ?? backends[0].id);
  return (
    <label className="grid gap-1 px-4 pb-3 text-xs text-muted-foreground">
      Backend
      <Select value={current} onChange={(e) => selectBackend(e.target.value as BackendId)} aria-label="Backend">
        {backends.map((b) => (
          <option key={b.id} value={b.id}>
            {b.label}
            {b.ready ? "" : " (no token)"}
          </option>
        ))}
      </Select>
    </label>
  );
}

function Shell({ me }: { me: Me }) {
  const { path } = useLocation();
  const { user } = useUser();
  const [open, setOpen] = useState(false);
  const active = NAV.find((n) => n.path === path) ?? NAV[0];

  const nav = (
    <nav className="grid gap-0.5 p-3">
      {NAV.map(({ path: p, label, icon: Icon }) => (
        <a
          key={p}
          href={p}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            navigate(p);
            setOpen(false);
          }}
          aria-current={p === active.path ? "page" : undefined}
          className={cn(
            "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors",
            p === active.path ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
          )}
        >
          <Icon className="size-4" /> {label}
        </a>
      ))}
    </nav>
  );

  return (
    <div className="flex min-h-full">
      <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r bg-sidebar md:flex">
        <div className="border-b px-5 py-4">
          <Brand />
        </div>
        <div className="flex-1 overflow-y-auto">{nav}</div>
        <BackendSwitch me={me} />
        <div className="flex items-center gap-2 border-t px-4 py-3 text-sm">
          <UserButton />
          <span className="truncate text-muted-foreground">{user?.primaryEmailAddress?.emailAddress ?? user?.username}</span>
        </div>
      </aside>

      {open && (
        <div className="fixed inset-0 z-40 bg-black/50 md:hidden" onClick={() => setOpen(false)}>
          <aside className="h-full w-64 border-r bg-sidebar" onClick={(e) => e.stopPropagation()}>
            <div className="border-b px-5 py-4">
              <Brand />
            </div>
            {nav}
            <BackendSwitch me={me} />
          </aside>
        </div>
      )}

      <main className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b bg-background/85 px-4 py-3 backdrop-blur md:hidden">
          <Button variant="ghost" size="sm" aria-label="Open menu" onClick={() => setOpen(true)}>
            <Menu />
          </Button>
          <span className="font-semibold">{active.label}</span>
          <div className="ml-auto">
            <UserButton />
          </div>
        </header>
        <div className="mx-auto w-full max-w-6xl p-4 sm:p-6 lg:p-8">{path === "/github-app/callback" ? <GithubAppCallback /> : active.page()}</div>
      </main>
    </div>
  );
}
