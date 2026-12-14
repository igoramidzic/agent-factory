# The whole factory as one container on one port: the API, the web app it serves,
# and the worker, with tasks running as processes inside this same container
# (AF_SANDBOX_PROVIDER=process). For a platform that runs one container per
# service and has no container runtime to give the worker: Cloud Run and the
# like. See docs/cloud-run.md.
#
# The images for a deployment with real sandboxes are in deploy/docker/.
#
# Nothing about any one organisation is in this file. What a deployment has to
# change is marked SITE; docs/cloud-run/ walks through each of them.

# SITE 1: the base image. Any Debian-based Node.js 22.12+ image, from the registry
# the build may pull from.
ARG BASE_IMAGE=node:22-slim
FROM ${BASE_IMAGE}

ENV APP_HOME=/app
WORKDIR $APP_HOME

# git and bash: the pipeline's own needs. procps and util-linux: stopping a command
# with everything it started, and `script` for AF_AGENT_PTY.
RUN apt-get update && \
    apt-get upgrade -y && \
    apt-get install -y --no-install-recommends \
      bash ca-certificates curl git jq procps ripgrep util-linux && \
    rm -rf /var/lib/apt/lists/*

# PostgreSQL, for AF_DB_EMBEDDED below: a database inside this container, for a
# deployment whose own database is not ready yet. Debian would also create and
# start a cluster of its own on install; it is told not to.
RUN mkdir -p /etc/postgresql-common/createcluster.d && \
    echo "create_main_cluster = false" > /etc/postgresql-common/createcluster.d/no-main-cluster.conf && \
    apt-get update && \
    apt-get install -y --no-install-recommends postgresql && \
    rm -rf /var/lib/apt/lists/*

# SITE 2: the organisation's root certificates, for a network that re-signs TLS.
# Every *.crt (PEM) in deploy/cloud-run/certs/ is trusted by the system, Node and git.
COPY deploy/cloud-run/certs/ /usr/local/share/ca-certificates/site/
RUN update-ca-certificates
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt

# pnpm, at the version package.json pins.
COPY package.json ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"

# Not root: the image's own user (UID 1000 in the official Node images).
RUN chown node:node $APP_HOME
USER node
ENV HOME=/home/node \
    PATH=/home/node/.local/bin:$PATH

COPY --chown=node:node pnpm-lock.yaml pnpm-workspace.yaml ./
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
COPY --chown=node:node packages/sandbox-process/package.json packages/sandbox-process/
# tsx is a dev dependency, and it is what runs the services.
RUN pnpm install --frozen-lockfile --prod=false

# SITE 3: the agent CLI that does the coding, installed for the user above. The
# default is the Antigravity CLI's own installer; give another command where that
# address cannot be reached from the build, or `true` to install nothing.
ARG AGENT_INSTALL="curl -fsSL https://antigravity.google/cli/install.sh | bash"
RUN bash -c "set -o pipefail; ${AGENT_INSTALL}"

COPY --chown=node:node . .
RUN pnpm --filter @af/web build

# How this container runs the factory. Every one of these can be set again by the
# platform; secrets (DATABASE_URL, GITLAB_TOKEN, AF_BOOTSTRAP_TOKEN) come only from there.
ENV NODE_ENV=production \
    PORT=8080 \
    AF_API_HOST=0.0.0.0 \
    AF_AUTH_PROVIDER=token \
    AF_AGENT_ENGINE=cli \
    AF_AGENT_CLI=antigravity \
    AF_SANDBOX_PROVIDER=process \
    AF_WEB_DIR=apps/web/dist \
    AF_DATA_DIR=/tmp/agent-factory \
    AF_CONFIG_PATH=deploy/cloud-run/factory.yaml \
    AF_WORKER_CONCURRENCY=1

# The database: a PostgreSQL server started inside this container, empty, at every
# start (scripts/start.mjs). Everything the factory stored is lost when the container
# stops, and DATABASE_URL and the AF_DB_* settings are not used. Set AF_DB_EMBEDDED
# to false on the platform to use the database those settings name.
ENV AF_DB_EMBEDDED=true

# SITE 4: the proxy this container reaches the outside through, if there is one.
# Uncomment and fill in. NO_PROXY must keep the metadata server and internal hosts direct.
# ENV HTTP_PROXY=http://proxy.example.com:80 \
#     HTTPS_PROXY=http://proxy.example.com:80 \
#     http_proxy=http://proxy.example.com:80 \
#     https_proxy=http://proxy.example.com:80 \
#     NO_PROXY=localhost,127.0.0.1,.internal,169.254.169.254,metadata.google.internal \
#     no_proxy=localhost,127.0.0.1,.internal,169.254.169.254,metadata.google.internal \
#     NODE_USE_ENV_PROXY=1 \
#     AF_SANDBOX_ENV=HTTP_PROXY,HTTPS_PROXY,http_proxy,https_proxy,NO_PROXY,no_proxy

EXPOSE 8080
CMD ["node", "scripts/start.mjs"]
