import postgres from "postgres";
import { runMigrations } from "@/infrastructure/db/migrate";
import { TEST_DATABASE_URL } from "./test-db";

/** Creates the test database if missing (no Docker init scripts needed) and applies migrations. */
export default async function setup(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(dbName) || !dbName.endsWith("_test")) {
    throw new Error("TEST_DATABASE_URL must point to a database whose name ends with _test");
  }
  const admin = new URL(TEST_DATABASE_URL);
  admin.pathname = "/postgres";
  const sql = postgres(admin.toString(), { max: 1, onnotice: () => {} });
  try {
    const exists = await sql`select 1 from pg_database where datname = ${dbName}`;
    if (exists.length === 0) await sql.unsafe(`create database "${dbName}"`);
  } finally {
    await sql.end();
  }
  await runMigrations(TEST_DATABASE_URL);
}
