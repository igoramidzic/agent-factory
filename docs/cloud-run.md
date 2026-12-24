# Deploying the API and web app on Cloud Run

The [root Dockerfile](../Dockerfile) builds a single service. The API serves the web app on `PORT`, runs [Pi](pi-sdk.md), reads repositories, saves private drafts and publishes approved changes. PostgreSQL holds durable state. The service starts with `node scripts/start.mjs`. Leave `AF_START_ROLES` unset or use `api`.

**Upgrading a deployment with workers or Cloud Run Jobs?** [Drain the queue and remove the old roles and settings](runners.md#upgrade-a-running-factory) before switching. Apply all [migrations](../packages/db/migrations). Deploy compatible clients alongside the API.

## GitLab drafts and publication

Use `AF_PROFILE=cloud`, `AF_GITLAB_ENABLED=true` and `AF_GITHUB_ENABLED=false`. Keep the image defaults `AF_AUTH_PROVIDER=token` and `AF_SANDBOX_PROVIDER=process`. The service needs repository access and a Git author identity. Configure [sign-in](#signing-in), the approved HTTPS GitLab instance and repository policies.

**Check write access explicitly.** Set `AF_SCM_GITLAB_MODE=read-only` to disable GitLab publication. The default `read-write` with the standard GitLab transport allows publication for eligible users and projects. Leave `AF_SCM_GITLAB_GIT_URL_TEMPLATE` unset for chat MRs. A private draft works without a shell. The service builds the proposed commit from saved changes in a temporary bare repository. **Create MR** authorizes a push and a ready merge request. [Publication](workspace-api.md#publish-a-private-draft) includes relevant chat checks. Verify CI independently on GitLab.

For a smoke test, open a chat on an authorized fixture. Request a small text edit and confirm the diff survives refreshing the browser. With shell access off, check that no command starts. Only choose **Create MR** on a disposable project where you have permission to publish. Verify one branch and one request.

`AF_CHAT_WEB` defaults to `true`. Disable it when model-selected public URLs are inappropriate. Behind an environment proxy the tool stays off unless `AF_CHAT_WEB_PROXY=true`, which leaves the final decision on reachable sites to the proxy. Other network access, including GitLab, model and package requests, has separate controls.

## Temporary dev shell commands

**Keep the process shell off in production.** It defaults to off. On a trusted development deployment only, the following settings allow commands in the service container.

```dotenv
AF_DEPLOYMENT_ENV=dev
AF_SANDBOX_PROVIDER=process
AF_CHAT_SHELL=true
AF_CHAT_WORKSPACES=2
AF_CHAT_WORKSPACE_IDLE_MINUTES=15
```

Repository setup, dependencies and model-selected commands share the service's filesystem, credentials, network and cloud identity. A separate home and temporary directory do not isolate a process. Restrict the service to trusted developers, code and dependencies and exclude production credentials and data. Commands can also run on readable repositories where edits are forbidden.

Each active workspace uses memory for its checkout and installed dependencies. A restart loses local files. Saved text drafts are restored from PostgreSQL. Remove `AF_CHAT_SHELL` to return to the default. For isolated execution, use [Cloud Run sandboxes](#isolated-shell-commands-with-cloud-run-sandboxes) or the container provider on a platform with an approved runtime.

## Isolated shell commands with Cloud Run sandboxes

[Cloud Run sandboxes](https://docs.cloud.google.com/run/docs/code-execution) start containers inside a running instance. With `AF_SANDBOX_PROVIDER=cloud-run`, each chat's workspace is one sandbox started from a [sandbox template](https://docs.cloud.google.com/run/docs/configuring/services/sandboxes). Commands, setup scripts and dependencies run there instead of in the service container. The feature is in Preview under Google's Pre-GA terms. Its command line can change, and Google states no limits or regions.

**What Google documents about the boundary.** A sandbox receives none of the service's environment variables and cannot call the metadata server, so it has no service identity. A template sandbox runs from the template's image. It has no network by default. Sandboxes are isolated from each other and from the parent container.

**What the documentation leaves open.** Verify these on your own deployment before relying on them.

- Whether the metadata server stays blocked once outbound network is allowed.
- Which isolation technology separates a sandbox from the instance.
- Any limit on lifetime, sandbox count, memory or the size of the writable layer.

### Set up the service

1. Build the five [toolchain images](../deploy/profiles/Containerfile) and a universal image, such as [the sandbox image](../deploy/sandbox/Containerfile), and push them to a registry the service can pull from. Every image needs `bash`, `git`, Node, `ps`, `pgrep` and `setsid`. The service uses Node in each workspace to apply and capture edits. The image's user should be able to write to `/workspace`, directly or with passwordless `sudo`. Otherwise the workspace is `/tmp/af-workspace`. The image's own start command never runs. To avoid building more images, use the service's own image from the root [`Dockerfile`](../Dockerfile) as a single template. It has all the toolchains, and also the application source, which chats can then read.
2. Enable the sandbox launcher on the API container. In service YAML, set `sandboxLauncher: true` on the container. In Terraform, set `sandbox_launcher = true`. Both need the `BETA` launch stage. With `gcloud`, use `gcloud beta run services update <SERVICE> --sandbox-launcher`.
3. Declare six templates under `spec.template.spec.sandboxes.templates`, each with a `name` and an `image`. The names are fixed.

   | Template    | Used for                                                                           |
   | ----------- | ---------------------------------------------------------------------------------- |
   | `node`      | A Node.js toolchain, chosen or detected                                            |
   | `python`    | A Python toolchain, chosen or detected                                             |
   | `dotnet`    | A .NET toolchain, chosen or detected                                               |
   | `rust`      | A Rust toolchain, chosen or detected                                               |
   | `go`        | A Go toolchain, chosen or detected                                                 |
   | `universal` | Mixed or unrecognized repositories, and repositories with a catalog `sandboxImage` |

4. Configure the service.

   ```dotenv
   AF_SANDBOX_PROVIDER=cloud-run
   # AF_SANDBOX_CLOUD_RUN_EGRESS=true
   ```

A chat's toolchain is chosen the [usual way](environments.md#how-the-environment-is-chosen), from the environment or by detection, and starts the template of that name. A missing template fails the chat's first command. To run every chat in one template instead, declare only that template and set `AF_SANDBOX_CLOUD_RUN_TEMPLATE=<TEMPLATE_NAME>`.

A template holds only what its image holds. A Python script fails in `node`, `dotnet`, `rust` or `go` unless those images include Python. Add the tools chats commonly reach for, such as Python, to every image, or choose **Automatic** so mixed repositories get `universal`.

`AF_CHAT_SHELL` defaults to on with this provider and needs no `AF_DEPLOYMENT_ENV`. The first command fails with a message about the sandbox launcher when the `sandbox` program is missing from the container. `AF_SANDBOX_FILES` and `AF_SANDBOX_VOLUMES` are refused. Put certificates and tools in the template's image. `AF_SANDBOX_ENV` still applies to every command.

### Decide on outbound network

Without `AF_SANDBOX_CLOUD_RUN_EGRESS=true` a sandbox has no network. The checkout still works, because the service sends the repository snapshot into the sandbox. Dependency installs and anything else that downloads will fail, so tests run only if the template's image already holds their packages. Commands get offline settings for npm, pnpm, Yarn, pip, uv, Cargo and NuGet, so an install stops quickly instead of retrying for minutes. The chat is told that the box has no network. Name a variable in `AF_SANDBOX_ENV` to replace one of these settings.

With it, name the service's proxy variables in `AF_SANDBOX_ENV` if it has any: `HTTP_PROXY,HTTPS_PROXY,http_proxy,https_proxy,NO_PROXY,no_proxy`. A sandbox gets no other setting of the service. Without them a network that requires the proxy usually resets the connection (`Connection reset by peer`). The service logs a warning at startup when boxes have no network or lack its proxy.

When setup shows many failed connections, the service checks from inside the box whether that server can be reached. If not, it stops setup, tells the chat, and keeps package managers offline in that box until the server answers.

A sandbox with network reaches every address the service can reach, including internal ones on its VPC. There is no per-host allowlist. Restrict what the service itself can reach, or leave network off, where repository code must not reach internal systems.

#### Packet size

A sandbox's network interface takes 1,500 byte packets, but Cloud Run's route out carries 1,280. Larger ones are lost. Short exchanges work, and most TLS connections hang and end in `Connection reset by peer`. [Google lists this as a known issue](https://docs.cloud.google.com/run/docs/known-issues).

The [Dockerfile](../Dockerfile) builds Google's workaround, a small [library](../deploy/sandbox/tcp-mss.c) that caps the packet size of new connections. The service loads it into every box that has network, so the template images need no change. The `packets` step of `Chat box started` says `limited: true` when it is in use. Otherwise its `output` says why not.

It covers curl, git, Node.js, Python, npm, pnpm and other programs that use the system's C library. It does not cover programs that bypass it: Go programs, including `go mod download`, and statically linked ones.

### See whether only boxes are blocked

When setup stops because a box cannot reach its package registry, the app tries the same connections from the box and from the service. It tests the registries and the proxy named in `AF_SANDBOX_ENV`, directly and through the proxy. The chat shows the results with its first command, and the service logs `Box and service network compared`. Passwords are left out, but the hosts can be internal.

- **The service connects and the box does not**: the sandbox is the difference, not the service's network. Check [packet size](#packet-size) first.
- **Neither connects**: the network blocks the whole service.
- **Both connect**: the network is open. Look at sign-ins, certificates and `NO_PROXY`.

`connected` and `answered` mean the other side replied, even if it then refused access.

### Find out why downloads fail

Ask a chat to run exactly this, in a repository without a Node.js project so that no install runs first. It changes nothing. It prints no proxy address, but the registry line can show an internal one.

```bash
for v in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy NO_PROXY no_proxy; do [ -n "${!v}" ] && echo "$v set" || echo "$v missing"; done; u=https://registry.npmjs.org/; echo "npm through the proxy: $(curl -sS -m 10 -o /dev/null -w '%{http_code}' $u 2>&1 | tr '\n' ' ')"; echo "npm directly: $(curl -sS -m 10 -o /dev/null -w '%{http_code}' --noproxy '*' $u 2>&1 | tr '\n' ' ')"; echo "registry in use: $(npm config get registry)"; for f in "$HOME/.npmrc" /home/node/.npmrc; do [ -e "$f" ] && echo "$f exists" || echo "$f missing"; done; echo "user $(id -un 2>/dev/null || id -u), home $HOME"
```

- **`HTTPS_PROXY missing`**: the box does not get the proxy. Check `AF_SANDBOX_ENV` and the proxy variables on the revision that serves traffic.
- **`HTTPS_PROXY set`, and npm through the proxy times out**: the box cannot reach the proxy. Check its address and whether the service's network may connect to it.
- **`HTTPS_PROXY set`, and npm through the proxy is reset or refused**: the proxy most likely does not allow the public registry. Point the box at an internal one.
- **npm through the proxy answers `200`**: downloads work now.

### Find out which addresses a box can reach

Use this when installs fail with an internal registry. Ask a chat to run exactly this. It takes under a minute and changes nothing. It prints internal host names and addresses, so keep the output private. It leaves out any proxy password.

```bash
r=$(npm config get registry); r=${r%/}; h=${r#*://}; h=${h%%/*}; h=${h##*@}; p=${https_proxy:-$HTTPS_PROXY}; p=${p#*://}; p=${p##*@}; p=${p%/}; echo "proxy: ${p:-none}"; echo "no_proxy: ${no_proxy:-$NO_PROXY}"; case $h in *:*) ;; *) h=$h:443;; esac; for a in $h $p; do n=${a%:*}; i=$(getent ahostsv4 "$n" | awk '{print $1}' | sort -u | tr '\n' ' '); if [ -z "$i" ]; then echo "$a: name not found"; elif timeout 8 bash -c "exec 3<>/dev/tcp/$n/${a##*:}" 2>/dev/null; then echo "$a: connects ($i)"; else echo "$a: no connection ($i)"; fi; done; echo "registry as installs use it: $(curl -sS -m 10 -o /dev/null -w '%{http_code}' $r/left-pad 2>&1 | tr '\n' ' ')"; echo "registry without the proxy: $(curl -sS -m 10 -o /dev/null -w '%{http_code}' --noproxy '*' $r/left-pad 2>&1 | tr '\n' ' ')"
```

- **The registry answers `200` only without the proxy**: add its host to `NO_PROXY` and `no_proxy` on the service.
- **The registry answers `200` as installs use it**: the box can download from it now.
- **`no connection` for the registry**: the service's network does not let the box reach it. Compare its VPC settings and firewall rules with a service that can.
- **`name not found`**: the box cannot look up internal names. Check the VPC settings and DNS.
- **`401` or `403`**: the registry wants a sign-in or refuses access. Do not put a token in `AF_SANDBOX_ENV`, because every command in a box can read it.
- **A certificate error**: the workspace image lacks the company certificates.

### Find out which proxy works

Use this when a box cannot reach the registry directly. It sends every request through the proxy, even for hosts in `NO_PROXY`. To try a second proxy as well, put its address between the quotes of `other=""`, such as `other="http://proxy.example.com:80"`. Leave out any password. Ask a chat to run exactly this. It takes about 30 seconds and changes nothing. It prints internal addresses, so keep the output private.

```bash
other=""; r=$(npm config get registry); for p in "${https_proxy:-$HTTPS_PROXY}" "$other"; do [ -n "$p" ] || continue; echo "== through ${p##*@}"; for u in "${r%/}" https://registry.npmjs.org; do echo "$u: $(curl -sS -m 8 -o /dev/null -w '%{http_code}' --noproxy '' -x "$p" "$u/left-pad" 2>&1 | tr '\n' ' ')"; done; done
```

- **`200` only through the second proxy**: use that proxy's address in the proxy variables that boxes get.
- **The internal registry answers `200` through the service's proxy**: remove its host from the `NO_PROXY` and `no_proxy` that boxes get.
- **`401`, `403` or `407`**: something answered, but it wants a sign-in or refuses access.
- **Only timeouts and resets**: the network blocks the box. Ask the network's owners which proxy the service may use.

### Ask for network access

Use this only when [the comparison](#see-whether-only-boxes-are-blocked) shows that the service cannot connect either. If only the box fails, the network is not the cause. Fill in the capitals and send it to the network's owners. Leave out any username or password. Never commit a filled-in copy.

```text
Our Cloud Run service cannot reach the package registry or the proxies, but it reaches GitLab fine. It looks like the registry and proxies are blocked. Can you check the firewall, or point me to who can?

From: Cloud Run service SERVICE, project PROJECT, REGION
VPC connector: CONNECTOR (all traffic goes to the VPC)

What fails:
- REGISTRY_HOST:443 directly: connection reset
- LAPTOP_PROXY: times out
- SERVICE_PROXY: times out

What works:
- GitLab over HTTPS, directly: answers with a 301

What I need: npm installs from REGISTRY_HOST. Can this connector be allowed to reach it on 443? If it should go through a proxy instead, which one, and can the connector be allowed to reach that?

An earlier Cloud Run job of ours could install packages, so something may differ between the two.
Time of a failed attempt: TIME AND TIME ZONE
```

### Size the service

Sandboxes share the instance's CPU and memory, and templates cannot set their own limits. A sandbox's files live in memory. Each workspace holds a checkout, its installed dependencies and its running command. Raise the memory limit to fit `AF_CHAT_WORKSPACES` workspaces beside the API, or lower that setting. Measure with real repositories. Sandboxes belong to one instance and are lost when it stops. The next command rebuilds the workspace from the pinned commit and saved draft.

### Verify on the deployment

Local tests use a stand-in for Google's command line. Check these on a real service.

1. Ask a chat for `node --version`, then a second command. The second reuses the workspace.
2. Ask for `env` and confirm no service setting or secret appears.
3. Ask for `curl -s -m 5 -H "Metadata-Flavor: Google" http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email; echo "exit $?"`. Expect a failure with network off, and repeat with network on if you plan to allow it. A printed service account means the sandbox can obtain the service's credentials. Turn network off again.
4. Ask for a command that exits with status 3 and confirm the chat reports 3.
5. Start a long command and stop it. Confirm the next command starts in a fresh workspace.

**Box failed** means the command never ran. A box that does not start is tried three times, and an idle workspace is removed first to free its memory. Expand the command in the chat for the general cause. The service log has the specific one, in a line that starts with `Chat command`. `failed (infrastructure: create)` is a sandbox that did not start. It says `did not become ready` when the sandbox started but accepted no command within 10 seconds. `failed (infrastructure: prepare)` is a repository that could not be set up in it. A process without boxes leaves commands in the queue for one that has them.

**Logs for boxes.** Search Cloud Logging for `jsonPayload.msg=~"^Chat (box|command|edit)"`. Entries carry a `severity`, and `chat` and `command` tie them together.

- `Chat box started` and `Chat box did not start` cover one attempt each, with its duration, the memory still available to the service and `steps`. The `start` step has the template and what the sandbox program answered. The `prepare` step has the number of tries, whether the box took a command at all (`tookCommands`), the user and home inside it, the folder in use and any error. `firstOutput` appears when the first error differed from the last.
- `Chat box setup finished` and `Chat box setup failed` have the setup step reached, its exit code, whether it hit the time limit and the time spent. `unreachable` names a server the box could not connect to. A failed setup does not stop the command. Its output is in the chat, at the top of the first command.
- `network` on the entries above says whether the box was started with network.
- `Chat command finished` has the outcome, exit code and time spent on each stage.
- `Chat edit <id> failed` has the stage and the error.

These entries leave out commands, their output and file contents. Error text is cleaned of recognized credentials.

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

Use a destination approved to receive both tokens and the question. Confirm that the service accepts the client and token audience, enforces the requester's repository access during retrieval, and permits sending results to the selected chat models. Check proxy, TLS and ingress rules before enabling. For Node 24 deployments that require an outbound proxy, configure `NODE_USE_ENV_PROXY=1`, `HTTPS_PROXY` and `NO_PROXY` on the API. The API sends `Authorization: Bearer <access-token>` and `X-ID-Token: <id-token>` with `{"message":"<question>","history":[]}`. It follows no redirects and never substitutes a factory, GitLab or shared service token. Keep the credential settings out of sandbox variables and browser builds.

The [stream reader](../apps/api/src/analyst-stream.ts) expects `text/event-stream`. It accepts assistant text deltas such as `data: {"type":"delta","content":"..."}`, a final answer, `[DONE]` or clean EOF after a complete event. It ignores step and reasoning events. Verify the actual event shapes against [the fixtures](../apps/api/test/analyst-stream.test.ts) before rollout. Limits are 1 MiB of stream data and 16 KiB of answer text. An unavailable or incompatible service leaves the other chat tools usable. Raw results remain transient model context. The final answer can include findings and is stored in private chat history.

## Read-only GitLab reviews

[Personal Reviews](workspace-api.md#private-gitlab-reviews) defaults to off. Configure `AF_AUTH_PROVIDER=token`, `AF_GITLAB_ENABLED=true`, `AF_GITLAB_SIGNIN=true` and the canonical HTTPS instance in `AF_SCM_GITLAB_URL`. Enable `AF_GITLAB_REVIEWS=true` on compatible replicas. A shared token or OIDC login alone cannot establish personal access.

For read-only review, also set `AF_SCM_GITLAB_MODE=read-only`. Reviewers can inspect accessible projects outside the catalog. Check project policies before rollout. The single review switch includes [CI and trace excerpts](workspace-ci.md). An explicit diagnosis can send filtered evidence to the configured model.

### Optional review actions

- With `AF_SCM_GITLAB_MODE=read-write`, eligible reviewers can [reply to or resolve discussions](workspace-discussions.md) using personal credentials.
- Where GitLab publication is allowed, [Fix in chat](workspace-api.md#fix-in-chat) can prepare a private edit for a linked published chat. This requires a distinct publication action to update the branch.

To stop new review requests, disable `AF_GITLAB_REVIEWS` across the service. Reconcile pending discussion receipts and publications first. Retain the migrations and compatible readers. Review history remains protected in PostgreSQL.

## What the platform has to provide

| Setting               | Value                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kind                  | Long-lived HTTP service                                                                                                                                               |
| Container port        | `8080`                                                                                                                                                                |
| CPU allocation        | Always allocated so conversation work continues after a request ends                                                                                                  |
| Instances             | Start with one always-running instance. Local checkouts belong to one instance.                                                                                       |
| CPU and memory        | Size for model concurrency, dependency installs, workspace count and temporary files. Start with two CPUs and 4 GiB and measure. Sandbox workspaces need more memory. |
| Request timeout       | The maximum (Cloud Run: 3600 s). The web app holds event streams open and reconnects when one is cut                                                                  |
| Execution environment | Second generation on Cloud Run: full Linux, for the repository toolchains                                                                                             |
| Health check          | `GET /health` answers `{"ok":true}`                                                                                                                                   |
| Stop                  | Allow time for the API to shut down on `SIGTERM`. Check unfinished publications after interruption.                                                                   |
| Database              | PostgreSQL 15 or newer, reached with a direct session (not a transaction-mode pooler: the API uses LISTEN/NOTIFY)                                                     |
| Outbound network      | The code host, the model API, and the package registries your repositories install from                                                                               |

Allow enough request concurrency for one open task stream per signed-in browser tab, one additional event stream per open task detail or log view, and regular API requests. For example, 100 tabs with 30 detail pages use 130 simultaneous streams before ordinary requests. Forward `/v1/tasks/stream` without buffering, just like the per-task event stream.

## Development toolchains

When development commands are enabled, the process provider uses the tools installed by the root `Dockerfile`.

- Node.js with npm, Python 3 with pip, venv and pytest, git, a C and C++ toolchain, `curl`, `jq`, `ripgrep`, `zip` and `unzip`;
- Go and stable Rust with Cargo, rustup, rustfmt and Clippy. The build downloads Go from `go.dev` and Rust from `sh.rustup.rs` and `static.rust-lang.org`.
- the .NET 10 SDK by default. Set `DOTNET_CHANNELS="8.0 10.0"` at build time if tasks also need the .NET 8 SDK or runtime preinstalled. The SDK a `global.json` pins is added during the task if it is missing and Microsoft's download address can be reached.

Preinstall frequently used tools during the image build to reduce repeated setup.

`mise` is not installed, so version files such as `.nvmrc` and `.python-version` are not followed here: every repository gets the image's version.

To reduce memory pressure during Kaniko snapshots, the image builds the web app and removes its dependencies in the same step. It retains the static files, production API dependencies and `tsx` to start the service. A Vite chunk-size warning concerns browser downloads. If a build exits with 137 and `OOMKilled` during the subsequent snapshot, check the build container’s memory limit separately from the service limits.

Where the build cannot reach Microsoft, set `DOTNET_INSTALL_URL` and `DOTNET_FEED` to mirrors, or `DOTNET_CHANNELS` to nothing for an image without .NET (`SITE 5` in the `Dockerfile`).

## Database

Configure external PostgreSQL before starting the service. For Cloud SQL, use the connection settings below and grant the service access to the instance. The API applies migrations by default. With `AF_AUTO_MIGRATE=false`, apply them before startup.

## Environment

The image sets the ones in the first table. The platform sets the rest; the ones marked secret belong in its secret store.

Set by the image (change only with a reason):

| Variable              | Value                           |
| --------------------- | ------------------------------- |
| `AF_API_HOST`         | `0.0.0.0`                       |
| `AF_AUTH_PROVIDER`    | `token`                         |
| `AF_SANDBOX_PROVIDER` | `process`                       |
| `AF_WEB_DIR`          | `apps/web/dist`                 |
| `AF_DATA_DIR`         | `/tmp/agent-factory`            |
| `AF_CONFIG_PATH`      | `deploy/cloud-run/factory.yaml` |

Set by the platform:

The API generates [chat titles](runners.md#task-titles-during-startup) using the opening model by default. Choose an approved `AF_TITLE_MODEL` or set it to `off` to skip the extra request.

| Variable                                                             | Secret | Value                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                       | yes    | `postgres://user:password@host:5432/database`                                                                                                                                                                                                                                 |
| `AF_DB_AUTH`                                                         | no     | `gcp-iam` for Cloud SQL IAM database authentication: no password anywhere. `DATABASE_URL` is then `postgres://<IAM user>@localhost/<database>?host=/cloudsql/<connection name>`, the IAM user being the service account's address without `.gserviceaccount.com`, URL-encoded |
| `AF_DB_SCHEMA`                                                       | no     | A schema for the factory's tables, when the database is shared with other applications. Created on first start if the user may                                                                                                                                                |
| `AF_DB_HOST`, `AF_DB_USER`, `AF_DB_NAME`                             | no     | With `gcp-iam`, the same three parts given one by one instead of in `DATABASE_URL`: the socket directory `/cloudsql/<connection name>`, the IAM user, the database                                                                                                            |
| `GITLAB_TOKEN`                                                       | yes    | Without GitLab sign-in: an access token with the `api` scope and the Developer role on the projects in the catalog. A project or group token keeps it apart from any person                                                                                                   |
| `AF_SCM_GITLAB_URL`                                                  | no     | The GitLab instance, e.g. `https://gitlab.example.com`                                                                                                                                                                                                                        |
| `AF_SCM_GITLAB_GROUPS`                                               | no     | Only list GitLab projects under these groups, subgroups included: comma-separated full paths such as `my-group`. Unset lists every visible project. Saved and catalog projects stay listed. GitLab permissions still decide access                                            |
| `AF_BOOTSTRAP_TOKEN`                                                 | yes    | `<email>:<token>`. Registers that API token when the API starts, because nobody can run `pnpm admin token create` in a managed service. See below                                                                                                                             |
| `AF_GITLAB_SIGNIN`, `AF_SIGNUP_ALLOW`                                | no     | `true`, and the GitLab usernames who may sign up: people sign in with a GitLab access token of their own, and `GITLAB_TOKEN` and `AF_BOOTSTRAP_TOKEN` are then not needed. See below                                                                                          |
| `AF_WEB_BASE_PATH`                                                   | no     | The path the service is reached under, e.g. `/agent-factory`, when a load balancer gives it a path prefix and strips it again                                                                                                                                                 |
| `AF_AUTHOR_MODEL`, `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` | no     | The API needs model access. For Vertex, set the approved project, location and `vertex:<model>` IDs. Authorize the service identity.                                                                                                                                          |
| `AF_SCM_GIT_AUTHOR_NAME`, `AF_SCM_GIT_AUTHOR_EMAIL`                  | no     | Who the factory's commits are by. The container has no git identity of its own                                                                                                                                                                                                |

Remove retired settings and credential mounts when upgrading. See [migration and isolation](pi-sdk.md#security-boundaries).

### Dictation

`AF_TRANSCRIPTION_MODEL` puts a microphone in the chat box. It is off until set. On Google Cloud use Gemini, which streams text as people talk and removes filler words itself.

```dotenv
AF_TRANSCRIPTION_MODEL=vertex:gemini-transcribe-live-1
AF_TRANSCRIPTION_CLEANUP_MODEL=vertex:<fast approved model>
```

| Setting                          | Effect                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AF_TRANSCRIPTION_MODEL`         | A live model: `vertex:gemini-transcribe-live-1`, `google:gemini-transcribe-live-1` or `openai:gpt-live-transcribe`. Anything else stops the service at startup.   |
| `AF_TRANSCRIPTION_LOCATION`      | `us` or `eu`. Vertex AI offers live transcription in these two multi-regions only, not in `global`. Unset, it is `eu` when `GOOGLE_VERTEX_LOCATION` is in Europe. |
| `AF_TRANSCRIPTION_CLEANUP_MODEL` | Optional with Gemini, recommended with OpenAI. Tidies the text, spells coding terms and turns spoken file names into mentions. It is called while people talk.    |

Check these before turning it on.

- **Voices leave the service.** Recordings go to the transcription provider in the chosen location. Get that approved first. The service keeps no audio and logs no text.
- **Inbound WebSocket.** The browser opens `GET /v1/transcription` as a WebSocket. Cloud Run and Google's HTTPS load balancers forward these. Other proxies need the `Upgrade` header passed through. Each dictation counts toward request concurrency while it lasts.
- **Outbound WebSocket.** The service connects to `aiplatform.us.rep.googleapis.com` or `aiplatform.eu.rep.googleapis.com` on port 443. This connection does not use `HTTPS_PROXY`, so the address must be reachable directly.
- **Browser permission.** Browsers offer the microphone over HTTPS only. A proxy that sets a `Permissions-Policy` header must allow `microphone=(self)`.

## Signing in

Two ways, and a deployment can use both.

**With a GitLab access token** (`AF_GITLAB_SIGNIN=true`). A person pastes a GitLab token of their own (`api` scope) into the sign-in page, or runs `af login --url <address> --token <it>`. The API asks GitLab whose token it is, and gives back a factory token for that person. The GitLab token is kept, encrypted, with their account, and is what the factory uses for them: to list the projects they can pick for a task, and to fetch code, push and open approved merge requests, which are therefore theirs on GitLab. Signing in again replaces it. Who may sign up is `AF_SIGNUP` and `AF_SIGNUP_ALLOW`, by GitLab username.

Supply a stable `AF_SECRET_KEY` for token encryption. Without one the API makes a key and keeps it in its own database, and says so in its log at every start. People's tokens are then only as private as that database: fine where the database is the factory's own and nobody else can read its schema, not fine otherwise.

**With an API token from the operator.** People paste an API token into the same field.

The first token comes from `AF_BOOTSTRAP_TOKEN`. Make one up as `af_` followed by at least 21 random letters and digits:

```sh
node -e 'console.log("af_" + require("node:crypto").randomBytes(32).toString("base64url"))'
```

Store `you@example.com:af_...` as the secret. When the API starts it registers the token for that person, creating them as an admin if the catalog does not list them. The token is stored hashed; the secret is the only copy. To replace it, change the secret and restart (the old one keeps working until it is revoked with `pnpm admin token revoke`, where the database can be reached).

More people: list them under `users:` in the catalog. Each of them still needs a token, and for now the only way to make one without database access is this variable, which holds one. With `AF_GITLAB_SIGNIN` people sign in with GitLab instead.

## The catalog

`deploy/cloud-run/factory.yaml`, in the deployment's own copy of the repository (start from `deploy/cloud-run/factory.example.yaml`). It is copied into the image, and the API loads it at every start. Changing who or what is in it is a commit and a deploy.

## Deployment verification

Run the [local suites](testing.md) and perform a separate deployment smoke test for ingress, identity, GitLab permissions, model access and database connectivity. Scripted tests do not establish that live Cloud Run, Cloud SQL IAM or Vertex credentials work.
