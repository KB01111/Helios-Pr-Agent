import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "../env";
import { resolveRepoProfile } from "../config/repos";
import { resolveGitHubToken } from "../github/auth";
import { GitHubClient } from "../github/client";
import { isIndexableFile } from "../knowledge/chunker";
import { deleteRepositoryFile, indexRepositoryFile } from "../knowledge/rag";

export interface IndexWorkflowParams {
  owner: string;
  repo: string;
  branch?: string;
  installationId?: number;
  fullReindex?: boolean;
  /** Internal pagination counter to prevent infinite self-chaining loops. */
  continuation?: number;
}

// Cloudflare Free Tier caps subrequests at 50 per Worker invocation wake.
// Indexing at most 6 files per Workflow run (~25 subrequests max) and chaining a
// fresh Workflow instance when more files remain scales to arbitrarily large repos on $0.
const FILES_PER_STEP_BATCH = 3;
const MAX_FILES_PER_RUN = 6;
const MAX_CONTINUATIONS = 50;

/**
 * Incrementally indexes a registered repository into Cloudflare D1 + Vectorize.
 * Uses bounded batches + self-chaining Workflow continuation so large repos never
 * hit Cloudflare Free Tier's 50-subrequest per-invocation cap.
 */
export class RepoIndexWorkflow extends WorkflowEntrypoint<Env, IndexWorkflowParams> {
  async run(event: WorkflowEvent<IndexWorkflowParams>, step: WorkflowStep): Promise<unknown> {
    const {
      owner,
      repo,
      installationId,
      fullReindex = false,
      continuation = 0,
    } = event.payload;
    const fullName = `${owner}/${repo}`;

    const plan = await step.do("compute-index-diff", async () => {
      const profile = await resolveRepoProfile(this.env, fullName);
      if (!profile) {
        throw new Error(`Repository ${fullName} is not registered or is disabled.`);
      }
      const branch = event.payload.branch || profile.defaultBranch;
      const token = await resolveGitHubToken(this.env, owner, repo, installationId);
      const github = new GitHubClient(token);

      const headSha = await github.getBranchHeadSha(owner, repo, branch);
      const tree = await github.getRepoTree(owner, repo, headSha);

      const currentFiles = new Map<string, string>();
      for (const entry of tree.tree) {
        if (entry.type === "blob" && isIndexableFile(entry.path, entry.size)) {
          currentFiles.set(entry.path, entry.sha);
        }
      }

      const existingRows = await this.env.DB.prepare("SELECT path, sha FROM repo_files WHERE repo = ?")
        .bind(fullName)
        .all<{ path: string; sha: string }>();

      const existingMap = new Map((existingRows.results ?? []).map((r) => [r.path, r.sha]));

      const allToIndex: Array<{ path: string; sha: string }> = [];
      for (const [path, sha] of currentFiles.entries()) {
        if ((fullReindex && continuation === 0) || existingMap.get(path) !== sha) {
          allToIndex.push({ path, sha });
        }
      }

      const toDelete: string[] = [];
      for (const oldPath of existingMap.keys()) {
        if (!currentFiles.has(oldPath)) {
          toDelete.push(oldPath);
        }
      }

      const slice = allToIndex.slice(0, MAX_FILES_PER_RUN);
      const remainingCount = Math.max(0, allToIndex.length - slice.length);

      return {
        branch,
        headSha,
        toIndex: slice,
        remainingCount,
        toDelete: toDelete.slice(0, 10),
        totalTracked: currentFiles.size,
      };
    });

    if (plan.toDelete.length > 0) {
      await step.do("delete-removed-files", async () => {
        for (const path of plan.toDelete) {
          await deleteRepositoryFile(this.env, fullName, path);
        }
        return { deleted: plan.toDelete.length };
      });
    }

    let totalChunks = 0;
    let indexedFiles = 0;

    for (let offset = 0; offset < plan.toIndex.length; offset += FILES_PER_STEP_BATCH) {
      const batch = plan.toIndex.slice(offset, offset + FILES_PER_STEP_BATCH);
      const batchIndex = Math.floor(offset / FILES_PER_STEP_BATCH);

      const batchRes = await step.do(`index-batch-${batchIndex}`, async () => {
        const token = await resolveGitHubToken(this.env, owner, repo, installationId);
        const github = new GitHubClient(token);
        let chunks = 0;
        let files = 0;

        for (const item of batch) {
          const content = await github.getFileContent(owner, repo, item.path, plan.headSha);
          if (content === null) continue;
          const res = await indexRepositoryFile(this.env, fullName, item.path, item.sha, content);
          chunks += res.chunksIndexed;
          files++;
        }
        return { chunks, files };
      });

      totalChunks += batchRes.chunks;
      indexedFiles += batchRes.files;
    }

    if (plan.remainingCount > 0 && continuation < MAX_CONTINUATIONS) {
      const next = await step.do("schedule-continuation", async () => {
        const instance = await this.env.INDEX_WORKFLOW.create({
          params: {
            owner,
            repo,
            branch: plan.branch,
            installationId,
            fullReindex: false,
            continuation: continuation + 1,
          },
        });
        return { nextInstanceId: instance.id, remainingCount: plan.remainingCount };
      });

      return {
        repo: fullName,
        branch: plan.branch,
        headSha: plan.headSha,
        indexedFiles,
        totalChunks,
        remainingCount: plan.remainingCount,
        continuation: continuation + 1,
        nextInstanceId: next.nextInstanceId,
      };
    }

    await step.do("mark-index-complete", async () => {
      await this.env.DB.prepare(
        `INSERT INTO repos (full_name, default_branch, last_indexed_sha, last_indexed_at, updated_at)
         VALUES (?, ?, ?, datetime('now'), datetime('now'))
         ON CONFLICT(full_name) DO UPDATE SET
           last_indexed_sha = excluded.last_indexed_sha,
           last_indexed_at = datetime('now'),
           updated_at = datetime('now')`,
      )
        .bind(fullName, plan.branch, plan.headSha)
        .run();
      return { headSha: plan.headSha };
    });

    return {
      repo: fullName,
      branch: plan.branch,
      headSha: plan.headSha,
      totalTracked: plan.totalTracked,
      indexedFiles,
      deletedFiles: plan.toDelete.length,
      totalChunks,
      completed: true,
    };
  }
}
