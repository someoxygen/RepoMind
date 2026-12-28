import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { API_CSP, STATIC_SECURITY_HEADERS } from "./src/security-headers";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Stage 5: security headers on every response; pages get their nonce CSP from src/proxy.ts.
  async headers() {
    return [
      { source: "/:path*", headers: STATIC_SECURITY_HEADERS },
      { source: "/api/:path*", headers: [{ key: "Content-Security-Policy", value: API_CSP }] },
    ];
  },
  // The worker and DB layer use Node APIs; keep the postgres driver external.
  serverExternalPackages: ["postgres", "web-tree-sitter", "tar-stream"],
  // Web routes import web-tree-sitter (through the indexing module) but never parse:
  // keep its runtime, drop the 0.8 MB debug build. `pnpm build:trace` checks the output.
  outputFileTracingExcludes: {
    "/*": ["node_modules/**/web-tree-sitter/debug/**"],
    "next-server": ["node_modules/**/web-tree-sitter/debug/**"],
  },
  // CLAUDE.md is the agent guide for this repo; do not generate AGENTS.md.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default withNextIntl(nextConfig);
