# The auto review service: its own image and deployment, apart from the chats' in the repository
# root. Build it from there, because it uses the shared packages:
#   docker build -f apps/auto-review/Dockerfile .
# It talks to PostgreSQL, the code host and the model, and runs no commands, so it needs no tools.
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
    apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# SITE 2: the organisation's root certificates, for a network that re-signs TLS.
# Every *.crt (PEM) in deploy/cloud-run/certs/ is trusted.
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
    pnpm --filter . --filter-prod @af/auto-review... \
      install --frozen-lockfile --prod --ignore-scripts --network-concurrency=2 --store-dir="$store" && \
    rm -rf "$store"

# The platform can set each of these again. Secrets (DATABASE_URL, AF_AUTO_REVIEW_GITLAB_TOKEN)
# come only from there. Node sends its requests through a proxy only when it is told to.
ENV NODE_ENV=production \
    NODE_USE_ENV_PROXY=1 \
    PORT=8080 \
    AF_AUTO_REVIEW_HOST=0.0.0.0

# SITE 4: the proxy this container reaches the outside through, if there is one.
# Uncomment and fill in. NO_PROXY must keep the metadata server and internal hosts direct.
# ENV HTTPS_PROXY=http://proxy.example.com:80 \
#     HTTP_PROXY=http://proxy.example.com:80 \
#     NO_PROXY=localhost,127.0.0.1,.internal,169.254.169.254,metadata.google.internal

EXPOSE 8080
WORKDIR /app/apps/auto-review
CMD ["node", "--import", "tsx", "src/main.ts"]
