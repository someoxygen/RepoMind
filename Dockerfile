# syntax=docker/dockerfile:1
# RepoMind web server for Northflank (Stage 6): Next.js standalone, linux/amd64, Node 26, non-root.
# Build: docker build --platform linux/amd64 -t repomind:<sha> .
# No secret and no PUBLIC_BASE_URL is read at build time; everything comes from the runtime environment.

# node:26-trixie-slim, pinned by digest (update both together).
ARG NODE_IMAGE=node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e

FROM ${NODE_IMAGE} AS build
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
# Node 26 ships without corepack: install the pnpm version from package.json.
RUN npm install --global --no-fund --no-audit pnpm@10.34.9
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN NEXT_OUTPUT=standalone pnpm build \
 && mkdir -p .next/standalone/.next \
 && cp -r .next/static .next/standalone/.next/static \
 && if [ -d public ]; then cp -r public .next/standalone/public; fi \
 && cp docker/start.mjs .next/standalone/start.mjs \
 && rm -rf .next/standalone/node_modules/.pnpm/web-tree-sitter@*/node_modules/web-tree-sitter/debug

FROM ${NODE_IMAGE} AS runtime
# DEPLOY_ENV=production is part of the image: a forgotten variable on the platform still gets every
# production rule (src/infrastructure/config/env.ts). start.mjs refuses an empty or unknown value.
ENV NODE_ENV=production \
    DEPLOY_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS=--max-old-space-size=320
WORKDIR /app
# Files stay owned by root and read-only for the server user.
COPY --from=build /src/.next/standalone ./
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "start.mjs"]
