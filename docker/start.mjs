// Entry point of the Docker image (Stage 6). The image is meant for two modes only:
// production (Northflank; the default baked into the image) and test (set by hand to
// run the same image against a local database). Anything else stops here, before
// the server starts. Next.js' server.js handles SIGTERM/SIGINT (finishes in-flight requests).
const mode = process.env.DEPLOY_ENV;
if (mode !== "production" && mode !== "test") {
  const got = mode === undefined ? "nothing" : mode.trim() === "" ? "an empty value" : "an unknown value";
  console.error(`DEPLOY_ENV must be "production" or "test" in this image; got ${got}. Not starting.`);
  process.exit(1);
}
await import("./server.js");
