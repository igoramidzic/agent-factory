# Task 02: fill in the company's values in the Dockerfile

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

The file `Dockerfile` in `<GITLAB_FOLDER>` has four places marked `SITE 1` to `SITE 4`. They hold public default values. This task replaces them with the company's values, which you copy from two files that already work inside the company:

- **the template Dockerfile**: `<GITLAB_FOLDER>/../agent-factory-template-backup/Dockerfile` (saved in task 01);
- **the reference Dockerfile**: `<REFERENCE_FOLDER>/Dockerfile` (ask Igor for `<REFERENCE_FOLDER>`).

You only copy values. You do not write any address yourself.

All commands run inside `<GITLAB_FOLDER>`.

## Steps

### 1. Read the three files

Read all of `Dockerfile`, all of the template Dockerfile, and all of the reference Dockerfile. Do not edit yet.

### 2. SITE 1: the base image

In the reference Dockerfile, find the line that starts with `FROM`. It looks like `FROM <REGISTRY>/node:22-slim`, where `<REGISTRY>` is a host name and a path.

In `Dockerfile`, find this line:

```dockerfile
ARG BASE_IMAGE=node:22-slim
```

Change only the part after `=`, to exactly the text that follows `FROM ` in the reference Dockerfile. Example of the shape (the registry here is made up):

```dockerfile
ARG BASE_IMAGE=registry.example.com/docker/node:22-slim
```

- Do not change the line `FROM ${BASE_IMAGE}`.
- If the reference `FROM` line does not end in `node:22-slim`, keep the reference's registry part and still use `node:22-slim` as the image name and tag. Say this in your report.

### 3. SITE 2: the certificates

In the reference Dockerfile, find the `COPY` lines that copy files ending in `.crt`. Note each file name.

Copy those files from `<REFERENCE_FOLDER>` into `deploy/cloud-run/certs/`:

```sh
cp <REFERENCE_FOLDER>/<NAME>.crt deploy/cloud-run/certs/
```

Run that once per certificate file. Then:

```sh
ls deploy/cloud-run/certs
```

Expected: `README.md` and every `.crt` file you copied.

Do NOT change the `Dockerfile` for this step. It already copies everything in that folder.

- If the reference Dockerfile copies no `.crt` files: copy nothing, and say so in your report.

### 4. SITE 3: the agent CLI

Do not change this in this task. Leave these two lines exactly as they are:

```dockerfile
ARG AGENT_INSTALL="curl -fsSL https://antigravity.google/cli/install.sh | bash"
RUN bash -c "set -o pipefail; ${AGENT_INSTALL}"
```

Task 06 says what to do if the build fails on this step.

### 5. SITE 4: the proxy

In the reference Dockerfile, find the block that starts with `ENV http_proxy=`. It sets six variables: `http_proxy`, `https_proxy`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `no_proxy`.

Write down two values from it:

- `<PROXY>`: the value of `HTTPS_PROXY`, without the quote marks.
- `<NO_PROXY>`: the value of `NO_PROXY`, without the quote marks.

In `Dockerfile`, find the block under `# SITE 4`. Every line of it starts with `# `. Make these changes:

1. Remove the leading `# ` from the eight lines that start with `# ENV HTTP_PROXY=` and end with the `AF_SANDBOX_ENV=` line. Leave the three comment lines above them as comments.
2. Replace `http://proxy.example.com:80` with `<PROXY>` in all four places.
3. Replace the value after `NO_PROXY=` and the value after `no_proxy=` with `<NO_PROXY>`.
4. Do not change the lines `NODE_USE_ENV_PROXY=1` and `AF_SANDBOX_ENV=...`.

The result has this shape (addresses here are made up):

```dockerfile
ENV HTTP_PROXY=http://proxy.example.com:80 \
    HTTPS_PROXY=http://proxy.example.com:80 \
    http_proxy=http://proxy.example.com:80 \
    https_proxy=http://proxy.example.com:80 \
    NO_PROXY=localhost,127.0.0.1,.internal,.example.com,169.254.169.254,metadata.google.internal \
    no_proxy=localhost,127.0.0.1,.internal,.example.com,169.254.169.254,metadata.google.internal \
    NODE_USE_ENV_PROXY=1 \
    AF_SANDBOX_ENV=HTTP_PROXY,HTTPS_PROXY,http_proxy,https_proxy,NO_PROXY,no_proxy
```

Check: every line of the block except the last ends with a space and a backslash. The last line has no backslash.

- If the reference Dockerfile has no proxy block: leave SITE 4 commented out, and say so in your report.

### 6. Check your edit

```sh
git diff --stat
git status --short
```

Expected: `Dockerfile` changed by about 9 lines, and the new `.crt` files listed with `??`. No other file changed. If another file changed, undo that change with `git checkout -- <file>` and say so in your report.

### 7. Commit

```sh
git add Dockerfile deploy/cloud-run/certs
git commit -m "Dockerfile: company base image, certificates and proxy"
```

Do not push.

## Report

Tell Igor:

1. The output of `git diff HEAD~1 -- Dockerfile`.
2. The names of the certificate files you copied.
3. Whether the template Dockerfile's commented proxy address is the same as the reference Dockerfile's proxy address. (Only "same" or "different". Igor decides which is right.)
4. Anything that did not match what a step expected.

Then stop.
