import { env } from "@/infrastructure/config";
import { runMigrations } from "@/infrastructure/db/migrate";

/** pnpm db:migrate (DATABASE_URL) or pnpm db:migrate:neon (NEON_DATABASE_URL; the live database, ask first). URLs are never printed. */
const neon = process.argv.includes("--neon");
const config = env();
const url = neon ? config.NEON_DATABASE_URL : config.DATABASE_URL;
if (!url) {
  console.error("NEON_DATABASE_URL is not set in .env (see docs/deploy.md)");
  process.exit(2);
}

runMigrations(url)
  .then(() => console.log(`migrations applied (${neon ? "NEON_DATABASE_URL" : "DATABASE_URL"})`))
  .catch((error: unknown) => {
    console.error("migration failed:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
