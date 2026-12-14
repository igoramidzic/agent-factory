# Task 08: bring in later changes from GitHub

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

The newest files of the GitHub branch `keybank` are brought into the GitLab folder and deployed. The company's own edits (the `SITE` values in the `Dockerfile`, the certificates, the pipeline file) stay as they are. As in task 01, only files are brought over, never the GitHub history.

How it works: the GitLab history has a commit whose message starts with `Upstream snapshot`. It holds the GitHub files exactly as they were last time. You make a new snapshot on top of that one, then merge it into `main`. Git then keeps the company's edits and adds what is new.

## Steps

### 1. Update the GitHub folder

```sh
git -C <GITHUB_FOLDER> status --short --branch
```

Expected: first line starts with `## keybank`, and no other lines. If not: STOP and tell Igor.

```sh
git -C <GITHUB_FOLDER> pull --ff-only
git -C <GITHUB_FOLDER> rev-parse --short keybank
```

The short code the last command prints is `<SOURCE_COMMIT>`.

### 2. Update the GitLab folder

All remaining commands run inside `<GITLAB_FOLDER>`.

```sh
git status --short --branch
git pull --ff-only origin main
git config user.email
```

Expected: branch `main`, no changed files, and Igor's company email address.

### 3. Find the last snapshot

```sh
git log --grep="^Upstream snapshot" -1 --format="%H %s"
```

Expected: one line: a long code, then `Upstream snapshot: agent-factory` and a short code.

- If there is no output: STOP and tell Igor.
- If the short code at the end equals `<SOURCE_COMMIT>`: there is nothing new. Report that and stop.

The long code is `<LAST_SNAPSHOT>`.

### 4. Make the new snapshot

```sh
git checkout -b upstream-update <LAST_SNAPSHOT>
git rm -r -q .
git checkout HEAD -- .gitlab-ci.yml
git -C <GITHUB_FOLDER> archive keybank | tar -x -C .
git add -A
git status --short | head -40
```

Expected: a list of changed files. `.gitlab-ci.yml` is not in it.

```sh
git commit -m "Upstream snapshot: agent-factory <SOURCE_COMMIT>"
```

### 5. Merge it into main

```sh
git checkout main
git merge --no-edit upstream-update
```

- If the output says `CONFLICT`: run `git status`, copy its output, then run `git merge --abort`. STOP and give Igor the output. Do not resolve conflicts yourself. Leave the branch `upstream-update` as it is.

After a merge without conflicts:

```sh
git branch -d upstream-update
```

### 6. Check that the company's values survived

```sh
grep -n "ARG BASE_IMAGE=" Dockerfile
grep -n "ARG AGENT_INSTALL=" Dockerfile
ls deploy/cloud-run/certs .gitlab-ci.yml
grep -n "APP_NAME\|CLOUD_RUN_TYPE" .gitlab-ci.yml
```

Expected: the base image line still has the company registry; the install line still reads `ARG AGENT_INSTALL="true"`; the certificate files and the pipeline file are listed; the two pipeline values are still the ones from task 05.

- If anything is missing or back to a public default: STOP and tell Igor. Do not push.

### 7. Check whether the instructions changed

```sh
git diff HEAD~1 --stat -- docs/cloud-run Dockerfile scripts/start.mjs
```

If `Dockerfile` is in the list, also run:

```sh
git diff HEAD~1 -- Dockerfile
```

and put that output in your report, so Igor can see whether a new `SITE` value is needed.

### 8. Push

```sh
git push origin main
```

Then follow steps 3 and 4 of [07-first-deploy.md](07-first-deploy.md) to watch the pipeline and check the service.

## Report

Tell Igor:

1. The output of `git log --oneline -5`.
2. The outputs of steps 6 and 7.
3. The pipeline result and the `/healthz` answer.

Then stop.
