# Task 05: turn it on

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply, with one change: in this task you work in `<RESOURCES_FOLDER>` (the Terraform repository).

## Goal

The service stops running tasks itself. For each queued task it starts one execution of the job `<JOB_NAME>`, and it becomes smaller: 1 CPU and 1 GiB instead of 2 CPUs and 4 GiB. One task is then checked from start to finish.

## Before you start, Igor must confirm all of these

1. Tasks 02, 03 and 04 are done, and the agent-factory-runner repository's tasks 01 to 04, and their reports are accepted.
2. The job `<JOB_NAME>` runs the same image as the service (task 04, step 6), and a run by hand ended successfully.
3. The service is on the Cloud SQL database: `terraform/agent_factory.tf` on `main` has the line `AF_DB_EMBEDDED = "false"` in the **service** block's `env_vars`, it is applied, and people's accounts now survive a deploy. (The image turns `AF_DB_EMBEDDED` on by itself, so without that line the service is still on the database inside its container.)
4. After 3, a run of the job by hand ended successfully with `queue empty`. (If its log says `the database lacks migrations this runner needs`, the job does not see the database the service uses, or the service has an older image: point 2 or 3 is not true yet.)

If the answer to 3 is no: STOP. A runner cannot reach a database inside the service's container, and the service would refuse to start. Either wait for the database, or do tasks [06](06-connect-the-job.md) and [07](07-turn-it-on-with-the-service.md) instead: they turn this on without it.

## Steps

All commands run inside `<RESOURCES_FOLDER>`.

### 1. A branch

```sh
git status --short --branch
git checkout main
git pull --ff-only
git checkout -b feat/agent-factory-dispatch
grep -n "AF_DB_EMBEDDED" terraform/agent_factory.tf
```

Expected from the `grep`: two lines, both `"false"` (one in the service block, one in `agent_factory_runner_env`). If the service block has none, or `"true"`: STOP.

### 2. Change the service block

Open `terraform/agent_factory.tf`. Work only inside the block `module "agent_factory" {`. Do not touch anything below the comment `# The runner`.

Change these two arguments:

| Argument | Old value | New value |
| -------- | --------- | --------- |
| `cpu`    | `"2"`     | `"1"`     |
| `memory` | `"4Gi"`   | `"1Gi"`   |

Leave `cpu_idle = false`, `min_instances = 1` and `max_instances = 1` as they are: the service still watches the queue between requests.

Add these three lines to its `env_vars`, in alphabetical order with the others:

```hcl
    AF_RUNNER_CLOUD_RUN_JOB = "projects/${var.project_id}/locations/${var.region}/jobs/<JOB_NAME>"
    AF_RUNNER_MAX           = "4"
    AF_WORKER_MODE          = "dispatch"
```

The region must be the same expression as `location` in the `google_cloud_run_v2_job_iam_member` resource in this same file. If that is not `var.region`, use what is there.

### 3. Format, check, commit, push

```sh
terraform -chdir=terraform fmt -recursive
git diff
```

Expected: one file; two changed lines (`cpu`, `memory`) and three added lines, all inside the service block.

```sh
git add terraform/agent_factory.tf
git commit -m "Agent Factory: the service starts a runner job per task, and is smaller"
git remote get-url origin
git push -u origin feat/agent-factory-dispatch
```

Use `<PRODUCT_NAME>` in place of "Agent Factory" in the commit message. Igor opens and merges the merge request. Wait until he says it is applied and the service has restarted.

### 4. Check the service

Ask Igor for the service's logs since the restart.

| Line                                                                 | Meaning                                                                                                  |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `worker started` with `"mode":"dispatch"` and `"job":"projects/..."` | Correct. Go on                                                                                           |
| `AF_WORKER_MODE=dispatch cannot be used with AF_DB_EMBEDDED`         | The service is still on the database inside the container. Go to "Going back". STOP                      |
| `needs AF_RUNNER_CLOUD_RUN_JOB`                                      | The job's name did not arrive or has the wrong form. Report the Terraform line. Go to "Going back". STOP |
| `worker started` with `"mode":"run"`                                 | The new settings were not applied. Report it. STOP                                                       |

Ask Igor to open `<APP_ADDRESS>` and check that the web app loads and he is still signed in.

### 5. One task, end to end

Ask Igor to start one small task in the web app (for example: add a line to a README), to keep its page open, and to tell you what he sees. Ask him also for the service's logs and for the list of the job's executions.

Expected, in this order:

1. In the service's log, within a few seconds: `runner started`, with the task's id and the name of an execution.
2. In the cloud console, a new execution of `<JOB_NAME>`. Its log has `worker started` with `"mode":"once"`, then `task claimed` with the same task id.
3. In the web app, the task moves from queued to running within about a minute (the time the job needs to start), then works as it did before.
4. When the task finishes or asks a question: the execution's log has `task run ended`, `queue empty`, `worker stopped`, and the execution ends successfully.

If the task asked a question: ask Igor to answer it. Expected: a second `runner started` in the service's log, and a second execution that continues the task.

If it does not go this way, find the row. Do only what the row says.

| What is seen                                                                                                                                                                                                     | What it means, and what to do                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| On the task's page: `Could not start a runner ... HTTP 403`                                                                                                                                                      | The service's account may not run the job. The role of task 03, step 6, is missing or on another job. Report the full message. STOP                                                                                                                                          |
| `Could not start a runner ... HTTP 404`                                                                                                                                                                          | The project, region or job name in `AF_RUNNER_CLOUD_RUN_JOB` is wrong. Report the message and the Terraform line. STOP                                                                                                                                                       |
| `Could not start a runner ... Could not reach the Cloud Run API`                                                                                                                                                 | The service cannot reach `run.googleapis.com` through this network. Report the full message, and the service's `NO_PROXY` line from Terraform. STOP                                                                                                                          |
| `Could not start a runner ... metadata server`                                                                                                                                                                   | Report the full message. STOP                                                                                                                                                                                                                                                |
| `runner started`, an execution appears, but it fails at once                                                                                                                                                     | Report the execution's whole log. Usual causes: the database settings differ from the service's, or the images differ. `the database lacks migrations this runner needs` means the job's image is newer than the service's, or the job uses another database or schema. STOP |
| On the task's page: `A runner was started for this task but did not take it`; in the log, `runner started` again every 3 minutes for the same task, and executions end with `queue empty` without `task claimed` | The runners look at another database or schema than the service. Report the `AF_DB_` lines of both blocks. STOP                                                                                                                                                              |
| The execution is killed in the middle of a task with a memory error                                                                                                                                              | One task needs more than 4 GiB. Report the log. The task goes back in the queue by itself. STOP                                                                                                                                                                              |

In every STOP case, ask Igor whether to go back, and do it if he says yes.

## Going back

Everything this task changed is the five lines of step 2. To return to the service running tasks itself:

```sh
git checkout main
git pull --ff-only
git checkout -b fix/agent-factory-dispatch-off
```

In the service block of `terraform/agent_factory.tf`: set `cpu` back to `"2"` and `memory` back to `"4Gi"`, and remove the line `AF_WORKER_MODE`. The two `AF_RUNNER_` lines may stay; without `AF_WORKER_MODE` they do nothing. Then format, commit, push the branch and tell Igor to merge it. Tasks that were queued are picked up by the service when it restarts.

## Report

Tell Igor:

1. The diff of step 3.
2. The `worker started` line of step 4.
3. What happened at each of the four points of step 5, with the log lines.
4. If something went wrong: the row you found, and whether you went back.

Then stop.

## For Igor: afterwards

- **Size.** Watch the service's memory for a few days. 1 GiB is for the API and the dispatcher; if it is tight, 2 GiB still costs a fraction of before.
- **How many at once.** `AF_RUNNER_MAX` is 4. Each runner is 2 CPUs and 4 GiB for as long as its task runs, and each uses a few database connections.
- **Every deploy** now updates two things: the service, then the runner, through the pipeline that task 04 made the service's start. If `start_runner_pipeline` is red, the runners are still on the old image. A task that is running when a deploy happens keeps its old image until it ends; that is fine.
