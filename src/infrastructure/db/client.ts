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
export function createDb(url: string, options: { max?: number } = {}): DbHandle {
  const sql = postgres(url, { max: options.max ?? 5, prepare: false, onnotice: () => {} });
  const db = drizzle(sql, { schema });
  return { db, sql, close: () => sql.end({ timeout: 5 }) };
}

const globalForDb = globalThis as unknown as { __repomindDb?: DbHandle };

/** Process-wide pool (survives Next.js dev hot reloads). */
export function getDb(url: string): DbHandle {
  globalForDb.__repomindDb ??= createDb(url);
  return globalForDb.__repomindDb;
}
