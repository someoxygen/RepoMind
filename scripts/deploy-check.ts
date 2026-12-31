import { deployProblems } from "./lib/deploy-check";

const { deployed, problems } = deployProblems(process.env);
if (!deployed) {
  console.log("deploy:check: not a Vercel production or preview build (VERCEL_ENV); nothing to check");
} else if (problems.length) {
  console.error(`deploy:check failed for VERCEL_ENV=${process.env.VERCEL_ENV}:\n- ${problems.join("\n- ")}\nSee docs/deploy.md.`);
  process.exit(1);
} else {
  console.log(`deploy:check: ${process.env.VERCEL_ENV} settings ok`);
}
