# Task 03: the Cloud Run job, in the `gcp-resources` repository

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply, with one change: in this task you work in `<RESOURCES_FOLDER>` (the Terraform repository), not in `<GITLAB_FOLDER>`.

> **This task is written from a best guess of what task 01 would find:** that the repository has a module for Cloud Run jobs, and that a job can be given the service's service account. "Before you start" checks both. Where the repository differs from what a step expects, STOP at that step: do not adapt the step yourself.

## Goal

A merge request in the `gcp-resources` repository that:

1. adds one Cloud Run **job** named `agent-factory-runner` (`<JOB_NAME>`), which runs the same image as the service with the command `node scripts/start.mjs runner`;
2. lets the service's service account run that job.

It does **not** change the service. After it is applied the job exists and nothing starts it. You do not apply anything: Igor reviews and merges.

## Before you start

1. Read `<RESOURCES_FOLDER>/GEMINI.md` and `<RESOURCES_FOLDER>/TERRAFORM_CODE_STANDARDS.md`. Where they disagree with this file about style, naming or process, they win. Say so in your report.
2. Ask Igor for task 01's report. From its top three lines:
   - `Job module: none` → STOP. Tell Igor: "There is no job module, so this task cannot copy one. The upstream instructions need a version that adds the job another way." Do nothing else.
   - `Job can use the service's service account: no` or `not clear` → STOP. Tell Igor: "A job with a service account of its own would be a new database user, a new Vertex AI caller and a new GitLab identity. The upstream instructions need to say which way to go." Do nothing else.
3. From the same report, write down `<JOB_MODULE>`, `<JOB_MODEL_FILE>`, and the name of the job module's variable that takes an existing service account: `<SA_VARIABLE>`.

## Steps

All commands run inside `<RESOURCES_FOLDER>`.

### 1. A branch

```sh
git status --short --branch
git checkout main
git pull --ff-only
git checkout -b feat/agent-factory-runner
```

Expected before the checkout: no changed files. Never commit on `main` in this repository.

### 2. Read the two models

Read all of `terraform/agent_factory.tf`. The block `module "agent_factory" {` is **the service block**.

Read all of `<JOB_MODEL_FILE>`. Find the one `module` block whose `source` ends in `<JOB_MODULE>`. This is **the job model block**.

Read `terraform/modules/<JOB_MODULE>/variables.tf`. Write down the name of the variable for each of these. Use the names the module really has; the names in the right column are only what they often are.

| What                                  | Often called                    | Your name for it |
| ------------------------------------- | ------------------------------- | ---------------- |
| The job's name                        | `job_name`, `name`              | `<V_NAME>`       |
| The container image                   | `image`, `container_image`      | `<V_IMAGE>`      |
| The command                           | `command`                       | `<V_COMMAND>`    |
| The arguments                         | `args`                          | `<V_ARGS>`       |
| CPU                                   | `cpu`                           | `<V_CPU>`        |
| Memory                                | `memory`                        | `<V_MEMORY>`     |
| How long one run may take             | `timeout`, `task_timeout`       | `<V_TIMEOUT>`    |
| How often a failed run is tried again | `max_retries`                   | `<V_RETRIES>`    |
| Environment variables                 | `env_vars`                      | `<V_ENV>`        |
| An existing service account           | `service_account_email`         | `<SA_VARIABLE>`  |
| The Cloud SQL connection              | a name with `sql` or `cloudsql` | `<V_SQL>`        |
| The network (VPC connector or egress) | a name with `vpc` or `egress`   | `<V_NETWORK>`    |

If the module has no variable for **the command or the arguments**, or none for **the timeout**: STOP and show Igor `variables.tf`. Both are needed and neither may be left at a default.

### 3. Create the job block

Open `terraform/agent_factory.tf`. At the end of the file, after an empty line, paste a copy of the job model block. Copy ONLY that block.

Change its first line to:

```hcl
module "agent_factory_runner" {
```

Then set these arguments, using your names from step 2. Leave every argument that is not in this table exactly as copied, **except** as step 4 says.

| Argument        | New value                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `<V_NAME>`      | `"agent-factory-runner"`                                                                                |
| `<V_IMAGE>`     | Exactly what the service block has for its image. If the service block has no image argument, see below |
| `<V_COMMAND>`   | `["node"]`                                                                                              |
| `<V_ARGS>`      | `["scripts/start.mjs", "runner"]`                                                                       |
| `<V_CPU>`       | `"2"`                                                                                                   |
| `<V_MEMORY>`    | `"4Gi"`                                                                                                 |
| `<V_TIMEOUT>`   | `"14400s"` (4 hours). If the model writes its timeout as a plain number of seconds, write `14400`       |
| `<V_RETRIES>`   | `0`                                                                                                     |
| `<SA_VARIABLE>` | `module.agent_factory.service_account_email`                                                            |
| `<V_SQL>`       | Exactly what the service block has for its Cloud SQL connection                                         |
| `<V_NETWORK>`   | Exactly what the service block has for its network settings                                             |

- **The image.** If the service block does not set an image (the service module starts from a stand-in and the pipeline deploys the real one), keep whatever the job model block does for its image, and say so in your report. Task 04 gives the job its real image.
- If the module has only one variable for command and arguments together, give it `["node", "scripts/start.mjs", "runner"]`.
- If the job model block has arguments for a schedule or a trigger (a name with `schedule`, `cron` or `trigger`): remove them. Nothing starts this job on a timer.
- If the module has a variable for the number of tasks or for parallelism, set each to `1`.

### 4. The environment

Replace everything between `<V_ENV> = {` and its closing `}` in the new block with a copy of everything between `env_vars = {` and its closing `}` in **the service block**, unchanged. Then, in the copy only:

1. Remove these lines if they are there: `AF_WEB_BASE_PATH`, `AF_WORKER_MODE`, `AF_RUNNER_CLOUD_RUN_JOB`, `AF_RUNNER_MAX`, `AF_SIGNUP_ALLOW`, `AF_BOOTSTRAP_TOKEN`.
2. If there is a line `AF_DB_EMBEDDED`, make its value `"false"`. If there is none, add this line, in alphabetical order with the others:

   ```hcl
       AF_DB_EMBEDDED          = "false"
   ```

Change nothing else. The database lines (`AF_DB_AUTH`, `AF_DB_HOST`, `AF_DB_NAME`, `AF_DB_SCHEMA`, `AF_DB_USER`), the model lines, the GitLab lines and the six proxy lines must be the same in both blocks, character for character:

```sh
grep -n "AF_DB_\|PROXY\|proxy\|VERTEX\|_MODEL\|GITLAB" terraform/agent_factory.tf
```

Expected: each of those names appears twice, with the same right-hand side both times. `AF_DB_USER` must name `module.agent_factory.service_account_email` both times: the runner signs in to the database as the service's account.

If the service block gives the service secrets (an argument with `secret` in its name): copy that argument to the job block too, unchanged, if the job module has an argument of the same kind. If it has none: STOP and tell Igor.

### 5. Let the service run the job

At the end of `terraform/agent_factory.tf`, after an empty line, add:

```hcl
# The service starts one execution of the runner job for each queued task.
resource "google_cloud_run_v2_job_iam_member" "agent_factory_runs_runner" {
  project  = var.project_id
  location = <REGION_EXPRESSION>
  name     = <JOB_NAME_EXPRESSION>
  role     = "roles/run.invoker"
  member   = "serviceAccount:${module.agent_factory.service_account_email}"
}
```

- `<REGION_EXPRESSION>`: the expression the job model block (or the job module) uses for the region or location, for example `var.region`. Find it; do not guess it.
- `<JOB_NAME_EXPRESSION>`: an output of the job module that gives the job's name. Look in `terraform/modules/<JOB_MODULE>/outputs.tf`. If there is one (for example `job_name`), write `module.agent_factory_runner.<that output>`. If there is none, write `"agent-factory-runner"`.

If `TERRAFORM_CODE_STANDARDS.md` says IAM is only given through a module's list of roles (like `iam_roles` in the service block): do not add this resource. Instead add this line to the service block's `iam_roles` list, and say so in your report:

```hcl
    "roles/run.invoker",           # Starts executions of the runner job
```

### 6. Format and check

```sh
terraform -chdir=terraform fmt -recursive
git status --short
git diff --stat
```

Expected: one changed file, `terraform/agent_factory.tf`, with lines added and none removed from the service block.

```sh
git diff | grep "^-" | grep -v "^---"
```

Expected: no output (nothing was removed). If the standards document moved a role into `iam_roles`, that file still shows only added lines.

If `terraform validate` can run on this laptop (the repository's `GEMINI.md` says how), run it and put the output in your report. If it cannot, say so.

### 7. Commit and push the branch

```sh
git add terraform/agent_factory.tf
git commit -m "Agent Factory: a Cloud Run job that runs one task (agent-factory-runner)"
git remote get-url origin
git push -u origin feat/agent-factory-runner
```

Use `<PRODUCT_NAME>` in place of "Agent Factory" in the commit message. Before the push, check that the remote is the `gcp-resources` project. Do not open or merge the merge request unless `GEMINI.md` tells agents to open them: Igor does that.

## Report

Tell Igor:

1. The table of step 2 with your names filled in.
2. The whole new `module "agent_factory_runner"` block and the IAM lines, as committed.
3. The output of the `grep` in step 4.
4. What you did about the image (step 3).
5. The outputs of step 6.
6. Anything where the standards documents won over this file.

Then stop.

## For Igor: after the merge

When the merge request is applied, check in the cloud console that the job `agent-factory-runner` exists, with 2 CPUs, 4 GiB, a task timeout of 4 hours, 0 retries, and the service's service account. Running it by hand once is safe: with nothing in the queue it logs `worker started` with `"mode":"once"`, then `queue empty`, and ends successfully within a minute. That run also proves the job reaches the database.
