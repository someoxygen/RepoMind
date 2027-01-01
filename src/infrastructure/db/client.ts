import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;

export interface DbHandle {
  db: Database;
  sql: postgres.Sql;
  close(): Promise<void>;
}

/**
 * Creates a connection pool. `prepare: false` keeps it compatible with
 * Neon's pooled (PgBouncer transaction mode) connection string.
 */
export function createDb(url: string, options: { max?: number; connectTimeoutSec?: number; idleTimeoutSec?: number } = {}): DbHandle {
  const sql = postgres(url, {
    max: options.max ?? 5,
    prepare: false,
    onnotice: () => {},
    ...(options.connectTimeoutSec ? { connect_timeout: options.connectTimeoutSec } : {}),
    ...(options.idleTimeoutSec ? { idle_timeout: options.idleTimeoutSec } : {}),
  });
  const db = drizzle(sql, { schema });
  return { db, sql, close: () => sql.end({ timeout: 5 }) };
}

const globalForDb = globalThis as unknown as { __repomindDb?: DbHandle };

/**
 * Process-wide pool for the web server (survives Next.js dev hot reloads).
 * Stage 6: at most 3 connections, 10 s to connect (Neon wakes from scale-to-zero in
 * well under that), idle connections closed after 60 s so they never hold the
 * database awake. The worker and scripts use createDb with their own settings.
 */
export function getDb(url: string): DbHandle {
  globalForDb.__repomindDb ??= createDb(url, { max: 3, connectTimeoutSec: 10, idleTimeoutSec: 60 });
  return globalForDb.__repomindDb;
}
