import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./client";

/** Applies the SQL migrations in ./drizzle (idempotent). */
export async function runMigrations(url: string): Promise<void> {
  const handle = createDb(url, { max: 1 });
  try {
    await migrate(handle.db, { migrationsFolder: "drizzle" });
  } finally {
    await handle.close();
  }
}
