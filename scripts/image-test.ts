/**
 * pnpm image:test [--image repomind:local] [--only production|test] [--out file.json] [--keep-db]
 *
 * Stage 6: checks the Docker image before it is pushed anywhere. No network
 * beyond the local Docker engine and the local Postgres; no keys.
 *
 * a) production (the image's own DEPLOY_ENV): refuses to start on missing,
 *    empty, unknown or wrong settings; starts with well-formed fake values
 *    and an unreachable database; /api/health answers without a database;
 *    non-root, no .env, the tree-sitter .wasm files present, SIGTERM handled.
 * b) the same image with DEPLOY_ENV=test (set explicitly), a local copy of
 *    the demo data and the fake LLM, under --memory=512m --cpus=0.2: page
 *    times, memory idle / under load / during fake answer streams, and the
 *    cache proof: the database link is cut after the warm-up and the home
 *    page and the demo pages' data must still be served.
 * Never prints connection strings or secret values.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import postgres from "postgres";
import { env } from "@/infrastructure/config";
import { runMigrations } from "@/infrastructure/db/migrate";
import { loadSavedSet, publishDemo } from "./lib/demo-publish";

const DOCKER = process.env.DOCKER ?? (process.platform === "win32" ? "C:/Program Files/Docker/Docker/resources/bin/docker.exe" : "docker");
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const IMAGE = opt("--image") ?? "repomind:local";
const ONLY = opt("--only");
const OUT = opt("--out");
const KEEP_DB = args.includes("--keep-db");
const PORT = 3200;
const SCRATCH_DB = "repomind_image";

const report: Record<string, unknown> = { image: IMAGE, at: new Date().toISOString() };
const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

function docker(argv: string[], input?: string) {
  const r = spawnSync(DOCKER, argv, { encoding: "utf8", input, env: { ...process.env, MSYS_NO_PATHCONV: "1" }, timeout: 180_000 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const base = `http://127.0.0.1:${PORT}`;

/** Fake but well-formed production settings (the database host does not exist). */
const productionEnv: Record<string, string> = {
  DATABASE_URL: "postgres://image:test@ep-image-test-000000-pooler.eu-central-1.aws.neon.tech.invalid/neondb?sslmode=require",
  APP_PROFILE: "free",
  IP_HASH_SECRET: randomBytes(24).toString("base64url"),
  PUBLIC_BASE_URL: "https://repomind.example",
  INDEXING_ENABLED: "false",
  LIVE_ASK_ENABLED: "false",
  REGION_CHECK: "strict",
  TRUSTED_PROXY: "northflank",
};
const envArgs = (vars: Record<string, string | undefined>) => Object.entries(vars).flatMap(([k, v]) => (v === undefined ? [] : ["-e", `${k}=${v}`]));

async function waitFor(url: string, ms: number): Promise<Response | null> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (r.ok) return r;
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  return null;
}

function removeContainer(name: string) {
  docker(["rm", "-f", name]);
}

/** Container memory in MiB. Async: a blocking call would stall the load clients in this process. */
async function memMiB(name: string): Promise<number> {
  const out = await new Promise<string>((resolve) => {
    let text = "";
    const p = spawn(DOCKER, ["stats", "--no-stream", "--format", "{{.MemUsage}}", name]);
    p.stdout.on("data", (c: Buffer) => (text += c.toString()));
    p.on("close", () => resolve(text));
  });
  const m = /([\d.]+)\s*(KiB|MiB|GiB)/.exec(out);
  if (!m) return NaN;
  const v = Number(m[1]);
  return m[2] === "GiB" ? v * 1024 : m[2] === "KiB" ? v / 1024 : v;
}

/** Samples memory once a second while `work` runs; returns the peak. */
async function peakDuring<T>(name: string, work: () => Promise<T>): Promise<{ result: T; peakMiB: number }> {
  let peak = 0;
  let done = false;
  const sampler = (async () => {
    while (!done) {
      peak = Math.max(peak, (await memMiB(name)) || 0);
      await sleep(250);
    }
  })();
  const result = await work();
  done = true;
  await sampler;
  peak = Math.max(peak, (await memMiB(name)) || 0);
  return { result, peakMiB: round(peak) };
}
const round = (n: number) => Math.round(n * 10) / 10;
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? NaN);
};

async function timed(url: string, init?: RequestInit): Promise<{ ms: number; status: number; body: string }> {
  const t = performance.now();
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
  const body = await r.text();
  return { ms: round(performance.now() - t), status: r.status, body };
}

/** States and links of the demo cards in the home page HTML (streamed content included). */
function demoCardsIn(html: string) {
  const states = [...html.matchAll(/data-testid="demo-card" data-state="(\w+)"/g)].map((m) => m[1]!).filter((s) => s !== "checking");
  const links = new Set([...html.matchAll(/<a [^>]*href="\/\w\w\/snapshots\/([0-9a-f-]{36})"/g)].map((m) => m[1]!));
  return { states, links };
}

/** POST on a connection of its own (no keep-alive pool). */
function freshPost(url: string, body: string, headers: Record<string, string>): Promise<{ ms: number; status: number; body: string }> {
  const t = performance.now();
  return new Promise((resolve) => {
    const req = http.request(url, { method: "POST", agent: false, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...headers } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (text += c));
      res.on("end", () => resolve({ ms: round(performance.now() - t), status: res.statusCode ?? 0, body: text }));
      res.on("error", (e) => resolve({ ms: NaN, status: 0, body: String(e) }));
    });
    req.on("error", (e) => resolve({ ms: NaN, status: 0, body: String(e) }));
    req.end(body);
  });
}

// ---------------------------------------------------------------- a) production
async function productionMode() {
  console.log("\n== a) production mode (DEPLOY_ENV from the image)");
  const inspect = JSON.parse(docker(["image", "inspect", IMAGE]).out)[0] as { Size: number; Os: string; Architecture: string; Config: { User: string; Env: string[] } };
  report.imageBytes = inspect.Size;
  check(`${inspect.Os}/${inspect.Architecture}` === "linux/amd64", `platform linux/amd64 (${inspect.Os}/${inspect.Architecture})`);
  check(inspect.Config.User === "node", `runs as the non-root user "node" (${inspect.Config.User || "root"})`);
  const imageEnv = Object.fromEntries(inspect.Config.Env.map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
  check(imageEnv.DEPLOY_ENV === "production" && imageEnv.NODE_ENV === "production" && imageEnv.HOSTNAME === "0.0.0.0" && imageEnv.PORT === "3000", "image env: DEPLOY_ENV/NODE_ENV production, HOSTNAME 0.0.0.0, PORT 3000");
  const baked = Object.keys(imageEnv).filter((k) => /DATABASE|SECRET|KEY|TOKEN|PUBLIC_BASE_URL|PASSWORD/i.test(k));
  check(baked.length === 0, `no secrets or PUBLIC_BASE_URL in the image env${baked.length ? ` (${baked.join(", ")})` : ""}`);

  const files = docker(["run", "--rm", "--entrypoint", "sh", IMAGE, "-c", "id -u; find / -xdev \\( -name '.env' -o -name '.env.*' \\) 2>/dev/null | wc -l; find /app -name '*.wasm' | wc -l; ls /app/.next/static | wc -l; find /app -path '*/docs/*.md' -not -path '*/node_modules/*' | wc -l; test -w /app && echo writable || echo read-only"]);
  const [uid, envFiles, wasm, staticDirs, docsFiles, writable] = files.out.trim().split("\n");
  check(uid === "1000", `uid 1000 (${uid})`);
  check(envFiles === "0", `no .env file in the image (${envFiles})`);
  check(wasm === "5", `5 tree-sitter .wasm files (${wasm})`);
  check(Number(staticDirs) > 0, ".next/static copied");
  check(docsFiles === "0", "no repository docs in the image");
  check(writable === "read-only", "/app is not writable by the server user");
  const resolves = docker(["run", "--rm", "--entrypoint", "node", IMAGE, "-e", 'for (const p of ["web-tree-sitter","tree-sitter-javascript/package.json","tree-sitter-python/package.json","tree-sitter-typescript/package.json"]) require.resolve(p, { paths: ["/app"] }); console.log("ok")']);
  check(resolves.out.trim() === "ok", "tree-sitter packages resolve from /app");

  const refusals: [string, Record<string, string | undefined>, RegExp][] = [
    ["no settings at all", {}, /DATABASE_URL/],
    ["empty DEPLOY_ENV", { ...productionEnv, DEPLOY_ENV: "" }, /DEPLOY_ENV must be "production" or "test".*empty/],
    ["unknown DEPLOY_ENV", { ...productionEnv, DEPLOY_ENV: "staging" }, /DEPLOY_ENV must be "production" or "test".*unknown/],
    ["fake profile", { ...productionEnv, APP_PROFILE: "fake" }, /APP_PROFILE=fake is not allowed in production/],
    ["live answers on", { ...productionEnv, LIVE_ASK_ENABLED: "true" }, /LIVE_ASK_ENABLED=true is not allowed in production/],
    ["indexing on", { ...productionEnv, INDEXING_ENABLED: "true" }, /INDEXING_ENABLED=false is required/],
    ["REGION_CHECK=off", { ...productionEnv, REGION_CHECK: "off" }, /REGION_CHECK=off is not allowed/],
    ["REGION_CHECK missing", { ...productionEnv, REGION_CHECK: undefined }, /REGION_CHECK=off is not allowed/],
    ["no trusted proxy", { ...productionEnv, TRUSTED_PROXY: undefined }, /TRUSTED_PROXY=northflank is required/],
    ["IP_HASH_SECRET missing", { ...productionEnv, IP_HASH_SECRET: undefined }, /IP_HASH_SECRET is required/],
    ["IP_HASH_SECRET short", { ...productionEnv, IP_HASH_SECRET: "too-short" }, /at least 32 characters/],
    ["PUBLIC_BASE_URL missing", { ...productionEnv, PUBLIC_BASE_URL: undefined }, /PUBLIC_BASE_URL is required/],
    ["PUBLIC_BASE_URL http", { ...productionEnv, PUBLIC_BASE_URL: "http://repomind.example" }, /https/],
    ["local database", { ...productionEnv, DATABASE_URL: "postgres://repomind:repomind@host.docker.internal:54329/repomind" }, /local database/],
    ["unpooled Neon host", { ...productionEnv, DATABASE_URL: "postgres://u:p@ep-image-test-000000.eu-central-1.aws.neon.tech/neondb" }, /pooled connection string/],
    ["NEON_DATABASE_URL set", { ...productionEnv, NEON_DATABASE_URL: "postgres://u:p@ep-x.eu-central-1.aws.neon.tech/db" }, /NEON_DATABASE_URL is local only/],
    ["query expansion on", { ...productionEnv, QUERY_EXPANSION: "tr" }, /QUERY_EXPANSION=off is required/],
  ];
  const refused: Record<string, number> = {};
  for (const [label, vars, pattern] of refusals) {
    const name = "repomind-image-refuse";
    removeContainer(name);
    const t = Date.now();
    const r = docker(["run", "--name", name, "--memory=512m", ...envArgs(vars), IMAGE]);
    const ms = Date.now() - t;
    removeContainer(name);
    const output = r.out + r.err;
    const leaked = [productionEnv.IP_HASH_SECRET!, "image:test", "repomind:repomind"].filter((s) => output.includes(s));
    check(r.code !== 0 && pattern.test(output) && leaked.length === 0, `refuses to start: ${label} (exit ${r.code}, ${ms} ms)`);
    refused[label] = r.code;
  }
  report.refusals = refused;

  const name = "repomind-image-prod";
  removeContainer(name);
  docker(["run", "-d", "--name", name, "--memory=512m", "--cpus=0.2", "-p", `127.0.0.1:${PORT}:3000`, ...envArgs(productionEnv), IMAGE]);
  try {
    const t = Date.now();
    const health = await waitFor(`${base}/api/health`, 60_000);
    report.productionStartMs = Date.now() - t;
    check(health !== null, `starts with well-formed values and an unreachable database (${report.productionStartMs} ms to /api/health at 0.2 CPU)`);
    if (health) {
      const body = (await health.json()) as unknown;
      check(JSON.stringify(body) === JSON.stringify({ status: "ok", profile: "free" }), `/api/health body ${JSON.stringify(body)}`);
      check(health.headers.get("x-content-type-options") === "nosniff", "security headers on /api/health");
    }
    const home = await timed(`${base}/tr`);
    const cards = demoCardsIn(home.body);
    check(home.status === 200 && home.ms < 15_000, `home page renders without a database (${home.status}, ${home.ms} ms)`);
    check(cards.states.length === 3 && cards.states.every((s) => s === "unknown") && cards.links.size === 0, `demo cards say "unknown", not "not indexed", without a database (${cards.states.join("/")})`);
    const ask = await timed(`${base}/api/snapshots/7519a2bd-49e5-46d6-9adb-e3395d6a0337/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "How does it work?" }) });
    check(ask.status !== 200, `ask does not answer without a database (${ask.status})`);
    await sleep(2_000);
    const logs = docker(["logs", name]);
    check(/demo data not cached/.test(logs.out + logs.err), "warm-up failure is logged and the server stays up");
    check(!(logs.out + logs.err).includes(productionEnv.IP_HASH_SECRET!) && !(logs.out + logs.err).includes("image:test"), "logs carry no secret or connection string");
    report.productionSigterm = await stopWithSigterm(name);
  } finally {
    removeContainer(name);
  }
}

async function stopWithSigterm(name: string, limitMs = 10_000) {
  const t = Date.now();
  // Grace period as in Kubernetes (30 s) before SIGKILL; the check itself is stricter. Async: this
  // process also runs the database relay and the in-flight client, which must keep going meanwhile.
  await new Promise<void>((resolve) => spawn(DOCKER, ["stop", "-t", "30", name], { stdio: "ignore" }).on("close", () => resolve()));
  const ms = Date.now() - t;
  const state = JSON.parse(docker(["inspect", name]).out)[0].State as { ExitCode: number; OOMKilled: boolean };
  check(ms < limitMs && (state.ExitCode === 0 || state.ExitCode === 143), `SIGTERM: stopped in ${ms} ms, exit ${state.ExitCode} (no SIGKILL)`);
  return { ms, exitCode: state.ExitCode };
}

// ---------------------------------------------------------------- b) test mode
async function testMode() {
  console.log("\n== b) DEPLOY_ENV=test: local demo data, fake LLM, --memory=512m --cpus=0.2");
  const config = env();
  const admin = postgres(config.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
  const scratchUrl = (() => {
    const u = new URL(config.DATABASE_URL);
    u.pathname = `/${SCRATCH_DB}`;
    return u;
  })();
  const exists = await admin`SELECT 1 FROM pg_database WHERE datname = ${SCRATCH_DB}`;
  if (exists.length === 0) await admin.unsafe(`CREATE DATABASE ${SCRATCH_DB}`);
  await runMigrations(scratchUrl.toString());
  const target = postgres(scratchUrl.toString(), { max: 1, prepare: false, onnotice: () => {} });
  const t0 = Date.now();
  const published = await publishDemo({ source: admin, target, sourceUrl: config.DATABASE_URL, targetUrl: scratchUrl.toString(), saved: loadSavedSet(), confirm: true, prune: false });
  const demos = await target<{ id: string; repo: string }[]>`
    SELECT s.id, r.owner || '/' || r.name AS repo FROM snapshots s JOIN repositories r ON r.id = s.repository_id WHERE s.status = 'ready' AND r.is_demo ORDER BY repo`;
  console.log(`scratch database ${SCRATCH_DB}: ${demos.map((d) => d.repo).join(", ")} (${published.plan.snapshots.map((p) => p.action).join("/")}, ${Date.now() - t0} ms)`);
  check(demos.length === 3, "three demo snapshots in the scratch database");
  await target.end();

  // TCP relay host.docker.internal:<relay> -> local Postgres, so the test can cut the database link.
  const pg = new URL(config.DATABASE_URL);
  const sockets = new Set<net.Socket>();
  let relayed = 0;
  const relay = net.createServer((client) => {
    relayed++;
    const upstream = net.connect(Number(pg.port || 5432), pg.hostname);
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
      s.on("error", () => s.destroy());
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((r) => relay.listen(0, "127.0.0.1", r));
  const relayPort = (relay.address() as net.AddressInfo).port;
  const containerDb = new URL(scratchUrl.toString());
  containerDb.hostname = "host.docker.internal";
  containerDb.port = String(relayPort);

  const name = "repomind-image-test";
  const runContainer = () => {
    removeContainer(name);
    return docker([
    "run", "-d", "--name", name, "--memory=512m", "--memory-swap=512m", "--cpus=0.2", "-p", `127.0.0.1:${PORT}:3000`, "--add-host=host.docker.internal:host-gateway",
    ...envArgs({
      DEPLOY_ENV: "test", APP_PROFILE: "fake", DATABASE_URL: containerDb.toString(), IP_HASH_SECRET: randomBytes(24).toString("base64url"), PUBLIC_BASE_URL: base,
      LIVE_ASK_ENABLED: "true", INDEXING_ENABLED: "false", REGION_CHECK: "header", TRUSTED_PROXY: "northflank", LOG_LEVEL: "info",
    }),
    IMAGE,
    ]);
  };
  const run = runContainer();
  check(run.code === 0, "container started with DEPLOY_ENV=test");
  try {
    const started = Date.now();
    check((await waitFor(`${base}/api/health`, 90_000)) !== null, "health answers");
    report.testStartMs = Date.now() - started;
    let warm = "";
    for (let i = 0; i < 240 && !warm; i++) {
      const logs = docker(["logs", name]);
      warm = (logs.out + logs.err).split("\n").find((l) => /demo data (not )?cached/.test(l)) ?? "";
      if (!warm) await sleep(500);
    }
    check(/demo data cached/.test(warm) && /"snapshots":3/.test(warm), `warm-up: ${warm.replace(/^.*"msg":"([^"]+)".*"ms":(\d+).*$/, "$1 in $2 ms")}`);
    report.warmup = warm;
    await sleep(5_000);
    report.idleAfterWarmupMiB = round(await memMiB(name));

    // Page times at 0.2 CPU: the first request of each URL, then the median of 5.
    const pages = [
      "/tr", "/en",
      ...demos.flatMap((d) => [`/tr/snapshots/${d.id}`, `/api/snapshots/${d.id}`, `/api/snapshots/${d.id}/summary`, `/api/snapshots/${d.id}/architecture`, `/api/snapshots/${d.id}/questions`]),
    ];
    const times: Record<string, { first: number; median: number; status: number }> = {};
    const bodies = new Map<string, string>();
    for (const p of pages) {
      const first = await timed(base + p);
      const rest: number[] = [];
      for (let i = 0; i < 5; i++) rest.push((await timed(base + p)).ms);
      times[p] = { first: first.ms, median: pct(rest, 50), status: first.status };
      if (p.startsWith("/api/")) bodies.set(p, first.body);
    }
    report.pageTimes = times;
    check(Object.values(times).every((t) => t.status === 200), "every page and API returns 200");
    const demoPage = Object.entries(times).filter(([p]) => /^\/tr\/snapshots\//.test(p));
    console.log(`page times (median): home ${times["/tr"]!.median} ms, demo page ${demoPage.map(([, t]) => t.median).join("/")} ms`);

    // Load: 10 parallel clients for 20 s over the same URLs.
    const latencies: number[] = [];
    const byPath: Record<string, number[]> = {};
    let errors = 0;
    const load = await peakDuring(name, async () => {
      const until = Date.now() + 20_000;
      await Promise.all(
        Array.from({ length: 10 }, async (_, c) => {
          for (let i = c; Date.now() < until; i++) {
            const path = pages[i % pages.length]!;
            const r = await timed(base + path).catch(() => ({ ms: NaN, status: 0, body: "" }));
            if (r.status !== 200) errors++;
            else {
              latencies.push(r.ms);
              (byPath[path] ??= []).push(r.ms);
            }
          }
        }),
      );
    });
    report.load = { requests: latencies.length + errors, errors, p50: pct(latencies, 50), p95: pct(latencies, 95), peakMiB: load.peakMiB, rps: round(latencies.length / 20), byPath: Object.fromEntries(Object.entries(byPath).map(([p, xs]) => [p, { n: xs.length, p50: pct(xs, 50), max: pct(xs, 100) }])) };
    check(errors === 0, `load: ${latencies.length} requests, ${errors} errors, p50 ${pct(latencies, 50)} ms, p95 ${pct(latencies, 95)} ms, peak ${load.peakMiB} MiB`);

    // Fake answer streams: 12 questions, 3 at a time, each from its own client IP.
    const askTimes: number[] = [];
    let askOk = 0;
    const asks = await peakDuring(name, async () => {
      for (let batch = 0; batch < 4; batch++) {
        await Promise.all(
          demos.map(async (d, i) => {
            const r = await timed(`${base}/api/snapshots/${d.id}/ask`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-test-country": "TR", "x-envoy-external-address": `198.51.100.${batch * 3 + i + 1}` },
              body: JSON.stringify({ question: "How are requests handled, step by step?", locale: "en" }),
            });
            if (r.status === 200 && r.body.length > 0) askOk++;
            askTimes.push(r.ms);
          }),
        );
      }
    });
    report.ask = { ok: askOk, of: 12, p50: pct(askTimes, 50), max: pct(askTimes, 100), peakMiB: asks.peakMiB };
    check(askOk === 12, `fake answer streams: ${askOk}/12, p50 ${pct(askTimes, 50)} ms, peak ${asks.peakMiB} MiB`);
    await sleep(5_000);
    report.idleAfterLoadMiB = round(await memMiB(name));

    // Cache proof: cut the database link, then serve the home page and the demo pages' data.
    relay.close();
    for (const s of sockets) s.destroy();
    const before = relayed;
    await sleep(500);
    const offline: Record<string, number> = {};
    let same = true;
    let homeCards = true;
    for (const p of pages) {
      const r = await timed(base + p);
      offline[p] = r.status;
      if (p === "/tr" || p === "/en") {
        const cards = demoCardsIn(r.body);
        if (cards.states.join() !== "ready,ready,ready" || !demos.every((d) => cards.links.has(d.id))) homeCards = false;
      }
      if (bodies.has(p) && bodies.get(p) !== r.body) same = false;
    }
    report.cacheOffline = { statuses: offline, identicalBodies: same, newDbConnections: relayed - before };
    check(Object.values(offline).every((s) => s === 200) && same, `database cut: home + ${demos.length} demo pages and their 4 APIs all 200 with identical bodies`);
    check(homeCards, "database cut: the home page still links the three ready demos (TR and EN)");
    check(relayed === before, "no connection was attempted to the database for them");
    // Control: something that was never cached really needs the database now.
    const miss = await timed(`${base}/api/snapshots/${demos[0]!.id}/files?path=${encodeURIComponent("does/not/exist.ts")}`);
    report.cacheOfflineControl = { status: miss.status, ms: miss.ms };
    check(miss.status >= 500, `control: an uncached read fails once the database is cut (${miss.status} after ${miss.ms} ms, retries included)`);
    check((await timed(`${base}/api/health`)).status === 200, "health still answers with the database cut");
    removeContainer(name);

    // Graceful stop: an answer stream that is running when SIGTERM arrives still finishes. A new
    // container with the database link back (the ask route reads the snapshot and writes usage;
    // the cut above left dead connections in the old one's pool).
    const relay2 = net.createServer((client) => {
      const upstream = net.connect(Number(pg.port || 5432), pg.hostname);
      for (const s of [client, upstream]) {
        sockets.add(s);
        s.on("close", () => sockets.delete(s));
        s.on("error", () => s.destroy());
      }
      client.pipe(upstream).pipe(client);
    });
    await new Promise<void>((r) => relay2.listen(relayPort, "127.0.0.1", r));
    try {
      check(runContainer().code === 0 && (await waitFor(`${base}/api/health`, 90_000)) !== null, "second container started");
      // A new connection (fetch would reuse a pooled one that led to the removed container).
      const inflight = freshPost(`${base}/api/snapshots/${demos[0]!.id}/ask`, JSON.stringify({ question: "[fake:slow] How are requests handled?", locale: "en" }), {
        "x-test-country": "TR",
        "x-envoy-external-address": "198.51.100.200",
      });
      await sleep(2_000);
      report.testSigterm = await stopWithSigterm(name, 29_000);
      const r = await inflight;
      report.sigtermInflight = { status: r.status, ms: r.ms, complete: /"type":"done"/.test(r.body) };
      if (r.status !== 200) console.log(`in-flight request: ${r.body.slice(0, 300)}
container log tail:
${(docker(["logs", "--tail", "8", name]).out + docker(["logs", "--tail", "8", name]).err).slice(-1500)}`);
      check(r.status === 200 && /"type":"done"/.test(r.body), `SIGTERM during a slow answer stream: the stream still finished (${r.status}, ${r.ms} ms)`);
    } finally {
      relay2.close();
    }
  } finally {
    removeContainer(name);
    relay.close();
    for (const s of sockets) s.destroy();
    if (!KEEP_DB) await admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
    await admin.end();
  }
}

if (ONLY !== "test") await productionMode();
if (ONLY !== "production") await testMode();
report.failures = failures;
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
console.log(`\n${failures.length === 0 ? "image test passed" : `image test FAILED (${failures.length})`}; image ${(Number(report.imageBytes ?? 0) / 1e6).toFixed(0)} MB`);
process.exit(failures.length === 0 ? 0 : 1);
