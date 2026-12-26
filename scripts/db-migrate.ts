import { env } from "@/infrastructure/config";
import { runMigrations } from "@/infrastructure/db/migrate";

runMigrations(env().DATABASE_URL)
  .then(() => console.log("migrations applied"))
  .catch((error: unknown) => {
    console.error("migration failed:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
