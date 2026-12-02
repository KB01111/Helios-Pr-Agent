// Which FastAPI backend a request goes to.
//
// The dashboard can talk to a primary backend (BACKEND_URL + BACKEND_API_TOKEN)
// and a backup one (BACKUP_BACKEND_URL + BACKUP_BACKEND_API_TOKEN). They keep
// separate state, so the dashboard never fails over silently: the SPA picks one
// with the X-PR-Agent-Backend header, and without that header the Worker uses
// the first backend that has both a URL and a token (primary first).

export type BackendId = "primary" | "backup";

export interface BackendEnv {
  BACKEND_URL?: string;
  BACKEND_API_TOKEN?: string;
  BACKUP_BACKEND_URL?: string;
  BACKUP_BACKEND_API_TOKEN?: string;
}

export interface Backend {
  id: BackendId;
  label: string;
  /** null when the URL is unset or unusable */
  url: string | null;
  token: string;
  /** URL and token both set */
  ready: boolean;
}

export const BACKEND_HEADER = "X-PR-Agent-Backend";

export function normalizeBase(raw: string | undefined): string | null {
  const value = (raw ?? "").trim().replace(/\/+$/, "");
  if (!value) return null;
  try {
    const u = new URL(value);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return null;
    if (u.hostname === "example.com" || u.hostname.endsWith(".example.com")) return null;
    return value;
  } catch {
    return null;
  }
}

export function listBackends(env: BackendEnv): Backend[] {
  const make = (id: BackendId, label: string, url?: string, token?: string): Backend => {
    const base = normalizeBase(url);
    const tok = (token ?? "").trim();
    return { id, label, url: base, token: tok, ready: !!base && !!tok };
  };
  return [
    make("primary", "Primary", env.BACKEND_URL, env.BACKEND_API_TOKEN),
    make("backup", "Backup", env.BACKUP_BACKEND_URL, env.BACKUP_BACKEND_API_TOKEN),
  ].filter((b) => b.url !== null);
}

/** The requested backend if it is configured, else the default one. */
export function pickBackend(env: BackendEnv, requested?: string | null): Backend | null {
  const all = listBackends(env);
  const wanted = all.find((b) => b.id === requested);
  if (wanted) return wanted;
  return all.find((b) => b.ready) ?? all[0] ?? null;
}
