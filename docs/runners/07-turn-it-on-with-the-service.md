# Task 07: turn it on, while the database is still in the service's container

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply, with one change: in this task you work in `<RESOURCES_FOLDER>` (the Terraform repository).

## Goal

The service stops running tasks itself. For each task it starts one execution of the job `<JOB_NAME>`, which asks the service for what it needs (task 06). The service becomes smaller: 1 CPU and 2 GiB instead of 2 CPUs and 4 GiB. One task is then checked from start to finish, and the web app's **Containers** page shows the jobs.

This is task 05 for a service that has no Cloud SQL database yet. Do this one **or** task 05, not both.

## What Igor should know before saying yes

- The database is still inside the service's container. As before, **every restart or deploy of the service empties it**: tasks, their history and stored sign-ins. New with this task: a job that is working at that moment notices that its task is gone, and stops. What it had not pushed is lost.
- Applying this task restarts the service once.

## Before you start, Igor must confirm

1. Task 06 is done and its report accepted: a run of the job by hand ended with `queue empty`, after `using the service instead of a database`.
2. No one has a task running that matters.

If one is no: STOP.

## Steps

All commands run inside `<RESOURCES_FOLDER>`.

### 1. A branch

```sh
git status --short --branch
git checkout main
git pull --ff-only
git checkout -b feat/agent-factory-dispatch
grep -n "AF_RUNNER_API\|AF_STORE_URL\|AF_DB_EMBEDDED\|AF_WORKER_MODE\|max_instances\|min_instances\|cpu_idle" terraform/agent_factory.tf
```

Expected: `AF_RUNNER_API = "true"` once, in the service block. `AF_STORE_URL` once, in `agent_factory_runner_env`. No `AF_WORKER_MODE`. In the service block: `min_instances = 1`, `max_instances = 1`, `cpu_idle = false`. If not: STOP and show Igor the output.

`max_instances` must stay `1`: each instance would have a database of its own.

### 2. Change the service block

Work only inside the block `module "agent_factory" {`.

| Argument | Old value | New value |
| -------- | --------- | --------- |
| `cpu`    | `"2"`     | `"1"`     |
| `memory` | `"4Gi"`   | `"2Gi"`   |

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

Expected: one file; two changed lines (`cpu`, `memory`) and three added lines, all inside the service block. `fmt` may also move `=` signs.

```sh
git add terraform/agent_factory.tf
git commit -m "Agent Factory: the service starts a runner job per task, and is smaller"
git remote get-url origin
git push -u origin feat/agent-factory-dispatch
```

Use `<PRODUCT_NAME>` in place of "Agent Factory" in the commit message. Igor opens and merges the merge request. Wait until he says it is applied and the service has restarted.

### 4. Check the service

Ask Igor for the service's logs since the restart.

| Line                                                                 | Meaning                                                                                                    |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `worker started` with `"mode":"dispatch"` and `"job":"projects/..."` | Correct. `runner API ready` must be there too. Go on                                                       |
| `AF_WORKER_MODE=dispatch cannot be used with AF_DB_EMBEDDED`         | `AF_RUNNER_API` is missing on the service, or its image is older than task 06 needs. Do "Going back". STOP |
| `needs AF_RUNNER_CLOUD_RUN_JOB`                                      | The job's name did not arrive or has the wrong form. Report the Terraform line. Do "Going back". STOP      |
| `worker started` with `"mode":"run"`                                 | The new settings were not applied. Report it. STOP                                                         |

Ask Igor to open `<APP_ADDRESS>` and sign in again. Expected: the top of the page has **Containers**. Opened, it says 0 running of 4, and shows the CPU and memory of the service.

### 5. One task, end to end

Ask Igor to start one small task (for example: add a line to a README), then to open the **Containers** page and keep it open. Ask him for what he sees, the service's logs and the job's executions.

Expected, in this order:

1. In the service's log, within a few seconds: `runner started`, with the task's id and the name of an execution.
2. On the Containers page, one container with that same name, first `starting`, and within about a minute `running`. Then it shows the task, the step it is at, and its CPU and memory. The memory's second number is the size of the job: 4.0 GB.
3. In the execution's log: `using the service instead of a database`, then `task claimed` with the same task id.
4. The task works as it did before. When it finishes or asks a question, the execution's log has `task run ended`, `queue empty`, `worker stopped`, and the execution ends successfully.
5. On the Containers page, the container moves to "Recently ended", with how long it ran and the most memory it used.

If the task asked a question: ask Igor to answer it. Expected: a second container that continues the task.

Then ask Igor to start one more small task, and to press **Stop** next to its container once it is `running`. Expected: the task shows as cancelled, and the container is gone within about a minute.

If it does not go this way, find the row. Do only what the row says.

| What is seen                                                                                         | What it means, and what to do                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| On the task's page: `Could not start a runner ... HTTP 403`                                          | The service's account may not run the job. The role of task 03, step 6, is missing or on another job. Report the full message. STOP                                                             |
| `Could not start a runner ... HTTP 404`                                                              | The project, region or job name in `AF_RUNNER_CLOUD_RUN_JOB` is wrong. Report the message and the Terraform line. STOP                                                                          |
| `Could not start a runner ... Could not reach the Cloud Run API`                                     | The service cannot reach `run.googleapis.com` through this network. Report the full message and the service's `NO_PROXY` line. STOP                                                             |
| `Could not start a runner ... metadata server`                                                       | Report the full message. STOP                                                                                                                                                                   |
| An execution appears and fails at once                                                               | Find its line in the table of task 06, step 7                                                                                                                                                   |
| `A runner was started for this task but did not take it`, and on the Containers page `Never started` | The job did not get as far as talking to the service. Report the execution's whole log. STOP                                                                                                    |
| A container `Stopped responding`                                                                     | It was killed, or lost the network. Report the execution's whole log, and whether the cloud console says it ran out of memory. The service starts another one for the same task by itself. STOP |
| The task runs, but there is no Containers page                                                       | The browser has the old page: reload. Still not there: report it. The tasks work without it                                                                                                     |
| The Containers page shows the container, but its memory's second number is not 4.0 GB                | Only the display: the platform reports it differently. Report the numbers, and go on                                                                                                            |
| The tasks are all gone                                                                               | The service restarted. Report its logs around the restart. If the cloud console says the service ran out of memory: STOP, and Igor decides on `"4Gi"`                                           |

In every STOP case, ask Igor whether to go back, and do it if he says yes.

## Going back

```sh
git checkout main
git pull --ff-only
git checkout -b fix/agent-factory-dispatch-off
```

In the service block of `terraform/agent_factory.tf`: set `cpu` back to `"2"` and `memory` back to `"4Gi"`, and remove the line `AF_WORKER_MODE`. Everything else may stay; it does nothing without that line. Then format, commit, push the branch and tell Igor to merge it. The service then runs tasks itself again.

## Report

Tell Igor:

1. The diff of step 3.
2. The `worker started` and `runner API ready` lines of step 4.
3. What happened at each of the five points of step 5 and at the Stop, with the log lines.
4. The CPU and memory the Containers page showed, for the service and for the job.
5. If something went wrong: the row you found, and whether you went back.

Then stop.

## For Igor: afterwards

- **Deploy when nothing runs.** The Containers page shows whether something does.
- **Size.** In a test, the service with its database used about 250 MB. If the Containers page still shows that little after some weeks, 1 GiB is enough.
- **When the Cloud SQL grant is there**, do [task 08](08-move-to-cloud-sql.md).
