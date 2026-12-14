# Task 07: bring in later changes from GitHub

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

New commits on the GitHub branch `keybank` are merged into the GitLab folder and deployed. The company's own edits (the `SITE` values in the `Dockerfile`, the certificates, the catalog, the pipeline files) stay as they are.

## Steps

### 1. Update the GitHub folder

```sh
git -C <GITHUB_FOLDER> status --short --branch
```

Expected: first line starts with `## keybank`, and no other lines. If not: STOP and tell Igor.

```sh
git -C <GITHUB_FOLDER> pull --ff-only
```

### 2. Update the GitLab folder

All remaining commands run inside `<GITLAB_FOLDER>`.

```sh
git status --short --branch
git pull --ff-only origin main
```

Expected: branch `main`, no changed files.

### 3. Merge

```sh
git pull --no-rebase <GITHUB_FOLDER> keybank
```

If git opens an editor for a merge message, save and close it without changing anything.

- If the output says `Already up to date.`: there is nothing new. Report that and stop.
- If the output says `CONFLICT`: run `git status`, copy its output, then run `git merge --abort`. STOP and give Igor the output. Do not resolve conflicts yourself.

### 4. Check that the company's values survived

```sh
grep -n "ARG BASE_IMAGE=" Dockerfile
grep -n -A8 "^ENV HTTP_PROXY=" Dockerfile
ls deploy/cloud-run/certs deploy/cloud-run/factory.yaml .gitlab-ci.yml
```

Expected: the base image line still has the company registry; the proxy block is still there and not commented out; the certificate files, the catalog and the pipeline file are all listed.

- If anything is missing or back to a public default: STOP and tell Igor. Do not push.

### 5. Check whether the instructions changed

```sh
git diff HEAD~1 --stat -- docs/cloud-run Dockerfile scripts/start.mjs
```

If `Dockerfile` is in the list, also run:

```sh
git diff HEAD~1 -- Dockerfile
```

and put that output in your report, so Igor can see whether a new `SITE` value is needed.

### 6. Push

```sh
git push origin main
```

Then follow steps 3 and 4 of [06-first-deploy.md](06-first-deploy.md) to watch the pipeline and check the service.

## Report

Tell Igor:

1. The output of `git log --oneline -5`.
2. The outputs of steps 4 and 5.
3. The pipeline result and the `/healthz` answer.

Then stop.
