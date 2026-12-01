export interface PullRequestMetadata {
  number: number;
  title: string;
  body: string;
  state: string;
  draft: boolean;
  htmlUrl: string;
  author: string;
  baseRef: string;
  baseSha: string;
  headRef: string;
  headSha: string;
  changedFiles: number;
  additions: number;
  deletions: number;
}

export interface PullRequestFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

export interface CheckRunSummary {
  name: string;
  status: string;
  conclusion: string | null;
  detailsUrl?: string | null;
  title?: string | null;
  summary?: string | null;
}

export interface ExistingReviewComment {
  id: number;
  path: string;
  line: number | null;
  author: string;
  body: string;
}

export interface TreeEntry {
  path: string;
  type: "blob" | "tree";
  sha: string;
  size?: number;
}

export interface InlineReviewCommentInput {
  path: string;
  line: number;
  start_line?: number;
  side: "RIGHT";
  start_side?: "RIGHT";
  body: string;
}

const API_BASE = "https://api.github.com";

export class GitHubClient {
  constructor(private readonly token: string) {}

  private headers(accept = "application/vnd.github+json"): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: accept,
      "User-Agent": "helios-pr-agent/1",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        ...this.headers(),
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const err = new Error(`GitHub API ${init.method ?? "GET"} ${path} failed: HTTP ${res.status} ${body.slice(0, 400)}`);
      (err as Error & { status?: number }).status = res.status;
      throw err;
    }
    return (await res.json()) as T;
  }

  async getPullRequest(owner: string, repo: string, prNumber: number): Promise<PullRequestMetadata> {
    const data = await this.requestJson<{
      number: number;
      title: string;
      body: string | null;
      state: string;
      draft: boolean;
      html_url: string;
      user?: { login?: string };
      base: { ref: string; sha: string };
      head: { ref: string; sha: string };
      changed_files: number;
      additions: number;
      deletions: number;
    }>(`/repos/${owner}/${repo}/pulls/${prNumber}`);

    return {
      number: data.number,
      title: data.title,
      body: data.body ?? "",
      state: data.state,
      draft: Boolean(data.draft),
      htmlUrl: data.html_url,
      author: data.user?.login ?? "unknown",
      baseRef: data.base.ref,
      baseSha: data.base.sha,
      headRef: data.head.ref,
      headSha: data.head.sha,
      changedFiles: data.changed_files,
      additions: data.additions,
      deletions: data.deletions,
    };
  }

  async getPullRequestDiff(owner: string, repo: string, prNumber: number): Promise<string> {
    const res = await fetch(`${API_BASE}/repos/${owner}/${repo}/pulls/${prNumber}`, {
      headers: this.headers("application/vnd.github.v3.diff"),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Failed to fetch PR diff: HTTP ${res.status} ${text.slice(0, 300)}`);
    }
    return await res.text();
  }

  async listPullRequestFiles(owner: string, repo: string, prNumber: number): Promise<PullRequestFile[]> {
    const files: PullRequestFile[] = [];
    for (let page = 1; page <= 5; page++) {
      const batch = await this.requestJson<PullRequestFile[]>(
        `/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`,
      );
      files.push(...batch);
      if (batch.length < 100) break;
    }
    return files;
  }

  async getFileContent(owner: string, repo: string, path: string, ref: string): Promise<string | null> {
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(
      `${API_BASE}/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`,
      { headers: this.headers() },
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Failed to read ${path}@${ref}: HTTP ${res.status}`);
    }
    const data = (await res.json()) as { content?: string; encoding?: string; type?: string };
    if (data.type !== "file" || typeof data.content !== "string") return null;
    if (data.encoding === "base64") {
      const cleaned = data.content.replace(/\s+/g, "");
      const binary = atob(cleaned);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    }
    return data.content;
  }

  async getRepoTree(owner: string, repo: string, ref: string): Promise<{ sha: string; tree: TreeEntry[] }> {
    const data = await this.requestJson<{ sha: string; tree: TreeEntry[] }>(
      `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    );
    return data;
  }

  async getBranchHeadSha(owner: string, repo: string, branch: string): Promise<string> {
    const data = await this.requestJson<{ commit: { sha: string } }>(
      `/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`,
    );
    return data.commit.sha;
  }

  async listCheckRuns(owner: string, repo: string, ref: string): Promise<CheckRunSummary[]> {
    try {
      const data = await this.requestJson<{
        check_runs: Array<{
          name: string;
          status: string;
          conclusion: string | null;
          details_url?: string | null;
          output?: { title?: string | null; summary?: string | null };
        }>;
      }>(`/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}/check-runs?per_page=50`);
      return data.check_runs.map((run) => ({
        name: run.name,
        status: run.status,
        conclusion: run.conclusion,
        detailsUrl: run.details_url,
        title: run.output?.title,
        summary: run.output?.summary,
      }));
    } catch {
      return [];
    }
  }

  async listPullRequestReviewComments(
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<ExistingReviewComment[]> {
    try {
      const data = await this.requestJson<
        Array<{
          id: number;
          path: string;
          line: number | null;
          user?: { login?: string };
          body: string;
        }>
      >(`/repos/${owner}/${repo}/pulls/${prNumber}/comments?per_page=50`);
      return data.map((item) => ({
        id: item.id,
        path: item.path,
        line: item.line,
        author: item.user?.login ?? "unknown",
        body: item.body,
      }));
    } catch {
      return [];
    }
  }

  async getIssue(owner: string, repo: string, issueNumber: number): Promise<{ title: string; body: string } | null> {
    try {
      const data = await this.requestJson<{ title: string; body: string | null }>(
        `/repos/${owner}/${repo}/issues/${issueNumber}`,
      );
      return { title: data.title, body: data.body ?? "" };
    } catch {
      return null;
    }
  }

  async getCollaboratorPermission(owner: string, repo: string, username: string): Promise<string> {
    try {
      const data = await this.requestJson<{ permission: string }>(
        `/repos/${owner}/${repo}/collaborators/${encodeURIComponent(username)}/permission`,
      );
      return data.permission;
    } catch {
      return "none";
    }
  }

  async createPullRequestReview(
    owner: string,
    repo: string,
    prNumber: number,
    payload: {
      commit_id: string;
      body: string;
      event: "COMMENT" | "REQUEST_CHANGES" | "APPROVE";
      comments?: InlineReviewCommentInput[];
    },
  ): Promise<{ id: number; html_url: string }> {
    return await this.requestJson<{ id: number; html_url: string }>(
      `/repos/${owner}/${repo}/pulls/${prNumber}/reviews`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  }

  async createIssueComment(
    owner: string,
    repo: string,
    issueNumber: number,
    body: string,
  ): Promise<{ id: number; html_url: string }> {
    return await this.requestJson<{ id: number; html_url: string }>(
      `/repos/${owner}/${repo}/issues/${issueNumber}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body }),
      },
    );
  }

  async createCheckRun(
    owner: string,
    repo: string,
    payload: {
      name: string;
      head_sha: string;
      status: "completed";
      conclusion: "success" | "neutral" | "action_required" | "failure";
      output: {
        title: string;
        summary: string;
        text?: string;
      };
    },
  ): Promise<{ id: number; html_url: string } | null> {
    try {
      return await this.requestJson<{ id: number; html_url: string }>(
        `/repos/${owner}/${repo}/check-runs`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
    } catch {
      // PATs without checks:write or repos without GitHub App gracefully skip check runs
      return null;
    }
  }
}
