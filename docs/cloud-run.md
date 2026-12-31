# Deploying on Cloud Run

The [root Dockerfile](../Dockerfile) builds one service. It serves the API and the web app on `PORT`, runs the agent ([Pi](pi-sdk.md)), reads repositories, runs chat commands and publishes changes. PostgreSQL holds everything that has to last. Other platforms that run one long-lived container work the same way.

## What the platform has to provide

| Setting               | Value                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kind                  | Long-lived HTTP service                                                                                                                                               |
| Container port        | `8080`                                                                                                                                                                |
| CPU allocation        | Always allocated, because chat work continues after a request ends                                                                                                    |
| Instances             | Start with one always-running instance. Checkouts belong to one instance.                                                                                             |
| CPU and memory        | Start with two CPUs and 4 GiB and measure. Size for concurrent model turns, dependency installs, workspaces and temporary files. Sandbox workspaces need more memory. |
| Request timeout       | The maximum (Cloud Run: 3600 s). The web app holds event streams open and reconnects when one is cut.                                                                 |
| Execution environment | Second generation on Cloud Run: full Linux, for the repository toolchains                                                                                             |
| Health check          | `GET /health` answers `{"ok":true}`                                                                                                                                   |
| Stop                  | Time to shut down on `SIGTERM`. Check unfinished publications after an interruption.                                                                                  |
| Database              | PostgreSQL 15 or newer, reached with a direct session. A transaction-mode pooler does not work, because the API uses LISTEN/NOTIFY.                                   |
| Outbound network      | The code host, the model API and the package registries your repositories install from                                                                                |

Allow one open stream per signed-in browser tab, one more per open chat, and regular requests. 100 tabs with 30 open chats use 130 streams. Forward `/v1/tasks/stream` and the per-chat event stream without buffering.

After a rollout, make sure that no earlier revision keeps running. A revision without traffic still takes chat work from the shared database.

## Database

Configure PostgreSQL before starting the service. For Cloud SQL, use the connection settings below and grant the service access to the instance. The API applies [migrations](../packages/db/migrations) and loads the catalog when it starts. With `AF_AUTO_MIGRATE=false` it does neither: run `pnpm admin migrate` and `pnpm admin sync` before each release.

## Environment

Set by the image. Change these only with a reason.

| Variable              | Value                           |
| --------------------- | ------------------------------- |
| `AF_API_HOST`         | `0.0.0.0`                       |
| `AF_AUTH_PROVIDER`    | `token`                         |
| `AF_SANDBOX_PROVIDER` | `process`                       |
| `AF_WEB_DIR`          | `apps/web/dist`                 |
| `AF_DATA_DIR`         | `/tmp/agent-factory`            |
| `AF_CONFIG_PATH`      | `deploy/cloud-run/factory.yaml` |

Set by the platform. Secrets belong in its secret store.

| Variable                                                             | Secret | Value                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                       | yes    | `postgres://user:password@host:5432/database`                                                                                                                                                                                                                                                             |
| `AF_DB_AUTH`                                                         | no     | `gcp-iam` for Cloud SQL IAM database authentication, without a password. `DATABASE_URL` is then `postgres://<IAM user>@localhost/<database>?host=/cloudsql/<connection name>`. The IAM user is the service account's address, URL-encoded, without `.gserviceaccount.com`.                                |
| `AF_DB_HOST`, `AF_DB_USER`, `AF_DB_NAME`                             | no     | With `gcp-iam`, the same three parts one by one instead of in `DATABASE_URL`: the socket directory `/cloudsql/<connection name>`, the IAM user and the database                                                                                                                                           |
| `AF_DB_SCHEMA`                                                       | no     | A schema for the factory's tables, in a database shared with other applications. Created on first start if the user may                                                                                                                                                                                   |
| `AF_SCM_GITLAB_URL`                                                  | no     | The GitLab instance, such as `https://gitlab.example.com`                                                                                                                                                                                                                                                 |
| `AF_SCM_GITLAB_GROUPS`                                               | no     | Only list GitLab projects under these groups, subgroups included: comma-separated full paths. Unset lists every visible project. Saved and catalog projects stay listed, and GitLab permissions still decide access                                                                                       |
| `GITLAB_TOKEN`                                                       | yes    | Only where people have no GitLab account of their own [here](#signing-in): an access token with the `api` scope and the Developer role on the projects. A project or group token keeps it apart from any person                                                                                           |
| `AF_SECRET_KEY`                                                      | yes    | Encrypts people's GitLab and Jira tokens. Any long random string that stays the same                                                                                                                                                                                                                      |
| `AF_AUTHOR_MODEL`, `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` | no     | [Model access](pi-sdk.md#configure-the-service). For Vertex, authorize the service identity                                                                                                                                                                                                               |
| `AF_SCM_GIT_AUTHOR_NAME`, `AF_SCM_GIT_AUTHOR_EMAIL`                  | no     | Who the factory's commits are by. The container has no Git identity of its own                                                                                                                                                                                                                            |
| `AF_WEB_BASE_PATH`                                                   | no     | The path the service is reached under, such as `/agent-factory`, when a load balancer adds a prefix and strips it again                                                                                                                                                                                   |
| `AF_ADMIN_ENABLED`                                                   | no     | `true` serves the [admin app](admin.md#in-a-deployment) under `/admin`, after the base path. Everyone who is signed in can open it                                                                                                                                                                        |
| `AF_START_ROLES`                                                     | no     | What runs in the container. `auto-review` after `api` adds [auto review](auto-review.md#run-it-beside-the-chats), and `chat-evaluator` the [evaluator of the chats](chat-evaluator.md#in-a-deployment) in a test environment, as in `api,auto-review,chat-evaluator`. Unset or `api` runs the chats alone |
| `AF_CODEBASE_INDEX_JOB`                                              | no     | The job of the codebase index, as `projects/<project>/locations/<region>/jobs/<name>`. Lets the admin app [start it and reset the index](admin.md#on-cloud-run), for which this service’s account needs a role on the job                                                                                 |

The [chat settings](workspace-chat.md#choose-the-deployment-settings) decide what a chat can do. The service refuses to start with a setting that was retired.

## The catalog

`deploy/cloud-run/factory.yaml`, in the deployment's own copy of the repository, lists teams, repositories and people. Start from [the example](../deploy/cloud-run/factory.example.yaml). It is copied into the image and loaded at every start, so a change to it is a commit and a deploy.

## Signing in

People sign in with a company identity provider, and [connect GitLab](#gitlab-as-a-plugin) once they need it. Without a provider, they can sign in with GitLab instead. The API does not start with both. Tokens from the operator work beside either.

Turning a way to sign in off does not sign anyone out. The tokens it handed out work until `pnpm admin token revoke <email>`.

Who may sign up without being in the catalog is `AF_SIGNUP` (`allowlist` or `open`) and `AF_SIGNUP_ALLOW`: GitLab usernames, or email addresses with an identity provider.

**With a company identity provider** (OpenID Connect, such as Okta). The provider only says who someone is, and people are matched by email address.

- Register a single-page application with authorization code and PKCE, and the web app's address with a trailing slash as its redirect URI. Set `AF_OIDC_ISSUER`, exactly as its tokens name it, and `AF_OIDC_CLIENT_ID`. The web app then sends people there and back by itself. If you cannot register anything, see [below](#use-the-okta-application-of-the-main-site).
- `AF_OIDC_ALLOWED_GROUPS` admits only members of these groups, from the ID token's `groups` claim. Leave it empty to use `AF_SIGNUP`.

**With GitLab** (`AF_GITLAB_SIGNIN=true`), where there is no such provider. The account that people sign in with is also the one their chats use, as with [the plugin](#gitlab-as-a-plugin), and GitLab is then not listed under **Plugins**. `af login --url <address> --token <token>` takes a GitLab access token.

Without `AF_SECRET_KEY`, the API keeps the encryption key in its own database and says so at every start. People's tokens are then only as private as that database.

**With an API token from the operator.** People paste it into the same field. `pnpm admin token create <email>` makes one. Where nobody can run that, the first token comes from `AF_BOOTSTRAP_TOKEN`. Make it up as `af_` followed by at least 21 random letters and digits:

```sh
node -e 'console.log("af_" + require("node:crypto").randomBytes(32).toString("base64url"))'
```

Store `you@example.com:af_...` as the secret. The API registers the token when it starts and makes that person an admin if the catalog does not list them. To replace it, change the secret and restart. The old one works until `pnpm admin token revoke`.

### Use the Okta application of the main site

This is for an app under a path of a site that has an Okta application already, such as `https://app.example.com/boxes/`, when only an address of that site is registered, such as `https://app.example.com/login/callback`, and nobody can add an address. Set the issuer and the client ID of that application, and:

```dotenv
AF_OIDC_REDIRECT_URI=https://app.example.com/login/callback
```

Okta then gives its answer straight to this app's page, by [web messaging](https://developer.okta.com/docs/api/openapi/okta-oauth/oauth/customas), and never loads the registered address. The main site does not see it and needs no change.

- **With a session at Okta,** such as from the main site, opening this app signs people in without a click. It asks in a hidden frame.
- **Otherwise** they choose **Sign in**, and Okta opens in a small window. This also happens where the browser [blocks Okta's cookies in frames](https://github.com/okta/okta-auth-js#third-party-cookies), so for sign-in without a click Okta should be on the same domain as the site, such as `login.example.com`.

It has these conditions:

- Both apps share the exact HTTPS origin. Another subdomain does not work.
- The Okta application is public: it uses PKCE and has no secret.
- The value is the registered address to the letter, with its path and with a trailing slash only if it is registered with one. It has no query.
- `AF_WEB_BASE_PATH` is the path of this app.
- The people who may use this app are assigned to that Okta application.

If you can add an address to the application, add `https://app.example.com/boxes/` and leave `AF_OIDC_REDIRECT_URI` unset. The page itself then goes to Okta and back, which needs neither a frame nor a window. Do the same once this app takes the place of the main site.

### GitLab as a plugin

Once signed in, people connect their own GitLab account under **Settings → Plugins**, or from a chat whose request needs it. The factory then uses that account for them: to list projects, read code, push and open requests, which are therefore theirs on GitLab. Without it, chats work and have no access to GitLab.

This is on by default, unless `GITLAB_TOKEN` is set or people sign in with GitLab. Set `AF_GITLAB_PLUGIN` to decide it yourself.

- People connect on GitLab's own page, so it needs an application there. Register one with the `api` scope, not confidential, and the web app's address with a trailing slash as its redirect URI. Put its ID in `AF_GITLAB_OAUTH_CLIENT_ID`. Without it nobody can connect GitLab, and the API says so when it starts.
- The plugin takes no access tokens. An account that was connected with one before keeps working until the token runs out or the person disconnects it.
- With `AF_GITLAB_PLUGIN=false`, `GITLAB_TOKEN` does all GitLab work, and everyone who signs in can use any project that token reaches. If both are set, a shared token never stands in for a missing account.

**Changing from GitLab sign-in.** Replace `AF_GITLAB_SIGNIN=true` with `AF_GITLAB_PLUGIN=true` and set the provider. The application in GitLab stays as it is. People whose email address is the same at both keep their chats, and their GitLab account stays connected. Someone with another address there starts as a new person. `AF_SIGNUP_ALLOW` then takes email addresses, no longer GitLab usernames.

## GitLab drafts and publication

Use `AF_PROFILE=cloud`, `AF_GITLAB_ENABLED=true` and `AF_GITHUB_ENABLED=false`.

**Check write access explicitly.** `AF_SCM_GITLAB_MODE` defaults to `read-write`: a chat can then push a branch and open a ready merge request where the signed-in person may. Set `read-only` to disable that. Leave `AF_SCM_GITLAB_GIT_URL_TEMPLATE` unset, because merge requests need GitLab's own API. Editing needs no shell: the service builds the commit from the saved draft in a temporary bare repository. See [how publishing starts](workspace-chat.md#publish-deliberately).

`AF_CHAT_WEB` lets chats read public web pages and is on by default. Behind a proxy it stays off unless `AF_CHAT_WEB_PROXY=true`, which leaves the final decision on reachable sites to the proxy.

## Temporary dev shell commands

**Keep the process shell off in production.** It is off by default. On a trusted development deployment only, these settings allow commands inside the service container.

```dotenv
AF_DEPLOYMENT_ENV=dev
AF_SANDBOX_PROVIDER=process
AF_CHAT_SHELL=true
AF_CHAT_WORKSPACES=2
AF_CHAT_WORKSPACE_IDLE_MINUTES=15
```

Repository setup, dependencies and the agent's commands share the service's filesystem, credentials, network and cloud identity. A separate home and temporary directory do not isolate a process. Restrict the service to trusted developers, code and dependencies, and keep production credentials and data out of it. Commands can also run on repositories where edits are forbidden.

For isolated commands, use [Cloud Run sandboxes](#isolated-shell-commands-with-cloud-run-sandboxes), or the container provider on a platform with an approved runtime.

## Isolated shell commands with Cloud Run sandboxes

[Cloud Run sandboxes](https://docs.cloud.google.com/run/docs/code-execution) start containers inside a running instance. With `AF_SANDBOX_PROVIDER=cloud-run`, each chat's workspace is one sandbox started from a [sandbox template](https://docs.cloud.google.com/run/docs/configuring/services/sandboxes). Commands, setup scripts and dependencies run there instead of in the service container. The feature is in Preview under Google's Pre-GA terms. Its command line can change, and Google states no limits or regions.

**What Google documents about the boundary.** A sandbox receives none of the service's environment variables and cannot call the metadata server, so it has no service identity. It runs from the template's image and has no network by default. Sandboxes are isolated from each other and from the parent container.

**What the documentation leaves open.** Verify these on your own deployment before relying on them.

- Whether the metadata server stays blocked once outbound network is allowed.
- Which isolation technology separates a sandbox from the instance.
- Any limit on lifetime, sandbox count, memory or the size of the writable layer.

### Set up the service

1. Choose the images.
   - The simplest is the service's own image from the root [`Dockerfile`](../Dockerfile) as a single template. It has all the toolchains, and also the application source, which chats can then read.
   - Or build the five [toolchain images](../deploy/profiles/Containerfile) and a universal one, such as [the sandbox image](../deploy/sandbox/Containerfile), and push them to a registry the service can pull from.

   Every image needs `bash`, `git`, Node, `pgrep` and `setsid`. Its user should be able to write to `/workspace`, directly or with passwordless `sudo`. Otherwise the workspace is `/tmp/af-workspace`. The image's own start command never runs.

2. Enable the sandbox launcher on the API container: `sandboxLauncher: true` in service YAML, `sandbox_launcher = true` in Terraform, or `gcloud beta run services update <SERVICE> --sandbox-launcher`. It needs the `BETA` launch stage.
3. Declare the templates under `spec.template.spec.sandboxes.templates`, each with a `name` and an `image`. For a single template, name it in `AF_SANDBOX_CLOUD_RUN_TEMPLATE`. Otherwise declare all six of these. A chat's [toolchain](environments.md#how-the-environment-is-chosen) picks one, and a missing template fails its first command.

   | Template                                 | Used for                                                                           |
   | ---------------------------------------- | ---------------------------------------------------------------------------------- |
   | `node`, `python`, `dotnet`, `rust`, `go` | That toolchain, chosen in the project or detected                                  |
   | `universal`                              | Mixed or unrecognized repositories, and repositories with a catalog `sandboxImage` |

4. Set `AF_SANDBOX_PROVIDER=cloud-run`. Commands are then on by default and need no `AF_DEPLOYMENT_ENV`.

A template holds only what its image holds. Add tools that chats commonly reach for, such as Python, to every image. Put certificates in the images too: `AF_SANDBOX_FILES` and `AF_SANDBOX_VOLUMES` are refused with this provider. `AF_SANDBOX_ENV` still applies to every command.

### Decide on outbound network

Without `AF_SANDBOX_CLOUD_RUN_EGRESS=true` a sandbox has no network. The checkout still works, because the service sends the repository into the sandbox. Dependency installs fail, so tests run only if the template's image already holds their packages. Package managers get offline settings so that an install stops quickly, and the chat is told that the box has no network.

A sandbox with network reaches every address the service can reach, including internal ones on its VPC. There is no per-host allowlist. Restrict what the service itself can reach, or leave network off, where repository code must not reach internal systems.

A sandbox gets no setting of the service by itself. Name the proxy variables in `AF_SANDBOX_ENV` if the service has any: `HTTP_PROXY,HTTPS_PROXY,http_proxy,https_proxy,NO_PROXY,no_proxy`. Add your registry's settings there too, such as `npm_config_registry=<address>`. Never put a token there, because every command can read it. The service logs a warning at startup when boxes have no network or lack its proxy.

#### Packet size

A sandbox's network interface takes 1,500 byte packets, but Cloud Run's route out carries 1,280. Larger ones are lost: short exchanges work, and most TLS connections hang and end in `Connection reset by peer`. [Google lists this as a known issue](https://docs.cloud.google.com/run/docs/known-issues).

The [Dockerfile](../Dockerfile) builds Google's workaround, a small [library](../deploy/sandbox/tcp-mss.c) that caps the packet size of new connections. The service loads it into every box that has network, so the template images need no change. It covers curl, git, Node.js, Python, npm, pnpm and other programs that use the system's C library. It does not cover Go programs, including `go mod download`, or statically linked ones.

### When downloads fail

When setup shows many failed connections, the service checks from inside the box whether that server can be reached. If not, it stops setup and keeps package managers offline in that box until the server answers. It also tries the registries and the proxy named in `AF_SANDBOX_ENV` from the box and from the service, directly and through the proxy. The chat shows the results with its first command, and the service logs `Box and service network compared`. Passwords are left out, but the hosts can be internal.

- **The service connects and the box does not.** The sandbox is the difference. Check [packet size](#packet-size) first: the `packets` step of `Chat box started` must say `limited: true`. Otherwise its `output` says why not.
- **Neither connects.** The network blocks the whole service.
- **Both connect.** The network is open. Look at sign-ins, certificates and `NO_PROXY`.

`connected` and `answered` mean the other side replied, even if it then refused access. An internal registry usually has to be in `NO_PROXY` and `no_proxy`.

### Size the service

Sandboxes share the instance's CPU and memory, and their files live in memory. Each workspace holds a checkout, its installed dependencies and its running command. Raise the memory limit to fit `AF_CHAT_WORKSPACES` workspaces beside the API, or lower that setting. Measure with real repositories.

A chat with several repositories has all of them in its workspace. The checkouts are the small part. In one measurement on December 29, 2026, three repositories took 34 MB and were ready in about two seconds. What setup installs is the large part: about 600 MB for each of the two Node.js monorepos among them, 1.4 GB in all with their package caches. A repository is only set up once a command works in it. So size a workspace for the repositories of one project that people test together, not for all that the project lists.

A sandbox is lost when its instance stops, and the next command rebuilds the workspace from the pinned commit and saved draft.

### Verify on the deployment

Local tests use a stand-in for Google's command line. Check these on a real service.

1. Ask a chat for `node --version`, then a second command. The second reuses the workspace.
2. Ask for `env` and confirm no service setting or secret appears.
3. Ask for `curl -s -m 5 -H "Metadata-Flavor: Google" http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email; echo "exit $?"`. Expect a failure with network off, and repeat with network on if you plan to allow it. A printed service account means the sandbox can obtain the service's credentials. Turn network off again.
4. Ask for a command that exits with status 3 and confirm the chat reports 3.
5. Start a long command and stop it. Confirm the next command starts in a fresh workspace.

**Box failed** means the command never ran. A box that does not start is tried three times, and an idle workspace is removed first to free its memory. Expand the command in the chat for the general cause. The service log has the specific one, in a line that starts with `Chat command`: `failed (infrastructure: create)` is a sandbox that did not start, and `failed (infrastructure: prepare)` a repository that could not be set up in it. A process without boxes leaves commands in the queue for one that has them.

**Logs for boxes.** Search Cloud Logging for `jsonPayload.msg=~"^(Chat (box|command|edit)|Box and service)"`. Entries carry a `severity`, and `chat` and `command` tie them together. They leave out commands, their output and file contents.

- `Chat box started` and `Chat box did not start` cover one attempt each, with its duration, the memory still available to the service and `steps`. The `start` step has the template and what the sandbox program answered. The `prepare` step has the number of tries, whether the box took a command at all (`tookCommands`), the user and home inside it, the folder in use and any error.
- `Chat box setup finished` and `Chat box setup failed` have the setup step reached, its exit code, whether it hit the time limit and the time spent. `unreachable` names a server the box could not connect to. A failed setup does not stop the command. Its output is in the chat, at the top of the first command.
- `Chat command finished` has the outcome, exit code and time spent on each stage. `Chat edit <id> failed` has the stage and the error.

## Development toolchains

The root `Dockerfile` marks what a deployment may have to change with SITE: `BASE_IMAGE` for another registry, and [root certificates](../deploy/cloud-run/certs/README.md) for a network that re-signs TLS. It installs these tools, for the process provider and for sandboxes that use the service's image.

- Node.js with npm and pnpm, Python 3 with pip, venv and pytest, git, a C and C++ toolchain, `curl`, `jq`, `ripgrep`, `zip` and `unzip`.
- Go and stable Rust with Cargo, rustup, rustfmt and Clippy. The build downloads Go from `go.dev` and Rust from `sh.rustup.rs` and `static.rust-lang.org`.
- The .NET 10 SDK. Set `DOTNET_CHANNELS="8.0 10.0"` at build time to add .NET 8. Where the build cannot reach Microsoft, set `DOTNET_INSTALL_URL` and `DOTNET_FEED` to mirrors, or `DOTNET_CHANNELS` to nothing for an image without .NET.

A chat's setup adds the .NET SDK that `global.json` pins and the Rust version that `rust-toolchain.toml` pins. `mise` is not installed, so `.nvmrc`, `.python-version` and similar files have no effect here.

To keep Kaniko builds small, the image builds the web app and removes its dependencies in one step. If a build exits with 137 and `OOMKilled` during the snapshot, raise the build container's memory limit.

## Dictation

`AF_TRANSCRIPTION_MODEL` puts a microphone in the chat box. It is off until set. On Google Cloud use Gemini, which streams text as people talk and removes filler words itself.

```dotenv
AF_TRANSCRIPTION_MODEL=vertex:gemini-transcribe-live-1
AF_TRANSCRIPTION_CLEANUP_MODEL=vertex:<fast approved model>
```

| Setting                          | Effect                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AF_TRANSCRIPTION_MODEL`         | A live model of `vertex`, `google` or `openai`, such as `google:gemini-transcribe-live-1` or `openai:gpt-live-transcribe`. Another kind of model stops the start. |
| `AF_TRANSCRIPTION_LOCATION`      | `us` or `eu`. Vertex AI offers live transcription in these two multi-regions only, not in `global`. Unset, it is `eu` when `GOOGLE_VERTEX_LOCATION` is in Europe. |
| `AF_TRANSCRIPTION_CLEANUP_MODEL` | Optional with Gemini, recommended with OpenAI. Tidies the text, spells coding terms and turns spoken file names into mentions. It is called while people talk.    |

Check these before turning it on.

- **Voices leave the service.** Recordings go to the transcription provider in the chosen location. Get that approved first. The service keeps no audio and logs no text.
- **Inbound WebSocket.** The browser opens `GET /v1/transcription` as a WebSocket. Cloud Run and Google's HTTPS load balancers forward these. Other proxies need the `Upgrade` header passed through. Each dictation counts toward request concurrency while it lasts.
- **Outbound WebSocket.** The service connects to `aiplatform.us.rep.googleapis.com` or `aiplatform.eu.rep.googleapis.com` on port 443. This connection does not use `HTTPS_PROXY`, so the address must be reachable directly.
- **Browser permission.** Browsers offer the microphone over HTTPS only. A proxy that sets a `Permissions-Policy` header must allow `microphone=(self)`.

## Read-only GitLab reviews

[Personal Reviews](gitlab-reviews.md) is off by default. It needs people's own GitLab accounts, from [the plugin](#gitlab-as-a-plugin) or GitLab sign-in, and the canonical HTTPS instance in `AF_SCM_GITLAB_URL`, then `AF_GITLAB_REVIEWS=true`. A shared token cannot establish personal access, so people without an account do not see the page. Reviewers can inspect projects they can access outside the catalog, and asking about a failed job sends a filtered excerpt of its log to the configured model.

`AF_SCM_GITLAB_MODE` decides the rest. With `read-only`, people can read and ask. With `read-write`, they can also reply to and resolve discussions, and [Fix in chat](gitlab-reviews.md#fix-in-chat) can prepare a private edit for a request that a chat published.

To stop new review requests, turn `AF_GITLAB_REVIEWS` off across the service. Check pending discussion replies and publications first.

## Auto review

[Auto review](auto-review.md#deploy-it) comments on new merge requests by itself. It is a second service with an image, an account and settings of its own. It can use the same database, in a schema of its own, and count five connections for each of its processes. The service on this page works without it. Where a second service is not possible yet, `AF_START_ROLES=api,auto-review` [runs it beside the chats](auto-review.md#run-it-beside-the-chats) in this one.

## Codebase index

The [codebase index](codebase-index.md#set-up-the-nightly-job) lets chats find their way through all repositories of a group. A job with an image of its own fills it every night, in a schema of its own in the same database. The service on this page only reads it. Each of its processes holds up to four more connections for that, and until the job has run, chats go on without it. `AF_CODEBASE_INDEX=false` turns it off.

## Braintrust

To record what the agent does, set `AF_BRAINTRUST_PROJECT` and `BRAINTRUST_API_KEY` on each service that should do so, the key from a secret. The service needs outbound access to the API of your data plane. Read [what is sent](braintrust.md#what-is-sent) first.

## Jira plugin mode

`AF_JIRA_PLUGIN_MODE=cloud`, the default, uses [Jira Cloud](agent-integrations.md#jira-cloud-plugin) with per-person OAuth. `demo` uses the [shared sample board](agent-integrations.md#jira-demo) and needs no Atlassian credentials. All signed-in users share it, and a command typed on the board can start a real chat, so use it only on an isolated test deployment.

A [Terraform module](../deploy/terraform/jira-plugin/main.tf) maps one variable to these settings. Copy its directory into the configuration that owns the service and merge its output into the API's environment.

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

Keep credentials outside this module and all replicas on the same mode. Each mode keeps its own connections, so switching back restores them. Disconnect in the active mode to clear one.

## Codebase Analyst

This optional chat tool asks a conversational HTTP service about code across repositories. It needs people to sign in with a company identity provider or GitLab. Its [connection](workspace-chat.md#ask-codebase-analyst) is separate from that, also where both use the same Okta application. One destination serves every chat, and users cannot supply another.

| Setting                                 | Value                                                                                                                                                                                                     |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AF_CODEBASE_ANALYST_URL`               | Approved HTTPS service base with any gateway prefix. The API appends `/chat/stream` unless already present. Omit to disable.                                                                              |
| `AF_CODEBASE_ANALYST_OIDC_ISSUER`       | HTTPS issuer for the Analyst application                                                                                                                                                                  |
| `AF_CODEBASE_ANALYST_OIDC_CLIENT_ID`    | Public SPA client with authorization code and S256 PKCE, allowed to request `openid email`                                                                                                                |
| `AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI` | Optional exact HTTPS redirect URI already registered for this client. Enables silent sign-in with a manual popup as the fallback                                                                          |
| `AF_CODEBASE_ANALYST_SECRET_KEY`        | Stable secret shared by the API replicas. Defaults to `AF_SECRET_KEY` when that is set. Use a separate one if GitLab uses the database key, because changing that key can invalidate existing credentials |
| `AF_CODEBASE_ANALYST_TIMEOUT_MS`        | Optional request deadline, 1000–180000 ms, default 60000                                                                                                                                                  |

Choose one way to connect per deployment.

- **Through the main site's sign-in.** When the root application and this one share an HTTPS origin and may use the same Okta client, use that application's issuer and client ID. Set `AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI` to its [exact registered redirect URI](https://support.okta.com/help/s/article/okta-error-400-bad-request-the-redirect-uri-parameter-must-be-a-login-redirect-uri-in-the-client-app-settings), path and trailing slash included. The issuer's authorization endpoint must be on the issuer's own origin. After people sign in at the root and here, the app tries one silent authorization in a hidden iframe with `prompt=none` and [Okta web messaging](https://developer.okta.com/docs/api/openapi/okta-oauth/oauth/customas). It never reads the root application's tokens, and that application needs no change.
- **With its own redirect.** Leave that setting unset and register this app's full base URL with its trailing slash, such as `https://app.example.com/workspace/` for `AF_WEB_BASE_PATH=/workspace`.

An expired provider session, [blocked iframe cookies](https://github.com/okta/okta-auth-js#third-party-cookies), a framing restriction or a timeout can prevent silent sign-in. **Account → Connect Codebase Analyst** then opens a popup. Check popup blockers and browser opener policies if that window closes without connecting.

The API checks the ID token and matches a verified email to the signed-in account. It keeps the tokens encrypted for that login, until the earlier expiry or sign-out, and requests no refresh token.

**Approve the destination first.** It receives both tokens and the question: `Authorization: Bearer <access-token>`, `X-ID-Token: <id-token>` and `{"message":"<question>","history":[]}`. Confirm that it enforces the person's own repository access and may send results to the chat models. The API follows no redirects and never substitutes a factory, GitLab or shared token. Behind an outbound proxy, set `HTTPS_PROXY` and `NO_PROXY` on the API.

The [stream reader](../apps/api/src/analyst-stream.ts) expects `text/event-stream` with text deltas such as `data: {"type":"delta","content":"..."}`, a final answer, `[DONE]` or a clean end after a complete event. It ignores step and reasoning events. Compare the service's real events with [the fixtures](../apps/api/test/analyst-stream.test.ts) before rollout. Limits are 1 MiB of stream data and 16 KiB of answer text. When the service is unavailable, the other chat tools keep working.

## Deployment verification

Run the [local suites](testing.md), then check the deployment itself. Scripted tests do not show that live Cloud Run, Cloud SQL IAM or Vertex credentials work.

1. Sign in, and open a chat about a repository. Ask a question that needs a file.
2. Ask for a small text edit. Confirm that the change survives a page refresh.
3. With commands off, confirm that none starts. With commands on, run the [sandbox checks](#verify-on-the-deployment).
4. On a disposable project where you may publish, choose **Create MR**. Expect one branch and one ready merge request, and check its CI on GitLab.

Before a release, also go through [what no test chat reaches](chat-evaluator.md#before-a-release): signing in, GitLab and Jira as people use them.
