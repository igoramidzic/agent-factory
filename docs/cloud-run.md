# One container on one port: Cloud Run and the like

For a separate Cloud Run Job with isolated command templates and optional cross-job reuse, see [saved environments](saved-environments.md). That configuration requires the Cloud Run sandbox preview and a compatible job definition.

Some platforms run one container per service, route one port to it, and give it no way to start another container. The root `Dockerfile` is the factory in that shape:

- the **API** listens on `PORT` (8080) and also serves the **web app** (`AF_WEB_DIR`);
- the **worker** runs beside it in the same container (`scripts/start.mjs` starts both and stops both);
- a task's **sandbox is a directory** in that container and its commands are child processes of the worker (`AF_SANDBOX_PROVIDER=process`, `packages/sandbox-process`);
- the **agent** runs [embedded Pi](pi-sdk.md) in the worker;
- state is in **PostgreSQL**, outside the container, as always.

**For a worker running beside the API, leave private commands, editing and publication off.** If a dispatcher already starts separate GitLab jobs, see [GitLab draft jobs](#gitlab-draft-jobs). The process sandbox shares the worker identity. An execution-enabled worker requires an isolated command boundary such as Docker, Podman or a configured Cloud Run sandbox template. The API handles read-only chat without a runner. For GitLab, keep GitHub disabled. Apply migrations through [0033](../packages/db/migrations/0033_workspace_route.sql), upgrade all queue readers, and keep private execution off until a compatible isolated runner, trusted offline image, authenticated runner calls and GitLab read access are available. Never mount a host runtime socket or job credentials into a command box. The [runner contract](runners.md#private-command-execution) has local and simulated remote coverage. Live Cloud Run and company overrides remain unverified.

Before any private publication pilot, follow the [runner rollout](runners.md#publishing-private-drafts). The API, dispatcher, job image and any company queue readers must agree on publication routing and lease checks. The GitLab path requires the standard HTTPS transport, a writable account and the enabled connector. Keep GitHub disabled. Existing process-based jobs cannot provide this isolation.

Production drafts with shell access require a separate isolated worker with a trusted offline Node 24 image. Upgrade all readers with the flags off. A compatible runner and service both advertise support in the [runner protocol](runners.md#reconstructing-private-drafts). Check response limits for two complete deltas plus operation metadata. Keep GitLab authorization scoped to the requester. Never enable a GitHub CLI connector here. Drain in-flight operations before disabling capable workers. Retain the schema and draft-aware service readers for existing chats.

## GitLab draft jobs

An existing dispatcher and one-shot Cloud Run job can save private GitLab edits and open ready merge requests without a sandbox template, extra job or cache bucket. The job replays edits against GitLab trees and blobs. Publication uses a temporary bare Git repository. Chat cannot run setup, builds, tests or arbitrary commands. Keep the existing trust restrictions for legacy background tasks, which can still run repository code with the worker identity.

1. Pause intake and drain pending commands, publications and warm reservations before changing modes. Upgrade the API, web, dispatcher and job to the same release with the feature disabled. Apply the normal migrations. This mode adds no database migration.
2. Keep the existing job name, authenticated storage connection, instance URL, network, proxies and certificates. The service runs with `AF_WORKER_MODE=dispatch` and `AF_RUNNER=cloud-run-job`. The job runs with `AF_START_ROLES=runner` (worker mode `once`). Each job exits after one claim, including legacy tasks. Keep GitLab API and HTTPS Git access available to the job.
3. Configure the job first and the service last. Verify **both** use `AF_AUTH_PROVIDER=token`, `AF_GITLAB_ENABLED=true`, `AF_GITLAB_SIGNIN=true`, `AF_GITHUB_ENABLED=false` and the same HTTPS GitLab instance. Keep `AF_SANDBOX_PROVIDER=process`. Use these settings for draft editing.

   ```dotenv
   AF_GITLAB_DRAFTS_ONLY=true
   AF_CONVERSATION_EXECUTION=false
   AF_CONVERSATION_EDITS=true
   AF_CONVERSATION_PUBLICATION=false
   ```

4. Verify `GET /v1/catalog` returns `editingAvailable: true` with `executionAvailable` absent. Start a new chat in an approved writable GitLab project. Request a small README edit and inspect Changes. Expect `chat.edit: true`, `chat.execute: false`, no chat checks and no branch push. A second edit should retain the first change. Confirm a request to run a command starts no command.
5. For merge requests, verify write access, a configured Git author and the default HTTPS Git transport. Leave `AF_SCM_GITLAB_GIT_URL_TEMPLATE` unset. Set `AF_SCM_GITLAB_MODE=read-write` and `AF_CONVERSATION_PUBLICATION=true` on the job and then the service. Review the impact of write mode on any legacy tasks before enabling it. Verify `publicationAvailable: true` and `draft.publishable: true`. Inspect the diff and target first. Choose **Create MR** only for an authorized test change. Verify one branch and one ready MR linked in Changes without a second confirmation. Check the project's CI separately.
6. For rollback, pause intake, reconcile uncertain writes, drain the queue, and disable publication on the service then the job. Disable edits and the draft mode together on both. Keep command execution off. Existing drafts stay in the database.

## Temporary dev shell commands

Only for a trusted dev deployment. Follow the [Hydrogen settings and smoke test](hydrogen/README.md#enable-shell-commands-in-dev). The exception requires `AF_DEPLOYMENT_ENV=dev`, personal GitLab sign-in, an allowlist of users and a one-shot job using the authenticated runner API. Keep the standard HTTPS Git transport and leave review fixes off. Set the same `AF_DEV_PROCESS_COMMAND_REPOS` value on the API and job.

- `gitlab:readable` lets the requester run commands in any GitLab project they can read, including read-only, public and internal projects. The worker rechecks personal access to the pinned commit. Project visibility alone is insufficient. This setting grants no edit or MR permissions.
- A comma-separated list of exact paths such as `team/app,team/api` limits commands to listed projects that the catalog marks writable. Do not mix the two forms. Omit the setting to disable the process exception. Explicit offline environments always exclude dev commands.

- The job runs a single claim and exits. A command gets the pinned snapshot and current draft, temporary home and temporary directory. Only explicit catalog setup runs automatically. Use the job image's tools and preinstalled dependencies. Per-project images, automatic test services, environment preparation and warm copies are unavailable. Shell writes disappear on exit. Use the edit tool to save changes.
- The process runs as the worker. A clean command environment and job shutdown cannot prevent access to files, network services or the [job service identity](https://docs.cloud.google.com/run/docs/securing/service-identity) during execution. Restrict access to trusted developers, projects and dependencies. Review the actual identity's permissions before enabling commands.
- On the job, omit database connection settings, bootstrap tokens, application secrets, shared credentials, model API keys, credential files, `AF_SANDBOX_FILES` and `AF_SANDBOX_ENV`. Cloud Run supplies `CLOUD_RUN_JOB` and `CLOUD_RUN_EXECUTION`. Use workload identity. Verify access to the API, GitLab and required model endpoints. The API keeps its existing database and application secrets.
- **Before production**, remove `AF_DEV_PROCESS_COMMAND_REPOS`. Use a verified [Cloud Run sandbox template](saved-environments.md#cloud-run-jobs-pilot) or another approved isolated runner. Keep command execution disabled until isolation is verified. The [GitLab draft job](#gitlab-draft-jobs) remains available without shell access.

## Jira plugin mode

The [Terraform module](../deploy/terraform/jira-plugin/main.tf) maps one variable to the API environment. The resources repository owns the service. Copy the module directory into that configuration, declare the input at the root and merge its output into the existing API environment map. For example, with the module under `modules/jira-plugin` and existing environment values in `local.api_environment`, use `local.api_environment_with_jira` for the service.

```hcl
variable "jira_plugin_mode" {
  type    = string
  default = "cloud"
}

module "jira_plugin" {
  source           = "./modules/jira-plugin"
  jira_plugin_mode = var.jira_plugin_mode
}

locals {
  api_environment_with_jira = merge(local.api_environment, module.jira_plugin.api_environment)
}
```

| Terraform input                 | API environment                                   | Result                                                                                                      |
| ------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `TF_VAR_jira_plugin_mode=demo`  | `AF_JIRA_PLUGIN_MODE=demo`, `AF_JIRA_DEMO=true`   | [Shared CODI board](agent-integrations.md#jira-demo) with local consent. No Atlassian credentials required. |
| `TF_VAR_jira_plugin_mode=cloud` | `AF_JIRA_PLUGIN_MODE=cloud`, `AF_JIRA_DEMO=false` | [Jira Cloud](agent-integrations.md#jira-cloud-plugin) with per-user OAuth. Requires API secret references.  |

Set the value in the deployment’s Terraform inputs and review the plan. Keep credentials outside this module. Apply migrations through `0039_plugin_actions` and keep all API replicas on the same mode. Avoid splitting traffic across modes. Each provider has separate connections. Switching back restores the previous provider’s saved connections. Disconnect in the active mode to clear a connection. Demo data is shared with all signed-in users, so use an isolated test deployment. Direct board commands can queue real tasks.

## Codebase Analyst

This optional chat tool uses a conversational HTTP endpoint. Apply [migration 0037](../packages/db/migrations/0037_analyst_sessions.sql) before starting this version, including when the tool is off. Deploy matching web and API versions. Keep personal GitLab sign-in and its existing restrictions. Existing sessions need a fresh GitLab sign-in to become eligible. The [connection](workspace-chat.md#ask-codebase-analyst) is separate from the primary login.

Configure these values on the API in each deployment. A single destination serves the default environment and all repository and saved-environment chats. Users cannot supply endpoints.

| Setting                                 | Value                                                                                                                                                                                                                |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AF_CODEBASE_ANALYST_URL`               | Approved HTTPS service base with any gateway prefix. The API appends `/chat/stream` unless already present. Omit to disable.                                                                                         |
| `AF_CODEBASE_ANALYST_OIDC_ISSUER`       | HTTPS issuer for the Analyst application.                                                                                                                                                                            |
| `AF_CODEBASE_ANALYST_OIDC_CLIENT_ID`    | Public SPA client with authorization code and PKCE, allowed to request `openid email`.                                                                                                                               |
| `AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI` | Optional exact HTTPS root sign-in redirect already registered for this Okta client. Enables silent sign-in with a manual popup fallback.                                                                             |
| `AF_CODEBASE_ANALYST_SECRET_KEY`        | Stable secret shared by the API replicas. Defaults to an explicitly configured `AF_SECRET_KEY`. Use a dedicated secret if GitLab uses the database key. Changing the GitLab key can invalidate existing credentials. |
| `AF_CODEBASE_ANALYST_TIMEOUT_MS`        | Optional request deadline, 1000–180000 ms, default 60000.                                                                                                                                                            |

Choose one sign-in method per deployment.

- **Existing root sign-in.** When the root SPA and Boxes share an HTTPS origin and are approved to use the same Okta client, set the Analyst issuer and client ID to that SPA’s values. Set `AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI` to its [exact registered root URI](https://support.okta.com/help/s/article/okta-error-400-bad-request-the-redirect-uri-parameter-must-be-a-login-redirect-uri-in-the-client-app-settings), for example `https://app.example.com/`. Preserve the trailing slash if registered. Keep `AF_WEB_BASE_PATH` set to the Boxes path. Sign in at the root, open Boxes and sign in with GitLab. If Analyst is disconnected, Boxes tries a single silent authorization in a hidden iframe with `prompt=none`. The API exchanges the one-time code returned via [Okta web messaging](https://developer.okta.com/docs/api/openapi/okta-oauth/oauth/customas) using PKCE. Chat stays usable. Boxes never reads the root application’s token store. No change to the root SPA or callback list is needed.
- **Dedicated redirect.** Leave the root URI unset and register the full Boxes base URL including the trailing slash. For example, `AF_WEB_BASE_PATH=/workspace` with an ingress that strips the prefix uses `https://app.example.com/workspace/`. To switch later, enable the new redirect before removing the root setting and reconnect from Account.

The shared sign-in requires a public client that supports authorization code with S256 PKCE and Okta web messaging. An expired provider session, [blocked iframe cookies](https://github.com/okta/okta-auth-js#third-party-cookies), a framing restriction or a timeout can prevent silent sign-in. Only then does **Account → Connect Codebase Analyst** appear. Selecting it opens a popup where Okta can request interaction. The authorization endpoint must share the configured issuer’s origin. Check popup blockers and browser opener policies if the window closes without connecting. If the client or deployment blocks the flow, use the dedicated redirect once registered.

Leave the primary `AF_OIDC_*` settings unset for personal GitLab sign-in. The API checks the ID token and matches a verified email to the signed-in account. If necessary, it requests UserInfo for the same subject. The API keeps the access and ID tokens encrypted for that login, checks the earlier expiry and clears them on logout. After expiry, reopening Boxes retries shared sign-in. Dedicated redirect users can reconnect from Account. No refresh token is requested.

Use a destination approved to receive both tokens and the question. Confirm that the service accepts the client and token audience, enforces the requester's repository access during retrieval, and permits sending results to the selected chat models. Check proxy, TLS and ingress rules before enabling. For Node 24 deployments that require an outbound proxy, configure `NODE_USE_ENV_PROXY=1`, `HTTPS_PROXY` and `NO_PROXY` on the API. The API sends `Authorization: Bearer <access-token>` and `X-ID-Token: <id-token>` with `{"message":"<question>","history":[]}`. It follows no redirects and never substitutes a factory, GitLab or shared service token. Keep the credential settings out of worker jobs, sandbox variables and browser builds.

The [stream reader](../apps/api/src/analyst-stream.ts) expects `text/event-stream`. It accepts assistant text deltas such as `data: {"type":"delta","content":"..."}`, a final answer, `[DONE]` or clean EOF after a complete event. It ignores step and reasoning events. Verify the actual event shapes against [the fixtures](../apps/api/test/analyst-stream.test.ts) before rollout. Limits are 1 MiB of stream data and 16 KiB of answer text. An unavailable or incompatible service leaves the other chat tools usable. Raw results remain transient model context. The final answer can include findings and is stored in private chat history.

## Read-only GitLab reviews

[Reviews](workspace-api.md#private-gitlab-reviews) is off by default. Apply migrations through [0033](../packages/db/migrations/0033_workspace_route.sql) before starting this version, including with Reviews off. The conversation service looks up the protected turn when claiming work and writing answers. Upgrade all API replicas and queue readers with the flag off before enabling any replica. An older service cannot distinguish a review from a normal coding turn. Preserve the existing runner protocol and GitHub-disabled cloud profile.

Set `AF_GITLAB_ENABLED=true`, `AF_GITLAB_SIGNIN=true` and `AF_AUTH_PROVIDER=token`. Configure the canonical HTTPS instance including any installation path in `AF_SCM_GITLAB_URL`. Only then enable `AF_GITLAB_REVIEWS=true` on the API. Read-only SCM mode works. A shared service token or OIDC login alone cannot establish personal access. The API needs personal read access to the account, projects, merge requests, diff versions and discussions. Approvals may be unavailable. Readers can inspect projects outside the selected catalog. Check any stricter project policy before rollout. Review prompts send bounded excerpts to the configured author model. Keep execution, editing and publication off on process deployments.

For rollback, turn off `AF_GITLAB_REVIEWS` across the service. Keep the migration and compatible conversation readers in place. They fail any remaining review claim without using coding tools. Review content stays in PostgreSQL and becomes readable again only after re-enabling the capability and rechecking personal access. Do not downgrade to a service that ignores review turns. No live Cloud Run or enterprise identity check has been performed.

### Optional review actions

Upgrade all services that claim turns together. Older conversation readers do not understand plan approvals, attached context or selected evidence. Drain or exclude them before accepting new turns. The following API switches default to false. Keep them independent and preserve the personal sign-in requirement.

- [CI status and filtered excerpts](workspace-ci.md) use `AF_GITLAB_CI` and `AF_GITLAB_CI_TRACES`. Enabling traces also allows selected excerpts to reach the configured model for diagnosis. Check data policy first.
- [Personal discussion actions](workspace-discussions.md) require `AF_GITLAB_DISCUSSIONS`, read-write SCM mode and write eligibility for that project. They run in the API. Leave them off for read-only deployments.
- [Fix in chat](workspace-api.md#fix-in-chat) needs `AF_GITLAB_REVIEW_FIXES` and isolated edit runners. **Keep it off on process-based deployments.**

For rollback, disable affected actions first, reconcile previously submitted discussion receipts and pending publications, then disable Reviews if needed. Keep compatible readers and the additive schema. See the [workspace rollout](workspace-v1.md#8-roll-out-and-verify).

## What you give up

With the container adapter every task gets a machine of its own, and nothing that can push or read the database is ever inside it. Here there is one machine:

- **The service's container is the only boundary.** Commands get a clean environment, not the worker's, so no secret reaches them by inheritance. But the agent and the repository's own scripts run as the same user as the worker, in the same container. Code that goes looking (the worker's `/proc/<pid>/environ`, the platform's metadata server) can find the GitLab token, the database URL and the service account's credentials. Give the service a token and a service account that can do no more than the factory itself should.
- **Tasks share the container**: its CPU and memory, `/tmp`, the home directory. The image sets `AF_WORKER_CONCURRENCY=1`. Raise it only with the memory to match.
- **A restart loses what is in flight.** The filesystem is memory and goes with the instance. Tasks that were running go back in the queue and start again; repository mirrors are fetched again.
- **The repository does not choose its environment** with the process provider. Whatever toolchains a repository needs have to be in the image. See [what tasks can use](#what-tasks-can-use).

If the platform can run containers or pods for you (a VM with Podman, GKE), use those adapters instead.

The service does not have to be the machine tasks run on. With [runners](runners.md), it only starts a job for each task, with CPUs and memory of its own, and can be small.

## What the platform has to provide

| Setting               | Value                                                                                                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kind                  | A **service**, not a job: it listens on a port and never finishes                                                                                                                   |
| Container port        | `8080`                                                                                                                                                                              |
| CPU allocation        | **Always allocated** (Cloud Run: "instance-based billing", annotation `run.googleapis.com/cpu-throttling: "false"`). The worker works when no request is open; throttled, it stalls |
| Instances             | Minimum **1**, maximum **1**. Each instance has its own worker and its own files; more than one is untested here                                                                    |
| CPU and memory        | 2 CPUs and 4 GiB to start (1 CPU and 1 GiB with [runners](runners.md)). The repository checkout, its dependencies and `/tmp` all count as memory                                    |
| Request timeout       | The maximum (Cloud Run: 3600 s). The web app holds event streams open and reconnects when one is cut                                                                                |
| Execution environment | Second generation on Cloud Run: full Linux, for the repository toolchains                                                                                                           |
| Health check          | `GET /health` answers `{"ok":true}`                                                                                                                                                 |
| Stop                  | `SIGTERM`, then at least 60 s: the worker hands its tasks back before it exits                                                                                                      |
| Database              | PostgreSQL 15 or newer, reached with a direct session (not a transaction-mode pooler: the API uses LISTEN/NOTIFY)                                                                   |
| Outbound network      | The code host, the model API, and the package registries your repositories install from                                                                                             |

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

## Database

Configure an external PostgreSQL database before starting the service. For Cloud SQL, use the connection settings below and give the service access to the instance. The API applies migrations before the worker starts. Restarting the container leaves saved state in PostgreSQL.

For [separate runners](runners.md#runner-storage), use the same database and schema or let runners access storage through the authenticated service API.

## Environment

The image sets the ones in the first table. The platform sets the rest; the ones marked secret belong in its secret store.

Set by the image (change only with a reason):

| Variable                | Value                           |
| ----------------------- | ------------------------------- |
| `AF_API_HOST`           | `0.0.0.0`                       |
| `AF_AUTH_PROVIDER`      | `token`                         |
| `AF_SANDBOX_PROVIDER`   | `process`                       |
| `AF_WEB_DIR`            | `apps/web/dist`                 |
| `AF_DATA_DIR`           | `/tmp/agent-factory`            |
| `AF_CONFIG_PATH`        | `deploy/cloud-run/factory.yaml` |
| `AF_WORKER_CONCURRENCY` | `1`                             |

Set by the platform:

The API generates [titles](runners.md#task-titles-during-startup) using the chat model for chats and the team's author model for background tasks by default. Give the service identity access to those providers. An `AF_TITLE_MODEL` override receives opening prompts from both workflows. Choose an approved model or set it to `off` to skip the request.

| Variable                                                                                  | Secret | Value                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                            | yes    | `postgres://user:password@host:5432/database`                                                                                                                                                                                                                                 |
| `AF_DB_AUTH`                                                                              | no     | `gcp-iam` for Cloud SQL IAM database authentication: no password anywhere. `DATABASE_URL` is then `postgres://<IAM user>@localhost/<database>?host=/cloudsql/<connection name>`, the IAM user being the service account's address without `.gserviceaccount.com`, URL-encoded |
| `AF_DB_SCHEMA`                                                                            | no     | A schema for the factory's tables, when the database is shared with other applications. Created on first start if the user may                                                                                                                                                |
| `AF_DB_HOST`, `AF_DB_USER`, `AF_DB_NAME`                                                  | no     | With `gcp-iam`, the same three parts given one by one instead of in `DATABASE_URL`: the socket directory `/cloudsql/<connection name>`, the IAM user, the database                                                                                                            |
| `GITLAB_TOKEN`                                                                            | yes    | Without GitLab sign-in: an access token with the `api` scope and the Developer role on the projects in the catalog. A project or group token keeps it apart from any person                                                                                                   |
| `AF_SCM_GITLAB_URL`                                                                       | no     | The GitLab instance, e.g. `https://gitlab.example.com`                                                                                                                                                                                                                        |
| `AF_BOOTSTRAP_TOKEN`                                                                      | yes    | `<email>:<token>`. Registers that API token when the API starts, because nobody can run `pnpm admin token create` in a managed service. See below                                                                                                                             |
| `AF_GITLAB_SIGNIN`, `AF_SIGNUP_ALLOW`                                                     | no     | `true`, and the GitLab usernames who may sign up: people sign in with a GitLab access token of their own, and `GITLAB_TOKEN` and `AF_BOOTSTRAP_TOKEN` are then not needed. See below                                                                                          |
| `AF_WEB_BASE_PATH`                                                                        | no     | The path the service is reached under, e.g. `/agent-factory`, when a load balancer gives it a path prefix and strips it again                                                                                                                                                 |
| `AF_AUTHOR_MODEL`, `AF_REVIEWER_MODEL`, `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` | no     | The worker needs model access. For Vertex, set the approved project, location and `vertex:<model>` IDs. Authorize the worker identity.                                                                                                                                        |
| `AF_SCM_GIT_AUTHOR_NAME`, `AF_SCM_GIT_AUTHOR_EMAIL`                                       | no     | Who the factory's commits are by. The container has no git identity of its own                                                                                                                                                                                                |

Remove retired settings and credential mounts when upgrading. See [migration and isolation](pi-sdk.md#security-boundaries).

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
