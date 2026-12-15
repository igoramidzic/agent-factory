# Task 02: bring in the newest upstream code

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

The newest upstream files are in `<GITLAB_FOLDER>` on `igor-dev`, the company's own edits are kept (the `<PRODUCT_NAME>` name, the `Dockerfile` values, the certificates, `.gitlab-ci.yml`), and the result is deployed. Signing in works exactly as before: the new sign-in code stays off until task 04.

This is [cloud-run task 08](../cloud-run/08-updating.md) with one difference: where task 08 stops at any merge conflict, this task resolves the conflicts that come only from the rename, and stops at any other.

You are reading this file in `<UPSTREAM_FOLDER>`, the fresh upstream copy Igor's message had you clone. Do not clone it again.

## Steps

All commands run inside `<GITLAB_FOLDER>` unless a step says otherwise. Run `pwd` first.

### 1. Nothing half-done

```sh
git status
git branch --list upstream-update
git stash list
```

Expected: `On branch igor-dev`, `nothing to commit, working tree clean`, and no output from the other two commands.

- If `git status` says `You have unmerged paths` or `All conflicts fixed but you are still merging`: an earlier update was left in the middle. STOP and give Igor the output. Do not abort it.
- If the branch `upstream-update` exists, or anything is stashed, or any file is changed: STOP and give Igor the output.

```sh
git remote get-url origin
git pull --ff-only origin igor-dev
```

The first command must print `<GITLAB_REPO_URL>`. If not: STOP.

### 1b. Node 24

The upstream code needs Node.js 24. The image is built on it, so the company registry must have it.

```sh
grep -n "ARG BASE_IMAGE=" Dockerfile
node --version
```

The first line ends in `node:<VERSION>-slim`. The part before `node:` is `<REGISTRY>`.

- It already says `node:24-slim`: this step is done.
- Otherwise check that `<REGISTRY>node:24-slim` exists: `podman pull <REGISTRY>node:24-slim`. If podman is not here or is not signed in to the registry, ask Igor to look in the registry.
- It does not exist: STOP and tell Igor which tags that start with `24` there are. Change nothing. The deployed service is not affected.

If `node --version` is lower than `v24`, step 7 cannot run on this laptop until Igor installs Node 24. Say so in your report and skip step 7.

### 2. Find the last snapshot

```sh
git log --grep="^Upstream snapshot" -1 --format="%H %s"
git -C ../agent-factory-upstream rev-parse --short HEAD
```

The long code in the first output is `<LAST_SNAPSHOT>`. The short code of the second is `<SOURCE_COMMIT>`.

- No output from the first command: STOP and tell Igor.
- The first output already ends in `<SOURCE_COMMIT>`: nothing is new. Report that and stop.

### 3. See what the company changed since the last snapshot

```sh
git diff --stat <LAST_SNAPSHOT> igor-dev
```

Keep this output: step 5 needs it, and it goes in your report.

### 4. Make the new snapshot and merge it

```sh
git checkout -b upstream-update <LAST_SNAPSHOT>
git rm -r -q .
git checkout HEAD -- .gitlab-ci.yml
git -C ../agent-factory-upstream archive HEAD | tar -x -C .
git add -A
git commit -q -m "Upstream snapshot: agent-factory <SOURCE_COMMIT>"
git checkout igor-dev
git merge --no-edit upstream-update
```

- If the merge finished without `CONFLICT`: go to step 6.
- If it printed `CONFLICT`: go to step 5.

### 5. Resolve the conflicts, only the allowed kinds

List the files in conflict:

```sh
git diff --name-only --diff-filter=U
```

Write the list down. Take the files one at a time. For each file `<FILE>`, first see what the company changed in it since the last snapshot:

```sh
git diff <LAST_SNAPSHOT> igor-dev -- <FILE>
```

Then decide which case it is. Read the output line by line: every `-` line must have a matching `+` line.

**Case 1: the company only renamed.** Every changed line differs only in the product name: `Agent Factory` became `<PRODUCT_NAME>`, or the same in another spelling (lower case, or with `-` between the words). Nothing else on those lines changed. Then take the upstream version and redo the same renames in it:

```sh
git checkout --theirs -- <FILE>
grep -n "Agent Factory\|agent factory\|Agent factory" <FILE>
```

For each line `grep` printed, replace the name with the company name in exactly the spelling the diff above used for that kind of line. Change nothing else on the line. Change only the spellings the diff showed: if the diff did not rename `agent-factory`, do not rename it here. Then:

```sh
git diff igor-dev -- <FILE>
git add <FILE>
```

Look at that diff before `git add`: it must show the upstream repository's new lines, and no line where the company name went back to "Agent Factory".

**Case 2: the upstream repository deleted the file.** The `git status` line for it says `deleted by them`. The company's change to it is Case 1 or only spacing. Then:

```sh
git rm -q <FILE>
```

**Case 3: the base image in `Dockerfile`.** Only for `Dockerfile`, and only when the conflict is at the line `ARG BASE_IMAGE=` and the comment above it. There must be exactly one `<<<<<<<` in the file:

```sh
grep -c "^<<<<<<<" Dockerfile
grep -n -A 12 "^<<<<<<<" Dockerfile
```

If the count is not `1`, or other lines are inside the conflict, it is Case 4. Otherwise edit that conflict so that the upstream comment stays and the line below it is the company's, with the new version:

```dockerfile
ARG BASE_IMAGE=<REGISTRY>node:24-slim
```

Remove the three marker lines (`<<<<<<<`, `=======`, `>>>>>>>`). Then check and add it:

```sh
git diff igor-dev -- Dockerfile
git add Dockerfile
```

The diff must not change `ARG AGENT_INSTALL="true"`.

**Case 4: anything else.** The company changed something other than the name, or the file was renamed or moved, or you are not sure. Do not resolve it. Run:

```sh
git merge --abort
git status --short
```

STOP. Give Igor the conflict list, the `git diff <LAST_SNAPSHOT> igor-dev -- <FILE>` output for this file, and say which files you had already resolved (the abort undid them). Leave the branch `upstream-update` as it is.

When every file on the list is done:

```sh
git diff --name-only --diff-filter=U
grep -rn "^<<<<<<<\|^>>>>>>>" -- $(git diff --cached --name-only) | head
```

Both must print nothing. If either prints something: run `git merge --abort` and STOP.

```sh
git commit --no-edit
```

### 6. Check the company's values and name survived

```sh
git branch -d upstream-update
grep -n "ARG BASE_IMAGE=" Dockerfile
grep -n "ARG AGENT_INSTALL=" Dockerfile
ls deploy/cloud-run/certs .gitlab-ci.yml
grep -rn "Agent Factory" apps/web/src apps/web/index.html | head -20
```

Expected: the base image line still has the company registry and ends in `node:24-slim`; the install line reads `ARG AGENT_INSTALL="true"`; the certificates and the pipeline file are listed.

The last command lists places the web app still says "Agent Factory". Compare with the step 3 output: if one of these files was renamed by the company before, the rename was lost. STOP and tell Igor. A file the company never renamed is fine: put it in your report and leave it.

### 7. Check that it builds, if this laptop can

```sh
pnpm --version && pnpm install --frozen-lockfile && pnpm typecheck
```

The install also sets up a git hook that checks commit messages: from now on they must look like `feat: AIC-1234 - message`, or `feat: message` when there is no ticket. The `Upstream snapshot` and merge commits of this task are let through.

- If `pnpm` is not found, or the install cannot reach the package registry: skip this step and say so in your report.
- If `typecheck` prints errors: STOP. Give Igor the errors. Do not fix them.

### 8. Push and deploy

```sh
git status --short
git remote get-url origin
git push origin igor-dev
```

`git status --short` must print nothing (if `pnpm install` changed a file, run `git checkout -- .`). The remote must be `<GITLAB_REPO_URL>`.

Then do steps 3 and 4 of [cloud-run task 07](../cloud-run/07-first-deploy.md): watch the pipeline and check that the service answers.

### 9. Check that pasting a token still works

The code now sends GitLab tokens in a different header. Ask Igor to open `<APP_ADDRESS>`, sign out if he is signed in, sign in again with his GitLab personal access token, open **New task** and look for his repositories in its list, and start one small task. Ask him to tell you whether all three worked, and to paste any error.

### 10. Clean up

```sh
rm -rf ../agent-factory-upstream
```

## Report

Tell Igor:

1. The step 3 output.
2. The conflict list, and for each file which case it was. "No conflicts" if there were none.
3. The output of `git log --oneline -5`.
4. The step 6 outputs.
5. Whether step 7 ran, and its result.
6. The pipeline result and the `/health` answer.
7. Igor's answer in step 9.

Then stop.
