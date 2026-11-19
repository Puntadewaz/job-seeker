import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Penyimpanan event, metrik token, counter kuota, dan penanda analisis sukses.
 * TIDAK menyimpan isi CV maupun hasil analisis. Semua operasi async agar
 * implementasi Redis (Vercel) dan SQLite (lokal) memakai kontrak yang sama.
 */
export interface Store {
  /**
   * Tambah counter secara atomik dan kembalikan nilai baru. Counter kedaluwarsa
   * `ttlSeconds` setelah pembuatan/penambahan terakhir (dipakai untuk jendela waktu).
   */
  incrementCounter(key: string, ttlSeconds: number): Promise<number>;
  /** Kurangi counter (tidak turun di bawah 0). Dipakai untuk membatalkan reservasi. */
  decrementCounter(key: string): Promise<void>;
  insertEvent(name: string, analysisId: string | null, payload: Record<string, unknown>): Promise<void>;
  insertUsage(row: UsageRow): Promise<void>;
  isSuccessfulAnalysis(analysisId: string): Promise<boolean>;
  usageSummary(): Promise<UsageSummary>;
  eventCounts(): Promise<Array<{ name: string; count: number }>>;
  close(): Promise<void>;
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

CREATE TABLE IF NOT EXISTS counters (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
`;

/** SQLite lokal (npm start / tes). Jangan dipakai di Vercel: filesystem-nya tidak persisten. */
export function openSqliteStore(dataDir: string): Store {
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
  // Satu statement: reset bila sudah kedaluwarsa, lalu tambah. RETURNING memberi nilai baru.
  const incrementStmt = db.prepare(
    `INSERT INTO counters (key, count, expires_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN expires_at <= ? THEN 1 ELSE count + 1 END,
       expires_at = CASE WHEN expires_at <= ? THEN ? ELSE expires_at END
     RETURNING count`,
  );
  const decrementStmt = db.prepare('UPDATE counters SET count = MAX(0, count - 1) WHERE key = ?');

  return {
    async incrementCounter(key, ttlSeconds) {
      const now = Date.now();
      const expiresAt = now + ttlSeconds * 1000;
      const row = incrementStmt.get(key, expiresAt, now, now, expiresAt) as { count: number };
      return row.count;
    },
    async decrementCounter(key) {
      decrementStmt.run(key);
    },
    async insertEvent(name, analysisId, payload) {
      insertEventStmt.run(name, analysisId, JSON.stringify(payload));
    },
    async insertUsage(row) {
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
    async isSuccessfulAnalysis(analysisId) {
      return successStmt.get(analysisId) !== undefined;
    },
    async usageSummary() {
      return db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN status='ok' THEN 1 ELSE 0 END), 0) AS analysesOk,
             COALESCE(SUM(CASE WHEN status='error' THEN 1 ELSE 0 END), 0) AS analysesError,
             COALESCE(AVG(CASE WHEN status='ok' THEN tokens_in END), 0) AS avgTokensIn,
             COALESCE(AVG(CASE WHEN status='ok' THEN tokens_out END), 0) AS avgTokensOut
           FROM llm_usage`,
        )
        .get() as unknown as UsageSummary;
    },
    async eventCounts() {
      return db
        .prepare('SELECT name, COUNT(*) AS count FROM events GROUP BY name ORDER BY name')
        .all() as unknown as Array<{ name: string; count: number }>;
    },
    async close() {
      db.close();
    },
  };
}
