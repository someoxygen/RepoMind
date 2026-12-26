/** Integration tests use their own database, never the dev database. */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://repomind:repomind@127.0.0.1:54329/repomind_test";
