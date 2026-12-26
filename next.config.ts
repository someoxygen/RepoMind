import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The worker and DB layer use Node APIs; keep the postgres driver external.
  serverExternalPackages: ["postgres"],
};

export default withNextIntl(nextConfig);
