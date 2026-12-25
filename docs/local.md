# Running on one machine: the local profile

`AF_PROFILE=local` runs [Pi](pi-sdk.md) in the API on your laptop. Chats use Podman workspaces for commands. You can also [build toolchain images](projects.md#local-setup), group repositories and save preferences. The service can publish changes using your local credentials when you approve a push.

It is the same code as the deployed factory. A profile is only a set of defaults (`PROFILES` in `packages/core/src/config.ts`), and every setting can still be set on its own:

| Setting                        | `cloud` (default, what is deployed) | `local`                                             |
| ------------------------------ | ----------------------------------- | --------------------------------------------------- |
| `AF_AUTH_PROVIDER`             | `token`: API tokens, GitLab sign-in | `local`: no sign-in, you are the one user           |
| `AF_SANDBOX_RUNTIME`           | `docker`                            | `podman`                                            |
| `AF_SANDBOX_IMAGE`             | `node:24-bookworm`                  | `agent-factory-sandbox:latest`                      |
| `scmProvider` (in the catalog) | `gitlab`: opens merge requests      | `git` in the local catalog example: pushes a branch |

Local mode enables the [GitHub CLI connector](#source-control-github) and disables GitLab. To use GitLab locally, set `AF_GITLAB_ENABLED=true`, configure `GITLAB_TOKEN` and select `scmProvider: gitlab` for the relevant teams. Set `AF_GITHUB_ENABLED=false` to turn off GitHub. Plain git remains available in both profiles. Restart the API after changing configuration.

[Personal GitLab reviews](cloud-run.md#read-only-gitlab-reviews) require token authentication and a linked GitLab sign-in. Leave `AF_GITLAB_REVIEWS=false` in the single-user local setup. A shared GitLab token does not enable Reviews.

## Run commands, edit and publish

The [chat guide](workspace-chat.md) covers interactive use. The API needs [model credentials](pi-sdk.md#configure-the-service) and [repository read access](pi-sdk.md#repository-reads). A chat can read and privately edit a writable repository with no shell.

- The default container provider enables networked commands. The first command creates a checkout at the chat's pinned revision and runs [setup](environments.md). Later commands can reuse installed packages and build output. Set `AF_CHAT_SHELL=false` to disable commands.
- Saved text edits survive workspace removal. Check **Changes** to see what the draft includes. Ignored files, build products, binary changes and oversized files may exist only in the active workspace.
- Review the diff and command results before choosing **Create PR** or **Create MR**. The action authorizes a ready request. With plain Git, preview and confirm the branch push separately. Repository CI runs according to the host configuration.
- Set `AF_SCM_GIT_MODE=read-only` to disable Git and GitHub publication. Set `AF_SCM_GITLAB_MODE=read-only` for GitLab. Set `readOnly: true` on a catalog entry to prevent private edits and publishing for that repository.

Upgrading an existing checkout? [Remove retired settings](runners.md#upgrade-a-running-factory) before restarting.

## Quick start

You need Node.js 24, pnpm (`corepack enable`), git, and Podman. Docker is not needed and is never used unless `AF_SANDBOX_RUNTIME=docker` asks for it.

```sh
pnpm install
# For a new checkout, create .env and configure API model access first.
test -f .env || cp .env.local.example .env
pnpm dev
```

`pnpm dev` does the rest and tells you what it is doing:

1. Creates `.env` and `config/factory.yaml` from the local examples (`.env.local.example`, `config/factory.local.example.yaml`), if they are not there.
2. Checks the container runtime: Podman. (It does not fall back to Docker; only `AF_SANDBOX_RUNTIME=docker` selects it.)
3. Starts PostgreSQL in a container (`af-postgres`), unless `DATABASE_URL` already answers.
4. Builds the default sandbox image on first use if Docker or Podman commands are enabled.
5. Starts the API and web app and opens the app in your browser.

Ctrl-C stops the API and web app. PostgreSQL keeps running. `pnpm dev:stop` can affect other users of the same container runtime. Check for shared stacks first.

**1. Configure model access** in `.env` using the [Vertex example](pi-sdk.md#configure-the-service) or [Claude with Podman](#claude-with-podman).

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
        slug: /path/to/payments-api
        description: REST API for payments
```

For plain Git, use a path to a local repository or bare object database. Save catalog changes to reload them. Restart `pnpm dev` after updating `.env`.

The repository picker in a project reads this file. With a GitLab token it also finds the GitLab projects you can push to: see [GitLab](#source-control-gitlab-with-merge-requests).

On **New chat**, [choose or create a project](workspace-chat.md#projects-and-repositories), type a request and press Enter. Shift+Enter adds a line. This browser saves the unsent prompt and repository in local storage, with a separate draft for each task’s follow-up. Sending clears the corresponding draft.

## The web app

`http://localhost:5173`, opened by `pnpm dev`. There is no sign-in with the local profile.

- Use the sidebar or search to reopen a chat, see command output and send a follow-up. Check **Changes** before publishing.
- Open **Containers** to inspect your local workspaces. Removing a running workspace can interrupt its command. Saved edits stay in PostgreSQL.
- Open the profile menu to change **Notifications** or **Theme**.

Use [the CLI](../README.md#cli-reference) or [MCP](../apps/mcp-server/README.md) to start a chat from another client.

## The agent

The API sends the opening request to your chosen model. It can make a separate request for a [short title](runners.md#task-titles-during-startup). Set `AF_TITLE_MODEL=off` to skip that request.

### Claude with Podman

Keep machine-specific settings in the ignored `.env` and `config/factory.yaml` files. Each laptop can pull the same branch and run `pnpm install --frozen-lockfile` without changing the other laptop's provider.

For the Anthropic API, set these values in `.env` before running `pnpm dev`. Supply `ANTHROPIC_API_KEY` in your shell or the same file.

```dotenv
AF_PROFILE=local
AF_SANDBOX_RUNTIME=podman
AF_SANDBOX_IMAGE=docker.io/library/node:24-bookworm
AF_AUTHOR_MODEL=anthropic:claude-opus-5-5
```

Keep the API key out of `AF_SANDBOX_ENV` and sandbox files.

Choose a model available to your account. An explicit prefix selects the provider even when `AF_MODEL_PROVIDER` defaults to Vertex.

### Dictation

Set a live transcription model in `.env` to get a microphone in the chat box. OpenAI returns what was said word for word, so pair it with a fast model that tidies the text. Claude has no speech-to-text model but does the tidying well.

```dotenv
AF_TRANSCRIPTION_MODEL=openai:gpt-live-transcribe
AF_TRANSCRIPTION_CLEANUP_MODEL=anthropic:claude-haiku-5-5
```

Supply `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` in your shell or the same file, then restart the API. With a Google key, `google:gemini-transcribe-live-1` needs only `GOOGLE_GENERATIVE_AI_API_KEY`. Browsers offer the microphone on `localhost` and over HTTPS. See [how dictation works](workspace-chat.md#dictate-a-message).

## Source control: GitHub

Use your personal GitHub.com account with the local profile and local authentication. Run `gh auth status --hostname github.com` on the API host. If needed, sign in with `gh auth login --hostname github.com`. The CLI uses its active account, so check for `GH_TOKEN` or `GITHUB_TOKEN` overrides in the API environment.

Open **No project → New project** and choose **Manage** beside **Repositories**. The picker shows the signed-in GitHub login and searches repository names and descriptions locally. Archived repositories and repositories without push access appear disabled. Saving a project with a new repository adds it to your personal GitHub workspace. If both connectors are enabled, their workspaces stay separate.

MCP `list_repos` reads the saved catalog and the same GitHub directory as the picker. New GitHub choices use `github:owner/repo`. It labels archived repositories, projects without a default branch and repositories without push access. Listing saves nothing. On explicit selection, `submit_task` takes the full `github:owner/repo` value as `repo` with no `tla`. The picker and MCP use the same permission check and workspace. A GitHub lookup failure leaves the catalog visible with a warning.

After switching GitHub accounts, refresh the picker before submitting. Existing catalog entries take precedence. To enable pull requests, configure `scmProvider: github` for the relevant team or catalog defaults.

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

Remove `readOnly: true` on intended edit targets. Publishing requires `AF_SCM_GIT_MODE=read-write` and a GitHub account authorized to push and open pull requests. A follow-up can update the published branch.

## Source control: plain git

The API reads committed objects in a trusted repository on the same machine. Use an absolute path or `file://` URL. For a remote project use the GitHub or GitLab connector or provide a maintained local copy. Uncommitted working-tree changes are outside the chat.

Publishing pushes to the configured repository after confirmation. Check the destination first. Set `AF_SCM_GIT_AUTHOR_NAME` and `AF_SCM_GIT_AUTHOR_EMAIL` to override the local Git identity. Plain Git has no pull request API.

## Source control: GitLab, with merge requests

`scmProvider: gitlab` in the catalog (for everything under `defaults`, or on one TLA) adds merge requests to the above. It works with gitlab.com and with a self-managed GitLab.

1. Create an access token: in GitLab, your avatar > Preferences > Access tokens, with the `api` scope. Your role on each project has to be Developer or higher. A project or group access token works too; merge requests are then opened as its bot user.
2. In `.env`:

   ```sh
   AF_GITLAB_ENABLED=true
   GITLAB_TOKEN='replace-with-your-token'
   AF_SCM_GITLAB_URL=https://gitlab.example.com   # leave out for gitlab.com
   ```

3. Restart `pnpm dev` and open **No project → New project** on **New chat**, then **Manage** beside **Repositories**. It searches the GitLab projects you are a member of, as well as the catalog. Those you cannot push to are shown with the reason. A GitLab project picked for the first time is given to the factory when you save (as `gitlab/<name>`).

   Listing repositories in `config/factory.yaml` works as well, and is where `setup`, `verify` and `readOnly` are set: `scmProvider: gitlab`, with the project path as the slug, subgroups included (`my-group/payments/api`), or a clone URL of the project.

The service uses the GitLab API and HTTPS Git transport. Keep `AF_SCM_GITLAB_GIT_URL_TEMPLATE` unset for MR publication. Review the final text and branch before choosing **Create MR**. A follow-up can add a commit to that branch. For a TLS-inspecting proxy, supply a trusted certificate via `NODE_EXTRA_CA_CERTS` when starting Node.

## Behind a corporate network

Everything the laptop has to reach, and the setting for when it cannot:

| What                          | Reached by                  | When it is blocked                                                                                                                                                     |
| ----------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base image `node:24-bookworm` | the image build             | `AF_SANDBOX_BASE_IMAGE=<your registry>/node:24-bookworm` (any Debian or Ubuntu based image)                                                                            |
| `postgres:16-alpine`          | `pnpm dev`                  | `AF_POSTGRES_IMAGE=<your registry>/postgres:16`, or point `DATABASE_URL` at a PostgreSQL you already have                                                              |
| Debian packages               | the image build             | Proxy variables in your shell (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`) are passed to the build. `AF_SANDBOX_BUILD_NETWORK=host` if the proxy listens on this machine. |
| A TLS-inspecting proxy        | the build and every sandbox | Put the organisation's root certificates (`*.crt`, PEM) in `deploy/sandbox/certs/` and rebuild. They are trusted by the system, Node and git.                          |
| The model API                 | the API on the host         | Configure the approved provider, certificates and network route on the API.                                                                                            |
| Package registries            | command workspaces          | `AF_SANDBOX_ENV=HTTPS_PROXY,HTTP_PROXY,NO_PROXY` for a proxy and `AF_SANDBOX_FILES` for non-secret settings.                                                           |
| Your git remote               | the API, on the host        | Nothing to set: it is your own `git`                                                                                                                                   |

The default local sandbox includes Go and stable Rust with Cargo, rustup, rustfmt and Clippy. The build downloads missing toolchains from `go.dev`, `sh.rustup.rs` and `static.rust-lang.org`.

Rebuild the image with `pnpm sandbox:build` after changes. If the image build fails, the app can still read and edit repositories without a shell.

The public web tool is not offered when Node's environment proxy is active because the service cannot pin the resolved address through that proxy. Set `AF_CHAT_WEB_PROXY=true` to [allow pages through the proxy](workspace-chat.md#choose-the-deployment-settings).

## What differs from the cloud profile

- **No sign-in.** The API refuses to start with local auth on anything but a loopback address. Any program on this machine that can reach `127.0.0.1:8080` can submit tasks as you. Requests from web pages elsewhere are refused: the API answers only when addressed as `localhost` or `127.0.0.1`, and only to pages served from this machine.
