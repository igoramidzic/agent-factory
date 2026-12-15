# Task 03: the Cloud Run job, in the `gcp-resources` repository

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply, with one change: in this task you work in `<RESOURCES_FOLDER>` (the Terraform repository), not in `<GITLAB_FOLDER>`.

## Goal

A merge request in the `gcp-resources` repository that adds, all in `terraform/agent_factory.tf`:

1. one Cloud Run **job** named `<JOB_NAME>`, which runs as the service's own service account and reaches the same Cloud SQL database;
2. the permission for the service to start that job.

It changes **nothing** in the service block and **nothing** under `terraform/modules/`. After it is applied the job exists and nothing starts it. You do not apply anything: Igor reviews and merges.

## Why the job is not made with the job module

Task 01 found that `<JOB_MODULE>` always creates a new service account for its job and cannot mount the Cloud SQL connection. The runner must be the **same** database user as the service, or it could not read the service's tables. Changing the module would touch the other jobs that use it. So this task copies the module's job resource into `agent_factory.tf` and fills it in by hand.

Do not edit any file under `terraform/modules/`. Do not add a `module` block for the job.

## Before you start

1. Read `<RESOURCES_FOLDER>/GEMINI.md` and `<RESOURCES_FOLDER>/TERRAFORM_CODE_STANDARDS.md`. Where they disagree with this file about style or naming, they win; say so in your report. If they **forbid** a `google_cloud_run_v2_job` resource outside a module: STOP and tell Igor exactly that sentence of the standards.
2. Ask Igor for `<JOB_MODULE>`, `<SERVICE_MODULE>` and `<JOB_MODEL_FILE>` if his message did not give them.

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

### 2. Read four things

1. All of `terraform/agent_factory.tf`. The block `module "agent_factory" {` is **the service block**.
2. All of `terraform/modules/<JOB_MODULE>/main.tf` and `variables.tf`. In `main.tf`, the block that starts with `resource "google_cloud_run_v2_job"` is **the module's job resource**.
3. All of `terraform/modules/<SERVICE_MODULE>/main.tf`. Find the two places with `cloudsql` or `cloud_sql_instance` in them: one `volumes` block (or `dynamic "volumes"`) and one `volume_mounts` block (or `dynamic "volume_mounts"`). These are **the Cloud SQL blocks**.
4. In `<JOB_MODEL_FILE>`, the resource `google_cloud_run_v2_job_iam_member`. This is **the permission model**.

If the job module's `main.tf` has more than one `google_cloud_run_v2_job` resource, or none: STOP and show Igor the lines `grep -n "^resource" terraform/modules/<JOB_MODULE>/main.tf` prints.

### 3. The runner's environment

At the end of `terraform/agent_factory.tf`, after an empty line, add:

```hcl
# -----------------------------------------------------------------------------
# The runner: a Cloud Run job that runs one task of the factory and exits.
# The service starts one execution of it for each queued task.
# -----------------------------------------------------------------------------

locals {
  agent_factory_runner_env = {
  }
}
```

Between the inner `{` and `}`, paste a copy of every line between `env_vars = {` and its closing `}` in **the service block**, unchanged. Then, in the copy only:

1. Remove these lines if they are there: `AF_WEB_BASE_PATH`, `AF_WORKER_MODE`, `AF_RUNNER_CLOUD_RUN_JOB`, `AF_RUNNER_MAX`, `AF_SIGNUP_ALLOW`, `AF_BOOTSTRAP_TOKEN`.
2. Add these two lines, in alphabetical order with the others. If `AF_DB_EMBEDDED` is already there, make its value `"false"` instead of adding it.

   ```hcl
       AF_DB_EMBEDDED  = "false"
       AF_START_ROLES  = "runner"
   ```

`AF_START_ROLES = "runner"` is what makes this container a runner: the image's normal command reads it. The job gets no `command` and no `args`.

Change nothing else in the copy. Check:

```sh
grep -n "AF_DB_\|PROXY\|proxy\|VERTEX\|_MODEL\|GITLAB" terraform/agent_factory.tf
```

Expected: each of those names appears twice, with the same right-hand side both times, except `AF_DB_EMBEDDED`. `AF_DB_USER` must name `module.agent_factory.service_account_email` both times.

### 4. Copy the module's job resource

Below the `locals` block, after an empty line, paste a copy of **the module's job resource**: from its line `resource "google_cloud_run_v2_job"` to its closing `}`. Copy ONLY that resource.

Change its first line to:

```hcl
resource "google_cloud_run_v2_job" "agent_factory_runner" {
```

Now replace every `var.<name>` in the copy, using this table. The left column is the variable's name in the module.

| In the copy              | Replace with                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `var.project_id`         | `var.project_id` (no change)                                                                                                                                 |
| `var.region`             | `var.region` (no change)                                                                                                                                     |
| `var.job_name`           | `"<JOB_NAME>"`                                                                                                                                               |
| `var.image`              | The default of `image` in the module's `variables.tf`, as a quoted string. It is a stand-in; agent-factory-runner's task 04 points the job at its real image |
| `var.cpu`                | `"2"`                                                                                                                                                        |
| `var.memory`             | `"4Gi"`                                                                                                                                                      |
| `var.env_vars`           | `local.agent_factory_runner_env`                                                                                                                             |
| `var.secrets`            | See "Secrets" below                                                                                                                                          |
| `var.secret_volumes`     | The default of `secret_volumes` in the module's `variables.tf`                                                                                               |
| `var.vpc_connector`      | What the service block passes for its VPC connector (its argument with `vpc_connector` in the name)                                                          |
| `var.vpc_egress`         | What the service block passes for egress, if it has such an argument. Otherwise the default of `vpc_egress` in the job module                                |
| `var.max_retries`        | `0`                                                                                                                                                          |
| `var.timeout`            | `"14400s"` (4 hours). If the default of `timeout` in `variables.tf` is a plain number, write `14400`                                                         |
| `var.task_count`         | `1`                                                                                                                                                          |
| `var.parallelism`        | `1`                                                                                                                                                          |
| The line with `var.args` | Delete the whole line (or the whole `dynamic "args"` block, if that is how it is written)                                                                    |
| The service account      | The line that starts with `service_account =` becomes `service_account = module.agent_factory.service_account_email`                                         |
| `depends_on` in the copy | Remove entries that name a resource inside the module (they do not exist here). If the list becomes empty, delete the `depends_on` line                      |

Keep the `lifecycle { ignore_changes = [...] }` block exactly as copied. It is what keeps Terraform from putting the stand-in image back.

**Secrets.** Look at how the service block passes secrets (an argument with `secret` in its name).

- The service block passes no secrets: replace `var.secrets` with the default of `secrets` in the job module's `variables.tf`.
- It passes secrets, and the `secrets` variable has the same `type` in `terraform/modules/<SERVICE_MODULE>/variables.tf` and in `terraform/modules/<JOB_MODULE>/variables.tf`: replace `var.secrets` with exactly the expression the service block passes.
- It passes secrets and the two types differ: STOP. Show Igor both `variable "secrets"` blocks.

The service's service account can already read those secrets, so no new secret permission is needed.

Then check that nothing from the module is left:

```sh
grep -n "var\.\|google_service_account\|each\.\|count\." terraform/agent_factory.tf
```

Look only at the lines inside the new resource. Allowed there: `var.project_id`, `var.region`, any `var.` name that the service block also uses, and `each.` or `.value` / `.key` inside a `dynamic` block that was copied whole. If anything else is left (for example `var.schedule`, `var.cloud_run_api_id`, `google_service_account.`), STOP and show Igor those lines. Do not invent a replacement.

### 5. Add the Cloud SQL connection

The job must reach the database the same way the service does: through a folder `/cloudsql`.

In the new resource, find the inner `template {` block (the one inside `template {`; it holds `containers {`).

1. Copy the `volumes` Cloud SQL block from the service module into that inner `template` block, next to `containers {`, not inside it.
2. Copy the `volume_mounts` Cloud SQL block from the service module into the `containers {` block.
3. In both copies, replace `var.cloud_sql_instances` with exactly what the service block passes for `cloud_sql_instances`. If the copied blocks are `dynamic` blocks, keep them `dynamic`.

The result must have this shape (names and `dynamic` wrapping may differ from the service module's; the nesting may not):

```hcl
  template {
    template {
      service_account = module.agent_factory.service_account_email
      timeout         = "14400s"
      max_retries     = 0

      containers {
        image = "..."
        # resources, env ...

        volume_mounts {
          name       = "cloudsql"
          mount_path = "/cloudsql"
        }
      }

      volumes {
        name = "cloudsql"
        cloud_sql_instance {
          instances = [module.db.connection_name]
        }
      }

      # vpc_access ...
    }
  }
```

The `name` of the volume and of the mount must be the same word. The mount path must be `/cloudsql`.

If the service module has no Cloud SQL blocks that you can find: STOP and show Igor the output of `grep -n -i "sql" terraform/modules/<SERVICE_MODULE>/main.tf`.

### 6. Let the service start the job

Below the new resource, after an empty line, add:

```hcl
# The service starts executions of the runner job.
resource "google_cloud_run_v2_job_iam_member" "agent_factory_runs_runner" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.agent_factory_runner.name
  role     = "roles/run.jobsExecutor"
  member   = "serviceAccount:${module.agent_factory.service_account_email}"
}
```

Compare it with **the permission model**: it must have the same arguments in the same style, with only `name` and `member` pointing at our job and our service.

### 7. Format and check

```sh
terraform -chdir=terraform fmt -recursive
git status --short
git diff --stat
git diff | grep "^-" | grep -v "^---"
```

Expected: one changed file, `terraform/agent_factory.tf`. The last command prints nothing: no line was removed and the service block is untouched.

```sh
git diff --stat -- terraform/modules
```

Expected: no output.

If `terraform validate` can run on this laptop (the repository's `GEMINI.md` says how), run it and put the output in your report. If it cannot, say so.

### 8. Commit and push the branch

```sh
git add terraform/agent_factory.tf
git commit -m "Agent Factory: a Cloud Run job that runs one task (<JOB_NAME>)"
git remote get-url origin
git push -u origin feat/agent-factory-runner
```

Use `<PRODUCT_NAME>` in place of "Agent Factory" in the commit message. Before the push, check that the remote is the `gcp-resources` project. Do not open or merge the merge request unless `GEMINI.md` tells agents to open them: Igor does that.

## Report

Tell Igor:

1. Everything you added to `terraform/agent_factory.tf`, as committed.
2. The module's job resource as it was before you changed the copy, so the two can be compared.
3. The output of the `grep` in step 3 and of the `grep` in step 4.
4. What you did about secrets (step 4), and which of the three cases it was.
5. The outputs of step 7.
6. Anything where the standards documents won over this file.

Then stop.

## For Igor: after the merge

In the merge request's plan, expect exactly two resources to add (the job and the IAM member) and nothing to change or destroy.

When it is applied, check in the cloud console that the job `<JOB_NAME>` exists, with 2 CPUs, 4 GiB, a task timeout of 4 hours, 0 retries, the service's service account, and the Cloud SQL connection.

Running it by hand only works when the job has the real image. That is the last task of the agent-factory-runner repository, `docs/04-first-deploy.md`, and the next thing to do is the first one there.
