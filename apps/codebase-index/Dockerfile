# The nightly job of the codebase index: its own image and deployment, apart from the chats' in
# the repository root. Build it from there, because it uses the shared packages:
#   docker build -f apps/codebase-index/Dockerfile .
# It talks to PostgreSQL and the code host, and to the model when summaries are on. It runs git
# and no other command.
#
# Nothing about any one organisation is in this file. What a deployment has to change is marked
# SITE, with the numbers of the root Dockerfile.

# SITE 1: the base image. Any Debian-based Node.js 24 image, from the registry the build may
# pull from.
ARG BASE_IMAGE=node:24-slim
FROM ${BASE_IMAGE}
WORKDIR /app

RUN apt-get update && \
    apt-get upgrade -y && \
    apt-get install -y --no-install-recommends ca-certificates git && \
    rm -rf /var/lib/apt/lists/*

# SITE 2: the organisation's root certificates, for a network that re-signs TLS.
# Every *.crt (PEM) in deploy/cloud-run/certs/ is trusted, by git as well.
COPY deploy/cloud-run/certs/ /usr/local/share/ca-certificates/site/
RUN update-ca-certificates
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt

# pnpm, at the version package.json pins.
COPY package.json ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"

# Not root: the image's own user (UID 1000 in the official Node images).
RUN chown node:node /app
USER node
COPY --chown=node:node . .
RUN store="$(mktemp -d)" && \
    pnpm --filter . --filter-prod @af/codebase-index-job... \
      install --frozen-lockfile --prod --ignore-scripts --network-concurrency=2 --store-dir="$store" && \
    rm -rf "$store"

# The platform can set each of these again. Secrets (DATABASE_URL, AF_CODEBASE_INDEX_GITLAB_TOKEN)
# come only from there. Node sends its requests through a proxy only when it is told to.
ENV NODE_ENV=production \
    NODE_USE_ENV_PROXY=1

# SITE 4: the proxy this container reaches the outside through, if there is one.
# Uncomment and fill in. NO_PROXY must keep the metadata server and internal hosts direct.
# ENV HTTPS_PROXY=http://proxy.example.com:80 \
#     HTTP_PROXY=http://proxy.example.com:80 \
#     NO_PROXY=localhost,127.0.0.1,.internal,169.254.169.254,metadata.google.internal

# Runs once and ends. Whoever starts it decides when: Cloud Scheduler, cron, or a person.
WORKDIR /app/apps/codebase-index
CMD ["node", "--import", "tsx", "src/main.ts"]
