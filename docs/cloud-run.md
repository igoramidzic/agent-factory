# One container on one port: Cloud Run and the like

Some platforms run one container per service, route one port to it, and give it no way to start another container. The root `Dockerfile` is the factory in that shape:

- the **API** listens on `PORT` (8080) and also serves the **web app** (`AF_WEB_DIR`);
- the **worker** runs beside it in the same container (`scripts/start.mjs` starts both and stops both);
- a task's **sandbox is a directory** in that container and its commands are child processes of the worker (`AF_SANDBOX_PROVIDER=process`, `packages/sandbox-process`);
- the **agent** is a CLI installed in the image (`AF_AGENT_ENGINE=cli`);
- state is in **PostgreSQL**, outside the container, as always.

## What you give up

With the container adapter every task gets a machine of its own, and nothing that can push or read the database is ever inside it. Here there is one machine:

- **The service's container is the only boundary.** Commands get a clean environment, not the worker's, so no secret reaches them by inheritance. But the agent and the repository's own scripts run as the same user as the worker, in the same container. Code that goes looking (the worker's `/proc/<pid>/environ`, the platform's metadata server) can find the GitLab token, the database URL and the service account's credentials. Give the service a token and a service account that can do no more than the factory itself should.
- **Tasks share the container**: its CPU and memory, `/tmp`, the home directory, the agent CLI's settings. The image sets `AF_WORKER_CONCURRENCY=1`. Raise it only with the memory to match.
- **A restart loses what is in flight.** The filesystem is memory and goes with the instance. Tasks that were running go back in the queue and start again; repository mirrors are fetched again.
- **The repository does not choose its environment**, as with every CLI-engine setup: whatever toolchains a repository needs have to be in the image. See [what tasks can use](#what-tasks-can-use).

If the platform can run containers or pods for you (a VM with Podman, GKE), use those adapters instead.

The service does not have to be the machine tasks run on. With [runners](runners.md), it only starts a job for each task, with CPUs and memory of its own, and can be small.

## What the platform has to provide

| Setting               | Value                                                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kind                  | A **service**, not a job: it listens on a port and never finishes                                                                                                                               |
| Container port        | `8080`                                                                                                                                                                                          |
| CPU allocation        | **Always allocated** (Cloud Run: "instance-based billing", annotation `run.googleapis.com/cpu-throttling: "false"`). The worker works when no request is open; throttled, it stalls             |
| Instances             | Minimum **1**, maximum **1**. Each instance has its own worker and its own files; more than one is untested here                                                                                |
| CPU and memory        | 2 CPUs and 4 GiB to start (1 CPU and 1 GiB with [runners](runners.md)). The repository checkout, its dependencies and `/tmp` all count as memory                                                |
| Request timeout       | The maximum (Cloud Run: 3600 s). The web app holds event streams open and reconnects when one is cut                                                                                            |
| Execution environment | Second generation on Cloud Run: full Linux, which agent CLIs and toolchains expect                                                                                                              |
| Health check          | `GET /health` answers `{"ok":true}`                                                                                                                                                             |
| Stop                  | `SIGTERM`, then at least 60 s: the worker hands its tasks back before it exits                                                                                                                  |
| Database              | None while `AF_DB_EMBEDDED` is on (the image's default; see below). Otherwise PostgreSQL 15 or newer, reached with a direct session (not a transaction-mode pooler: the API uses LISTEN/NOTIFY) |
| Outbound network      | The code host, the model API, and the package registries your repositories install from                                                                                                         |

Allow enough request concurrency for one open task stream per signed-in browser tab, one additional event stream per open task detail or log view, and regular API requests. For example, 100 tabs with 30 detail pages use 130 simultaneous streams before ordinary requests. Forward `/v1/tasks/stream` without buffering, just like the per-task event stream.

## What tasks can use

Tasks run inside this container, so they have the tools of the root `Dockerfile` and no others:

- Node.js with npm, Python 3 with pip, venv and pytest, git, a C and C++ toolchain, `curl`, `jq`, `ripgrep`, `zip` and `unzip`;
- Go and stable Rust with Cargo, rustup, rustfmt and Clippy. The build downloads Go from `go.dev` and Rust from `sh.rustup.rs` and `static.rust-lang.org`.
- the .NET 10 SDK by default. Set `DOTNET_CHANNELS="8.0 10.0"` at build time if tasks also need the .NET 8 SDK or runtime preinstalled. The SDK a `global.json` pins is added during the task if it is missing and Microsoft's download address can be reached.

The build asks for each of them the way a task does, and fails if one is missing. The image's size costs no startup time and no memory on Cloud Run; a tool installed during a task costs both. So a tool that several repositories need belongs in the `Dockerfile`.

`mise` is not installed, so version files such as `.nvmrc` and `.python-version` are not followed here: every repository gets the image's version.

To reduce memory pressure during Kaniko snapshots, the image builds the web app and removes its dependencies in the same step. It retains the static files, production dependencies for the API and worker, and `tsx` to start them. A Vite chunk-size warning concerns browser downloads. If a build exits with 137 and `OOMKilled` during the subsequent snapshot, check the build container’s memory limit separately from the service and runner limits.

Where the build cannot reach Microsoft, set `DOTNET_INSTALL_URL` and `DOTNET_FEED` to mirrors, or `DOTNET_CHANNELS` to nothing for an image without .NET (`SITE 5` in the `Dockerfile`).

## A database inside the container

With `AF_DB_EMBEDDED=true`, which the image sets, `scripts/start.mjs` starts a PostgreSQL server inside the container before the API and the worker, empty, on `127.0.0.1`, with a password made up at every start. Both programs use it; `DATABASE_URL` and the `AF_DB_*` settings are ignored, and the log says so in a line that starts with `[start] AF_DB_EMBEDDED`.

It is for the time before the deployment's own database can be used:

- **Everything is lost when the container stops**: accounts, tasks, transcripts, repositories added in the web app. People sign in again after every deploy or restart. Branches and merge requests already pushed to GitLab stay.
- **One instance only.** A second instance would have a database of its own. Keep the maximum at 1.
- The data is in `AF_DATA_DIR`, which on Cloud Run is memory: it counts against the instance's memory.

To use the real database, set `AF_DB_EMBEDDED` to `false` on the platform, next to the `DATABASE_URL` or `AF_DB_*` settings, and redeploy. Nothing carries over from the embedded one.

## Environment

The image sets the ones in the first table. The platform sets the rest; the ones marked secret belong in its secret store.

Set by the image (change only with a reason):

| Variable                | Value                           |
| ----------------------- | ------------------------------- |
| `AF_API_HOST`           | `0.0.0.0`                       |
| `AF_AUTH_PROVIDER`      | `token`                         |
| `AF_AGENT_ENGINE`       | `cli`                           |
| `AF_AGENT_CLI`          | `antigravity`                   |
| `AF_SANDBOX_PROVIDER`   | `process`                       |
| `AF_WEB_DIR`            | `apps/web/dist`                 |
| `AF_DATA_DIR`           | `/tmp/agent-factory`            |
| `AF_CONFIG_PATH`        | `deploy/cloud-run/factory.yaml` |
| `AF_WORKER_CONCURRENCY` | `1`                             |
| `AF_DB_EMBEDDED`        | `true`                          |

Set by the platform:

| Variable                                                                                                     | Secret | Value                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                                                                                               | yes    | `postgres://user:password@host:5432/database`                                                                                                                                                                                                                                  |
| `AF_DB_AUTH`                                                                                                 | no     | `gcp-iam` for Cloud SQL IAM database authentication: no password anywhere. `DATABASE_URL` is then `postgres://<IAM user>@localhost/<database>?host=/cloudsql/<connection name>`, the IAM user being the service account's address without `.gserviceaccount.com`, URL-encoded  |
| `AF_DB_SCHEMA`                                                                                               | no     | A schema for the factory's tables, when the database is shared with other applications. Created on first start if the user may                                                                                                                                                 |
| `AF_DB_HOST`, `AF_DB_USER`, `AF_DB_NAME`                                                                     | no     | With `gcp-iam`, the same three parts given one by one instead of in `DATABASE_URL`: the socket directory `/cloudsql/<connection name>`, the IAM user, the database                                                                                                             |
| `GITLAB_TOKEN`                                                                                               | yes    | Without GitLab sign-in: an access token with the `api` scope and the Developer role on the projects in the catalog. A project or group token keeps it apart from any person                                                                                                    |
| `AF_SCM_GITLAB_URL`                                                                                          | no     | The GitLab instance, e.g. `https://gitlab.example.com`                                                                                                                                                                                                                         |
| `AF_BOOTSTRAP_TOKEN`                                                                                         | yes    | `<email>:<token>`. Registers that API token when the API starts, because nobody can run `pnpm admin token create` in a managed service. See below                                                                                                                              |
| `AF_GITLAB_SIGNIN`, `AF_SIGNUP_ALLOW`                                                                        | no     | `true`, and the GitLab usernames who may sign up: people sign in with a GitLab access token of their own, and `GITLAB_TOKEN` and `AF_BOOTSTRAP_TOKEN` are then not needed. See below                                                                                           |
| `AF_WEB_BASE_PATH`                                                                                           | no     | The path the service is reached under, e.g. `/agent-factory`, when a load balancer gives it a path prefix and strips it again                                                                                                                                                  |
| `AF_AGENT_ENV`                                                                                               | no     | What the agent CLI needs to reach its model. With Google Cloud credentials: `AGY_ADC_AUTH=true,GOOGLE_CLOUD_QUOTA_PROJECT=<project>,GOOGLE_CLOUD_LOCATION=<region>`                                                                                                            |
| `AF_AGENT_MODEL`                                                                                             | no     | The model the CLI is asked for. Empty: its own default                                                                                                                                                                                                                         |
| `AF_AGENT_ENGINE`, `AF_AUTHOR_MODEL`, `AF_REVIEWER_MODEL`, `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` | no     | Instead of an agent CLI: `AF_AGENT_ENGINE=api` and `vertex:<model>` names run the model loop in the worker against Vertex AI, authenticated as the service account. Nothing to install in the image (`AGENT_INSTALL=true`), and no model credential near the repository's code |
| `AF_SCM_GIT_AUTHOR_NAME`, `AF_SCM_GIT_AUTHOR_EMAIL`                                                          | no     | Who the factory's commits are by. The container has no git identity of its own                                                                                                                                                                                                 |

Everything else in `.env.local.example` applies as it does on a laptop.

## Signing in

Two ways, and a deployment can use both.

**With a GitLab access token** (`AF_GITLAB_SIGNIN=true`). A person pastes a GitLab token of their own (`api` scope) into the sign-in page, or runs `af login --url <address> --token <it>`. The API asks GitLab whose token it is, and gives back a factory token for that person. The GitLab token is kept, encrypted, with their account, and is what the factory uses for them: to list the projects they can pick for a task, and in the worker to clone, push and open merge requests for their tasks, which are therefore theirs on GitLab. Signing in again replaces it. Who may sign up is `AF_SIGNUP` and `AF_SIGNUP_ALLOW`, by GitLab username.

This needs no secret at all. The encryption key is `AF_SECRET_KEY`; without one the API makes a key and keeps it in its own database, and says so in its log at every start. People's tokens are then only as private as that database: fine where the database is the factory's own and nobody else can read its schema, not fine otherwise.

**With an API token from the operator.** People paste an API token into the same field.

The first token comes from `AF_BOOTSTRAP_TOKEN`. Make one up as `af_` followed by at least 21 random letters and digits:

```sh
node -e 'console.log("af_" + require("node:crypto").randomBytes(32).toString("base64url"))'
```

Store `you@example.com:af_...` as the secret. When the API starts it registers the token for that person, creating them as an admin if the catalog does not list them. The token is stored hashed; the secret is the only copy. To replace it, change the secret and restart (the old one keeps working until it is revoked with `pnpm admin token revoke`, where the database can be reached).

More people: list them under `users:` in the catalog. Each of them still needs a token, and for now the only way to make one without database access is this variable, which holds one. With `AF_GITLAB_SIGNIN` people sign in with GitLab instead.

## The catalog

`deploy/cloud-run/factory.yaml`, in the deployment's own copy of the repository (start from `deploy/cloud-run/factory.example.yaml`). It is copied into the image, and the API loads it at every start. Changing who or what is in it is a commit and a deploy.

## What has been run

- The sandbox adapter passes the same contract suite as the container adapter (`AF_TEST_SANDBOX_PROCESS=1 pnpm --filter @af/sandbox-process test`), on macOS.
- `scripts/start.mjs` was run against a local PostgreSQL with token auth: migrations, the bootstrap token, the web app and the API on one port, a clean stop on `SIGTERM`.
- `AF_DB_SCHEMA` was run against a local PostgreSQL. `AF_DB_AUTH=gcp-iam` and the `vertex` provider have only been run against stand-ins for Google's services.
- GitLab sign-in was run against a stand-in for GitLab (and refused, as it should be, by gitlab.com for a made-up token). The web app was run under a path prefix. A task with a person's own GitLab token has not been run.
- Not yet run: the image on Cloud Run, a task through this adapter on Cloud Run, Cloud SQL IAM sign-in and Vertex AI with a real service account.
