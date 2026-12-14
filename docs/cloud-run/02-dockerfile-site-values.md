# Task 02: fill in the company's values in the Dockerfile

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

The file `Dockerfile` in `<GITLAB_FOLDER>` has four places marked `SITE 1` to `SITE 4`. They hold public default values. This task replaces three of them with the company's values, which you copy from two files that already work inside the company:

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

This deployment does not use an agent CLI: the model is called directly (the service is configured that way in task 06). The default installer downloads from the internet, which the build may not be allowed to do, so turn it off.

Find this line:

```dockerfile
ARG AGENT_INSTALL="curl -fsSL https://antigravity.google/cli/install.sh | bash"
```

Change it to exactly:

```dockerfile
ARG AGENT_INSTALL="true"
```

Do not change the `RUN` line under it.

### 5. SITE 4: the proxy

Do not change this. Leave the whole block commented out. The proxy is set where the service is defined (task 06), the same way as for the company's other services.

### 6. Check your edit

```sh
git diff --stat
git status --short
```

Expected: `Dockerfile` changed by 2 lines, and the new `.crt` files listed with `??`. No other file changed. If another file changed, undo that change with `git checkout -- <file>` and say so in your report.

### 7. Commit

```sh
git add Dockerfile deploy/cloud-run/certs
git commit -m "Dockerfile: company base image and certificates"
```

Do not push.

## Report

Tell Igor:

1. The output of `git diff HEAD~1 -- Dockerfile`.
2. The names of the certificate files you copied.
3. Anything that did not match what a step expected.

Then stop.
