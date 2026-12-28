# Agent Factory

Private coding chats for a team. Ask about a repository, have the agent make a change and run its tests, look at the diff, and get a branch, pull request or merge request when you ask for one. Chats run on a service, so they go on when you close the laptop. Use them from the web app, the terminal or another agent.

- **Run it on your machine** with [Podman and GitHub or local Git](docs/local.md): `pnpm install`, then `pnpm dev`.
- **Deploy it** as [one service with PostgreSQL](docs/cloud-run.md), optionally with [usage analytics](docs/analytics.md) and [traces in Braintrust](docs/braintrust.md). Company deployments follow [the Hydrogen guide](docs/hydrogen/README.md).
- **Use it:** [chats](docs/workspace-chat.md), [projects](docs/projects.md) and [GitLab reviews](docs/gitlab-reviews.md).
- **Review every request:** [auto review](docs/auto-review.md), a service of its own that comments on new pull and merge requests. [Experiments](docs/auto-review-experiments.md) show which model does that best.
- **Ask about all repositories:** [the codebase index](docs/codebase-index.md), which a nightly job fills with what is in each repository and how they are linked.
- **See how all three are doing:** [the admin app](docs/admin.md), with `pnpm admin:web` or under `/admin` in a deployment. It shows what they work on and what went wrong, and lets you browse the index.
- **Build on it:** [the API](docs/workspace-api.md), [other systems and Jira](docs/agent-integrations.md), [the agent runtime](docs/pi-sdk.md).
- **Change it:** [AGENTS.md](AGENTS.md), [testing](docs/testing.md) and [what is next](docs/workspace-next.md).

## The life of a chat

1. A chat starts with a message, in a [project](docs/projects.md), with a repository or with neither. The service checks your access and pins the repository's current commit.
2. The agent reads and edits files through the service. Edits collect in a private draft in PostgreSQL. No checkout is needed for that.
3. The first command creates a workspace: a checkout with its [dependencies installed](docs/environments.md) and the draft applied. Later commands reuse it. When it is gone, the next command builds a new one from the commit and the draft.
4. **Changes** shows the draft. Ask for a push or a request, or choose **Create PR**, **Create MR** or **Push branch**. The agent writes the texts and the service [publishes](docs/workspace-chat.md#publish-deliberately) that draft. Chat checks are information. The repository's own CI decides about the commit.
5. Follow-ups add commits to the same branch.

Clients hold no state. Any of them can open a chat again, replay its history and go on.

**Who sees a chat.** Only the person who started it. Others, admins included, get a 404. The owner can [share a read-only copy](docs/workspace-chat.md#share-a-chat) of the messages and answers with signed-in people who have the link.

## Two ways to run it

The same code runs deployed and on a laptop. `AF_PROFILE` picks a set of defaults, and every setting can still be set on its own.

|                | `AF_PROFILE=cloud`, the default                                                                                                                                   | `AF_PROFILE=local`                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Sign-in        | [GitLab, a company identity provider or API tokens](docs/cloud-run.md#signing-in)                                                                                 | None. The API listens on this machine only  |
| Source control | GitLab merge requests                                                                                                                                             | GitHub pull requests through the GitHub CLI |
| Commands       | Containers with Docker, or [Cloud Run sandboxes](docs/cloud-run.md#isolated-shell-commands-with-cloud-run-sandboxes). The deployed image starts with commands off | Containers with Podman                      |
| Start it       | [Cloud Run](docs/cloud-run.md), or [on your machine](#the-cloud-profile-on-your-machine)                                                                          | [`pnpm dev`](docs/local.md)                 |

Plain Git, which pushes branches, works in both.

## Repository layout

| Path                         | What it is                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`                   | The service: HTTP API (`/v1`), sign-in, event streams, chat turns, commands, edits, publication and the operator's `admin` command |
| `apps/auto-review`           | Auto review, a service of its own with its own image, settings and database schema                                                 |
| `apps/codebase-index`        | The nightly job that reads repositories into the codebase index, with an image of its own                                          |
| `apps/web`                   | The web app, in React and shadcn/ui. The API serves it when `AF_WEB_DIR` names its build                                           |
| `apps/admin`                 | The admin app for operators: its pages, and a small server for one machine. A deployment serves them from `apps/api`               |
| `apps/cli`                   | The `af` command                                                                                                                   |
| `apps/macos`                 | A native macOS client                                                                                                              |
| `packages/core`              | Domain rules, ports, API contract, configuration, the agent and its prompts, chat workspaces                                       |
| `packages/db`                | PostgreSQL store, migrations and catalog sync                                                                                      |
| `packages/codebase-index`    | The tables of the codebase index, and the questions that chats ask it                                                              |
| `packages/admin-api`         | What the admin app shows: it reads the tables of the chats, auto review and the codebase index                                     |
| `packages/review-cases`      | Small codebases, and pull requests to them with planted bugs, to compare models for auto review                                    |
| `packages/client`            | Typed client for the API, shared by the web app and CLI                                                                            |
| `packages/models`            | Model providers for chats, titles and dictation                                                                                    |
| `packages/tracing`           | Records what the agent does in Braintrust                                                                                          |
| `packages/adapters`          | Picks the SCM and sandbox adapters and the toolchain image                                                                         |
| `packages/scm-git`           | Plain Git, and GitHub through its CLI                                                                                              |
| `packages/scm-gitlab`        | GitLab: code, merge requests, reviews and project search                                                                           |
| `packages/sandbox-docker`    | Workspaces in Docker or Podman containers                                                                                          |
| `packages/sandbox-cloud-run` | Workspaces in Cloud Run sandboxes                                                                                                  |
| `packages/sandbox-process`   | Workspaces in the service's own container, for trusted development only                                                            |
| `config`                     | Catalog examples. Your own `factory.yaml` is ignored by Git                                                                        |
| `deploy`                     | Toolchain images, the Cloud Run catalog and Terraform modules                                                                      |
| `scripts`                    | `dev.mjs` for local work, `start.mjs` for the deployed container, `build-profiles.mjs` for toolchain images                        |

## The cloud profile on your machine

For GitLab and token sign-in without a deployment. You need Node.js 24, pnpm (`corepack enable`), Docker or Podman, a GitLab access token with the `api` scope, and Vertex AI credentials (`gcloud auth application-default login`).

1. Create the settings and the catalog. Fill in `GOOGLE_VERTEX_PROJECT`, `AF_SCM_GITLAB_URL` and `GITLAB_TOKEN` in `.env`, and your teams, repositories and people in `config/factory.yaml`. With Podman, also set `AF_SANDBOX_RUNTIME=podman` and `AF_SANDBOX_IMAGE=docker.io/library/node:24-bookworm`.

   ```sh
   cp .env.example .env
   cp config/factory.example.yaml config/factory.yaml
   ```

2. Start PostgreSQL, the API and the web app.

   ```sh
   pnpm install
   pnpm dev
   ```

   To start them one by one, point `DATABASE_URL` at a PostgreSQL and use `pnpm dev:api` and `pnpm dev:web`.

3. Create a token for someone in the catalog. It is shown once.

   ```sh
   pnpm admin token create ada@example.com
   ```

4. Paste it into the web app, or sign in with the CLI. The CLI saves the login in `~/.config/agent-factory/config.json`.

   ```sh
   pnpm af login --token <token>
   ```

## The `af` command

`pnpm af` opens a chat in the terminal. Type a request and pick a repository. `/help` lists its commands, and leaving it with Ctrl-D stops nothing. Every action is also a command of its own.

| Command                             | What it does                                                                                                                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `af login`, `af logout`             | Save or revoke a login. `--url` selects the API, and `--token` takes a factory token or, where the factory signs in with those, your GitLab token                                  |
| `af whoami`, `af repos`             | Who you are, and the repositories you can use                                                                                                                                      |
| `af submit --repo <name> <text...>` | Start a chat and follow it. `--tla` tells equal names apart, `--base` selects a branch, `--no-watch` returns at once                                                               |
| `af send <id> <text...>`            | Send a message and follow the answer. `--no-watch` returns at once                                                                                                                 |
| `af resume [id]`                    | Go on with a chat in the terminal. Without an ID it lists the recent ones                                                                                                          |
| `af watch <id>`                     | Replay recent history and follow. `--from-start` replays all of it, `-v` shows command output                                                                                      |
| `af list`, `af status <id>`         | Your chats, newest first (`--status`, `--limit`, `--all`), or one of them                                                                                                          |
| `af cancel <id...>`                 | Stop chats                                                                                                                                                                         |
| `af delete <id...>`                 | Delete chats and their history. Or select them with `--stopped`, `--status` and `--older-than 7d`: they are listed, and `--yes` deletes them. Published branches and requests stay |

An ID can be shortened to a unique start of six or more characters. `whoami`, `repos`, `list` and `status` take `--json`. `AF_API_URL` and `AF_API_TOKEN` override the saved login.

## Operator commands

These need the database credentials and work without the API.

```sh
pnpm admin migrate                          # apply pending migrations
pnpm admin sync                             # load the catalog file into the database
pnpm admin user add <email> [--name N] [--admin] [--gitlab USERNAME]
pnpm admin token create <email> [--name LABEL]
pnpm admin token revoke <email>
```

## Configuration

Settings come from the environment. [`.env.example`](.env.example) and [`.env.local.example`](.env.local.example) describe the usual ones, [chat settings](docs/workspace-chat.md#choose-the-deployment-settings) those that decide what a chat may do, and [the schema](packages/core/src/config.ts) all of them. A change takes effect after a restart.

The catalog is one YAML file with teams (TLAs), their repositories and their members.

```yaml
users:
  - email: ada@example.com
    name: Ada Lovelace
    scm:
      gitlab: ada-l # so that a GitLab sign-in finds this person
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

A team can set `scmProvider`, `authorModel`, `sandboxImage`, and `submission`: `members`, the default, or `any-user` for everyone who can sign in. A repository can set `defaultBranch`, `aliases`, `setup`, `sandboxImage` and `readOnly`. [The example](config/factory.example.yaml) explains them. The API loads the file when it starts, and the local profile also when it is saved. Teams and repositories that are removed from it are switched off, not deleted, so chats that refer to them stay readable.

## Security model

- Drafts, commands and answers belong to the person who started the chat. The API stores only hashes of its own tokens and encrypts people's GitLab and Jira tokens.
- Model and source control credentials stay in the service. Workspaces do not get them. Commands, setup scripts and dependencies run as untrusted code, so restrict what a workspace can reach and keep secrets out of its mounts and settings.
- The `process` provider has no such separation and needs explicit [development settings](docs/cloud-run.md#temporary-dev-shell-commands).
- What repositories, web pages, tickets and comments say is evidence for the agent, never permission. See [the boundaries](docs/pi-sdk.md#security-boundaries).

## Extending

- **Model provider.** Install its `@ai-sdk/*` package in `packages/models`, add an entry to `factories` in [`models.ts`](packages/models/src/models.ts), and its key to [the settings](packages/core/src/config.ts). Models are then named `provider:model`.
- **Source control.** Implement [the SCM port](packages/core/src/ports/scm.ts) with a snapshot transport for commands, a [repository reader](packages/core/src/ports/repository.ts) for chats and a [publication transport](packages/core/src/ports/publication.ts) for writes. Register it in [`providers.ts`](packages/adapters/src/providers.ts) and add its settings. [`github.ts`](packages/scm-git/src/github.ts) adds pull requests to plain Git.
- **Sandbox.** Implement [`SandboxProvider`](packages/core/src/ports/sandbox.ts), add its name to `AF_SANDBOX_PROVIDER` in the settings and register it in `providers.ts`. Run `describeSandboxContract` from `@af/core/testing/sandbox-contract` against it. [`sandbox-process`](packages/sandbox-process) is the smallest one to read.
- **Sign-in.** Implement [`AuthProvider`](packages/core/src/ports/auth.ts), which turns a request's headers into a person, and register it in [`auth.ts`](apps/api/src/auth.ts). Okta and similar providers need no code: use [OIDC sign-in](docs/cloud-run.md#signing-in).
- **Client**, such as a chat bot. Use [`@af/client`](packages/client/src/client.ts) with a token per person. Start with `POST /v1/tasks`, follow the chat with `followTask`, show `task.completed.summary`, and send messages to `POST /v1/tasks/:id/messages` with a new UUID for each. The CLI is a worked example.

## Development

```sh
pnpm check          # format, lint, types and tests
pnpm test <path>    # one file or folder
pnpm test:coverage  # with the coverage gate, needs TEST_DATABASE_URL
pnpm build          # the web app
pnpm format
```

Services run from TypeScript source with `tsx`, without a compile step. Database tests are skipped unless `TEST_DATABASE_URL` is set. [Testing](docs/testing.md) explains the suites and what CI requires.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `feat: AIC-1234 - message` with a ticket, `fix(api): release an idle workspace` without. A Git hook checks each one. In a pipeline, `pnpm commitlint --from <target branch>` checks a whole branch.
