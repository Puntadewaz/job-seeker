import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Penyimpanan lokal (SQLite bawaan Node). Hanya menyimpan event, metrik token,
 * dan counter kuota. TIDAK menyimpan isi CV maupun hasil analisis.
 */
export interface Store {
  insertEvent(name: string, analysisId: string | null, payload: Record<string, unknown>): void;
  insertUsage(row: UsageRow): void;
  isSuccessfulAnalysis(analysisId: string): boolean;
  getQuotaCount(scope: string, day: string): number;
  incrementQuota(scope: string, day: string, delta?: number): void;
  usageSummary(): UsageSummary;
  eventCounts(): Array<{ name: string; count: number }>;
  close(): void;
}

export interface UsageRow {
  analysisId: string;
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  status: 'ok' | 'error';
}

export interface UsageSummary {
  analysesOk: number;
  analysesError: number;
  avgTokensIn: number;
  avgTokensOut: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  analysis_id TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_events_name_created ON events(name, created_at);
CREATE INDEX IF NOT EXISTS idx_events_analysis ON events(analysis_id);

CREATE TABLE IF NOT EXISTS llm_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  analysis_id TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  tokens_in INTEGER NOT NULL,
  tokens_out INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok','error')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS quota_counters (
  scope TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, day)
);
`;

export function openStore(dataDir: string): Store {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'app.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);

  const insertEventStmt = db.prepare(
    'INSERT INTO events (name, analysis_id, payload) VALUES (?, ?, ?)',
  );
  const insertUsageStmt = db.prepare(
    `INSERT INTO llm_usage (analysis_id, provider, model, tokens_in, tokens_out, latency_ms, status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const successStmt = db.prepare(
    "SELECT 1 AS ok FROM llm_usage WHERE analysis_id = ? AND status = 'ok'",
  );
  const getQuotaStmt = db.prepare('SELECT count FROM quota_counters WHERE scope = ? AND day = ?');
  // delta bisa negatif (release). Counter tidak pernah turun di bawah 0.
  const incQuotaStmt = db.prepare(
    `INSERT INTO quota_counters (scope, day, count) VALUES (?, ?, MAX(0, ?))
     ON CONFLICT(scope, day) DO UPDATE SET count = MAX(0, count + ?)`,
  );

  return {
    insertEvent(name, analysisId, payload) {
      insertEventStmt.run(name, analysisId, JSON.stringify(payload));
    },
    insertUsage(row) {
      insertUsageStmt.run(
        row.analysisId,
        row.provider,
        row.model,
        row.tokensIn,
        row.tokensOut,
        row.latencyMs,
        row.status,
      );
    },
    isSuccessfulAnalysis(analysisId) {
      return successStmt.get(analysisId) !== undefined;
    },
    getQuotaCount(scope, day) {
      const row = getQuotaStmt.get(scope, day) as { count: number } | undefined;
      return row?.count ?? 0;
    },
    incrementQuota(scope, day, delta = 1) {
      incQuotaStmt.run(scope, day, delta, delta);
    },
    usageSummary() {
      const row = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN status='ok' THEN 1 ELSE 0 END), 0) AS analysesOk,
             COALESCE(SUM(CASE WHEN status='error' THEN 1 ELSE 0 END), 0) AS analysesError,
             COALESCE(AVG(CASE WHEN status='ok' THEN tokens_in END), 0) AS avgTokensIn,
             COALESCE(AVG(CASE WHEN status='ok' THEN tokens_out END), 0) AS avgTokensOut
           FROM llm_usage`,
        )
        .get() as unknown as UsageSummary;
      return row;
    },
    eventCounts() {
      return db
        .prepare('SELECT name, COUNT(*) AS count FROM events GROUP BY name ORDER BY name')
        .all() as unknown as Array<{ name: string; count: number }>;
    },
    close() {
      db.close();
    },
  };
}
