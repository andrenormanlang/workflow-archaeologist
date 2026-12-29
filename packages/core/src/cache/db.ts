import initSqlJs from 'sql.js';
import fs from 'fs';
import path from 'path';
import { AnalysisError } from '../index.js';
import type { Decision } from '../types/index.js';

export interface Cache {
  getDecision(key: string): Decision | null;
  setDecision(key: string, decision: Decision): void;
  getEnrichment(key: string): unknown | null;
  setEnrichment(key: string, data: unknown): void;
  clearAll(): void;
  countDecisions(): number;
  close(): void;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS decisions (
    key       TEXT PRIMARY KEY,
    value     TEXT NOT NULL,
    createdAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS enrichments (
    key       TEXT PRIMARY KEY,
    value     TEXT NOT NULL,
    createdAt TEXT NOT NULL
  );
`;

class SqlCache implements Cache {
  private db: import('sql.js').Database;
  private closed = false;

  /** Without a filePath the cache lives in memory only. */
  constructor(db: import('sql.js').Database, private filePath?: string) {
    this.db = db;
    this.db.run(SCHEMA);
  }

  // sql.js works on an in-memory copy, so every change is written back at once:
  // entries survive even if the run fails or is interrupted later.
  private save(): void {
    if (!this.filePath) return;
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    try {
      // rename is atomic, so an interrupted write cannot corrupt the cache;
      // owner-only because entries may describe private repositories
      fs.writeFileSync(tmpPath, this.db.export(), { mode: 0o600 });
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      fs.rmSync(tmpPath, { force: true });
      throw new AnalysisError('CACHE_WRITE_ERROR', { cause: err });
    }
  }

  getDecision(key: string): Decision | null {
    try {
      const stmt = this.db.prepare(
        'SELECT value FROM decisions WHERE key = :key'
      );
      stmt.bind({ ':key': key });
      if (stmt.step()) {
        const row = stmt.getAsObject();
        stmt.free();
        return JSON.parse(row['value'] as string) as Decision;
      }
      stmt.free();
      return null;
    } catch {
      return null;
    }
  }

  setDecision(key: string, decision: Decision): void {
    this.db.run(
      'INSERT OR REPLACE INTO decisions (key, value, createdAt) VALUES (?, ?, ?)',
      [key, JSON.stringify(decision), new Date().toISOString()]
    );
    this.save();
  }

  getEnrichment(key: string): unknown | null {
    try {
      const stmt = this.db.prepare(
        'SELECT value FROM enrichments WHERE key = :key'
      );
      stmt.bind({ ':key': key });
      if (stmt.step()) {
        const row = stmt.getAsObject();
        stmt.free();
        return JSON.parse(row['value'] as string);
      }
      stmt.free();
      return null;
    } catch {
      return null;
    }
  }

  setEnrichment(key: string, data: unknown): void {
    this.db.run(
      'INSERT OR REPLACE INTO enrichments (key, value, createdAt) VALUES (?, ?, ?)',
      [key, JSON.stringify(data), new Date().toISOString()]
    );
    this.save();
  }

  clearAll(): void {
    this.db.run('DELETE FROM decisions');
    this.db.run('DELETE FROM enrichments');
    this.save();
  }

  countDecisions(): number {
    const result = this.db.exec('SELECT COUNT(*) FROM decisions');
    if (!result.length || !result[0].values.length) return 0;
    return result[0].values[0][0] as number;
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }
}

export async function createCache(dbPath = ':memory:'): Promise<Cache> {
  const SQL = await initSqlJs();
  if (dbPath === ':memory:') return new SqlCache(new SQL.Database());

  try {
    if (!fs.statSync(path.dirname(dbPath)).isDirectory()) {
      throw new Error(`Not a directory: ${path.dirname(dbPath)}`);
    }
    const existing = fs.existsSync(dbPath) ? fs.readFileSync(dbPath) : undefined;
    // the constructor runs the schema, which fails if the file is not SQLite
    return new SqlCache(new SQL.Database(existing), dbPath);
  } catch (err) {
    throw new AnalysisError('CACHE_INIT_ERROR', { cause: err });
  }
}
