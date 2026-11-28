-- Run once: npx wrangler d1 execute scouterbot --remote --file=schema.sql
-- Safe to re-run.
CREATE TABLE IF NOT EXISTS chunks (
  id         TEXT PRIMARY KEY,
  source     TEXT NOT NULL,
  hash       TEXT NOT NULL,
  run_id     TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_source ON chunks(source);
-- Small per-source summary so /api/health and /admin/stats never scan `chunks`.
-- Maintained on every ingest batch and delete. (The older `sources` table, if present, is no longer used.)
CREATE TABLE IF NOT EXISTS source_stats (
  source      TEXT PRIMARY KEY,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
);
-- Idempotent migration for deployments created before source_stats existed: backfill it from `chunks`.
-- (Safe to re-run: existing rows are left alone.)
INSERT OR IGNORE INTO source_stats (source, chunk_count, updated_at)
  SELECT source, COUNT(*), MAX(updated_at) FROM chunks GROUP BY source;
CREATE TABLE IF NOT EXISTS usage (
  day TEXT NOT NULL,
  k   TEXT NOT NULL,
  n   INTEGER NOT NULL,
  PRIMARY KEY (day, k)
);
-- Hybrid freshness: last background re-read of each cited scouting.org page (URLs and dates only, never user text).
CREATE TABLE IF NOT EXISTS freshness (
  url        TEXT PRIMARY KEY,
  checked_at TEXT NOT NULL,
  status     TEXT NOT NULL  -- ok | changed | unreachable
);
-- "Was this answer right?" flags: counts per day / verdict / mode / cited section title. Never question or answer text.
CREATE TABLE IF NOT EXISTS feedback (
  day     TEXT NOT NULL,
  verdict TEXT NOT NULL,   -- up | down
  mode    TEXT NOT NULL,
  section TEXT NOT NULL,   -- cited section title ("" when nothing was cited)
  n       INTEGER NOT NULL,
  PRIMARY KEY (day, verdict, mode, section)
);
-- Hybrid retrieval: keyword (BM25) index alongside the vector index. Porter stemming: "texting" matches "text".
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(id UNINDEXED, source UNINDEXED, doc_title UNINDEXED, section, url UNINDEXED, text, tokenize='porter unicode61');
