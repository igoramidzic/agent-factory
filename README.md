# Agent Factory, local edition

Hand a coding task to a background agent and get a branch back. A task is a sentence in plain language; the factory finds the repository, starts a container on this machine, lets an agent CLI make the change in it, runs the repository's lint and tests, puts the change through an adversarial review by a second agent, and pushes a branch.

This is the `keybank` branch: everything runs on one laptop. No cloud, no GitHub, no Fly.io.

|                | `main`                          | this branch                                                |
| -------------- | ------------------------------- | ---------------------------------------------------------- |
| Where it runs  | Fly.io machines, Cloudflare     | Podman or Docker on this machine, started by `pnpm dev`    |
| The agent      | A model loop in the worker      | An agent CLI inside the container (Antigravity by default) |
| Source control | GitHub API, opens pull requests | Plain `git` with your own credentials, pushes a branch     |
| Sign-in        | GitHub device flow, API tokens  | None: the API listens on this machine only and you are you |
| Web app        | Agents, Tasks                   | The same, plus Containers (see them, kill them)            |
| Removed        |                                 | `scm-github`, `sandbox-fly`, Fly and Cloudflare deployment |

```
  Web app (localhost:5173)      CLI (`pnpm af`)      MCP server
            \                        |                  /
             v                       v                 v
  +---------------------+        +--------------------------------------+
  | API (/v1)           | <----> | PostgreSQL (a container)             |
  | 127.0.0.1:8080      |        | tasks, event log, questions,         |
  | SSE event streams   |        | checkpoints, catalog, work queue     |
  +---------------------+        +--------------------------------------+
                                        ^
                                 +------+-------+     git fetch / git push
                                 | Worker       | --------------------------> your git remote
                                 +------+-------+     (your SSH key or credential helper)
                                        |
            resolve -> implement -> review -> publish
                                        |
                                        v  podman | docker
                    +------------------------------------------+
                    | One container per task                   |
                    |   the repository, cloned from a bundle   |
                    |   the agent CLI (agy) doing the work     |
                    |   the repository's own checks            |
                    +------------------------------------------+
```

## Quick start

You need Node.js 22.12 or newer, pnpm (`corepack enable`), git, and Podman or Docker.

```sh
pnpm install
pnpm dev
```

`pnpm dev` does the rest and tells you what it is doing:

1. Creates `.env` and `config/factory.yaml` from the examples, if they are not there.
2. Picks the container runtime: Podman, or Docker when there is no Podman.
3. Starts PostgreSQL in a container (`af-postgres`), unless `DATABASE_URL` already answers.
4. Builds the sandbox image (`agent-factory-sandbox:latest`) with the Antigravity CLI in it, the first time.
5. Starts the API, the worker and the web app, and opens the web app in your browser.

Ctrl-C stops the three programs; tasks in flight go back in the queue and carry on at the next start. `pnpm dev:stop` also stops PostgreSQL (its data is kept) and removes any sandbox container left behind.

Then two things need your input, both in files `pnpm dev` created:

**1. Give the agent its credentials** in `.env`. For Antigravity with a Gemini API key:

```sh
AF_AGENT_ENV=GEMINI_API_KEY
GEMINI_API_KEY=...
AF_SANDBOX_FILES=config/agy-settings.gemini.json:/root/.gemini/antigravity-cli/settings.json
```

For Google Cloud credentials, another agent, or a different model, see [The agent](#the-agent).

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

Then press **New task** in the web app.

## The web app

`http://localhost:5173`, opened by `pnpm dev`. There is no sign-in.

- **Agents**: every task in progress (its stage, which of the author and reviewer is on it, the command it is running), the containers on this machine, and what finished recently.
- **Tasks**: all your tasks. A task's page shows its history as it happens: what the agent said, each command it ran, the checks, each review round. From there you answer its questions, cancel it, or delete it.
- **Containers**: every sandbox container the factory has running, with its task, image, CPU and memory. **Kill** removes the container; a task still running in it is cancelled. Only containers the factory made are listed or can be removed.
- **Talking to a task.** The box at the bottom of a task's page sends it a message:
  - While it is working, the message **steers** it. The agent is stopped in the middle of its step, given your message, and carries on in the same conversation and the same container.
  - Once it has finished (or failed, or was cancelled), the message is a **follow-up**. A new container starts from the branch already pushed, the agent is told what was asked and what it did in the earlier turns, and the result is one more commit on the same branch. (The agent CLI's own memory of the earlier turn is gone with its container; with `AF_AGENT_ENGINE=api` the full conversation is kept.)

The same is available from a terminal (`pnpm af`, see [CLI](#cli)) and over MCP.

## The agent

With `AF_AGENT_ENGINE=cli` (the default) the agent is a command-line program inside the container. The factory writes it a brief (the task, the rules, how to hand in the result), runs it in the repository, shows its output in the task's history as it arrives, and reads the result it leaves in a file. The reviewer is the same program, started fresh with a different brief.

### Antigravity (`AF_AGENT_CLI=antigravity`, the default)

The sandbox image installs `agy` with Google's installer. The factory runs it as:

```sh
agy -p "<brief>" --dangerously-skip-permissions --output-format stream-json [--model <AF_AGENT_MODEL>]
```

and continues a conversation with `--conversation <id>`. Permission prompts are skipped because nobody is there to answer them; the container is the boundary.

Credentials, one of:

| How                      | `.env`                                                                                                                                                                                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gemini API key           | `AF_AGENT_ENV=GEMINI_API_KEY`, `GEMINI_API_KEY=...`, and `AF_SANDBOX_FILES=config/agy-settings.gemini.json:/root/.gemini/antigravity-cli/settings.json` (the CLI uses the key only with `"modelProvider": "gemini"` in its settings)                                                               |
| Google Cloud credentials | Run `gcloud auth application-default login` once, then `AF_AGENT_ENV=AGY_ADC_AUTH=true,GOOGLE_CLOUD_QUOTA_PROJECT=<project>,GOOGLE_CLOUD_LOCATION=<region>` and `AF_SANDBOX_FILES=~/.config/gcloud/application_default_credentials.json:/root/.config/gcloud/application_default_credentials.json` |

`AF_AGENT_ENV` is a comma-separated list: `NAME` copies the value from `.env` or your shell, `NAME=value` sets one. These variables go to the agent's own command and to nothing else in the container. `AF_SANDBOX_FILES` copies files from this machine into each new container (`host-path:/container/path`, comma-separated).

`AF_AGENT_MODEL` and `AF_AGENT_REVIEWER_MODEL` choose the model (`agy models` lists them); a TLA's `authorModel` and `reviewerModel` in the catalog override them. Empty means the CLI's own default.

What has been checked, and what has not: the image build, the flags above, the event stream and the Gemini-key route were run against `agy` 1.5.29 in the container, as root and without a terminal, up to the point where Google refused a made-up key. **A task has not been run with real credentials**; the complete pipeline was run with a scripted stand-in agent that speaks the same event stream. If `agy` prints nothing when run this way on your machine, set `AF_AGENT_PTY=true` to give it a pseudo-terminal.

### Another agent

Claude Code is built in: `AF_AGENT_CLI=claude`, `AF_AGENT_ENV=ANTHROPIC_API_KEY`, and `AF_AGENT_INSTALL=curl -fsSL https://claude.ai/install.sh | bash` before `pnpm sandbox:build`.

Any other CLI that can run without a person works with `AF_AGENT_CLI=custom`:

```sh
AF_AGENT_COMMAND=my-agent --prompt-file "$AF_PROMPT_FILE" --yes
AF_AGENT_INSTALL=<how to install it in the image>
```

The command runs in the repository. It gets `AF_PROMPT_FILE` (the brief), `AF_RESULT_FILE` (where the brief tells it to write its result), `AF_ROLE` (`author` or `reviewer`) and `AF_MODEL`. Optional: `AF_AGENT_RESUME_COMMAND` to continue conversation `$AF_SESSION`, and `AF_AGENT_OUTPUT` (`antigravity`, `claude` or `text`) for how to read what it prints. Without a resume command, a steered or nudged agent starts a new conversation and is told to look at the working tree.

### Without an agent CLI

`AF_AGENT_ENGINE=api` runs the model loop in the worker instead, calling a model API directly (Google, Anthropic or OpenAI through the Vercel AI SDK), with the container only executing its commands. See the "Models" section at the end of `.env.example`.

## Source control: plain git

The worker uses the `git` on this machine with your own credentials: whatever lets you `git push` from a terminal (an SSH key, a credential helper). There is no token in `.env` and no API.

- **Reading.** The worker keeps a bare mirror of each repository under `.agent-factory/repos/` and fetches it before each task. The container gets the code as a bundle, so it holds no credential and has no route to push.
- **Writing.** When a change has passed its checks and its review, the worker reads the changed files out of the container, builds one commit, and pushes it as a new branch: `agent-factory/<task id>-<title>`. Follow-ups add commits to that branch. It never force-pushes over a branch that has moved: if someone else pushed to it, the update fails.
- **No merge request is opened.** The task's page shows the branch and the commit. If the remote answers the push with a link to create a merge request (GitLab and Bitbucket do), the page has a button for it.
- The commit's author is your git identity (`AF_SCM_GIT_AUTHOR_NAME` and `AF_SCM_GIT_AUTHOR_EMAIL` change it); the message names the task and who asked.
- `AF_SCM_GIT_URL_TEMPLATE=git@gitlab.example.com:{slug}.git` lets catalog slugs be short (`my-group/payments-api`). `AF_SCM_GIT_MODE=read-only`, or `readOnly: true` on a repo, never pushes: the task ends with a patch you can read in the web app.

**GitLab later.** Merge requests, review requests and comments belong in an SCM adapter of their own. The pipeline already has that path (it is what `main` uses for GitHub): implement `ScmProvider` from `packages/core/src/ports/scm.ts` with `opensPullRequests = true` in a `packages/scm-gitlab`, register it in `apps/worker/src/providers.ts`, and set `scmProvider: gitlab` in the catalog. `packages/scm-git` is the adapter to start from. Giving the agent a GitLab MCP server instead is a matter of `AF_SANDBOX_FILES` (its MCP configuration) and `AF_AGENT_ENV` (its token).

## Behind a corporate network

Everything the laptop has to reach, and the setting for when it cannot:

| What                                 | Reached by                   | When it is blocked                                                                                                                                                                                                      |
| ------------------------------------ | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base image `node:22-bookworm`        | the image build              | `AF_SANDBOX_BASE_IMAGE=<your registry>/node:22-bookworm` (any Debian or Ubuntu based image)                                                                                                                             |
| `postgres:16-alpine`                 | `pnpm dev`                   | `AF_POSTGRES_IMAGE=<your registry>/postgres:16`, or point `DATABASE_URL` at a PostgreSQL you already have                                                                                                               |
| Debian packages, the `agy` installer | the image build              | Proxy variables in your shell (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`) are passed to the build. `AF_SANDBOX_BUILD_NETWORK=host` if the proxy listens on this machine. `AF_AGENT_INSTALL` replaces the install command. |
| A TLS-inspecting proxy               | the build and every sandbox  | Put the organisation's root certificates (`*.crt`, PEM) in `deploy/sandbox/certs/` and rebuild. They are trusted by the system, Node and git.                                                                           |
| The model API                        | the agent, in the container  | `AF_SANDBOX_ENV=HTTPS_PROXY,HTTP_PROXY,NO_PROXY` gives every sandbox the proxy; `AF_SANDBOX_NETWORK=host` if it listens on this machine                                                                                 |
| Package registries                   | the repository's setup steps | The same `AF_SANDBOX_ENV`; registry settings (`.npmrc` and the like) with `AF_SANDBOX_FILES`                                                                                                                            |
| Your git remote                      | the worker, on the host      | Nothing to set: it is your own `git`                                                                                                                                                                                    |

`pnpm sandbox:build` rebuilds the image after any of these change. If the build fails, the web app still starts and says why tasks cannot run.

This was developed and run on Linux with Docker; the code paths for Podman are the same commands and are covered by the adapter's tests, but `pnpm dev` itself has not been run against Podman, macOS or Windows. On Windows, running it inside WSL 2 is the route most likely to work unchanged.

## The life of a task

1. **Intake.** The request is stored as `queued` and every later step appends to the task's event log, which clients read as a list or a live stream.
2. **Repo resolution.** If the request names the TLA and repo (the form's fields, `KEY/payments-api`, a slug), it starts straight away. Otherwise the task asks you to pick from the candidates.
3. **Execution.** The worker starts a container, clones the repository at the base branch, and runs the setup steps. The author agent works in the container. While it works, the pipeline saves the state of the working tree every 30 seconds, so a restarted worker continues instead of starting over. When the author is done, the pipeline (not the agent) runs the repository's checks. Checks that already fail on the base commit do not count against the change; a check the change broke goes back to the author.
4. **Adversarial review.** A reviewer agent starts fresh: it gets the task, the diff and the check results, never the author's conversation. It returns findings with a severity; `blocker` and `major` findings block. The author fixes or disputes each, and the reviewer rules on the answers in the next round. The loop ends when no blocking finding is open, at a deadlock, or at the round limit (3 by default).
5. **Escalation.** Unresolved disagreements come to you, each with both positions, and the task waits. Nothing is held while it waits: the change is stored as a patch in PostgreSQL and the container is removed.
6. **Publish.** The worker pushes the branch. If a check that passed on the base commit still fails, the task says so.
7. **Follow-ups and steering**, as described under [The web app](#the-web-app). A task that failed or was cancelled can be continued the same way; work it had not pushed is picked up from its checkpoint.

No client holds task state. Close the browser, stop `pnpm dev`, start it again: every task is there with its history.

## Configuration

**`.env`**: infrastructure, credentials, limits. Every variable is listed with its default in [.env.example](.env.example); the schema is `packages/core/src/config.ts`. The ones that matter most:

| Variable                               | Default                        | What it does                                                      |
| -------------------------------------- | ------------------------------ | ----------------------------------------------------------------- |
| `AF_AGENT_CLI`                         | `antigravity`                  | `antigravity`, `claude` or `custom`                               |
| `AF_AGENT_ENV`                         |                                | The agent's credentials, given to its command only                |
| `AF_AGENT_MODEL`                       | the CLI's default              | The model the agent uses                                          |
| `AF_AGENT_TIMEOUT_MINUTES`             | `60`                           | One run of the agent is stopped after this long                   |
| `AF_SANDBOX_RUNTIME`                   | `podman`                       | `podman` or `docker`; `pnpm dev` uses whichever is installed      |
| `AF_SANDBOX_IMAGE`                     | `agent-factory-sandbox:latest` | The image tasks run in; it must contain the agent                 |
| `AF_SANDBOX_MEMORY`, `AF_SANDBOX_CPUS` | `4g`, `2`                      | Limits per container                                              |
| `AF_SANDBOX_ENV`, `AF_SANDBOX_FILES`   |                                | Environment and files for every sandbox (no secrets in the first) |
| `AF_WORKER_CONCURRENCY`                | `2`                            | Tasks worked on at once, each in its own container                |
| `AF_MAX_REVIEW_ROUNDS`                 | `3`                            | Review rounds before disagreements come to you                    |
| `AF_SCM_GIT_URL_TEMPLATE`              |                                | How a short slug becomes a clone URL                              |
| `AF_DATA_DIR`                          | `.agent-factory`               | Where the repository mirrors are kept                             |

**`config/factory.yaml`**: the catalog, which repositories the factory may work on, grouped into TLAs (three-letter team keys). [config/factory.example.yaml](config/factory.example.yaml) shows every field. A repo can carry `setup` and `verify` commands, a `defaultBranch`, `aliases`, and `readOnly`.

**`.agent-factory.yml` in a repository** states how it is prepared and verified:

```yaml
setup:
  - npm ci
verify:
  - npm run lint
  - npm test
```

The order of precedence is: `setup`/`verify` in the catalog, then this file, then detection from the toolchain (`package.json` scripts named `lint`, `typecheck` and `test`; Go; Cargo; pytest; a Makefile). The file is read from the base commit, so a change cannot weaken its own checks.

**More toolchains in the image.** The default image is Node on Debian. For Rust, Go, .NET and Python together, build `deploy/sandbox/toolchains.Containerfile` and name it as `AF_SANDBOX_BASE_IMAGE`; see [docs/environments.md](docs/environments.md).

## CLI

The web app is the main way in. The terminal client does the same things:

```sh
pnpm af                                  # the chat: start, steer, answer and follow up at one prompt
pnpm af submit "Add input validation to the transfer endpoint" --tla KEY --repo payments-api
pnpm af list
pnpm af status <id>
pnpm af watch <id>
pnpm af send <id> "Rename the helper to roundHalfUp"     # steers, or follows up
pnpm af reply <id> 1
pnpm af cancel <id>
pnpm af delete <id>
```

It talks to `http://127.0.0.1:8080` and needs no login here. `pnpm af --help` lists everything. The MCP server (`apps/mcp-server`) exposes the same operations as tools to an MCP host; see [its README](apps/mcp-server/README.md).

## Security model

- **The push credential never enters a container.** The worker, on the host, fetches and pushes with your git credentials. The container gets the code as a bundle and its work is read back out as files.
- **The agent's credentials do enter the container.** This is the price of running an agent CLI there, and the difference from `main`, where the model key stayed in the worker. They are passed to the agent's own command, not to the repository's setup or checks, but the agent runs with permission prompts off and can read its own environment. Use a key scoped to this purpose. `AF_AGENT_ENGINE=api` keeps the key out of the container.
- Containers get no mounts, no capabilities and no privilege escalation, with limits on memory, CPU and processes. They do have network access, which the agent needs for its model; `AF_SANDBOX_NETWORK` chooses the network. Container isolation is weaker than a VM.
- The API has no sign-in in this edition, so it refuses to start on anything but a loopback address. Anything that can reach `127.0.0.1:8080` on this machine can submit tasks as you. For a shared deployment, `AF_AUTH_PROVIDER=token` brings back per-user API tokens (`pnpm admin token create <email>`).
- The verification plan comes from the base commit, and the pipeline runs the checks itself rather than trusting the agent's account of them. Git hooks are disabled in the workspace.
- Containers are ephemeral: one per run, removed when the run ends or waits on you. Leftovers from a crash are removed at the next start.

## Repository layout

| Path                      | What it is                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `scripts/dev.mjs`         | `pnpm dev`, `pnpm dev:stop`, `pnpm sandbox:build`.                                                                     |
| `apps/api`                | The HTTP API (`/v1`), SSE event streams, the container list, and the operator `admin` command.                         |
| `apps/worker`             | Claims tasks from PostgreSQL and runs the pipeline. The only place that wires adapters to ports.                       |
| `apps/web`                | The web app. React and shadcn/ui, served by Vite.                                                                      |
| `apps/cli`                | The `af` command line client.                                                                                          |
| `apps/mcp-server`         | A stdio MCP server over the same API.                                                                                  |
| `packages/core`           | Domain model, ports, API contract, config, the pipeline, the review protocol, and the two agent engines (`src/agent`). |
| `packages/db`             | PostgreSQL store, migrations, catalog sync, LISTEN/NOTIFY.                                                             |
| `packages/client`         | Typed client for the API, shared by the web app, the CLI and the MCP server.                                           |
| `packages/scm-git`        | SCM port on plain git: bare mirrors, bundles for the sandbox, branches pushed with host credentials.                   |
| `packages/sandbox-docker` | Sandbox port on containers through the `podman` or `docker` CLI.                                                       |
| `deploy/sandbox/`         | `Containerfile` for the sandbox image (base + agent CLI), `certs/` for extra root certificates, the toolchains image.  |
| `config/`                 | The catalog example and the Antigravity settings file for API-key sign-in.                                             |

The database still has the tables `main` uses for GitHub accounts and workspaces; nothing here reads or writes them.

Background: [decision log](docs/decisions.md) and [research](docs/research.md), both written for `main`.

## Development

```sh
pnpm check          # format check, lint, typecheck, tests
pnpm format
```

Database tests (the store, the API, the worker loop, an in-process end-to-end run) need a PostgreSQL server; each test file creates and drops its own database on it. Without `TEST_DATABASE_URL` they are skipped.

```sh
TEST_DATABASE_URL=postgres://af:af@localhost:5432/agent_factory pnpm test
```

The container adapter's contract tests run against a real runtime:

```sh
AF_TEST_SANDBOX_RUNTIME=podman pnpm --filter @af/sandbox-docker test
```

`pnpm dev:api`, `pnpm dev:worker` and `pnpm dev:web` start one program each, for when you want them in separate terminals. Services run from TypeScript source with `tsx`; there is no compile step.
