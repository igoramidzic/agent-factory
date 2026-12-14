# Task 06: the Cloud Run service, in the `gcp-resources` repository

Read [README.md](README.md) first. Its rules apply to this task, with one change: in this task you work in `<RESOURCES_FOLDER>` (the Terraform repository), not in `<GITLAB_FOLDER>`.

> **Not final.** Two things were not known when this was written: whether the Cloud Run module can keep the CPU on between requests, and how the load balancer routes to a new service. Steps 7 and 8 collect them. Do not start until Igor says: "Task 06 is confirmed."

## Goal

A merge request in the `gcp-resources` repository that adds one Cloud Run service named `agent-factory`, modelled on a service that is already there. You do not apply anything. Igor reviews and merges.

## Before you start

1. Read `<RESOURCES_FOLDER>/GEMINI.md` and `<RESOURCES_FOLDER>/TERRAFORM_CODE_STANDARDS.md`. Where they disagree with this file about style, naming or process, they win. Say so in your report.
2. Ask Igor for:
   - `<MODEL_FILE>`: the `.tf` file of the existing service to copy from (a service that uses the database and reads secrets).
   - `<GITLAB_TOKEN_SECRET>`: the name of the secret that holds the GitLab access token.
   - `<BOOTSTRAP_SECRET>`: the name of the secret that holds the first sign-in token.
   - `<AUTHOR_EMAIL>`: the email address for the factory's commits.

   If a secret does not exist yet, STOP. Requesting a secret is Igor's job; the secrets module's own README says how.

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

Read all of `terraform/<MODEL_FILE>`. Find the one `module` block whose `source` is the Cloud Run service module (the path ends in `cloud_run_service`). This is **the model block**. It starts at `module "<MODEL_NAME>" {` and ends at the closing `}` that is at the start of a line.

In the model block's `env_vars`, find and write down:

- `<DB_NAME>`: the database name. It is a plain string in quotes, on the line whose name ends in `DB_NAME`.
- **the secret form**: how a secret is read. It is the right-hand side of a line that ends in `.secrets["SOME_NAME"]`.
- **the proxy lines**: the six lines named `HTTP_PROXY`, `http_proxy`, `HTTPS_PROXY`, `https_proxy`, `NO_PROXY`, `no_proxy`, with their right-hand sides.
- **the model variables**: the right-hand sides of the lines whose names end in `GEMINI_MODEL` and `GEMINI_LOCATION`.

### 3. Create `terraform/agent_factory.tf`

Start the file with a header comment in the same style as the top of `<MODEL_FILE>`, saying `Application Tier: Agent Factory`.

Copy the model block into it. Copy ONLY that block: not the `locals` block above it, not the resources below it.

### 4. Edit the copy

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
| `startup_probe` → `path`              | `"/healthz"`      |
| `startup_probe` → `port`              | `8080`            |
| `startup_probe` → `failure_threshold` | `30`              |

Replace the whole `iam_roles` list with:

```hcl
  iam_roles = [
    "roles/aiplatform.user",       # Calls the Gemini model on Vertex AI
    "roles/cloudsql.client",       # Connectivity channel to Cloud SQL
    "roles/cloudsql.instanceUser", # Logs in with IAM Database Authentication
  ]
```

Replace everything between `env_vars = {` and its closing `}` with the lines below. Keep them in this order, then align the `=` signs the way the model block does.

```hcl
    AF_AGENT_ENGINE         = "api"
    AF_AUTHOR_MODEL         = "vertex:${<GEMINI_MODEL_VARIABLE>}"
    AF_BOOTSTRAP_TOKEN      = <SECRET_FORM with "<BOOTSTRAP_SECRET>">
    AF_DB_AUTH              = "gcp-iam"
    AF_DB_SCHEMA            = "agent_factory"
    AF_RESOLVER_MODEL       = "vertex:${<GEMINI_MODEL_VARIABLE>}"
    AF_REVIEWER_MODEL       = "vertex:${<GEMINI_MODEL_VARIABLE>}"
    AF_SANDBOX_ENV          = "HTTP_PROXY,HTTPS_PROXY,http_proxy,https_proxy,NO_PROXY,no_proxy"
    AF_SCM_GIT_AUTHOR_EMAIL = "<AUTHOR_EMAIL>"
    AF_SCM_GIT_AUTHOR_NAME  = "Agent Factory"
    DATABASE_URL            = "postgres://${urlencode(replace(module.agent_factory.service_account_email, ".gserviceaccount.com", ""))}@localhost/<DB_NAME>?host=/cloudsql/${module.db.connection_name}"
    GITLAB_TOKEN            = <SECRET_FORM with "<GITLAB_TOKEN_SECRET>">
    GOOGLE_VERTEX_LOCATION  = <GEMINI_LOCATION_VARIABLE>
    GOOGLE_VERTEX_PROJECT   = var.project_id
    LOG_LEVEL               = "info"
    NODE_USE_ENV_PROXY      = "1"
```

Then add the six proxy lines from step 2, unchanged.

How to fill the placeholders:

- `<GEMINI_MODEL_VARIABLE>` and `<GEMINI_LOCATION_VARIABLE>`: the right-hand sides you wrote down in step 2. They look like `var.something`. Inside `"vertex:${...}"` the variable goes between `${` and `}`.
- `<SECRET_FORM with "NAME">`: the secret form from step 2, with the name in the square brackets replaced by `NAME`.
- `<DB_NAME>`: the plain name from step 2, without quotes.
- In the `DATABASE_URL` line, the database module is written `module.db`. If the model block uses a different name before `.connection_name`, use that name.

Do not add any other variable. Do not copy any variable of the model service.

### 5. Let the new service into the database

Open `terraform/db.tf`. Find the list `additional_access_service_accounts`. It already has a line for the model service that ends in `.service_account_email,`. Add one line directly under it:

```hcl
    module.agent_factory.service_account_email,
```

Change nothing else in that file.

### 6. Format and check

```sh
terraform -chdir=terraform fmt
git status --short
git diff --stat
```

Expected: `terraform/agent_factory.tf` is new, `terraform/db.tf` changed by one line. If `fmt` changed any other file, undo that file with `git checkout -- <file>`.

If `terraform` is not installed, skip `fmt` and say so in your report. Do not run `terraform init`, `plan` or `apply`.

### 7. Collect: can the CPU stay on?

The factory's worker runs between requests, so the service needs its CPU always allocated. Run:

```sh
grep -n -E "cpu_idle|cpu_throttling|cpu-throttling|startup_cpu_boost|timeout|ingress|image|execution_environment" terraform/modules/cloud_run_service/*.tf
```

Paste the full output in your report. Do not change the module.

### 8. Collect: how do people reach a service?

```sh
grep -n -E "orchestrator|web|path|host|backend" terraform/ilb.tf terraform/ilb_variables.tf
```

Paste the full output in your report. Do not change those files.

### 9. Commit, push, merge request

```sh
git add terraform/agent_factory.tf terraform/db.tf
git commit -m "feat(agent-factory): add Agent Factory Cloud Run service"
git push -u origin feat/agent-factory-service
```

Use the commit message style that `GEMINI.md` or the recent history (`git log --oneline -10`) shows, if it differs.

Open a merge request to `main` if you have a tool for it. Otherwise give Igor the link that `git push` printed. Do not merge it.

## Report

Tell Igor:

1. The full content of `terraform/agent_factory.tf`.
2. The output of `git diff main -- terraform/db.tf`.
3. The outputs of steps 7 and 8.
4. Which database the service will use (`<DB_NAME>`) and that its tables go in the schema `agent_factory`, so he can confirm sharing that database is acceptable.
5. Anything in `GEMINI.md` or `TERRAFORM_CODE_STANDARDS.md` that this task did not follow.

Then stop.
