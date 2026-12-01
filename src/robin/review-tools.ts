import type { Env } from "../env";
import type { GitHubClient } from "../github/client";
import { searchProjectKnowledge } from "../knowledge/rag";
import type { ToolDefinition } from "./llm-client";

const MAX_READ_LINES = 250;
const MAX_OUTPUT_CHARS = 12_000;
const MAX_GREP_MATCHES = 40;

export const REVIEW_TOOLS: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "Read a file from the PR head commit (falls back to the indexed base mirror). Use this to verify callers, types, P/Invoke structs, manifests, and tests before reporting a finding.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Repository-relative file path (e.g. src/Helios.Launcher/Windows/AltTabHook.cs)." },
          start_line: { type: "integer", description: "1-based starting line number (default 1)." },
          end_line: { type: "integer", description: "1-based ending line number (max 250 lines per call)." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List repository files under an optional directory prefix.",
      parameters: {
        type: "object",
        properties: {
          prefix: { type: "string", description: "Optional directory prefix (e.g. src/Helios.Launcher/Windows)." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "grep",
      description: "Search across indexed repository source files for a symbol, API call, registry key, or substring.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Case-insensitive literal substring or symbol name to search for." },
          path_prefix: { type: "string", description: "Optional path prefix filter (e.g. src/Helios.Library)." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_project_knowledge",
      description:
        "Semantic search across this repository's indexed docs, design plans, source files, and tests using Vectorize RAG.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Natural language or symbol query about project behavior or invariants." },
          top_k: { type: "integer", description: "Number of chunks to return (1-8, default 5)." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_microsoft_learn",
      description:
        "Search official Microsoft Learn documentation (Win32, WinUI 3, Windows App SDK, Xbox Game Bar, .NET 10, PowerShell) to verify Windows API contracts and parameters.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "API or Windows topic to look up (e.g. SetGamingFullScreenExperience OR WH_KEYBOARD_LL)." },
        },
        required: ["query"],
      },
    },
  },
];

export interface VirtualToolboxOptions {
  env: Env;
  github: GitHubClient;
  owner: string;
  repo: string;
  headSha: string;
  changedFiles: Set<string>;
  enableMicrosoftLearn?: boolean;
}

/**
 * Cloudflare Workers-native virtual repo toolbox implementing Robin's `ReviewToolbox` contract.
 * Never touches local disk or executes untrusted PR code.
 */
export class ReviewToolbox {
  private readonly fullName: string;
  private readonly fileCache = new Map<string, string | null>();
  private treePathsCache: string[] | null = null;

  constructor(private readonly opts: VirtualToolboxOptions) {
    this.fullName = `${opts.owner}/${opts.repo}`;
  }

  describe(name: string, rawArgs: string): string {
    try {
      const args = JSON.parse(rawArgs) as Record<string, unknown>;
      if (name === "read_file" && typeof args.path === "string") return `reading ${args.path}`;
      if (name === "grep" && typeof args.query === "string") return `searching for "${args.query}"`;
      if (name === "list_files") return `listing ${typeof args.prefix === "string" && args.prefix ? args.prefix : "repository"}`;
      if (name === "search_project_knowledge" && typeof args.query === "string") return `RAG lookup "${args.query.slice(0, 60)}"`;
      if (name === "search_microsoft_learn" && typeof args.query === "string") return `Microsoft Learn lookup "${args.query.slice(0, 60)}"`;
    } catch {
      // Ignore malformed JSON in progress label
    }
    return `running ${name}`;
  }

  async execute(name: string, rawArgs: string): Promise<string> {
    let args: Record<string, unknown>;
    try {
      args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
    } catch {
      return `Error: invalid JSON arguments for ${name}.`;
    }

    switch (name) {
      case "read_file":
        return await this.readFile(args);
      case "list_files":
        return await this.listFiles(args);
      case "grep":
        return await this.grep(args);
      case "search_project_knowledge":
        return await this.searchKnowledge(args);
      case "search_microsoft_learn":
        return await this.searchMicrosoftLearn(args);
      default:
        return `Error: unknown tool "${name}".`;
    }
  }

  private normalizePath(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const cleaned = raw.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleaned || cleaned.includes("..")) return null;
    return cleaned;
  }

  private async fetchFileText(path: string): Promise<string | null> {
    if (this.fileCache.has(path)) return this.fileCache.get(path) ?? null;

    // For PR-modified files, always read from PR head via GitHub API so we see the new code.
    // For untouched files, check D1 mirror first (fast, saves GitHub API subrequests), then fall back to GitHub API.
    if (!this.opts.changedFiles.has(path)) {
      const row = await this.opts.env.DB.prepare(
        "SELECT content FROM repo_files WHERE repo = ? AND path = ?",
      )
        .bind(this.fullName, path)
        .first<{ content: string }>()
        .catch(() => null);
      if (row?.content !== undefined) {
        this.fileCache.set(path, row.content);
        return row.content;
      }
    }

    const fetched = await this.opts.github
      .getFileContent(this.opts.owner, this.opts.repo, path, this.opts.headSha)
      .catch(() => null);
    this.fileCache.set(path, fetched);
    return fetched;
  }

  private async readFile(args: Record<string, unknown>): Promise<string> {
    const path = this.normalizePath(args.path);
    if (!path) return 'Error: "path" must be a valid repository-relative path.';

    const content = await this.fetchFileText(path);
    if (content === null) return `File not found at PR head: ${path}`;

    const lines = content.replace(/\r\n/g, "\n").split("\n");
    const start = Math.max(1, Number.isFinite(Number(args.start_line)) ? Math.floor(Number(args.start_line)) : 1);
    const requestedEnd = Number.isFinite(Number(args.end_line))
      ? Math.floor(Number(args.end_line))
      : start + MAX_READ_LINES - 1;
    const end = Math.min(lines.length, Math.max(start, Math.min(requestedEnd, start + MAX_READ_LINES - 1)));

    const body = lines
      .slice(start - 1, end)
      .map((line, i) => `${String(start + i).padStart(5, " ")} | ${line}`)
      .join("\n");

    const header = `File: ${path} (lines ${start}-${end} of ${lines.length})\n`;
    return (header + body).slice(0, MAX_OUTPUT_CHARS);
  }

  private async listFiles(args: Record<string, unknown>): Promise<string> {
    const prefix = typeof args.prefix === "string" ? args.prefix.trim().replace(/\\/g, "/").replace(/^\/+/, "") : "";

    if (!this.treePathsCache) {
      const rows = await this.opts.env.DB.prepare(
        "SELECT path FROM repo_files WHERE repo = ? ORDER BY path ASC",
      )
        .bind(this.fullName)
        .all<{ path: string }>()
        .catch(() => ({ results: [] as Array<{ path: string }> }));

      if (rows.results && rows.results.length > 0) {
        const merged = new Set(rows.results.map((r) => r.path));
        for (const changed of this.opts.changedFiles) merged.add(changed);
        this.treePathsCache = [...merged].sort();
      } else {
        const tree = await this.opts.github.getRepoTree(this.opts.owner, this.opts.repo, this.opts.headSha);
        this.treePathsCache = tree.tree.filter((e) => e.type === "blob").map((e) => e.path).sort();
      }
    }

    const matched = prefix
      ? this.treePathsCache.filter((p) => p.toLowerCase().startsWith(prefix.toLowerCase()))
      : this.treePathsCache;

    if (matched.length === 0) return `No files found under "${prefix || "."}".`;
    return matched.slice(0, 200).join("\n") + (matched.length > 200 ? `\n... (${matched.length - 200} more)` : "");
  }

  private async grep(args: Record<string, unknown>): Promise<string> {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query || query.length < 2) return 'Error: "query" must be at least 2 characters.';
    const pathPrefix = typeof args.path_prefix === "string" ? args.path_prefix.trim().replace(/\\/g, "/") : "";

    const sql = pathPrefix
      ? "SELECT path, content FROM repo_files WHERE repo = ? AND path LIKE ? AND instr(lower(content), lower(?)) > 0 LIMIT 40"
      : "SELECT path, content FROM repo_files WHERE repo = ? AND instr(lower(content), lower(?)) > 0 LIMIT 40";

    const stmt = pathPrefix
      ? this.opts.env.DB.prepare(sql).bind(this.fullName, `${pathPrefix}%`, query)
      : this.opts.env.DB.prepare(sql).bind(this.fullName, query);

    const rows = await stmt.all<{ path: string; content: string }>().catch(() => ({
      results: [] as Array<{ path: string; content: string }>,
    }));

    const lowerQuery = query.toLowerCase();
    const hits: string[] = [];

    // Also include PR-changed files fetched from head so edits in the PR are searchable
    const candidateFiles = new Map<string, string>();
    for (const row of rows.results ?? []) {
      candidateFiles.set(row.path, row.content);
    }
    for (const changedPath of this.opts.changedFiles) {
      if (pathPrefix && !changedPath.startsWith(pathPrefix)) continue;
      const headText = await this.fetchFileText(changedPath);
      if (headText !== null) candidateFiles.set(changedPath, headText);
    }

    for (const [filePath, content] of candidateFiles.entries()) {
      const lines = content.replace(/\r\n/g, "\n").split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(lowerQuery)) {
          hits.push(`${filePath}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
          if (hits.length >= MAX_GREP_MATCHES) break;
        }
      }
      if (hits.length >= MAX_GREP_MATCHES) break;
    }

    if (hits.length === 0) return `No matches found for "${query}".`;
    return hits.join("\n").slice(0, MAX_OUTPUT_CHARS);
  }

  private async searchKnowledge(args: Record<string, unknown>): Promise<string> {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) return 'Error: "query" is required.';
    const topK = Math.min(8, Math.max(1, Number.isFinite(Number(args.top_k)) ? Math.floor(Number(args.top_k)) : 5));

    try {
      const hits = await searchProjectKnowledge(this.opts.env, this.fullName, query, topK);
      if (hits.length === 0) return `No indexed knowledge matches for "${query}".`;
      return hits
        .map(
          (h, i) =>
            `[${i + 1}] ${h.path} (L${h.startLine}-${h.endLine}${h.symbol ? `, ${h.symbol}` : ""}, score=${h.score.toFixed(2)})\n${h.content}`,
        )
        .join("\n\n---\n\n")
        .slice(0, MAX_OUTPUT_CHARS);
    } catch (err) {
      return `Knowledge search unavailable: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async searchMicrosoftLearn(args: Record<string, unknown>): Promise<string> {
    if (this.opts.enableMicrosoftLearn === false) {
      return "Microsoft Learn lookup is disabled for this repository.";
    }
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) return 'Error: "query" is required.';

    try {
      const url = `https://learn.microsoft.com/api/search?search=${encodeURIComponent(query)}&locale=en-us&$top=5`;
      const res = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "helios-pr-agent/1" },
      });
      if (!res.ok) return `Microsoft Learn search returned HTTP ${res.status}.`;
      const data = (await res.json()) as {
        results?: Array<{ title?: string; url?: string; description?: string }>;
      };
      const results = data.results ?? [];
      if (results.length === 0) return `No Microsoft Learn results for "${query}".`;
      return results
        .map((r, i) => `[${i + 1}] ${r.title ?? "Untitled"}\nURL: ${r.url ?? ""}\n${r.description ?? ""}`)
        .join("\n\n")
        .slice(0, MAX_OUTPUT_CHARS);
    } catch (err) {
      return `Microsoft Learn lookup failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}
