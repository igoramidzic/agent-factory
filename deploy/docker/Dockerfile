# One image definition, three targets: `api`, `worker` and `worker-docker`. All run the TypeScript
# sources directly with tsx; there is no separate compile step to keep in sync.
# Nothing environment-specific is baked in: configuration arrives as environment
# variables and a mounted catalog file.
FROM node:24-bookworm-slim AS base
ENV NODE_ENV=production
RUN corepack enable && mkdir /app && chown node:node /app
USER node
WORKDIR /app

COPY --chown=node:node pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY --chown=node:node apps/api/package.json apps/api/
COPY --chown=node:node apps/worker/package.json apps/worker/
COPY --chown=node:node apps/cli/package.json apps/cli/
COPY --chown=node:node apps/mcp-server/package.json apps/mcp-server/
COPY --chown=node:node apps/web/package.json apps/web/
COPY --chown=node:node packages/core/package.json packages/core/
COPY --chown=node:node packages/db/package.json packages/db/
COPY --chown=node:node packages/client/package.json packages/client/
COPY --chown=node:node packages/scm-github/package.json packages/scm-github/
COPY --chown=node:node packages/scm-git/package.json packages/scm-git/
COPY --chown=node:node packages/scm-gitlab/package.json packages/scm-gitlab/
COPY --chown=node:node packages/sandbox-docker/package.json packages/sandbox-docker/
COPY --chown=node:node packages/sandbox-fly/package.json packages/sandbox-fly/
COPY --chown=node:node packages/sandbox-process/package.json packages/sandbox-process/
# tsx is a dev dependency, and it is what runs the services.
RUN pnpm install --frozen-lockfile --prod=false

COPY --chown=node:node tsconfig.base.json ./
COPY --chown=node:node packages packages
COPY --chown=node:node apps apps

FROM base AS api
EXPOSE 8080
CMD ["pnpm", "--filter", "@af/api", "start"]

# For a remote sandbox provider (AF_SANDBOX_PROVIDER=fly): no container CLI, no root.
FROM base AS worker
CMD ["pnpm", "--filter", "@af/worker", "start"]

# For the container adapter: the worker drives sandboxes through a container CLI
# talking to the host's socket, which is root-owned. Local Compose uses this.
FROM base AS worker-docker
USER root
COPY --from=docker:27-cli /usr/local/bin/docker /usr/local/bin/docker
CMD ["pnpm", "--filter", "@af/worker", "start"]
