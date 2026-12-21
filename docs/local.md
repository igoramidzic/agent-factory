# Running on one machine: the local profile

See [saved environments](saved-environments.md) to build the Node.js, Python and .NET images, choose multiple repositories and reuse clean setup for up to 48 hours.

`AF_PROFILE=local` runs [Pi](pi-sdk.md) in the worker on your laptop. Tasks use local Podman or Docker containers. The worker needs access to a configured model and can push a branch with your own git credentials. There is no local sign-in.

It is the same code as the deployed factory. A profile is only a set of defaults (`PROFILES` in `packages/core/src/config.ts`), and every setting can still be set on its own:

| Setting                        | `cloud` (default, what is deployed) | `local`                                             |
| ------------------------------ | ----------------------------------- | --------------------------------------------------- |
| `AF_AUTH_PROVIDER`             | `token`: API tokens, GitLab sign-in | `local`: no sign-in, you are the one user           |
| `AF_SANDBOX_RUNTIME`           | `docker`                            | `podman`                                            |
| `AF_SANDBOX_IMAGE`             | `node:24-bookworm`                  | `agent-factory-sandbox:latest`                      |
| `scmProvider` (in the catalog) | `gitlab`: opens merge requests      | `git` in the local catalog example: pushes a branch |

Local mode enables the [GitHub CLI connector](#source-control-github) and disables GitLab. To use GitLab locally, set `AF_GITLAB_ENABLED=true`, configure `GITLAB_TOKEN` and select `scmProvider: gitlab` for the relevant teams. Set `AF_GITHUB_ENABLED=false` to turn off GitHub. Plain git remains available in both profiles. Apply the same settings to the API and worker and restart both after a change.

[Personal GitLab reviews](cloud-run.md#read-only-gitlab-reviews) require token authentication and a linked GitLab sign-in. Leave `AF_GITLAB_REVIEWS=false` in the single-user local setup. A shared GitLab token does not enable Reviews.

The [web chat](pi-sdk.md#private-chat-in-the-api) needs API model access and [read access to the selected repositories](pi-sdk.md#repository-reads). Chat reads committed files even when every box is busy. Use a local path for plain git or enable the appropriate hosting connector for network repositories.

### Run checks in private chat

Upgrade through migration `0037_analyst_sessions` and restart matching service and runner versions before enabling `AF_CONVERSATION_EXECUTION=true` alongside chat. Use `AF_SANDBOX_PROVIDER=docker` with `AF_SANDBOX_RUNTIME=podman` or `docker`. Keep GitLab disabled for the local GitHub and plain git profile. Both the service and runner need repository read access. Use a trusted, prebuilt `sandboxImage` in the repository or team catalog entry or set `AF_SANDBOX_IMAGE`. It needs Bash, git, core utilities and an offline toolchain. Avoid images that contain credentials. The ordinary network-enabled setup may fail here.

By default, the local worker can [fetch public dependencies](runners.md#public-dependencies) during automatic setup for private commands and publication checks in **Default environment** and new saved environments. For existing environments, choose **Public packages** under **Dependency access**, save and start a new chat. Registries can see package names and versions. For private packages, set `AF_PUBLIC_DEPENDENCIES=false` before starting the worker and supply packages offline.

The local worker also starts [private PostgreSQL and Redis instances](runners.md#automatic-test-services) when a default chat runs a command for a repository that needs them. The first run may pull the official images. These containers publish no ports and use fresh data for each command. Set `AF_AUTOMATIC_SERVICES=false` on the worker to disable them.

For a dependency-free fixture set `setup: []`. Private checks have no host database or network. Read reports before a command exits and check passed and skipped counts. **Tests did not run** means preparation failed. Expand the command for recovery guidance and see **Changes → Check history** for timings. After replacing the image, ask to rerun the check on the saved draft.

If a check reports **Out of memory**, try the test project's own filter and fewer workers. For Vitest, check both `vitest.config.*` and `vite.config.*` for a matching project and run `pnpm exec vitest run --project <name> --maxWorkers=1 <file>`. On macOS or Windows, `podman machine list` shows the memory shared by the database, checks and other containers. To increase it, wait for active work to finish, stop the machine, set the desired memory in MiB (for example `podman machine set --memory 8192`), then start the machine and the required containers again.

#### Build an offline pnpm image

Use the [tested recipe](../deploy/sandbox/pnpm-offline.Containerfile) with Node 24 on Debian, the runner CPU architecture and pnpm 12.4.1. It uses a separate, networked build, with only approved registry dependencies and no credentials. Start from a reviewed lockfile with integrity pins and a matching `packageManager`. Reject external URLs, git, local dependencies, hooks or arbitrary build configuration. For a workspace add each reviewed manifest and declarative workspace settings explicitly. Never send a working directory or private npm settings as build context.

```sh
# Run from the factory checkout. Set PROJECT to the reviewed repository.
context=$(mktemp -d)
cp "$PROJECT/package.json" "$PROJECT/pnpm-lock.yaml" "$context/"
cp deploy/sandbox/pnpm-offline.Containerfile "$context/Containerfile"
# Supply the trusted digest of the Node 24 bookworm image and the target platform.
podman build --platform "$PLATFORM" --build-arg BASE="docker.io/library/node@$NODE_DIGEST" -t "$IMAGE" "$context"
# Smoke test the actual image user, with only the manifests supplied on stdin.
tar -C "$context" -cf - package.json pnpm-lock.yaml | podman run --rm -i --network none "$IMAGE" bash -ec '
  mkdir probe && cd probe && tar -xf -
  id -un && pnpm --version && pnpm store path && pnpm config get cache-dir
  CI=true pnpm install --offline --ignore-scripts --frozen-lockfile'
```

The image contains the package store and registry metadata outside the checkout. pnpm 12.4.1 writes policy metadata under `v11/metadata` and can look under `v11/metadata-full` offline. The recipe copies that data and drops the cached verification verdict before testing. Treat layout changes as a new recipe. See [fixture verification](testing.md#offline-private-checks). Use a new immutable image reference per lockfile, platform and toolchain and follow [the upgrade order](runners.md#private-command-execution).

Ask a question, request a check, then expand the command for status and output. Stop works during the wait or the command. Send another message after Stop. Choose a new chat for a newer revision. See [runner limits and cleanup](runners.md#private-command-execution).

### Edit privately

Apply migrations through [0037](../packages/db/migrations/0037_analyst_sessions.sql) with `pnpm db:migrate` against the intended schema before starting this version, even with flags off. Upgrade every queue reader first. With chat and isolated execution enabled as above, use a trusted image containing Node 24 and git. Set `AF_CONVERSATION_EDITS=true` on compatible workers and then on the API. All three features default off. Keep the process sandbox disabled for private execution.

Open **New chat** and choose a repository. Type a question, ask for a plan or request a change in the same text box. Open **Changes** in the same chat. See [chat controls](workspace-chat.md). Compare **All changes** with **Last edit** and expand the check history. Use **Revision history** to restore, undo or discard. Stop preserves the previous save. Review **Partial** before resuming or dropping an interrupted attempt. Resume adopts the recovered files and leaves the next instruction to you. Set `AF_RUNNER_MAX_WARM=0` to exercise a fresh checkout. A moved branch requires a new chat for the newer head.

Catalog `readOnly: true` permits source inspection and isolated temporary commands when enabled. It blocks saved edits and recovery mutations. Publishing a chat draft always takes a separate confirmation. The web composer has a single entry point. Existing automation and previously created tasks retain their original permissions, including any automatic publication policy. See [limits and retention](runners.md#reconstructing-private-drafts).

### Publish a private draft

After [upgrading the queue readers](runners.md#publishing-private-drafts), enable `AF_CONVERSATION_PUBLICATION=true` on isolated workers and then the API. It defaults off. Keep the private editing prerequisites and use a writable repository with `AF_SCM_GIT_MODE=read-write`. Use a local path or file URL for branch-only git. For GitHub use local authentication and a writable GitHub CLI account. Check the displayed account before publishing.

Choose **Create PR** for GitHub or **Push branch** for plain Git. The action sends a follow-up in chat. Use **Stop** to cancel or **Edit details first** from the publishing menu to supply exact public text. Create PR pushes the branch and opens a ready pull request without further confirmation. The Changes sidebar links to the PR. GitHub reuses checks for the saved draft and leaves further checks to repository CI. Plain Git runs local verification and review before asking for confirmation. Closing the dialog leaves the job visible in the same chat. Reopen **Recovery** after an interruption, check the remote and confirm only a known missing step. [Recovery and replay](workspace-api.md#recovery-and-replay) explains when work must stay locked. Later edits stay private until another confirmation.

## Quick start

You need Node.js 24, pnpm (`corepack enable`), git, and Podman. Docker is not needed and is never used unless `AF_SANDBOX_RUNTIME=docker` asks for it.

```sh
pnpm install
# For a new checkout, create .env and configure worker model access first.
test -f .env || cp .env.local.example .env
pnpm dev
```

`pnpm dev` does the rest and tells you what it is doing:

1. Creates `.env` and `config/factory.yaml` from the local examples (`.env.local.example`, `config/factory.local.example.yaml`), if they are not there.
2. Checks the container runtime: Podman. (It does not fall back to Docker; only `AF_SANDBOX_RUNTIME=docker` selects it.)
3. Starts PostgreSQL in a container (`af-postgres`), unless `DATABASE_URL` already answers.
4. Builds the sandbox image (`agent-factory-sandbox:latest`) on first use.
5. Starts the API, the worker and the web app, and opens the web app in your browser.

Ctrl-C stops the three programs; tasks in flight go back in the queue and carry on at the next start. `pnpm dev:stop` also stops PostgreSQL (its data is kept) and removes any sandbox container left behind.

**1. Configure the worker model** in `.env` before starting the worker. Use the [Vertex example](pi-sdk.md#configure-the-worker) with an approved identity and location, or see [Claude with Podman](#claude-with-podman) for the Anthropic provider. The default Vertex provider requires `GOOGLE_VERTEX_PROJECT`.

**2. List your repositories** in `config/factory.yaml`:

```yaml
version: 1
defaults:
  scmProvider: git
tlas:
  - key: KEY
    name: My team
    repos:
      - name: payments-api
        slug: git@gitlab.example.com:my-group/payments-api.git
        description: REST API for payments
```

The slug is anything `git clone` accepts: an SSH or HTTPS URL, or a path on this machine. The file is read again whenever you save it. Restart `pnpm dev` after changing `.env`.

The repository picker in environment setup reads this file. With a GitLab token it also finds the GitLab projects you can push to: see [GitLab](#source-control-gitlab-with-merge-requests).

On **New chat**, [choose or create an environment](workspace-chat.md#environments-and-repositories), type a request and press Enter. Shift+Enter adds a line. This browser saves the unsent prompt and repository in local storage, with a separate draft for each task’s follow-up. Sending clears the corresponding draft.

## The web app

`http://localhost:5173`, opened by `pnpm dev`. There is no sign-in with the local profile.

- The sidebar shows your chats and background tasks. **Load older chats** expands the list. Open a task to see the request, live activity, commands, checks and review rounds. You can answer questions, send follow-ups or cancel an active task. **Changes** shows the files changed so far, with their diffs against the base branch. It opens by itself when the author starts writing, and updates as it goes. When the task stops, the conversation ends with the files it edited. Select one to open its diff.
- **Containers** lists local sandboxes. Click a container’s status here or on its task to see the full name, image, resource usage and task logs. **Kill** removes the container and cancels its task.
- Open the profile menu to change **Notifications** or **Theme**.
- **Talking to a task.** The box at the bottom of a task's page sends it a message:
  - While it is working, the message **steers** it. The author receives it between steps and continues in the same conversation.
  - After cancellation, choose **Resume task** to send “Continue where you left off.” Or type new instructions and choose **Send and resume**. The box is disabled while the worker stops.
  - A **follow-up** after completion, failure or cancellation starts a new turn in the same conversation. A new container can use saved work or the branch already pushed. Changes made since the last checkpoint may be lost. The worker saves the conversation. [Pi](pi-sdk.md) summarizes older exchanges as it grows.

The same is available from a terminal (`pnpm af`, see [CLI](../README.md#cli-reference)) and over MCP.

## The agent

The author can read, write, edit and run commands through sandbox tools. The independent reviewer can read files and sees the verification results. Only the pipeline can publish.

The API asks for a [short title](runners.md#task-titles-during-startup) as soon as it queues your request. It uses the chat model for chats and the team's author model for background tasks. If an older `.env` contains `AF_TITLE_MODEL=off`, remove that line and restart to enable this. Keep `off` to use the title from your prompt without an extra model call.

Upgrading an older checkout requires removing retired settings, rebuilding the task image with `pnpm sandbox:build` and moving model access to the worker. See [migration](pi-sdk.md#migration). Repository image declarations now apply locally. Pin a trusted `sandboxImage` in the catalog where the repository must use a specific image.

### Claude with Podman

Keep machine-specific settings in the ignored `.env` and `config/factory.yaml` files. Each laptop can pull the same branch and run `pnpm install --frozen-lockfile` without changing the other laptop's provider.

For the Anthropic API, set these values in `.env` before running `pnpm dev`. Supply `ANTHROPIC_API_KEY` in your shell or the same file.

```dotenv
AF_PROFILE=local
AF_SANDBOX_RUNTIME=podman
AF_SANDBOX_IMAGE=docker.io/library/node:24-bookworm
AF_AUTHOR_MODEL=anthropic:claude-opus-5-5
AF_REVIEWER_MODEL=anthropic:claude-opus-5-5
```

Keep the API key out of `AF_SANDBOX_ENV` and sandbox files.

Choose a model available to your account for each role. An explicit prefix selects the provider even when `AF_MODEL_PROVIDER` defaults to Vertex. Check for `authorModel` and `reviewerModel` overrides in your catalog. You can also use `google:` or `vertex:` for Gemini with the corresponding credentials.

## Source control: GitHub

Use your personal GitHub.com account with the local profile and local authentication. Run `gh auth status --hostname github.com` on the worker. If needed, sign in with `gh auth login --hostname github.com`. The CLI uses its active account, so check for `GH_TOKEN` or `GITHUB_TOKEN` overrides in the worker environment.

Open **Environment → Create environment**. The picker shows the signed-in GitHub login and searches repository names and descriptions locally. Archived repositories and repositories without push access appear disabled. Saving an environment with a new repository adds it to your personal GitHub workspace. If both connectors are enabled, their workspaces stay separate.

MCP `list_repos` reads the saved catalog and the same GitHub directory as the picker. New GitHub choices use `github:owner/repo`. It labels archived repositories, projects without a default branch and repositories without push access. Listing saves nothing. On explicit selection, `submit_task` takes the full `github:owner/repo` value as `repo` with no `tla`. The picker and MCP use the same permission check and workspace. A GitHub lookup failure leaves the catalog visible with a warning.

The API and worker must use the same GitHub CLI account. After switching accounts, refresh the picker before submitting. The API applies migration `0021_provider_workspaces` on startup with automatic migrations enabled. Update API instances together because versions before 0021 use the old workspace index.

Existing catalog entries take precedence, including plain Git entries that already point to GitHub. For automatic pull requests on those repositories, set `scmProvider: github` under `defaults` or on their team in `config/factory.yaml`. The catalog also lets you specify checks or make a repository read-only.

```yaml
version: 1
defaults:
  scmProvider: github
tlas:
  - key: DEV
    name: Personal
    repos:
      - name: demo
        slug: your-login/demo
        readOnly: true
```

An HTTPS clone URL such as `https://github.com/your-login/demo.git` works too. With `readOnly: true` the task ends with a patch. Remove that line to allow publishing when `AF_SCM_GIT_MODE=read-write`. The worker uses the same Git mirrors, author settings and bundle transfer as plain git. It runs `gh` on the host for HTTPS credentials and API calls. Leave credentials out of sandbox files and environment variables.

A publishing task pushes a branch and opens or reuses a pull request. Follow-ups can update the branch and post comments. Use `pnpm af submit --repo DEV/demo --pr 12 "Update the tests"` to work on a same-repository PR. GitLab discussion threads remain GitLab-specific.

## Source control: plain git

The worker uses the `git` on this machine with your own credentials: whatever lets you `git push` from a terminal (an SSH key, a credential helper). There is no token in `.env` and no API.

- **Reading.** The worker keeps a bare mirror of each repository under `.agent-factory/repos/` and fetches it before each task. The container gets the code as a bundle, so it holds no credential and has no route to push.
- **Writing.** When a change has passed its checks and its review, the worker reads the changed files out of the container, builds one commit, and pushes it as a new branch: `codi-boxes/<ticket>-<subject>`, or `codi-boxes/<subject>` when the task names no ticket. The commit message follows Conventional Commits (`feat: AIC-1234 - add retry`). Follow-ups add commits to that branch. It never force-pushes over a branch that has moved: if someone else pushed to it, the update fails.
- **No merge request is opened.** The task's page shows the branch and the commit. If the remote answers the push with a link to create a merge request (GitLab and Bitbucket do), the page has a button for it.
- The commit's author is your git identity (`AF_SCM_GIT_AUTHOR_NAME` and `AF_SCM_GIT_AUTHOR_EMAIL` change it); the message names the task and who asked.
- `AF_SCM_GIT_URL_TEMPLATE=git@gitlab.example.com:{slug}.git` lets catalog slugs be short (`my-group/payments-api`). `AF_SCM_GIT_MODE=read-only`, or `readOnly: true` on a repo, never pushes: the task ends with a patch you can read in the web app.

- `AF_SCM_GIT_PUSH_OPTIONS=merge_request.create` makes GitLab open a merge request for each pushed branch by itself. No token is involved; the factory does not know the merge request, so the task still ends as a pushed branch, with the link GitLab printed.

## Source control: GitLab, with merge requests

`scmProvider: gitlab` in the catalog (for everything under `defaults`, or on one TLA) adds merge requests to the above. It works with gitlab.com and with a self-managed GitLab.

1. Create an access token: in GitLab, your avatar > Preferences > Access tokens, with the `api` scope. Your role on each project has to be Developer or higher. A project or group access token works too; merge requests are then opened as its bot user.
2. In `.env`:

   ```sh
   GITLAB_TOKEN=glpat-...
   AF_SCM_GITLAB_URL=https://gitlab.example.com   # leave out for gitlab.com
   ```

3. Restart `pnpm dev` and open **Environment → Create environment** on **New chat**. The repository field searches the GitLab projects you are a member of, as well as the catalog. Those you cannot push to are shown with the reason. A project picked for the first time is given to the factory when saving the environment (as `gitlab/<name>`).

   Listing repositories in `config/factory.yaml` works as well, and is where `setup`, `verify` and `readOnly` are set: `scmProvider: gitlab`, with the project path as the slug, subgroups included (`my-group/payments/api`), or a clone URL of the project.

What the token does:

- **Code.** Fetching and pushing are still git, through the same mirror and bundle as plain git, so a container never holds the token. Git authenticates over HTTPS with the token, passed to each git command in its environment: it is not written to the mirror's configuration. If HTTPS git is closed on your network, `AF_SCM_GITLAB_GIT_URL_TEMPLATE=git@gitlab.example.com:{slug}.git` sends git over SSH with your own key, and the token is used for merge requests only.
- **Merge requests.** A finished task opens one from its branch to the base branch, as a draft when checks fail. Follow-ups add a commit and a comment to it. `af submit --repo KEY/payments-api --pr 12`, or "work on !12" in the prompt, continues an existing merge request.

The worker calls the GitLab API with Node's `fetch`, on the host. Behind a TLS-inspecting proxy, give Node the organisation's root certificate with `NODE_EXTRA_CA_CERTS=/path/to/root.pem` in the shell that runs `pnpm dev`; if the API is only reachable through a proxy, also `NODE_USE_ENV_PROXY=1` with `HTTPS_PROXY` set.

No token allowed? Stay on `scmProvider: git` and set `AF_SCM_GIT_PUSH_OPTIONS=merge_request.create`.

## Behind a corporate network

Everything the laptop has to reach, and the setting for when it cannot:

| What                          | Reached by                  | When it is blocked                                                                                                                                                     |
| ----------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base image `node:24-bookworm` | the image build             | `AF_SANDBOX_BASE_IMAGE=<your registry>/node:24-bookworm` (any Debian or Ubuntu based image)                                                                            |
| `postgres:16-alpine`          | `pnpm dev`                  | `AF_POSTGRES_IMAGE=<your registry>/postgres:16`, or point `DATABASE_URL` at a PostgreSQL you already have                                                              |
| Debian packages               | the image build             | Proxy variables in your shell (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`) are passed to the build. `AF_SANDBOX_BUILD_NETWORK=host` if the proxy listens on this machine. |
| A TLS-inspecting proxy        | the build and every sandbox | Put the organisation's root certificates (`*.crt`, PEM) in `deploy/sandbox/certs/` and rebuild. They are trusted by the system, Node and git.                          |
| The model API                 | the worker on the host      | Configure the approved provider, certificates and network route on the worker.                                                                                         |
| Package registries            | background tasks            | `AF_SANDBOX_ENV=HTTPS_PROXY,HTTP_PROXY,NO_PROXY` for a proxy and `AF_SANDBOX_FILES` for non-secret settings.                                                           |
| Your git remote               | the worker, on the host     | Nothing to set: it is your own `git`                                                                                                                                   |

The default local sandbox includes Go and stable Rust with Cargo, rustup, rustfmt and Clippy. The build downloads missing toolchains from `go.dev`, `sh.rustup.rs` and `static.rust-lang.org`.

`pnpm sandbox:build` rebuilds the image after any of these change. If the build fails, the web app still starts and says why tasks cannot run.

This was developed and run on Linux with Docker; the code paths for Podman are the same commands and are covered by the adapter's tests, but `pnpm dev` itself has not been run against Podman, macOS or Windows. On Windows, running it inside WSL 2 is the route most likely to work unchanged.

## What differs from the cloud profile

- **No sign-in.** The API refuses to start with local auth on anything but a loopback address. Any program on this machine that can reach `127.0.0.1:8080` can submit tasks as you. Requests from web pages elsewhere are refused: the API answers only when addressed as `localhost` or `127.0.0.1`, and only to pages served from this machine.
- **No pull request with plain git.** `--pr` and "work on PR #12" need an SCM that has pull or merge requests (`scmProvider: github` or `gitlab`).
