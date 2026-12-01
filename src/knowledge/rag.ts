import type { Env } from "../env";
import { chunkFileContent, type FileChunk } from "./chunker";

export const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";
const EMBED_BATCH_SIZE = 48;

export interface RagHit {
  id: string;
  score: number;
  path: string;
  startLine: number;
  endLine: number;
  symbol: string | null;
  content: string;
}

async function embedTexts(ai: Ai, texts: string[]): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
    const result = (await ai.run(EMBEDDING_MODEL as Parameters<Ai["run"]>[0], {
      text: batch,
    })) as { data?: number[][] };
    if (!result?.data || result.data.length !== batch.length) {
      throw new Error(`Workers AI embedding returned unexpected shape for batch of ${batch.length}`);
    }
    vectors.push(...result.data);
  }
  return vectors;
}

/**
 * Indexes a single repository file into D1 (`repo_files` + `repo_chunks`) and Vectorize,
 * removing stale chunk vectors from any previous version of that file.
 */
export async function indexRepositoryFile(
  env: Env,
  repo: string,
  path: string,
  sha: string,
  content: string,
): Promise<{ chunksIndexed: number }> {
  // 1. Delete old chunk vectors if chunk count shrank
  const existing = await env.DB.prepare("SELECT id FROM repo_chunks WHERE repo = ? AND path = ?")
    .bind(repo, path)
    .all<{ id: string }>();
  const oldIds = (existing.results ?? []).map((r) => r.id);

  // 2. Upsert full-text file mirror in D1
  await env.DB.prepare(
    `INSERT INTO repo_files (repo, path, sha, size_bytes, content, indexed_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(repo, path) DO UPDATE SET
       sha = excluded.sha,
       size_bytes = excluded.size_bytes,
       content = excluded.content,
       indexed_at = datetime('now')`,
  )
    .bind(repo, path, sha, new TextEncoder().encode(content).byteLength, content)
    .run();

  // 3. Chunk & embed
  const chunks: FileChunk[] = chunkFileContent(repo, path, content);
  await env.DB.prepare("DELETE FROM repo_chunks WHERE repo = ? AND path = ?").bind(repo, path).run();

  if (oldIds.length > 0) {
    const newIdSet = new Set(chunks.map((c) => c.id));
    const staleIds = oldIds.filter((id) => !newIdSet.has(id));
    if (staleIds.length > 0) {
      await env.VECTORIZE.deleteByIds(staleIds).catch(() => undefined);
    }
  }

  if (chunks.length === 0) return { chunksIndexed: 0 };

  const embedInputs = chunks.map(
    (c) => `File: ${c.path}${c.symbol ? ` (${c.symbol})` : ""} [L${c.startLine}-${c.endLine}]\n${c.content}`,
  );
  const embeddings = await embedTexts(env.AI, embedInputs);

  // 4. Write chunk rows to D1 & upsert vectors into Vectorize
  const statements = chunks.map((chunk) =>
    env.DB.prepare(
      `INSERT INTO repo_chunks (id, repo, path, start_line, end_line, symbol, content, sha, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    ).bind(chunk.id, repo, path, chunk.startLine, chunk.endLine, chunk.symbol, chunk.content, sha),
  );
  await env.DB.batch(statements);

  await env.VECTORIZE.upsert(
    chunks.map((chunk, idx) => ({
      id: chunk.id,
      values: embeddings[idx],
      metadata: {
        repo,
        path: chunk.path,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        symbol: chunk.symbol ?? "",
      },
    })),
  );

  return { chunksIndexed: chunks.length };
}

/**
 * Deletes a removed file from D1 and Vectorize.
 */
export async function deleteRepositoryFile(env: Env, repo: string, path: string): Promise<void> {
  const existing = await env.DB.prepare("SELECT id FROM repo_chunks WHERE repo = ? AND path = ?")
    .bind(repo, path)
    .all<{ id: string }>();
  const oldIds = (existing.results ?? []).map((r) => r.id);
  if (oldIds.length > 0) {
    await env.VECTORIZE.deleteByIds(oldIds).catch(() => undefined);
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM repo_chunks WHERE repo = ? AND path = ?").bind(repo, path),
    env.DB.prepare("DELETE FROM repo_files WHERE repo = ? AND path = ?").bind(repo, path),
  ]);
}

/**
 * Deletes all indexed files, chunks, and Vectorize vectors for a repository
 * (used when a repository is renamed or purged).
 */
export async function deleteRepositoryIndex(env: Env, repo: string): Promise<{ deletedVectors: number }> {
  const existing = await env.DB.prepare("SELECT id FROM repo_chunks WHERE repo = ?")
    .bind(repo)
    .all<{ id: string }>();
  const oldIds = (existing.results ?? []).map((r) => r.id);
  for (let i = 0; i < oldIds.length; i += 100) {
    await env.VECTORIZE.deleteByIds(oldIds.slice(i, i + 100)).catch(() => undefined);
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM repo_chunks WHERE repo = ?").bind(repo),
    env.DB.prepare("DELETE FROM repo_files WHERE repo = ?").bind(repo),
  ]);
  return { deletedVectors: oldIds.length };
}

/**
 * Queries Vectorize strictly scoped to `repo` via metadata filter (multi-repo isolation),
 * then hydrates chunk text from D1.
 */
export async function searchProjectKnowledge(
  env: Env,
  repo: string,
  query: string,
  topK = 6,
): Promise<RagHit[]> {
  if (!query.trim()) return [];
  const [embedding] = await embedTexts(env.AI, [query.slice(0, 1_500)]);

  const matches = await env.VECTORIZE.query(embedding, {
    topK,
    filter: { repo: { $eq: repo } },
    returnMetadata: "all",
  });

  if (!matches.matches || matches.matches.length === 0) return [];

  const ids = matches.matches.map((m) => m.id);
  const placeholders = ids.map(() => "?").join(",");
  const rows = await env.DB.prepare(
    `SELECT id, path, start_line, end_line, symbol, content FROM repo_chunks WHERE repo = ? AND id IN (${placeholders})`,
  )
    .bind(repo, ...ids)
    .all<{
      id: string;
      path: string;
      start_line: number;
      end_line: number;
      symbol: string | null;
      content: string;
    }>();

  const rowMap = new Map((rows.results ?? []).map((r) => [r.id, r]));
  const hits: RagHit[] = [];
  for (const match of matches.matches) {
    const row = rowMap.get(match.id);
    if (!row) continue;
    hits.push({
      id: row.id,
      score: match.score,
      path: row.path,
      startLine: row.start_line,
      endLine: row.end_line,
      symbol: row.symbol,
      content: row.content,
    });
  }
  return hits;
}
