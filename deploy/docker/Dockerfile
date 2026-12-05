# One image definition, two targets: `api` and `worker`. Both run the TypeScript
# sources directly with tsx; there is no separate compile step to keep in sync.
# Nothing environment-specific is baked in: configuration arrives as environment
# variables and a mounted catalog file.
FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NODE_ENV=production
RUN corepack enable
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/cli/package.json apps/cli/
COPY apps/mcp-server/package.json apps/mcp-server/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/client/package.json packages/client/
COPY packages/scm-github/package.json packages/scm-github/
COPY packages/model-anthropic/package.json packages/model-anthropic/
COPY packages/sandbox-docker/package.json packages/sandbox-docker/
RUN pnpm install --frozen-lockfile --prod=false

COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
USER node

FROM base AS api
EXPOSE 8080
CMD ["pnpm", "--filter", "@af/api", "start"]

FROM base AS worker
# The worker drives sandboxes through a container CLI talking to the host's socket.
COPY --from=docker:27-cli /usr/local/bin/docker /usr/local/bin/docker
CMD ["pnpm", "--filter", "@af/worker", "start"]
