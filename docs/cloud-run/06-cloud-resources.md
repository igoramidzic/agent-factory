# Task 06: the Cloud Run service, in the `gcp-resources` repository

Read [README.md](README.md) first. Its rules apply to this task, with one change: in this task you work in `<RESOURCES_FOLDER>` (the Terraform repository), not in `<GITLAB_FOLDER>`.

## Goal

A merge request in the `gcp-resources` repository that:

1. adds one Cloud Run service named `agent-factory`, modelled on a service that is already there;
2. lets that service use the database;
3. gives it an address: a path on the internal load balancer.

You do not apply anything. Igor reviews and merges. Merging is what applies it.

This first version needs **no secrets**. People sign in with their own GitLab access token. Company single sign-on is deferred: do not add any sign-on settings.

## Before you start

1. Read `<RESOURCES_FOLDER>/GEMINI.md` and `<RESOURCES_FOLDER>/TERRAFORM_CODE_STANDARDS.md`. Where they disagree with this file about style, naming or process, they win. Say so in your report.
2. Ask Igor for:
   - `<MODEL_FILE>`: the `.tf` file of the existing service to copy from. It must be a service that uses the database.
   - `<GITLAB_USERNAMES>`: the GitLab usernames of the people who may sign in, lower case, separated by commas, no spaces. Example: `jdoe,asmith`.
   - `<AUTHOR_EMAIL>`: the email address for the factory's commits.

## Steps

All commands run inside `<RESOURCES_FOLDER>`.

### 1. A branch

```sh
git status --short --branch
git pull --ff-only
git checkout -b feat/agent-factory-service
```

Expected before the checkout: branch `main`, no changed files. Never commit on `main` in this repository.

### 2. Read the model

Read all of `terraform/<MODEL_FILE>`. Find the one `module` block whose `source` ends in `cloud_run_service`. This is **the model block**. It starts at `module "<MODEL_NAME>" {` and ends at the closing `}` that is at the start of a line.

In the model block's `env_vars`, find and write down:

- `<DB_NAME>`: the database name. It is a plain string in quotes, on the line whose name ends in `DB_NAME`.
- `<DB_USER_EXPRESSION>`: the whole right-hand side of the line whose name ends in `SQL_USER`. It mentions `service_account_email`.
- `<DB_CONNECTION_EXPRESSION>`: the whole right-hand side of the line whose name ends in `SQL_CONNECTION_NAME`.
- **the proxy lines**: the six lines named `HTTP_PROXY`, `http_proxy`, `HTTPS_PROXY`, `https_proxy`, `NO_PROXY`, `no_proxy`, with their right-hand sides.
- `<GEMINI_MODEL_EXPRESSION>` and `<GEMINI_LOCATION_EXPRESSION>`: the right-hand sides of the lines whose names end in `GEMINI_MODEL` and `GEMINI_LOCATION`. They look like `var.something`.

### 3. Can the Cloud Run module keep the CPU on?

The factory's worker runs between requests, so this service needs its CPU always allocated.

```sh
grep -n "cpu_idle\|cpu-throttling" terraform/modules/cloud_run_service/*.tf
```

- **The output is empty.** Do steps 3a and 3b.
- **The output shows `cpu_idle = var.cpu_idle`.** Someone already did this. Skip to step 4.
- **Anything else.** STOP. Show Igor the output.

#### 3a. A new variable

Open `terraform/modules/cloud_run_service/variables.tf`. Find the block `variable "memory" {`. Directly after its closing `}`, add an empty line and this block:

```hcl
variable "cpu_idle" {
  description = "Whether CPU is allocated only while a request is processed. Null keeps the platform default. False keeps the CPU on between requests, for services that work in the background."
  type        = bool
  default     = null
}
```

#### 3b. Use it

Open `terraform/modules/cloud_run_service/main.tf`. Find the `resources {` block that is inside a `containers {` block. It contains a `limits` argument. Add one line inside `resources {`, after the `limits` argument ends:

```hcl
        cpu_idle = var.cpu_idle
```

Use the same indentation as the `limits` line.

If there is no `resources {` block inside `containers {`, or there is more than one, STOP and show Igor the file.

Because the default is `null`, no existing service changes.

### 4. Create `terraform/agent_factory.tf`

Start the file with a header comment in the same style as the top of `<MODEL_FILE>`, saying `Application Tier: Agent Factory`.

Copy the model block into it. Copy ONLY that block: not the `locals` block above it, not the resources below it.

### 5. Edit the copy

Change the block's first line to:

```hcl
module "agent_factory" {
```

Then change these arguments. Leave every argument that is not in this table exactly as copied.

| Argument                              | New value         |
| ------------------------------------- | ----------------- |
| `service_name`                        | `"agent-factory"` |
| `container_port`                      | `8080`            |
| `cpu`                                 | `"2"`             |
| `memory`                              | `"4Gi"`           |
| `autoscaling` → `min_instances`       | `1`               |
| `autoscaling` → `max_instances`       | `1`               |
| `startup_probe` → `path`              | `"/health"`       |
| `startup_probe` → `port`              | `8080`            |
| `startup_probe` → `failure_threshold` | `30`              |

Add these two arguments on new lines directly under the `memory` line:

```hcl
  cpu_idle = false
  timeout  = "3600s"
```

Replace the whole `iam_roles` list with:

```hcl
  iam_roles = [
    "roles/aiplatform.user",       # Calls the Gemini model on Vertex AI
    "roles/cloudsql.client",       # Connectivity channel to Cloud SQL
    "roles/cloudsql.instanceUser", # Logs in with IAM Database Authentication
  ]
```

Replace everything between `env_vars = {` and its closing `}` with the lines below, then add the six proxy lines from step 2, unchanged.

```hcl
    AF_AGENT_ENGINE         = "api"
    AF_AUTHOR_MODEL         = "vertex:${<GEMINI_MODEL_EXPRESSION>}"
    AF_DB_AUTH              = "gcp-iam"
    AF_DB_HOST              = "/cloudsql/${<DB_CONNECTION_EXPRESSION>}"
    AF_DB_NAME              = "<DB_NAME>"
    AF_DB_SCHEMA            = "agent_factory"
    AF_DB_USER              = <DB_USER_EXPRESSION>
    AF_GITLAB_SIGNIN        = "true"
    AF_RESOLVER_MODEL       = "vertex:${<GEMINI_MODEL_EXPRESSION>}"
    AF_REVIEWER_MODEL       = "vertex:${<GEMINI_MODEL_EXPRESSION>}"
    AF_SANDBOX_ENV          = "HTTP_PROXY,HTTPS_PROXY,http_proxy,https_proxy,NO_PROXY,no_proxy"
    AF_SCM_GIT_AUTHOR_EMAIL = "<AUTHOR_EMAIL>"
    AF_SCM_GIT_AUTHOR_NAME  = "Agent Factory"
    AF_SIGNUP_ALLOW         = "<GITLAB_USERNAMES>"
    AF_WEB_BASE_PATH        = local.agent_factory_root_path
    GOOGLE_VERTEX_LOCATION  = <GEMINI_LOCATION_EXPRESSION>
    GOOGLE_VERTEX_PROJECT   = var.project_id
    LOG_LEVEL               = "info"
```

How to fill the placeholders:

- `<GEMINI_MODEL_EXPRESSION>` inside `"vertex:${...}"`: the expression goes between `${` and `}`. Example: if the expression is `var.abc`, the line ends in `"vertex:${var.abc}"`.
- `<DB_CONNECTION_EXPRESSION>`: the same way, between `${` and `}`.
- `<DB_USER_EXPRESSION>`: copy the whole right-hand side. Then, inside it, change the model's module name to `agent_factory`. Example: `module.<MODEL_NAME>.service_account_email` becomes `module.agent_factory.service_account_email`. Change nothing else in it.
- `<DB_NAME>`: the plain name from step 2.

Do not add any other variable. Do not copy any other variable of the model service. No sign-on variables, no secrets.

### 6. Let the new service into the database

Open `terraform/db.tf`. Find the list `additional_access_service_accounts`. It already has a line for the model service that ends in `.service_account_email,`. Add one line directly under it:

```hcl
    module.agent_factory.service_account_email,
```

Change nothing else in that file.

### 7. Give the service an address

The load balancer sends a path to each service and removes that path before the request arrives.

**7a.** Open `terraform/locals.tf`. Find the line that sets the model service's root path (its name ends in `_root_path`). Add one line directly under it:

```hcl
  agent_factory_root_path = "/agent-factory"
```

**7b.** Open `terraform/ilb.tf`. Inside `path_rules = [`, find the entry for the model service. It is a `{ ... }` block with three lines: `paths`, `cloud_run_service` and `path_prefix_rewrite`. Copy that whole entry, with its closing `},`, and paste the copy directly under it. In the copy only:

- in the `paths` line, change the model's root path name to `agent_factory_root_path`. It appears twice on that line;
- in the `cloud_run_service` line, change the module name to `agent_factory`;
- leave `path_prefix_rewrite = "/"` as it is.

The copy must look like this:

```hcl
        {
          paths               = [local.agent_factory_root_path, "${local.agent_factory_root_path}/*"]
          cloud_run_service   = module.agent_factory.service_name
          path_prefix_rewrite = "/"
        },
```

Change nothing else in that file.

### 8. Format and check

```sh
terraform -chdir=terraform fmt -recursive
git status --short
```

Expected changed files, and no others:

- `terraform/agent_factory.tf` (new)
- `terraform/db.tf`
- `terraform/locals.tf`
- `terraform/ilb.tf`
- `terraform/modules/cloud_run_service/variables.tf` and `main.tf` (only if you did steps 3a and 3b)

If `fmt` changed any other file, undo that file with `git checkout -- <file>`.

If `terraform` is not installed, skip `fmt` and say so in your report. Do not run `terraform init`, `plan` or `apply`.

### 9. Commit, push, merge request

```sh
git add terraform
git status --short
git commit -m "feat(agent-factory): add Agent Factory Cloud Run service"
git push -u origin feat/agent-factory-service
```

Use the commit message style that `GEMINI.md` or the recent history (`git log --oneline -10`) shows, if it differs.

Open a merge request to `main` if you have a tool for it. Otherwise give Igor the link that `git push` printed. Do not merge it.

## Report

Tell Igor:

1. The full content of `terraform/agent_factory.tf`.
2. The output of `git diff main --stat`.
3. The output of `git diff main -- terraform/db.tf terraform/locals.tf terraform/ilb.tf terraform/modules`.
4. Which case step 3 was.
5. Anything in `GEMINI.md` or `TERRAFORM_CODE_STANDARDS.md` that this task did not follow.

Then stop.

## For Igor: before merging

- The merge request's plan should show one new service and its service account, a changed load balancer URL map, and a changed database access list. No existing Cloud Run service should show a change. If one does, the `cpu_idle` edit is the cause: do not merge.
- The service's database user must be allowed to create a schema in the shared database. Until it is, the image uses a database inside the container instead (`AF_DB_EMBEDDED`, task 09), and the `AF_DB_*` settings above wait unused. Once the grant exists, task 09 says how to switch.
- Company single sign-on is deferred. Until then the service is reachable by anyone on the internal network, and only the GitLab usernames in `AF_SIGNUP_ALLOW` can sign in.
