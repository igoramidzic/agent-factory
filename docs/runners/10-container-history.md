# Task 10: a page for each container, with its CPU and memory over time

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

This can be done any time after task 07. It does not depend on tasks 08 or 09.

## Goal

The new upstream code is deployed, and Igor has checked the new container page against a real task:

- **Containers → Recently ended** shows each container's CPU peak next to its memory peak, red at 90 % or more.
- The container's name is a link to `/containers/<its name>`: its CPU and memory peaks, its CPU on average, how long it ran, the task, a chart of CPU and memory over its life with a dashed line where each step began, and the task's activity while it ran in that container.
- A **Container logs** button opens the job execution's own logs in the Google Cloud console.

What upstream could not check, and this task finds out:

1. Whether the **Container logs** link opens the right page. Upstream builds it from `AF_RUNNER_CLOUD_RUN_JOB` (project and region) and the execution's name, in the form `https://console.cloud.google.com/run/jobs/executions/details/<region>/<execution>/logs?project=<project>`. That form was not tried on a real execution.
2. What a container was doing when its CPU was near 100 %, so Igor can decide whether 2 CPUs are enough.

Nothing in Terraform changes unless step 3 says so.

## Steps

### 1. Bring in the code

Do [task 02](02-bring-in-the-code.md) again, all its steps. The new files you can expect: `packages/db/migrations/0007_runner_samples.sql`, `apps/web/src/pages/container.tsx`, `apps/web/src/components/usage-chart.tsx`, `apps/api/src/runner-logs.ts`, and changes under `apps/` and `packages/`.

The service applies migration `0007_runner_samples` when it starts. It only adds a column and a table, which nothing old reads. While the database is inside the service's container, the deploy empties it anyway, so Igor chooses the moment (no task that matters running).

After the deploy, check that the runner's pipeline (`start_runner_pipeline`) is green too: the job must run the same image as the service. A job with an older image than the service still works; one with a newer image takes no task and says so in its log.

### 2. Check it with a real task

Ask Igor to start a task that takes a few minutes, such as one that runs a repository's tests, and to wait until it is finished. Then ask him to:

1. Open **Containers**. Expected under **Recently ended**: the container, with "CPU peak N%" and "memory peak …".
2. Click the container's name (the grey line under the task's title). Expected: the address ends in `/containers/<execution name>`, and the page shows the four figures, the chart, the task, and **What happened in it**.
3. Move the mouse over the chart. Expected: a line follows the mouse, and above the chart the time, the CPU, the memory and the step at that moment.
4. Press **Container logs**. Expected: a new tab with the logs of that execution in the Google Cloud console.

Containers that ended before the deploy show "No reports from it were kept": the history starts with this code. Their peaks also show only memory.

| What is seen                                                        | What to do                                                                                                                  |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| No CPU peak on a container that ended after the deploy              | The service runs older code. Report the image of the service and of the job, and the service's log at start. STOP           |
| The page says "No such container"                                   | Report the address in the browser and the name shown on the Containers page. STOP                                           |
| The chart is empty for a container that ended after the deploy      | Report the service's log lines that mention `runner_samples` or `reportRunner`. STOP                                        |
| **Container logs** opens the console, but not that execution's logs | Go to step 3                                                                                                                |
| **Container logs** says Igor has no permission                      | Note it for the report. Nothing to change: it is the console's permission, not the factory's. Skip step 3                   |
| There is no **Container logs** button                               | The service does not have `AF_RUNNER_CLOUD_RUN_JOB`. Report `grep -rn "AF_RUNNER" terraform/` in `<RESOURCES_FOLDER>`. STOP |

### 3. Only if the logs link is wrong: give it the right address

Ask Igor to open the execution's logs in the console by hand (Cloud Run → Jobs → the job → the execution → Logs) and to give you the address from the browser. In it, find the execution's name.

The service takes the address as `AF_RUNNER_LOGS_URL`, with `{id}` where the execution's name goes. For example, if the address is `https://console.cloud.google.com/logs/query;query=…my-job-abc12…?project=…`, the value is the same text with `my-job-abc12` replaced by `{id}`.

In `<RESOURCES_FOLDER>`, on a new branch `feat/agent-factory-runner-logs` from an up-to-date `main`:

```sh
grep -rn "AF_WORKER_MODE" terraform/
```

Expected: one line, in the service's `env_vars`. In that same block, add in alphabetical order:

```hcl
    AF_RUNNER_LOGS_URL = "<the address with {id}>"
```

Only in the service's block, not the job's. Then:

```sh
terraform -chdir=terraform fmt -recursive
git diff
git add -A terraform
git commit -m "<PRODUCT_NAME>: link each container to its logs"
git remote get-url origin
git push -u origin feat/agent-factory-runner-logs
```

A push applies to the dev environment by itself: check the branch's pipeline, then step 2.4 again.

### 4. What the CPU was used for

Pick the container from step 2 (or, better, one where Igor saw the CPU at 90 % or more). On its page:

1. Hover over the highest part of the CPU line. Write down the time, the CPU, the memory and the step.
2. In **What happened in it**, find what the agent ran around that time (the commands under the step).
3. In **Container logs**, look at the same minutes. Write down anything about memory, a process being killed, or a timeout.

Do not change the job's size. Igor decides that from the report.

## Going back

The code: do task 02 again with the upstream code of the day before (Igor gives the commit). Migration `0007_runner_samples` can stay: older code does not read it. If step 3 was done: remove the line on a new branch and push it.

## Report

Tell Igor, and ask him to bring it back upstream:

1. Task 02's report.
2. What was seen at each point of step 2, with the container's name.
3. Whether the logs link was right. If not: the address that works, with the execution's name replaced by `{id}`, and the diff of step 3.
4. From step 4: the peak, the step and the command at that time, and what the logs said.

Then stop.
