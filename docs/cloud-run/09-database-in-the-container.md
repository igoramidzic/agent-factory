# Task 09: run with a database inside the container

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

The service starts. Its database is not the shared Cloud SQL database yet: the service account may not create its schema there (`permission denied for database`), and that grant will take some days. Until then the container runs its own PostgreSQL server, empty at every start. The newest upstream files already do this: the `Dockerfile` installs PostgreSQL and sets `AF_DB_EMBEDDED=true`. This task brings them in and deploys them.

What Igor has to know, and you do not have to do anything about:

- Everything the factory stores is lost at every deploy or restart: accounts, tasks, repositories added in the web app. People sign in again. What was pushed to GitLab stays.
- The Terraform settings for the database (`AF_DB_AUTH`, `AF_DB_HOST`, `AF_DB_NAME`, `AF_DB_SCHEMA`, `AF_DB_USER`) stay as they are. They are ignored while `AF_DB_EMBEDDED` is on, and used again once it is off.

The newest files also change the health check from `/healthz` to `/health`, which is what the Terraform's `startup_probe` already uses.

You are reading this file in `../agent-factory-upstream`, a fresh copy of the upstream repository (README.md says how Igor starts this task). The agent-factory folder does not have it yet: step 2 brings it in.

## Steps

All commands run inside `<GITLAB_FOLDER>`, except step 3.

### 1. Undo the local health check edit

An earlier session changed `apps/api/src/app.ts` and `apps/api/test/api.test.ts` here, to answer on both `/health` and `/healthz`. The new files do this their own way, and the two edits would conflict. Put the two files back as the last snapshot has them.

```sh
git status --short --branch
git log --grep="^Upstream snapshot" -1 --format="%H %s"
```

The long code in the second output is `<LAST_SNAPSHOT>`. If there is no output: STOP and tell Igor.

```sh
git checkout <LAST_SNAPSHOT> -- apps/api/src/app.ts apps/api/test/api.test.ts
git status --short
```

- If the two files are in the list, commit them:

  ```sh
  git add apps/api/src/app.ts apps/api/test/api.test.ts
  git commit -m "fix: health check back as the upstream snapshot has it; the next snapshot moves it to /health"
  ```

- If they are not in the list, there was nothing to undo. Go on.

Then:

```sh
git status --short
```

Expected: no output. If any file is listed (for example `.gitlab-ci.yml`): STOP. Give Igor that output and the output of `git diff --stat`. Do not commit it and do not undo it.

### 2. Bring in the new files

Do [08-updating.md](08-updating.md), all its steps, including its step 8 (push, watch the pipeline, check the service), with two changes:

- Its step 1 deletes `../agent-factory-upstream` and clones it again. That is expected: this file is the same in the new copy. Ask Igor for nothing; `<UPSTREAM_REPO_URL>` is the address his first message gave.
- In its step 8, do not run `rm -rf ../agent-factory-upstream`: you still need this file. Remove that folder at the very end of this task instead.

Two things to expect there:

- In its step 7, `git diff HEAD~1 -- Dockerfile` shows a new `RUN` step that installs `postgresql` and a new line `ENV AF_DB_EMBEDDED=true`. That is this change. Nothing else in the `Dockerfile` should differ: if something else does, say so in your report.
- In the pipeline, if the new `apt-get install ... postgresql` step fails: STOP and report the full error. Do not remove the step.

### 3. Check the Terraform settings (read only)

In `<RESOURCES_FOLDER>`:

```sh
git checkout main
git pull --ff-only
grep -n "max_instances\|path \|AF_DB_EMBEDDED" terraform/agent_factory.tf
```

Expected:

- `max_instances` is `1`. A second instance would have a database of its own.
- The `startup_probe` `path` is `"/health"`.
- No `AF_DB_EMBEDDED` line.

If any of the three differs: STOP and tell Igor what you saw. Do not edit the Terraform.

### 4. Check the logs

Ask Igor for the service's logs since the deploy. Find these lines:

| Line                                                                  | Meaning                                                        |
| --------------------------------------------------------------------- | -------------------------------------------------------------- |
| `[start] AF_DB_EMBEDDED: PostgreSQL ... is running in this container` | The database inside the container started                      |
| `worker started`                                                      | The API and the worker are running                             |
| `AF_DB_EMBEDDED is on, but PostgreSQL is not installed`               | The image has no PostgreSQL. Report it. STOP                   |
| `initdb failed` or `The database stopped`                             | The database could not start. Report the lines around it. STOP |

### 5. Clean up

```sh
rm -rf ../agent-factory-upstream
```

## Report

Tell Igor:

1. What step 1 did: whether the two files were committed, and the final `git status --short`.
2. The report task 08 asks for.
3. The output of step 3.
4. The two log lines of step 4, or the error you found instead.

Then stop.

## For Igor: switching to the Cloud SQL database

Once someone with rights on the shared database (`<DB_NAME>`, from task 06) has run one of these (the first gives the service its own schema and nothing more; prefer it):

```sql
CREATE SCHEMA IF NOT EXISTS agent_factory AUTHORIZATION "<SERVICE_ACCOUNT_DB_USER>";
-- or, broader:
GRANT CREATE ON DATABASE "<DB_NAME>" TO "<SERVICE_ACCOUNT_DB_USER>";
```

`<SERVICE_ACCOUNT_DB_USER>` is the service account's address without `.gserviceaccount.com`. On Cloud SQL, `postgres` is not a true superuser: if the first statement fails with `must be able to SET ROLE`, run `GRANT "<SERVICE_ACCOUNT_DB_USER>" TO CURRENT_USER;` first.

Then a merge request in `gcp-resources` adds one line to the `env_vars` of `terraform/agent_factory.tf`:

```hcl
    AF_DB_EMBEDDED          = "false"
```

After it is applied and the service restarts, the factory uses Cloud SQL. Nothing carries over from the database inside the container; everyone signs in once more.
