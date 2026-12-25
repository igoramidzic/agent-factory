# Agent Factory

Start a private coding conversation in the web app, CLI or MCP. Ask about a repository, inspect a diff, or have the agent make an edit and run a focused check. When the change is ready, choose whether to publish a branch, pull request or merge request.

The API runs [Pi](docs/pi-sdk.md), serves the web app and handles repository access, commands, drafts and publication. PostgreSQL stores the chat, event history and saved edits. A shell-enabled chat gets its own checkout on the first command and can reuse installed tools across turns. A fresh workspace restores the pinned commit and saved draft.

- [Start locally](docs/local.md) with Podman, GitHub CLI or a local Git repository.
- [Deploy a single service](docs/cloud-run.md) with GitLab and token authentication.
- [Use chat](docs/workspace-chat.md) or [set up a project](docs/projects.md).
- [Upgrade an existing deployment](docs/runners.md) before removing worker jobs. **Check host write permissions, web access and shell access before the first start.**

## Web workspace roadmap

Start with the [workspace handoff and next PR](docs/workspace-next.md) for what shipped, what changed and the current implementation prompt.

The [v1 implementation plan](docs/workspace-v1.md) covers persistent chat, Agent Factory Boxes, private drafts, publishing, GitLab review and CI. See the [feature checklist](docs/workspace-scope.md) for the 35 v1 capabilities and deferred ideas.

## Two ways to run it

The same code runs deployed and on one laptop. `AF_PROFILE` picks the set of defaults; every setting can still be set on its own.

For company deployment updates, have Hydrogen follow the [Hydrogen README](docs/hydrogen/README.md) on upstream `main`. It covers the snapshot import, deployment settings and verification.

|                | `AF_PROFILE=cloud` (the default, and what is deployed)                   | `AF_PROFILE=local`                             |
| -------------- | ------------------------------------------------------------------------ | ---------------------------------------------- |
| The agent      | Embedded Pi in the API                                                   | Embedded Pi in the API                         |
| Commands       | Docker by default. The Cloud Run image uses `process` with commands off. | Podman by default                              |
| Sign-in        | API tokens, GitLab or OIDC sign-in                                       | None: the API listens on this machine only     |
| Source control | GitLab: opens merge requests                                             | GitHub CLI pull requests or plain git branches |
| Start it       | [Local setup](#local-setup) below, or [Cloud Run](docs/cloud-run.md)     | `pnpm dev`: see [docs/local.md](docs/local.md) |

The cloud profile applies when `AF_PROFILE` is unset. Cloud enables GitLab and excludes the local GitHub CLI. Local mode enables [GitHub pull requests](docs/local.md#source-control-github) and disables GitLab by default. Choose an enabled provider per team with `scmProvider`. Plain git is always available.

Reconnect from any client to see your saved history and drafts. Installed tools and unsaved files last only as long as their workspace.

On GitLab, people can sign in with GitLab itself and need no access token: see `AF_GITLAB_OAUTH_CLIENT_ID` in [.env.example](.env.example).

## Repository layout

| Path                       | What it is                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`                 | The public HTTP API (`/v1`), token auth, SSE event streams, and the operator `admin` command.                             |
| `packages/adapters`        | SCM, sandbox and toolchain selection for the API.                                                                         |
| `apps/cli`                 | The `af` command line client.                                                                                             |
| `apps/mcp-server`          | MCP tools for hosted HTTP and local stdio connections.                                                                    |
| `apps/web`                 | The web app: your agents at work, live, and all your tasks. React and shadcn/ui, served by the API itself (`AF_WEB_DIR`). |
| `packages/models`          | AI SDK providers for conversations and titles.                                                                            |
| `packages/core`            | Domain rules, ports, API contracts, configuration, Pi integration and chat workspaces.                                    |
| `packages/db`              | PostgreSQL store, migrations, catalog sync, LISTEN/NOTIFY.                                                                |
| `packages/client`          | Typed client for the public API, shared by the CLI and the MCP server.                                                    |
| `packages/scm-git`         | Plain git pushes branches. The local GitHub adapter adds pull requests using the GitHub CLI.                              |
| `packages/scm-gitlab`      | SCM port on GitLab: git for the code, the API for merge requests, one access token. Also what the token can reach.        |
| `packages/sandbox-docker`  | Sandbox port on OCI containers through the `docker` or `podman` CLI.                                                      |
| `packages/sandbox-process` | Optional shell for trusted development only. Commands share the service identity.                                         |
| `config/`                  | The catalog: TLAs, repos, members. `factory.example.yaml` is committed; `factory.yaml` is yours and git-ignored.          |
| `deploy/docker/`           | `sandbox.Dockerfile`: a sandbox image with the common toolchains.                                                         |
| `deploy/sandbox/`          | Local toolchain image with optional extra root certificates.                                                              |
| `scripts/dev.mjs`          | Local startup for PostgreSQL, the sandbox image, API and web app.                                                         |

## Local setup

This is the `cloud` profile on your own machine: GitLab and a model API, with Docker for the sandboxes. For Pi with local Podman, see [docs/local.md](docs/local.md). Either way, `pnpm dev` starts PostgreSQL, the API and the web app together and replaces steps 2, 5 and 6 below.

Prerequisites:

- Node.js 24 and pnpm (`corepack enable` picks up the version pinned in `package.json`)
- Docker or Podman
- A GitLab access token (scope `api`) that can read the target projects and open merge requests
- A Google Cloud project with Vertex AI, and credentials for it on this machine (`gcloud auth application-default login`)

1. Install dependencies.

   ```sh
   pnpm install
   ```

2. Start PostgreSQL.

   ```sh
   podman run -d --name af-postgres -e POSTGRES_USER=af -e POSTGRES_PASSWORD=af -e POSTGRES_DB=agent_factory -p 5432:5432 docker.io/library/postgres:17
   ```

3. Create the environment file and fill in `GOOGLE_VERTEX_PROJECT`, `AF_SCM_GITLAB_URL` and the one secret, `GITLAB_TOKEN`.

   ```sh
   cp .env.example .env
   ```

   When using Podman, also set `AF_SANDBOX_RUNTIME=podman` and a fully qualified image, for example `AF_SANDBOX_IMAGE=docker.io/library/node:24-bookworm`.

4. Create the catalog and edit it: your TLAs, their repositories, and the people who may submit tasks.

   ```sh
   cp config/factory.example.yaml config/factory.yaml
   ```

5. Start the API. On start it applies database migrations and loads the catalog file into PostgreSQL.

   ```sh
   pnpm dev:api
   ```

6. In a second terminal run `pnpm dev:web` for the web interface. The API handles all chat work.

7. Create an API token. Users listed in the catalog file already exist after step 5, so this is usually all that is needed:

   ```sh
   pnpm admin token create ada@example.com
   ```

   The token is printed once and only its SHA-256 is stored. For a person who is not in the catalog file, create the user first:

   ```sh
   pnpm admin user add grace@example.com --name "Grace Hopper" --gitlab grace-h
   ```

8. Log in with the CLI. This checks the token against the API and saves it to `~/.config/agent-factory/config.json`.

   ```sh
   pnpm af login --token <token>
   ```

   The API URL defaults to `http://127.0.0.1:8080`; pass `--url` for another one. `AF_API_URL` and `AF_API_TOKEN` in the environment override the saved file. The token can also be piped on stdin instead of passed as a flag.

9. Use it. The simplest way is the chat:

   ```sh
   pnpm af
   ```

   Enter a request and choose a repository such as `PAY/ledger`. Use `/help` to list the available commands. Send a follow-up in the same conversation or inspect the saved change in the web app.

   `/new` leaves the current task running and starts another, `/tasks` and `/open <n>` switch between your tasks, and `/status`, `/cancel`, `/repos` and `/help` do what they say. `/exit`, Ctrl-D or Ctrl-C twice leaves; tasks keep running on the server.

   Every action is also a command of its own, for scripts and other terminals:

   ```sh
   pnpm af repos
   pnpm af submit --repo PAY/ledger "Round half-cents up instead of down and add a test"
   pnpm af list
   pnpm af status <id>
   pnpm af watch <id>
   pnpm af send <id> "Rename the helper to roundHalfUp"
   pnpm af resume <id>
   pnpm af cancel <id>
   pnpm af delete <id>
   pnpm af delete --stopped --older-than 7d      # lists them; add --yes to delete
   ```

   A task id can be shortened to any unique prefix of six or more characters.

   In a terminal, `af submit` and `af resume` open the same chat on their task. Nothing is lost by leaving it: `af resume <id>` (or `af`, then `/open`) picks the conversation up from any terminal.

### CLI reference

| Command                             | What it does                                                                                                                                                           |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `af`                                | The chat: start, steer, answer and follow up on tasks at one prompt. `/help` lists its commands.                                                                       |
| `af login`                          | Verify a token and save it. `--url`, `--token`.                                                                                                                        |
| `af whoami`                         | Show the authenticated user.                                                                                                                                           |
| `af repos`                          | List the TLAs and repos you may submit to.                                                                                                                             |
| `af submit --repo <name> <text...>` | Start a chat. `--tla` disambiguates a name, `--base` selects a branch and `--no-watch` returns after submission.                                                       |
| `af resume [id]`                    | Reattach to a task: recent history, then keep talking to it. Without an id it lists your recent tasks to pick from. Aliases: `chat`, `attach`.                         |
| `af send <id> <text...>`            | Send a message and follow the task: steers it while it works, or starts its next turn once it has stopped. `--no-watch`.                                               |
| `af list` (`af ls`)                 | Your tasks, newest first. `--status running,awaiting_input`, `--limit`, `--all`.                                                                                       |
| `af status <id>`                    | One task, with any pending question and the PR link.                                                                                                                   |
| `af watch <id>`                     | Replay recent history, then stream live events. Ctrl-C detaches; the task keeps running. `--from-start`.                                                               |
| `af reply <id> [answer]`            | Answer the pending question: an option number, free text, or for escalations `--fix`, `--accept`, `--fix-all`, `--accept-all`, `--abandon`, `--note`.                  |
| `af cancel <id...>`                 | Cancel one or more tasks.                                                                                                                                              |
| `af delete <id...>`                 | Delete tasks and their history; a running one is cancelled first. Or select them: `--stopped`, `--status <list>`, `--older-than 7d`, then `--yes`. Pull requests stay. |

`whoami`, `repos`, `list` and `status` take `--json`.

### Operator commands

These talk to the database directly and run where the database credentials are.

```sh
pnpm admin migrate                          # apply pending migrations
pnpm admin sync                             # load the catalog file into the database
pnpm admin user add <email> [--name N] [--admin] [--gitlab USERNAME]
pnpm admin token create <email> [--name LABEL]
pnpm admin token revoke <email>
```

## The life of a task

1. Web chat can start with a question, a working repository or a [project](docs/projects.md). CLI and MCP submissions use `POST /v1/tasks` with a writable target and create conversations. Existing callers should omit the retired `pr` and `maxReviewRounds` fields.
2. The service checks repository access and records the selected revision. Follow-ups use that pin. Reads and private edits work even when shell commands are disabled.
3. When commands are enabled the first command checks out a snapshot and runs setup. The agent can install dependencies, run tests and inspect results in the same workspace. Review the saved draft and any unsaved paths in **Changes**.
4. Publication requires a requester action. **Create PR** or **Create MR** authorizes a push and creation of a ready request. Plain Git requires a separate push confirmation after preview. Review the submitted text and changes first. The preview lists matching chat checks, including failures. The repository's CI controls which checks run on the pushed commit.
5. Follow-ups can add a commit to the published branch. Reconcile any uncertain write against the remote before attempting another publication. [The API guide](docs/workspace-api.md#publish-a-private-draft) describes approval and recovery.

**Disconnect and reconnect.** No client holds task state. Kill the terminal, open another one, and `af list` shows every task you own with its status; `af status <id>` shows a pending question; `af watch <id>` replays the recent history and resumes the live stream, and `af resume <id>` does the same and lets you keep talking. The stream is resumable by event sequence number (`?after=` or `Last-Event-ID`).

**Live task updates.** The web app opens one authenticated `GET /v1/tasks/stream` connection per tab. On each `sync`, including after reconnects, it reads a snapshot with `includeActivity=true`. The stream sends changed task rows, activity summaries and deletions within the same visibility rules as the list. Idle pings need no task queries. An open task also uses its own replayable event stream for the full timeline.

**Visibility.** Only the requester can see or change a chat or background task. Other accounts, including admins, receive 404 for its ID and event history. The API ignores the retired `AF_TASKS_VISIBLE_TO` setting. For older clients, `GET /v1/tasks?scope=everyone` returns only the caller's tasks and `scope=others` returns an empty list.

## Using it from another agent (MCP)

Choose **Connect an agent** from the account menu or the command palette (⌘K or Ctrl+K). Copy the Antigravity command or the snippet for `mcp_config.json`. On a shared factory, create a separate 30-day token there for each connection. A local factory needs no token.

The hosted endpoint at `/v1/mcp` exposes `list_repos`, `list_tasks`, `submit_task` and `get_task`. Try “List my running tasks” or “Start a task in PAY/ledger to add a test for negative amounts.” Each submission creates a private chat. Use the web app for decisions and cancellations.

With personal GitLab sign-in, ask the agent to search for a project and use `gitlab:group/subgroup/project` to start work there. The first submission connects the selected project without a trip to the picker. Listing projects leaves your workspace unchanged.

See [MCP setup](apps/mcp-server/README.md) for permissions and the full stdio tool set. See [agent integrations](docs/agent-integrations.md) for the HTTP API, retries and proposed Jira and identity flows.

## Configuration

Configure the [runtime](packages/core/src/config.ts) and the repository catalog separately.

### Environment variables: infrastructure, secrets, limits

See [the cloud example](.env.example), [the local example](.env.local.example) and [chat settings](docs/workspace-chat.md). Keep model, database and SCM credentials in the service. Local settings take effect after restart.

| Setting                                 | Default                              | Purpose                                                                    |
| --------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------- |
| `AF_CONVERSATION_MAX`                   | `8`                                  | Concurrent model turns across API replicas                                 |
| `AF_CHAT_WORKSPACES`                    | `8`                                  | Live workspaces per service and concurrent chat operations                 |
| `AF_CHAT_WORKSPACE_IDLE_MINUTES`        | `30`                                 | Idle time before removing the checkout                                     |
| `AF_CHAT_SHELL`                         | On with `docker`, off with `process` | Command execution, including setup                                         |
| `AF_CHAT_WEB`                           | `true`                               | Public page reads from chat                                                |
| `AF_CHAT_WEB_PROXY`                     | `false`                              | Allows those reads through the service's own proxy                         |
| `AF_CHAT_AUTO_PUBLISH`                  | `true`                               | Open the request when the message asks for one, without the button         |
| `AF_CHAT_SUBAGENTS`                     | `6`                                  | Sub-agents one chat may have working at once. `0` turns them off           |
| `AF_SUGGESTIONS_MINUTES`                | `2`                                  | Minutes between looks at people's open requests. `0` turns suggestions off |
| `AF_SCM_GIT_MODE`, `AF_SCM_GITLAB_MODE` | `read-write`                         | Host write policy. Use `read-only` to disable publication for that host.   |
| `AF_GITLAB_REVIEWS`                     | `false`                              | Personal GitLab reviews, CI and eligible discussion actions                |

### The catalog: TLAs, repos, members

`config/factory.yaml` describes the organisation. Adding a TLA, a repository or a member is an edit to this file, never code. The API loads it at start, and `pnpm admin sync` does the same on demand. Entries removed from the file are deactivated, not deleted, so history that refers to them stays intact.

```yaml
users:
  - email: ada@example.com
    name: Ada Lovelace
    scm:
      gitlab: ada-l
tlas:
  - key: PAY # exactly three upper-case letters
    name: Payments
    members: [ada@example.com]
    repos:
      - name: ledger # people say "PAY/ledger"
        slug: acme/ledger
        aliases: [books]
        setup: ["pnpm install --frozen-lockfile"]
```

Set `scmProvider` and `submission` per team. Submission defaults to `members`. Use `any-user` only when every signed-in user should have access. A repository can set `defaultBranch`, `aliases`, `setup`, `sandboxImage` or `readOnly`. See [the catalog example](config/factory.example.yaml).

## Web app

The web app opens on [New chat](docs/workspace-chat.md). Connect [Jira](docs/workspace-chat.md#use-jira-in-chat) in Settings → Plugins to search issues with `@Jira` and review changes before sending them. Choose or create a [project](docs/projects.md), type your request and press Enter. Shift+Enter adds a line. Drafts are saved in this browser by account and cleared after a successful send.

Use the sidebar or search to reopen chats. Earlier background tasks are available for history only. Start a new chat to continue that work. GitLab [Reviews](docs/workspace-api.md#private-gitlab-reviews) are separate. New chat does not start automatic tasks from merge requests.

Where containers are available, open **Containers** to inspect workspace resources. The web app uses `@af/client` to access the public API.

**Signing in.** An API with local auth (`AF_PROFILE=local`) asks for nothing and the app opens straight away. Otherwise: with GitLab OAuth configured (`AF_GITLAB_OAUTH_CLIENT_ID`), the app goes to GitLab on its own and comes back signed in. With the company identity provider configured (`AF_OIDC_ISSUER`), it goes there instead. Without either, paste an API token from `pnpm admin token create`. A token can access only its owner’s tasks. The token is kept in the browser's local storage; "Sign out" revokes it at the API.

**Locally**, next to a running API:

```sh
pnpm --filter @af/web dev
```

The dev server passes `/v1` on to `http://127.0.0.1:8080`, or to `AF_API_URL` when set.

**Deployed**, the API serves the built app itself when `AF_WEB_DIR` names the build output, so the browser talks to one origin: see [docs/cloud-run.md](docs/cloud-run.md).

### Repository setup

Put an optional `setup` list in `.agent-factory.yml` at the pinned commit, or configure it in the catalog. [Toolchains and setup](docs/environments.md) explain detection and precedence.

```yaml
setup:
  - npm ci
```

## Security model

- Chat history, tool results and saved drafts belong to the requester. The API stores hashes of factory tokens.
- The service fetches snapshots and publishes approved changes. It keeps SCM and model credentials outside container workspaces. Use dedicated, restricted network access for commands, setup scripts and dependency installers. Keep secrets out of mounts and environment overrides.
- The `process` provider shares service files, network and credentials. Shell access with this provider requires explicit [development settings](docs/cloud-run.md#temporary-dev-shell-commands).
- Web fetch and shell networking are independent. Review both before handling sensitive code or enabling untrusted users. See [isolation](docs/pi-sdk.md#security-boundaries).

## Extending

Chat uses one [agent contract](packages/core/src/agent/loop.ts). All Pi SDK imports live in [the adapter](packages/core/src/agent/pi/). Replacing Pi is a code change at that boundary. SCM, model, sandbox and auth implementations have their own ports and packages.

### Add an SCM adapter

See `packages/scm-git/src/github.ts` for an adapter that adds pull requests to plain git. For another host:

1. Implement the [SCM port](packages/core/src/ports/scm.ts), including pinned snapshot transport for commands. Provide a [publication transport](packages/core/src/ports/publication.ts) for write support and a [repository reader](packages/core/src/ports/repository.ts) for chat.
2. Register it in `createScmRegistry` in `packages/adapters/src/providers.ts` by adding an entry to the factories map. Add its settings to the env schema in `packages/core/src/config.ts`.
3. In the catalog, set `scmProvider` to its id on a TLA, or as `defaults.scmProvider`, and add each user's login under `scm.<id>`.

Providers are created on first use, so a deployment with only plain-git TLAs does not need GitLab credentials.

### Use another model provider

The Pi adapter uses the [AI SDK](https://ai-sdk.dev) model registry. Choose a `provider:model` in `AF_AUTHOR_MODEL` and supply the matching service credentials. See [model configuration](docs/pi-sdk.md).

To add a provider the SDK supports, install its `@ai-sdk/*` package in `packages/models` and add an entry to `factories` in `packages/models/src/models.ts`, with any provider defaults it should always get. Add its settings to the env schema in `packages/core/src/config.ts`.

### Add a sandbox provider

Implement `SandboxProvider` from `packages/core/src/ports/sandbox.ts` and register it in `createSandboxProvider` in `packages/adapters/src/providers.ts`. The `create` method returns a `Sandbox` with `exec`, `readFile`, `writeFile` and `destroy`. Use `cleanup` to remove abandoned workspaces. Run the shared contract suite, `describeSandboxContract` from `@af/core/testing/sandbox-contract`, against it from the adapter's tests. Select it with `AF_SANDBOX_PROVIDER`. `packages/sandbox-process` is the smallest one to read.

### Add an auth provider

Implement `AuthProvider` from `packages/core/src/ports/auth.ts`: one method that takes the request's `Authorization` header and returns a `Principal` or null. For Okta, the existing [OIDC sign-in](docs/agent-integrations.md#okta-and-gitlab) issues a factory token. A new adapter is only needed for a different authentication protocol. Register it in `createAuthProvider` in `apps/api/src/auth.ts` and select it with `AF_AUTH_PROVIDER`. The API routes do not change.

### Add a client (Slack, Teams, another agent)

A client is a thin adapter over `@af/client`; the contract it speaks is `packages/core/src/api-contract.ts`. A chat bot does this:

1. Map the chat user to a factory identity and call the API as that user.
2. On a mention, ask the user to choose a repository from `GET /v1/catalog`. Send `prompt` and the selected `repo` to `POST /v1/tasks`.
3. Follow the task with `followTask` from `@af/client` (the SSE stream) and post progress to the thread.
4. Display the final answer in `task.completed.summary`. Let the requester review any saved changes and choose publication in the web app.
5. Send follow-up messages to `POST /v1/tasks/:id/messages` with a fresh UUID per intentional message. Follow the same task again.

The CLI (`apps/cli`) and the MCP server (`apps/mcp-server`) are the two worked examples.

## Development

```sh
pnpm check          # format check, lint, typecheck, tests
pnpm lint
pnpm typecheck
pnpm test
pnpm test:coverage  # coverage gate, needs TEST_DATABASE_URL
pnpm build          # bundles the web app, CLI and MCP server
pnpm format
```

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `feat: AIC-1234 - message`, with the ticket number when there is one and without it otherwise (`fix(api): release an idle workspace`). `pnpm install` sets up a git hook that checks each one; in a pipeline, `pnpm commitlint --from <target branch>` checks all of a branch's.

### Testing

Use `pnpm test <path>` while editing and `pnpm check` before handing off a change. The default run skips database suites unless `TEST_DATABASE_URL` is set. The [testing guide](docs/testing.md) covers running all integrations, reading failures and choosing the right test for a change.

[CI](.github/workflows/test.yml) runs the static checks, PostgreSQL and sandbox integrations, coverage and builds. [Vitest](vitest.config.ts) requires 85% of lines, statements and functions and 80% of branches across workspace source. Pull requests must also cover 85% of changed executable lines. Open `coverage/index.html` to inspect missed branches.

Services run from TypeScript source with `tsx`; there is no compile step for them. To run the factory always-on in the cloud, see [docs/cloud-run.md](docs/cloud-run.md). How a repository chooses the environment its commands run in (image, Dockerfile, dev container, pinned tool versions) is in [docs/environments.md](docs/environments.md).
