# Task 08: bring in later changes from the upstream repository

Read [README.md](README.md) first. Its rules apply to this task.

**If the product has been renamed in the GitLab folder, or the upstream code moved to another Node.js version, do [sign-in task 02](../sign-in/02-bring-in-the-code.md) instead.** It is this task with rules for the conflicts those cause.

## Goal

The newest files of the upstream branch `keybank` are brought into the agent-factory folder, on its branch `igor-dev`, and deployed. The company's own edits (the `SITE` values in the `Dockerfile`, the certificates, the pipeline file) stay as they are. As in task 01, only files are brought over, never the upstream history.

How it works: the GitLab history has a commit whose message starts with `Upstream snapshot`. It holds the upstream files exactly as they were last time. You make a new snapshot on top of that one, then merge it into `igor-dev`. Git then keeps the company's edits and adds what is new.

## Steps

### 1. Get the newest upstream files

The agent-factory folder has no link to the upstream repository any more (task 01 removed it), so the newest files come from a fresh, separate copy. Ask Igor for `<UPSTREAM_REPO_URL>`: the address of the upstream repository.

```sh
rm -rf ../agent-factory-upstream
git clone --depth 1 --branch keybank <UPSTREAM_REPO_URL> ../agent-factory-upstream
git -C ../agent-factory-upstream rev-parse --short HEAD
```

The short code the last command prints is `<SOURCE_COMMIT>`.

This copy is only read. Never edit, commit or push in `../agent-factory-upstream`.

### 2. Update the GitLab folder

All remaining commands run inside `<GITLAB_FOLDER>`.

```sh
git status --short --branch
git pull --ff-only origin igor-dev
git config user.email
```

Expected: branch `igor-dev`, no changed files, and Igor's company email address.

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
git -C ../agent-factory-upstream archive HEAD | tar -x -C .
git add -A
git status --short | head -40
```

Expected: a list of changed files. `.gitlab-ci.yml` is not in it.

```sh
git commit -m "Upstream snapshot: agent-factory <SOURCE_COMMIT>"
```

### 5. Merge it into igor-dev

```sh
git checkout igor-dev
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
git remote get-url origin
```

Expected: exactly `<GITLAB_REPO_URL>`. If not: STOP.

```sh
git push origin igor-dev
rm -rf ../agent-factory-upstream
```

Then follow steps 3 and 4 of [07-first-deploy.md](07-first-deploy.md) to watch the pipeline and check the service.

## Report

Tell Igor:

1. The output of `git log --oneline -5`.
2. The outputs of steps 6 and 7.
3. The pipeline result and the `/health` answer.

Then stop.
