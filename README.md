# Agent Factory

[Saved environments](docs/saved-environments.md) let you group repositories, choose a toolchain and prepare a private workspace before starting a chat.

A service where engineers hand coding tasks to background agents. The requester picks a repository and describes the task in plain language. The factory makes the change in an isolated sandbox, runs the repository's lint and tests, puts the change through an adversarial review by a second agent, and opens a pull request. It serves many organisational units (TLAs, three-letter-acronym teams), each with its own repositories, members and settings.

```
  CLI       stdio MCP    Antigravity
    \            /         /
     \          /         /
      v        v         v
  +---------------------+        +--------------------------------------+
  | REST and MCP (/v1)  | <----> | PostgreSQL                           |
  | Fastify, token auth |        | tasks, event log, questions,         |
  | SSE event streams   |        | checkpoints, catalog, work queue     |
  +---------------------+        +--------------------------------------+
                                        ^
                                        | claim with lease, heartbeat
                                 +------+-------+
                                 | Worker       |
                                 +------+-------+
                                        |
            resolve -> implement -> review -> publish        (the pipeline)
                |          |           |          |
                v          v           v          v
            +--------------------------------------------+
            | Ports                                      |
            |  SCM      -> GitLab, GitHub or plain git   |
            |  Model    -> AI SDK (Google, Claude)       |
            |  Sandbox  -> OCI containers (Docker/Podman)|
            |  Auth     -> per-user API tokens           |
            |  Sign-in  -> GitLab, or OIDC (Okta, ...)   |
            +--------------------------------------------+
```

## Web workspace roadmap

Start with the [workspace handoff and next PR](docs/workspace-next.md) for what shipped, what changed and the current implementation prompt.

The [v1 implementation plan](docs/workspace-v1.md) covers persistent chat, Agent Factory Boxes, private drafts, publishing, GitLab review and CI. See the [feature checklist](docs/workspace-scope.md) for the 35 v1 capabilities and deferred ideas.

## Two ways to run it

The same code runs deployed and on one laptop. `AF_PROFILE` picks the set of defaults; every setting can still be set on its own.

|                | `AF_PROFILE=cloud` (the default, and what is deployed)               | `AF_PROFILE=local`                             |
| -------------- | -------------------------------------------------------------------- | ---------------------------------------------- |
| The agent      | [Embedded Pi](docs/pi-sdk.md) in the worker                          | [Embedded Pi](docs/pi-sdk.md) in the worker    |
| Sandboxes      | Docker containers                                                    | Podman (or Docker) containers on this machine  |
| Sign-in        | API tokens, GitLab or OIDC sign-in                                   | None: the API listens on this machine only     |
| Source control | GitLab: opens merge requests                                         | GitHub CLI pull requests or plain git branches |
| Start it       | [Local setup](#local-setup) below, or [Cloud Run](docs/cloud-run.md) | `pnpm dev`: see [docs/local.md](docs/local.md) |

The cloud profile applies when `AF_PROFILE` is unset. Cloud enables GitLab and excludes the local GitHub CLI. Local mode enables [GitHub pull requests](docs/local.md#source-control-github) and disables GitLab by default. Choose an enabled provider per team with `scmProvider`. Plain git is always available.

Task state lives in PostgreSQL and nowhere else. A client can disconnect at any point, reconnect from another machine, and see every task, its status and its full history.

On GitLab, people can sign in with GitLab itself and need no access token: see `AF_GITLAB_OAUTH_CLIENT_ID` in [.env.example](.env.example).

## Repository layout

| Path                       | What it is                                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`                 | The public HTTP API (`/v1`), token auth, SSE event streams, and the operator `admin` command.                                                     |
| `apps/worker`              | Claims tasks from PostgreSQL and runs the pipeline. Wires execution adapters to ports.                                                            |
| `apps/cli`                 | The `af` command line client.                                                                                                                     |
| `apps/mcp-server`          | MCP tools for hosted HTTP and local stdio connections.                                                                                            |
| `apps/web`                 | The web app: your agents at work, live, and all your tasks. React and shadcn/ui, served by the API itself (`AF_WEB_DIR`).                         |
| `packages/models`          | AI SDK providers shared by the API for task titles and the worker for agent runs.                                                                 |
| `packages/core`            | Domain model, ports, API contract, config layer, Pi adapter and sandbox tools, repo resolution, review protocol, pipeline.                        |
| `packages/db`              | PostgreSQL store, migrations, catalog sync, LISTEN/NOTIFY.                                                                                        |
| `packages/client`          | Typed client for the public API, shared by the CLI and the MCP server.                                                                            |
| `packages/scm-git`         | Plain git pushes branches. The local GitHub adapter adds pull requests using the GitHub CLI.                                                      |
| `packages/scm-gitlab`      | SCM port on GitLab: git for the code, the API for merge requests, one access token. Also what the token can reach.                                |
| `packages/sandbox-docker`  | Sandbox port on OCI containers through the `docker` or `podman` CLI.                                                                              |
| `packages/sandbox-process` | Sandbox port without a container runtime: directories and child processes in the worker's own container ([docs/cloud-run.md](docs/cloud-run.md)). |
| `config/`                  | The catalog: TLAs, repos, members. `factory.example.yaml` is committed; `factory.yaml` is yours and git-ignored.                                  |
| `deploy/docker/`           | `sandbox.Dockerfile`: a sandbox image with the common toolchains.                                                                                 |
| `deploy/sandbox/`          | Local toolchain image with optional extra root certificates.                                                                                      |
| `scripts/dev.mjs`          | `pnpm dev`: PostgreSQL, the sandbox image, API, worker and web app in one terminal. `pnpm dev:stop`, `pnpm sandbox:build`.                        |

## Local setup

This is the `cloud` profile on your own machine: GitLab and a model API, with Docker for the sandboxes. For Pi with local Podman, see [docs/local.md](docs/local.md). Either way, `pnpm dev` starts PostgreSQL, the API, the worker and the web app together and replaces steps 2, 5 and 6 below.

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

6. Start a worker in a second terminal.

   ```sh
   pnpm dev:worker
   ```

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

   Type what you want done and press Enter, then enter the repository as `TLA/repo`. Use `/repos` to see the catalog. Progress streams above the prompt. The `af ›` prompt stays open the whole time, and what you type goes to the current task, whatever it is doing:
   - while it works, your message steers it: the author reads it at its next step and carries on with it;
   - when it asks a question, your message is the answer (an option number, or text);
   - once it has finished, your message is a follow-up, done on the same branch and pull request.

   `/new` leaves the current task running and starts another, `/tasks` and `/open <n>` switch between your tasks, and `/status`, `/cancel`, `/repos` and `/help` do what they say. `/exit`, Ctrl-D or Ctrl-C twice leaves; tasks keep running on the server.

   Every action is also a command of its own, for scripts and other terminals:

   ```sh
   pnpm af repos
   pnpm af submit --repo PAY/ledger "Round half-cents up instead of down and add a test"
   pnpm af list
   pnpm af status <id>
   pnpm af watch <id>
   pnpm af reply <id> 1
   pnpm af send <id> "Rename the helper to roundHalfUp"
   pnpm af resume <id>
   pnpm af cancel <id>
   pnpm af delete <id>
   pnpm af delete --stopped --older-than 7d      # lists them; add --yes to delete
   ```

   A task id can be shortened to any unique prefix of six or more characters.

   In a terminal, `af submit` and `af resume` open the same chat on their task. Nothing is lost by leaving it: `af resume <id>` (or `af`, then `/open`) picks the conversation up from any terminal.

### CLI reference

| Command                             | What it does                                                                                                                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `af`                                | The chat: start, steer, answer and follow up on tasks at one prompt. `/help` lists its commands.                                                                                              |
| `af login`                          | Verify a token and save it. `--url`, `--token`.                                                                                                                                               |
| `af whoami`                         | Show the authenticated user.                                                                                                                                                                  |
| `af repos`                          | List the TLAs and repos you may submit to.                                                                                                                                                    |
| `af submit --repo <name> <text...>` | Create a task and stay in the conversation. `--tla` disambiguates a name. Options include `--base <branch>`, `--pr <n>` (work on an existing pull request), `--max-rounds <n>`, `--no-watch`. |
| `af resume [id]`                    | Reattach to a task: recent history, then keep talking to it. Without an id it lists your recent tasks to pick from. Aliases: `chat`, `attach`.                                                |
| `af send <id> <text...>`            | Send a message and follow the task: steers it while it works, or starts its next turn once it has stopped. `--no-watch`.                                                                      |
| `af list` (`af ls`)                 | Your tasks, newest first. `--status running,awaiting_input`, `--limit`, `--all`.                                                                                                              |
| `af status <id>`                    | One task, with any pending question and the PR link.                                                                                                                                          |
| `af watch <id>`                     | Replay recent history, then stream live events. Ctrl-C detaches; the task keeps running. `--from-start`.                                                                                      |
| `af reply <id> [answer]`            | Answer the pending question: an option number, free text, or for escalations `--fix`, `--accept`, `--fix-all`, `--accept-all`, `--abandon`, `--note`.                                         |
| `af cancel <id...>`                 | Cancel one or more tasks.                                                                                                                                                                     |
| `af delete <id...>`                 | Delete tasks and their history; a running one is cancelled first. Or select them: `--stopped`, `--status <list>`, `--older-than 7d`, then `--yes`. Pull requests stay.                        |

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

1. **Intake.** A client sends `prompt` and `repo` to `POST /v1/tasks`. Use a qualified name such as `PAY/ledger`, a unique name, alias or slug, or the separate fields `tla` and `repo`. The API validates the choice against the caller's catalog and stores the selected repository with the queued task. Missing, ambiguous and inaccessible selections return HTTP 400.

2. **Repository check.** The worker checks that the requester still has access to that repository. The prompt never chooses the target. Older tasks without a selection can still ask the requester to choose.

3. **Execution.** The worker creates a fresh container, clones the repository at the base branch, and reads the verification plan from the base commit. The author agent edits files and runs commands in the container through tools; the agent loop itself runs in the worker. When the author says it is done, the pipeline (not the agent) runs the repository's checks and reports what they printed. Checks that already fail on the base commit are marked as such and do not count against the change.

4. **Adversarial review.** A separate reviewer agent starts with a fresh context: it gets the task, the diff and the check results, never the author's conversation. The reviewer can read files and submit a review. It has no shell or write tool. The reviewer returns structured findings with a severity. `blocker` and `major` findings block; `minor` and `nit` do not. The author must answer each blocking finding by fixing it or disputing it with a reason, and the reviewer rules on each answer in the next round. A ledger of findings decides whether there is agreement, not the reviewer's verdict word. The loop ends when no blocking finding is open, when the two sides are deadlocked on a finding, or at the round limit (3 by default; configurable per TLA and per task).

5. **Escalation.** Unresolved disagreements go to the requester and the task waits in `awaiting_input`. Nothing is held while it waits: the change is stored as a patch in PostgreSQL and the container is destroyed. The requester sees each disputed finding with both positions and answers with one of:

   ```sh
   pnpm af reply <id> --fix-all                 # side with the reviewer on everything
   pnpm af reply <id> --accept-all              # side with the author on everything
   pnpm af reply <id> --fix R1-F1 --accept R2-F1 --note "keep the public signature"
   pnpm af reply <id> --abandon                 # cancel, open no PR
   ```

   Ordered fixes go back to the author, followed by one advisory review round that is recorded but cannot block.

6. **Pull request.** The worker publishes the branch through the SCM API and opens a pull request. The names follow Conventional Commits, with the ticket the request named (a Jira key such as `AIC-1234`, or `AF_TICKET_PATTERN`): branch `codi-boxes/AIC-1234-add-retry-to-uploads`, commit and title `feat(api): AIC-1234 - add retry to uploads`, with a `Refs: AIC-1234` footer. Without a ticket they are `codi-boxes/add-retry-to-uploads` and `feat(api): add retry to uploads`. A branch name already in use gets `-2`.

   The description is short enough to skim: what changed; the decisions the author made and why, each rated low, medium or high by how much it matters if it is wrong; what the requester still has to decide; whether the change could have merged without a human review; and the checks. The review rounds and the original request are folded away.

   **Approval call.** The reviewer agent says whether a person needs to read the change at all (`auto_approve` or `human_review`, with a risk and a reason). The pipeline holds it for a human anyway when a check fails, a finding is open, the agents escalated, the author asked a question, or a decision is rated high. Both are shown and logged (a `task.log` event with `kind: "approval"`), so the agent's calls can be checked. Nothing merges on its own yet.

   **Threads.** On GitLab, each question the author has for the requester, and each review finding left open, is a comment thread on its line of the diff (or on the merge request when GitLab cannot place it there). Unresolved threads show in the merge request, and block merging where the project requires resolved threads. If a check that passed on the base commit still fails, the PR is opened as a draft. The requester is requested as reviewer when the SCM allows it.

7. **Follow-ups.** A finished task is not closed. Send it another message (`af send <id> "..."`, the prompt in `af resume`, `send_message` over MCP, or `POST /v1/tasks/:id/messages`) and it starts another turn:
   - The author continues its own earlier conversation, so it still knows what it did and why. The conversation is stored in PostgreSQL, not in a client or a worker.
   - The workspace starts from the branch that is already published. If the base branch has moved, it is merged in first; files that conflict are handed to the author to resolve, and the pipeline refuses to publish while conflict markers remain.
   - The checks and the adversarial review run again. The reviewer is fresh as always, but is told the conversation and shown what this turn changed.
   - The result is one more commit on the same branch and the same pull request. No second pull request is opened. If the earlier pull request was merged or closed in the meantime, the turn starts a new one.
   - On GitLab the message is posted on the merge request as a thread when the turn starts, and the turn's answer is a reply in it, so the merge request reads as the conversation. Elsewhere the answer is one comment.
   - **Comments on the merge request.** Choose **Follow up** under **Suggestions** on the Tasks page, or send the task a message ("read the MR comments"). A suggested turn reads the selected threads and skips posting a separate request. A manual follow-up reads new comments since the last turn. The author replies in each thread. It resolves the threads it started itself once they are dealt with, and leaves people's own threads for them to resolve.
   - A follow-up that is only a question is answered without touching the branch, in its thread.
   - A task that failed or was cancelled can be continued the same way; work it had not published yet is picked up from its checkpoint.

   **Steering.** A task that is still working takes messages too: type at the chat's prompt, or use the same commands. Such a message does not start a new turn; it changes the one in progress. While the author is working, it gets the message at its next step (after the tool call it is running) and carries on from there with it, in the same conversation. At any other time, the author reads it in its next pass. If the change was already on its way to review or to the pull request, it goes back to the author first, then through the checks and a review again. The task's events show when the author has read the message. A message that arrives just as the task finishes is not lost: it becomes the next turn.

   For a stacked change, ask “Branch off `feature/checkout` and add a receipt” or pass `--base feature/checkout`. The task starts from that branch and opens the new pull request against it. If the prompt leaves the branch unclear or names a missing branch, the task asks before starting. An explicit `--base` takes precedence over the prompt.

   A new task can also work on a pull request that already exists: pass `--pr 12`, or name it in the request ("PR #12", or its URL). If the request speaks of an existing pull request without saying which one ("fix the conflicts in the open PR"), the task asks which, in one step. The task then adds commits to that pull request's branch. It never rewrites a description it did not write, and it never force-pushes: if someone else pushed to the branch while the agent worked, the update fails rather than overwriting them.

**Disconnect and reconnect.** No client holds task state. Kill the terminal, open another one, and `af list` shows every task you own with its status; `af status <id>` shows a pending question; `af watch <id>` replays the recent history and resumes the live stream, and `af resume <id>` does the same and lets you keep talking. The stream is resumable by event sequence number (`?after=` or `Last-Event-ID`).

**Live task updates.** The web app opens one authenticated `GET /v1/tasks/stream` connection per tab. On each `sync`, including after reconnects, it reads a snapshot with `includeActivity=true`. The stream sends changed task rows, activity summaries and deletions within the same visibility rules as the list. Idle pings need no task queries. An open task also uses its own replayable event stream for the full timeline.

**Visibility.** A user sees and controls only their own tasks. Another user's task id returns 404, the same as an id that does not exist. With `AF_TASKS_VISIBLE_TO=everyone`, everyone signed in can look at every task and container, including the code in a task's activity, whatever repositories they may use themselves. Only the person who asked for a task can answer, steer, cancel or delete it (others get 403), admins included. `GET /v1/tasks?scope=everyone` lists them all. `scope=others` lists only other people’s tasks and returns an empty list when sharing is off. Without `scope` the API returns only your own tasks.

## Using it from another agent (MCP)

Choose **Connect an agent** from the account menu or the command palette (⌘K or Ctrl+K). Copy the Antigravity command or the snippet for `mcp_config.json`. On a shared factory, create a separate 30-day token there for each connection. A local factory needs no token.

The hosted endpoint at `/v1/mcp` exposes `list_repos`, `list_tasks`, `submit_task` and `get_task`. Try “List my running tasks” or “Start a task in PAY/ledger to add a test for negative amounts.” Tasks go through the same queue and appear in **Mine**. Use the web app for decisions and cancellations.

With personal GitLab sign-in, ask the agent to search for a project and use `gitlab:group/subgroup/project` to start work there. The first submission connects the selected project without a trip to the picker. Listing projects leaves your workspace unchanged.

See [MCP setup](apps/mcp-server/README.md) for permissions and the full stdio tool set. See [agent integrations](docs/agent-integrations.md) for the HTTP API, retries and proposed Jira and identity flows.

## Configuration

There are two layers, and nothing outside the config layer in `packages/core/src/config.ts` reads the environment.

### Environment variables: infrastructure, secrets, limits

`.env.example` lists all of them with their defaults (`.env.local.example` for the local profile). `AF_PROFILE` chooses the defaults a few of them start from; see [Two ways to run it](#two-ways-to-run-it). Locally they come from `.env` (the nearest one above the working directory); variables already set in the environment win, so in a deployed environment the file is not needed.

| Variable                                                                  | Default                                         | Meaning                                                                                                                                                          |
| ------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION`                         | none, `global`                                  | For `vertex:` models: the Google Cloud project and location. The calling service uses its own credentials.                                                       |
| `ANTHROPIC_API_KEY`                                                       | none                                            | Key for `anthropic:` models. Required only when using Claude via the API.                                                                                        |
| `GOOGLE_GENERATIVE_AI_API_KEY`                                            | none                                            | Key for `google:` model names. Needed only if one is used.                                                                                                       |
| `GITLAB_TOKEN`                                                            | none                                            | GitLab access token (scope `api`) for `scmProvider: gitlab`. Stays in the worker.                                                                                |
| `DATABASE_URL`                                                            | `postgres://af:af@localhost:5432/agent_factory` | PostgreSQL connection.                                                                                                                                           |
| `AF_API_HOST`, `AF_API_PORT`                                              | `127.0.0.1`, `8080`                             | Where the API listens.                                                                                                                                           |
| `AF_CONFIG_PATH`                                                          | `config/factory.yaml`                           | The catalog file.                                                                                                                                                |
| `AF_AUTO_MIGRATE`                                                         | `true`                                          | Apply migrations and sync the catalog when the API starts.                                                                                                       |
| `AF_AUTH_PROVIDER`                                                        | `token`                                         | Which auth adapter the API uses.                                                                                                                                 |
| `AF_MODEL_PROVIDER`                                                       | `vertex`                                        | Provider for model names without a `provider:` prefix.                                                                                                           |
| `AF_AVAILABLE_MODELS`                                                     | unset                                           | Comma-separated IDs the API offers for new tasks. When enabled, one choice overrides both role and team models.                                                  |
| `AF_DEFAULT_MODEL`                                                        | first listed ID                                 | Default task model. Must match an entry in `AF_AVAILABLE_MODELS`.                                                                                                |
| `AF_SANDBOX_PROVIDER`                                                     | `docker`                                        | Which sandbox adapter the worker uses: `docker` or `process`.                                                                                                    |
| `AF_SCM_GITLAB_URL`, `AF_SCM_GITLAB_MODE`                                 | `https://gitlab.com`, `read-write`              | The GitLab instance. `read-only` never pushes: tasks end with a patch instead of a PR.                                                                           |
| `AF_AUTHOR_MODEL`, `AF_REVIEWER_MODEL`                                    | `gemini-3-pro`                                  | Model per role, as `provider:model` (e.g. `google:gemini-3-pro`) or bare.                                                                                        |
| `AF_TITLE_MODEL`                                                          | Team's author model                             | Model for [task titles during startup](docs/runners.md#task-titles-during-startup). Set `off` to skip the service call.                                          |
| `AF_MODEL_EFFORT`                                                         | `medium`                                        | `low`, `medium` or `high`.                                                                                                                                       |
| `AF_SANDBOX_RUNTIME`                                                      | `docker`                                        | The container CLI: `docker` or `podman`.                                                                                                                         |
| `AF_SANDBOX_IMAGE`                                                        | `node:24-bookworm`                              | Default sandbox image. Overridable per TLA and per repo.                                                                                                         |
| `AF_SANDBOX_NETWORK`, `AF_SANDBOX_MEMORY`, `AF_SANDBOX_CPUS`              | `bridge`, `3g`, `2`                             | Sandbox limits. The network setting is for containers only.                                                                                                      |
| `AF_WORKER_MODE`, `AF_RUNNER`, `AF_RUNNER_CLOUD_RUN_JOB`, `AF_RUNNER_MAX` | `run`, `cloud-run-job`, none, `4`               | Where tasks run: in this worker, or on runners with a configurable idle window. See [docs/runners.md](docs/runners.md).                                          |
| `AF_RUNNER_IDLE_SECONDS`, `AF_RUNNER_MAX_WARM`                            | `300`, `2`                                      | Idle window on process runners and limit on idle runners in the dispatcher. Set the window to zero to disable reuse.                                             |
| `AF_GITLAB_ENABLED`, `AF_GITHUB_ENABLED`                                  | Cloud: true, false. Local: false, true          | Enable discovery and execution on each provider. GitHub requires both local profile and local authentication.                                                    |
| `AF_RUNNER_API`, `AF_STORE_URL`, `AF_RUNNER_TOKEN`                        | `false`, none, none                             | Runners that ask the service instead of a database. See [docs/runners.md](docs/runners.md#runner-storage).                                                       |
| `AF_TASKS_VISIBLE_TO`                                                     | `requester`                                     | `everyone`: all signed-in people can look at all tasks. Only a task's requester can change it.                                                                   |
| `AF_WORKER_CONCURRENCY`                                                   | `2`                                             | Tasks one worker runs at once.                                                                                                                                   |
| `AF_WORKER_LEASE_SECONDS`, `AF_WORKER_MAX_ATTEMPTS`                       | `120`, `3`                                      | Crash recovery: lease length and how often a task is retried.                                                                                                    |
| `AF_MAX_REVIEW_ROUNDS`                                                    | `3`                                             | Review rounds before disagreements go to the requester.                                                                                                          |
| `AF_MAX_CHECK_FIX_ATTEMPTS`                                               | `2`                                             | Author passes spent on failing checks before the reviewer sees the change.                                                                                       |
| `AF_VERIFY_TIMEOUT_SECONDS`, `AF_VERIFY_BASELINE`                         | `900`, `lazy`                                   | Check timeout; when checks run on the base commit: `lazy` (only one that fails on the change), `eager`, `off`.                                                   |
| `AF_VERIFY_PARALLEL`                                                      | `false`                                         | Run a change's checks at the same time. A check that fails this way is run again alone before the failure counts, so it pays off only where checks usually pass. |
| `AF_BRANCH_PREFIX`                                                        | `codi-boxes/`                                   | Prefix of the branches the factory creates.                                                                                                                      |
| `AF_TICKET_PATTERN`                                                       | a Jira key                                      | Regular expression for the ticket a request names; it goes into the branch, the commit and the pull request title.                                               |

### The catalog: TLAs, repos, members

`config/factory.yaml` describes the organisation. Adding a TLA, a repository or a member is an edit to this file, never code. The API loads it at start, and `pnpm admin sync` does the same on demand. Entries removed from the file are deactivated, not deleted, so history that refers to them stays intact.

```yaml
users:
  - email: ada@example.com
    name: Ada Lovelace
    scm:
      gitlab: ada-l # used to ask her to review

tlas:
  - key: PAY # exactly three upper-case letters
    name: Payments
    members: [ada@example.com]
    maxReviewRounds: 4 # optional per-TLA overrides
    repos:
      - name: ledger # people say "PAY/ledger"
        slug: acme/ledger
        aliases: [books]
        verify: ["pnpm lint", "pnpm test"] # optional
```

Per TLA: `scmProvider`, `maxReviewRounds`, `authorModel`, `reviewerModel`, `sandboxImage`, and `submission` (`members`, the default, or `any-user`). Per repo: `aliases`, `defaultBranch`, `setup`, `verify`, `sandboxImage`, `readOnly`. Users marked `admin: true` may submit against every TLA. See `config/factory.example.yaml` for a commented example.

## Web app

The web app opens on **Tasks**. A first visit starts a tour on the app itself: the composer arrives on an empty page, and the rest of the page appears as each step introduces it. You click it to write a practice request and send it, then watch it set up a container, write the change, go through review and open a merge request. The practice task is scripted in the browser, so nothing runs and your own draft is untouched. The task list and its GitLab suggestion are examples too, and your own work replaces them when the tour ends. Choose **Account → Take the tour** to replay it.

Finishing the tour saves completion to your account and this browser. If the database resets, signing back in with the same email at the same deployment restores completion from local storage. Skipping leaves the account incomplete.

With [web chat](docs/workspace-chat.md) enabled, ask a question and press Enter. Use the sidebar to create projects and organize chats. Choose a working repository for code changes and add up to four more to read alongside it. Without chat enabled, choose a repository before sending. Shift+Enter adds a line. In the repository search, click a result or use the arrow keys and Enter. A draft and its repository selection survive navigation and reloads in this browser. Each task has its own follow-up draft. The app stores drafts in local storage by account and clears them on successful submission.

Open `/tasks?tasks=mine` to see activity and earlier results. **Suggestions** appears there when an open GitLab merge request needs attention. Each row has a tag and a link to GitLab.

- **Comment** shows one line from the latest unanswered discussion. **View thread** opens that comment in GitLab. A task can address up to 30 threads together. The latest non-system comment in an unresolved thread or standalone note counts unless it came from the author or factory, was already read by a completed task, or was dismissed.
- **Merge conflict** shows the target branch. The worker merges it into the existing branch, resolves conflicts and checks for leftover markers.
- **Security** links to the failed pipeline for the current source commit. When [GitLab security findings](https://docs.gitlab.com/api/vulnerability_findings/#replace-vulnerability-findings-rest-api-with-graphql) are available, the worker receives up to five high or critical findings with available package, file, advisory and suggested version details. Otherwise a failed security job can trigger an investigation without claiming a particular vulnerability. The app reads no job logs. It skips pipelines for other commits, including synthetic merge commits.

**Follow up** continues your most recent completed task on the merge request. **Start task** works on the existing branch when there is no completed task to continue, including merge requests opened outside the factory. A click rechecks GitLab before queueing work. Conflict and security tasks leave unrelated comments unanswered. Dismiss a suggestion with **×**, or choose **Undo** in the notification. Dismissals are private and independent. A new comment, source commit or failed pipeline can surface fresh work.

On **Tasks → Automatic MR tasks**, enable merge conflicts, failed security checks or review comments independently. All three start off. The API checks opted-in accounts about every two minutes, including after sign-out or while your browser is closed. It needs a running server and a valid GitLab credential. A local server pauses when the machine sleeps. Disable a category to stop future starts. Cancel queued or running work separately.

The task list and details show **Manual** or **Automatic** for the original request and identify the latest follow-up separately. Older tasks without a recorded source have no start label.

Each scan can start tasks across multiple merge requests in connected, writable projects, up to your active task limit. Comments on the same merge request are grouped into one task. Other issues on that merge request wait until its active task finishes. Existing suggestions qualify immediately. Tasks can push to the existing branch and reply to reviewers. They do not merge the request. Each comment batch, conflicting head commit or failed security pipeline is attempted automatically at most once, even after a failure or cancellation. You can still retry manually.

While Tasks is visible, the app refreshes suggestions about every two minutes when available, regardless of automation settings. GitLab [filters by author across projects](https://docs.gitlab.com/api/merge_requests/#list-merge-requests). The API looks at up to 200 recently updated open merge requests per author. It checks up to 12 uncached merge requests per poll, three at a time, sharing unchanged previews for five minutes. It skips discussion reads on merge requests with no comments and reads at most 200 discussion items per request. Closed requests, forks, read-only repositories and merge requests with your work in progress are excluded.

With local auth or a personal GitLab connection, the app can add a writable project to your workspace when you start the task. With a shared factory token, suggestions use your authorized catalog repositories and match either your configured `scm.gitlab` login or merge requests the factory opened for your tasks. A shared task list keeps suggestions and dismissals private to each requester.

**Mine** shows tasks waiting for input, active work and recent results together. When sharing is enabled, **Everyone else** appears below it if there are tasks to show. Each list expands independently. Open a task to read its request and activity, answer questions, send follow-ups or cancel an active run. Your profile menu contains **Notifications** and **Theme**.

Where containers are available, open one from **Containers** or from its task to inspect its resource usage. Local sandboxes show task logs and command output. Deployed runners link to container logs when configured. The web app uses `@af/client` to access the public API.

**Signing in.** An API with local auth (`AF_PROFILE=local`) asks for nothing and the app opens straight away. Otherwise: with GitLab OAuth configured (`AF_GITLAB_OAUTH_CLIENT_ID`), the app goes to GitLab on its own and comes back signed in. With the company identity provider configured (`AF_OIDC_ISSUER`), it goes there instead. Without either, paste an API token from `pnpm admin token create`. Either way the API decides what a token may see, and that is only the tasks its owner created, unless `AF_TASKS_VISIBLE_TO=everyone`. The token is kept in the browser's local storage; "Sign out" revokes it at the API.

**Locally**, next to a running API:

```sh
pnpm --filter @af/web dev
```

The dev server passes `/v1` on to `http://127.0.0.1:8080`, or to `AF_API_URL` when set.

**Deployed**, the API serves the built app itself when `AF_WEB_DIR` names the build output, so the browser talks to one origin: see [docs/cloud-run.md](docs/cloud-run.md).

### Per-repository checks: `.agent-factory.yml`

A repository can state how it is prepared and verified:

```yaml
setup:
  - npm ci
verify:
  - npm run lint
  - npm test
```

The order of precedence is: `setup`/`verify` in the catalog, then this file, then detection from the toolchain (`package.json` scripts named `lint`, `typecheck` and `test`; Go; Cargo; pytest; a Makefile). The file is read from the base commit, so a change cannot weaken its own checks.

## Security model

- The SCM write credential never enters a sandbox. The worker reads the changed files out of the container and publishes the branch through the SCM API.
- Pi calls models through the worker. Keep model credentials out of task containers. Process sandboxes share the worker identity and filesystem. See [isolation and migration](docs/pi-sdk.md#security-boundaries).
- The clone credential is passed only in the environment of the single `git clone` command, not written to the container's git config. Git hooks are disabled in the workspace.
- The verification plan comes from the base commit, and the pipeline runs the checks itself rather than trusting the agent's account of them.
- Sandboxes are ephemeral: one container per run, destroyed when the run ends or waits on a human.
- Users control only their own tasks, and see only those unless `AF_TASKS_VISIBLE_TO=everyone`. TLA membership decides which repositories a user can target.
- API tokens are shown once and stored as SHA-256 hashes.

Container isolation is weaker than a microVM.

## Extending

The pipeline calls one [agent contract](packages/core/src/agent/loop.ts). All Pi SDK imports live in [the adapter](packages/core/src/agent/pi/). Replacing Pi is a code change at that boundary. SCM, model, sandbox and auth implementations have their own ports and packages.

### Add an SCM adapter

See `packages/scm-git/src/github.ts` for an adapter that adds pull requests to plain git. For another host:

1. Create a package, as `packages/scm-gitlab` is, and implement `ScmProvider` from `packages/core/src/ports/scm.ts`: `getRepo`, `getBranchHead`, `getCloneAccess`, `publishBranch` (create a commit on a new branch from a list of file changes), `openPullRequest`, `requestReviewers`, and the `canWrite` flag.
2. Register it in `createScmRegistry` in `apps/worker/src/providers.ts` by adding an entry to the factories map. Add its settings to the env schema in `packages/core/src/config.ts`.
3. In the catalog, set `scmProvider` to its id on a TLA, or as `defaults.scmProvider`, and add each user's login under `scm.<id>`.

Providers are created on first use, so a deployment with only plain-git TLAs does not need GitLab credentials.

### Use another model provider

The Pi adapter uses the [AI SDK](https://ai-sdk.dev) model registry. Name a model as `provider:model` in `AF_AUTHOR_MODEL`, `AF_REVIEWER_MODEL`, or a TLA's `authorModel` and `reviewerModel`, and configure credentials for that provider. The worker supports `vertex`, `google` and `anthropic`. A bare name such as `gemini-3-pro` belongs to `AF_MODEL_PROVIDER`. Author and reviewer can be on different providers.

With `AF_MODEL_PROVIDER=vertex`, switch either role to Claude by setting its model to a Vertex ID starting with `claude-`. You can also use `vertex:claude-...` with any default provider. Both Gemini and Claude use the configured Vertex project, location and Google credentials. See [worker configuration](docs/pi-sdk.md#configure-the-worker).

To add a provider the SDK supports, install its `@ai-sdk/*` package in `packages/models` and add an entry to `factories` in `packages/models/src/models.ts`, with any provider defaults it should always get. Add its settings to the env schema in `packages/core/src/config.ts`.

### Add a sandbox provider

Implement `SandboxProvider` from `packages/core/src/ports/sandbox.ts` (`create` returns a `Sandbox` with `exec`, `readFile`, `writeFile`, `destroy`) and `cleanup` removes sandboxes left behind by crashed workers) and register it in `createSandboxProvider` in `apps/worker/src/providers.ts`. Run the shared contract suite, `describeSandboxContract` from `@af/core/testing/sandbox-contract`, against it from the adapter's tests. Select it with `AF_SANDBOX_PROVIDER`. `packages/sandbox-process` is the smallest one to read.

### Add an auth provider

Implement `AuthProvider` from `packages/core/src/ports/auth.ts`: one method that takes the request's `Authorization` header and returns a `Principal` or null. For Okta, the existing [OIDC sign-in](docs/agent-integrations.md#okta-and-gitlab) issues a factory token. A new adapter is only needed for a different authentication protocol. Register it in `createAuthProvider` in `apps/api/src/auth.ts` and select it with `AF_AUTH_PROVIDER`. The API routes do not change.

### Add a client (Slack, Teams, another agent)

A client is a thin adapter over `@af/client`; the contract it speaks is `packages/core/src/api-contract.ts`. A chat bot does this:

1. Map the chat user to a factory identity and call the API as that user.
2. On a mention, ask the user to choose a repository from `GET /v1/catalog`. Send `prompt` and the selected `repo` to `POST /v1/tasks`.
3. Follow the task with `followTask` from `@af/client` (the SSE stream) and post progress to the thread.
4. When the task stops in `awaiting_input`, render `pendingInput.question` and `pendingInput.options`. Questions are deliberately generic (a question, options, optional free text), so the bot does not need to know what kind of question it is.
5. Send the user's answer with `POST /v1/tasks/:id/reply`.
6. When the task completes, post the PR link from `result` and the author's reply (`summary` on the `task.completed` event).
7. A later message in the same thread is a follow-up: `POST /v1/tasks/:id/messages`, then follow the task again.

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

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `feat: AIC-1234 - message`, with the ticket number when there is one and without it otherwise (`fix(worker): stop a hung runner`). `pnpm install` sets up a git hook that checks each one; in a pipeline, `pnpm commitlint --from <target branch>` checks all of a branch's.

### Testing

Use `pnpm test <path>` while editing and `pnpm check` before handing off a change. The default run skips database suites unless `TEST_DATABASE_URL` is set. The [testing guide](docs/testing.md) covers running all integrations, reading failures and choosing the right test for a change.

[CI](.github/workflows/test.yml) runs the static checks, PostgreSQL and sandbox integrations, coverage and builds. [Vitest](vitest.config.ts) requires 85% of lines, statements and functions and 80% of branches across workspace source. Pull requests must also cover 85% of changed executable lines. Open `coverage/index.html` to inspect missed branches.

Services run from TypeScript source with `tsx`; there is no compile step for them. To run the factory always-on in the cloud, see [docs/cloud-run.md](docs/cloud-run.md). How a repository chooses the environment its commands run in (image, Dockerfile, dev container, pinned tool versions) is in [docs/environments.md](docs/environments.md).
