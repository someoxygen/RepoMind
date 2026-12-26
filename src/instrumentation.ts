/** Runs once when the Next.js server starts: invalid config stops the server. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { env, validateModels } = await import("@/infrastructure/config");
  validateModels(env());
}
