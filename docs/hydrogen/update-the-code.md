# Bring in the newest code and deploy it

Do this only when a task tells you to. The rules and values are in [README.md](README.md).

The company's copy has edits of its own: the product name, values in the `Dockerfile`, certificates and the pipeline file. Upstream files come in as a "snapshot" commit that is merged into `igor-dev`, so Git keeps those edits. Never add the upstream repository as a remote: its history must not reach the company's GitLab.

All commands run inside `<GITLAB_FOLDER>`.

## 1. Check that nothing is half-done

```sh
git status
git branch --list upstream-update
git stash list
git remote get-url origin
```

Expected: branch `igor-dev`, nothing to commit, no output from the second and third command, and `<GITLAB_REPO_URL>`.

- The only changed file is `docs/runners/prompts.md`: that is an old edit of Igor's, and the file is going away. Run `cp docs/runners/prompts.md ../old-prompts.md`, then `git checkout -- docs/runners/prompts.md`, and go on.
- Anything else is different: STOP.

```sh
git pull --ff-only origin igor-dev
```

## 2. Find the last snapshot

Run `git -C ../agent-factory-upstream branch --show-current`. If it does not print `main`, refresh the upstream copy using [the README](README.md#agent-get-the-newest-files-first) before continuing.

```sh
git log --grep="^Upstream snapshot" -1 --format="%H %s"
git -C ../agent-factory-upstream rev-parse --short HEAD
```

The long code in the first output is `<LAST_SNAPSHOT>`. The second output is `<SOURCE_COMMIT>`.

- The first command prints nothing: STOP.
- The first output already ends in `<SOURCE_COMMIT>`: the code is already here. Go to step 7.

## 3. Make the new snapshot and merge it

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

- No `CONFLICT` in the output: go to step 5.
- `CONFLICT` in the output: go to step 4.

## 4. Resolve conflicts, only these kinds

```sh
git status --short
git diff --name-only --diff-filter=U
```

For each file in the second list, see what the company changed in it:

```sh
git diff <LAST_SNAPSHOT> igor-dev -- <FILE>
```

**A. The company only changed the product name.** Take the upstream file and put the name back:

```sh
git checkout --theirs -- <FILE>
grep -n -i "agent factory" <FILE>
```

Replace the name on the lines `grep` printed, in the spelling the company used before. Leave every spelling the company had not changed, such as `agent-factory`. Then:

```sh
git diff igor-dev -- <FILE>
git add <FILE>
```

The diff must show no line where the company's name went back to "Agent Factory".

**B. Upstream deleted the file** (`UD` in `git status --short`), and the company changed only the name or spacing in it, or the file is under `docs/`:

```sh
git rm -q <FILE>
```

**C. Anything else**, or you are not sure:

```sh
git merge --abort
```

STOP. Give Igor the list of files and the company's diff of this one. Leave the branch `upstream-update` as it is.

When every file is done:

```sh
git diff --name-only --diff-filter=U
git grep -n -E "^(<<<<<<<|>>>>>>>)"
```

Both must print nothing. If not: `git merge --abort` and STOP. Otherwise:

```sh
git commit --no-edit
```

## 5. Check that the company's edits survived

```sh
git branch -D upstream-update
grep -n "^ARG" Dockerfile
ls deploy/cloud-run/certs .gitlab-ci.yml
git diff <LAST_SNAPSHOT> igor-dev --stat -- .gitlab-ci.yml deploy/cloud-run
grep -rn "Agent Factory" apps/web/src apps/web/index.html
```

Expected: `BASE_IMAGE` has the company's registry, `AGENT_INSTALL` is `"true"`, and the certificates and the pipeline file are there. A file in the last output that the company had renamed before means the name was lost.

Anything missing or lost: STOP. Do not push.

## 6. Push

Ask Igor whether a task that matters is running: while the database is inside the service's container, a deploy empties it and people sign in again. When he says go:

```sh
git status --short
git remote get-url origin
git push origin igor-dev
```

Expected: the first prints nothing, the second `<GITLAB_REPO_URL>`.

## 7. Check the deploy

Ask Igor to wait for the pipeline, and to paste the log of any job that failed. `start_runner_pipeline` must be green too: it gives the containers that run tasks the same image.

- A job failed: look whether the task you are doing says what to do about it. If it does not: STOP.

```sh
curl -sS -m 20 <APP_ADDRESS>/health
```

Expected: `{"ok":true}`. If not: ask Igor for the service's first log line with `"level":50` or `Error`, and STOP.

## 8. For the report

- The conflicts, and for each which kind it was. "None" if there were none.
- `git log --oneline -5`.
- The pipeline's result and the `/health` answer.

Then go back to the task.
