-- Multi-repo PR Agent D1 Schema (Cloudflare D1 / SQLite)

-- Dynamic repo registry overrides (merges with static src/config/repos.ts)
CREATE TABLE IF NOT EXISTS repos (
  full_name TEXT PRIMARY KEY,              -- e.g. "KB01111/helios-xbox"
  enabled INTEGER NOT NULL DEFAULT 1,
  default_branch TEXT NOT NULL DEFAULT 'master',
  auto_review INTEGER NOT NULL DEFAULT 1,
  ignore_drafts INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',  -- Partial RepoProfile overrides
  knowledge_md TEXT,                       -- Optional custom project constitution stored in D1
  last_indexed_sha TEXT,
  last_indexed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Full-text mirror of indexed repository files (replaces local git/tarball on Cloudflare Workers)
CREATE TABLE IF NOT EXISTS repo_files (
  repo TEXT NOT NULL,                      -- "owner/name"
  path TEXT NOT NULL,                      -- repo-relative path
  sha TEXT NOT NULL,                       -- git blob SHA
  size_bytes INTEGER NOT NULL,
  content TEXT NOT NULL,
  indexed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (repo, path)
);

CREATE INDEX IF NOT EXISTS idx_repo_files_repo ON repo_files (repo);

-- Chunk metadata backing Vectorize IDs
CREATE TABLE IF NOT EXISTS repo_chunks (
  id TEXT PRIMARY KEY,                     -- deterministic hash/key "<repo>:<path>:<chunkIndex>"
  repo TEXT NOT NULL,
  path TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  symbol TEXT,
  content TEXT NOT NULL,
  sha TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_repo_chunks_repo_path ON repo_chunks (repo, path);

-- PR review run audit + commit SHA deduplication
CREATE TABLE IF NOT EXISTS review_runs (
  id TEXT PRIMARY KEY,                     -- UUID
  repo TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  trigger_type TEXT NOT NULL,              -- "pr_opened" | "pr_synchronize" | "comment_command" | "manual"
  status TEXT NOT NULL,                    -- "queued" | "running" | "completed" | "failed" | "skipped"
  verdict TEXT,                            -- "PASS" | "REVIEW" | "BLOCK"
  provider_used TEXT,                      -- "opencode-go" | "openrouter" | "openrouter-free"
  model_used TEXT,
  failover_reason TEXT,
  specialists_json TEXT,
  findings_high INTEGER DEFAULT 0,
  findings_medium INTEGER DEFAULT 0,
  findings_low INTEGER DEFAULT 0,
  findings_suggestions INTEGER DEFAULT 0,
  verified_pruned INTEGER DEFAULT 0,
  review_url TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_review_runs_lookup ON review_runs (repo, pr_number, head_sha);

-- Provider failover & latency telemetry
CREATE TABLE IF NOT EXISTS provider_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  event_type TEXT NOT NULL,                -- "success" | "failover" | "error"
  http_status INTEGER,
  duration_ms INTEGER,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_provider_events_run ON provider_events (run_id);
