# Task 08: move to the Cloud SQL database

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply, with one change: in this task you work in `<RESOURCES_FOLDER>` (the Terraform repository).

## Goal

Tasks 06 and 07 let the jobs ask the service for everything, because the database was inside the service's container. Now the Cloud SQL database can be used. This task moves the service to it, and then the jobs. It is done in two changes, so that each can be checked alone.

Nothing carries over from the old database: people sign in again, and earlier tasks are gone, as after any deploy until now. It is the last time.

## Before you start, Igor must confirm

1. Task 07 is done and tasks run in jobs.
2. The service's database user may create its schema in the Cloud SQL database (the grant that was missing).
3. No one has a task running that matters.

If one is no: STOP.

## Steps

All commands run inside `<RESOURCES_FOLDER>`.

### 1. The service

```sh
git status --short --branch
git checkout main
git pull --ff-only
git checkout -b feat/agent-factory-cloud-sql
grep -n "AF_DB_\|AF_RUNNER_API\|AF_STORE_URL\|AF_WORKER_MODE" terraform/agent_factory.tf
```

Expected: the service block has `AF_DB_AUTH`, `AF_DB_HOST`, `AF_DB_NAME`, `AF_DB_SCHEMA`, `AF_DB_USER`, `AF_RUNNER_API` and `AF_WORKER_MODE = "dispatch"`, and no `AF_DB_EMBEDDED`. `agent_factory_runner_env` has the same `AF_DB_` lines with the same values, plus `AF_DB_EMBEDDED = "false"` and `AF_STORE_URL`. If not: STOP and show Igor the output.

In the service block, add to `env_vars`, in alphabetical order:

```hcl
    AF_DB_EMBEDDED = "false"
```

Then:

```sh
terraform -chdir=terraform fmt -recursive
git diff
git add terraform/agent_factory.tf
git commit -m "Agent Factory: the service uses the Cloud SQL database"
git remote get-url origin
git push -u origin feat/agent-factory-cloud-sql
```

Expected in the diff: one added line in the service block. Use `<PRODUCT_NAME>` in place of "Agent Factory". Wait until Igor says it is merged and applied and the service has restarted.

### 2. Check the service

Ask Igor for the service's logs since the restart.

- `applied migrations` with a list that starts at `0001`, and `worker started` with `"mode":"dispatch"`: correct.
- `permission denied for database`, or any other error about the database, and the service does not start: the grant is not there. Remove the line again on a new branch `fix/agent-factory-embedded`, push it, tell Igor to merge it. Report the error. STOP.

Ask Igor to sign in and run one small task to its end. The jobs still ask the service; that works with either database. Then ask him to **restart the service** (deploy the same version again) and to look whether he is still signed in and the task is still there. If not: STOP and report.

### 3. The jobs

```sh
git checkout main
git pull --ff-only
git checkout -b feat/agent-factory-runner-cloud-sql
```

In `agent_factory_runner_env`, remove the line `AF_STORE_URL`. Change nothing else. Format, check the diff (one removed line), commit with the message "Agent Factory: the runner job uses the Cloud SQL database", and push as in step 1. Wait until Igor says it is applied.

Ask him to **Execute** the job `<JOB_NAME>` by hand and to paste its log.

- It ends with `queue empty`, and does **not** say `using the service instead of a database`: correct.
- `the database cannot be used; no task taken`, or `the database lacks migrations this runner needs`: the job does not reach the service's database. Put the line `AF_STORE_URL` back on a new branch, push it, tell Igor to merge it: the jobs then work through the service as before. Report the log and the `AF_DB_` lines of both blocks. STOP.

Then ask Igor to run one small task to its end.

### 4. Close the door

When that worked: on a new branch `chore/agent-factory-runner-api-off`, remove the line `AF_RUNNER_API` from the service block (and the entry for `AF_RUNNER_TOKEN` from both, if task 06 added one). Format, check the diff, commit, push.

## Report

Tell Igor:

1. The three diffs.
2. The log lines of step 2 and step 3.
3. Whether he stayed signed in after the restart.

Then stop.
