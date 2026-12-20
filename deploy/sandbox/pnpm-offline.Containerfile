# Use a dedicated build context with only reviewed manifests and the lockfile.
# Pin the base by digest and build on the platform used by the runner.
ARG BASE=docker.io/library/node:24-bookworm
FROM ${BASE} AS tools
ARG PNPM_VERSION=12.4.1
RUN npm install --global --ignore-scripts --no-audit --no-fund "pnpm@${PNPM_VERSION}"
ENV COREPACK_ENABLE_NETWORK=0 PNPM_CONFIG_PM_ON_FAIL=error \
    PNPM_CONFIG_STORE_DIR=/home/node/pnpm-store PNPM_CONFIG_CACHE_DIR=/home/node/pnpm-cache
USER node
WORKDIR /home/node

FROM tools AS fill
RUN mkdir build
WORKDIR /home/node/build
COPY --chown=node:node package.json pnpm-lock.yaml ./
# For workspaces add explicit COPYs of the reviewed workspace configuration
# and workspace manifests here, keeping their original relative paths.
RUN pnpm install --frozen-lockfile --ignore-scripts
# With 12.4.1 the online policy check writes metadata, but the offline
# check reads metadata-full. Prove it works without a cached verdict.
RUN cd "$PNPM_CONFIG_CACHE_DIR" && rm -f lockfile-verified.jsonl && \
    cp -R v11/metadata v11/metadata-full

FROM tools
COPY --from=fill --chown=node:node /home/node/pnpm-store /home/node/pnpm-store
COPY --from=fill --chown=node:node /home/node/pnpm-cache /home/node/pnpm-cache
