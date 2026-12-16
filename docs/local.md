# Running on one machine: the local profile

`AF_PROFILE=local` runs the whole factory on one laptop with no cloud service: tasks run in Podman (or Docker) containers on this machine, an agent CLI inside the container does the coding, and the result is a branch pushed with your own git credentials. There is no sign-in.

It is the same code as the deployed factory. A profile is only a set of defaults (`PROFILES` in `packages/core/src/config.ts`), and every setting can still be set on its own:

| Setting                        | `cloud` (default, what is deployed) | `local`                                             |
| ------------------------------ | ----------------------------------- | --------------------------------------------------- |
| `AF_AUTH_PROVIDER`             | `token`: API tokens, GitLab sign-in | `local`: no sign-in, you are the one user           |
| `AF_AGENT_ENGINE`              | `api`: the model loop in the worker | `cli`: an agent CLI inside each sandbox             |
| `AF_SANDBOX_RUNTIME`           | `docker`                            | `podman`                                            |
| `AF_SANDBOX_IMAGE`             | `node:24-bookworm`                  | `agent-factory-sandbox:latest` (has the CLI)        |
| `scmProvider` (in the catalog) | `gitlab`: opens merge requests      | `git` in the local catalog example: pushes a branch |

Switching is one line in `.env`, `AF_PROFILE=local` or `AF_PROFILE=cloud`, plus the credentials that profile needs. The pieces also mix: an agent CLI with GitLab merge requests is `AF_PROFILE=local` with `scmProvider: gitlab` in the catalog and a `GITLAB_TOKEN`; one catalog can have TLAs on `gitlab` and TLAs on `git` at the same time.

## Quick start

You need Node.js 24, pnpm (`corepack enable`), git, and Podman. Docker is not needed and is never used unless `AF_SANDBOX_RUNTIME=docker` asks for it.

```sh
pnpm install
pnpm dev
```

`pnpm dev` does the rest and tells you what it is doing:

1. Creates `.env` and `config/factory.yaml` from the local examples (`.env.local.example`, `config/factory.local.example.yaml`), if they are not there.
2. Checks the container runtime: Podman. (It does not fall back to Docker; only `AF_SANDBOX_RUNTIME=docker` selects it.)
3. Starts PostgreSQL in a container (`af-postgres`), unless `DATABASE_URL` already answers.
4. Builds the sandbox image (`agent-factory-sandbox:latest`) with the Antigravity CLI in it, the first time.
5. Starts the API, the worker and the web app, and opens the web app in your browser.

Ctrl-C stops the three programs; tasks in flight go back in the queue and carry on at the next start. `pnpm dev:stop` also stops PostgreSQL (its data is kept) and removes any sandbox container left behind.

Then two things need your input, both in files `pnpm dev` created:

**1. Give the agent its credentials** in `.env`. For Claude, follow [Claude with Podman](#claude-with-podman). For Antigravity with a Gemini API key:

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

The repository picker on **Tasks** reads this file. With a GitLab token it also finds the GitLab projects you can push to: see [GitLab](#source-control-gitlab-with-merge-requests).

On **Tasks**, type a request, choose a repository and press Enter. Shift+Enter adds a line. This browser saves the unsent prompt and repository in local storage, with a separate draft for each task’s follow-up. Sending clears the corresponding draft.

## The web app

`http://localhost:5173`, opened by `pnpm dev`. There is no sign-in with the local profile.

- **Tasks** shows active work and recent results. **Show more** expands the list. Open a task to see the request, live activity, commands, checks and review rounds. You can answer questions, send follow-ups or cancel an active task.
- **Containers** lists local sandboxes. Click a container’s status here or on its task to see the full name, image, resource usage and task logs. **Kill** removes the container and cancels its task.
- Open the profile menu to change **Notifications** or **Theme**.
- **Talking to a task.** The box at the bottom of a task's page sends it a message:
  - While it is working, the message **steers** it. The agent is stopped in the middle of its step, given your message, and carries on in the same conversation and the same container.
  - After cancellation, choose **Resume task** to send “Continue where you left off.” Or type new instructions and choose **Send and resume**. The box is disabled while the worker stops.
  - A **follow-up** after completion, failure or cancellation starts a new turn in the same conversation. A new container can use saved work or the branch already pushed. Changes made since the last checkpoint may be lost. The agent gets the earlier requests and outcomes. The agent CLI's own memory ends with its container. With `AF_AGENT_ENGINE=api` the full conversation is kept.

The same is available from a terminal (`pnpm af`, see [CLI](../README.md#cli-reference)) and over MCP.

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

Or sign in yourself, with no key at all: set `AF_SANDBOX_VOLUMES=agent-factory-agent-home:/root/.gemini` and run `pnpm agent:login` once. It starts `agy` in a container with that volume; sign in when it asks, then quit. The sign-in stays in the volume on this machine and every task's container mounts it. Repository code a task runs can read it there, as it can with the other two.

`AF_AGENT_ENV` is a comma-separated list: `NAME` copies the value from `.env` or your shell, `NAME=value` sets one. These variables go to the agent's own command and to nothing else in the container. `AF_SANDBOX_FILES` copies files from this machine into each new container (`host-path:/container/path`, comma-separated).

`AF_AGENT_MODEL` and `AF_AGENT_REVIEWER_MODEL` choose the model (`agy models` lists them); a TLA's `authorModel` and `reviewerModel` in the catalog override them. Empty means the CLI's own default.

If `agy` prints nothing when run this way on your machine, set `AF_AGENT_PTY=true` to give it a pseudo-terminal. What has and has not been run is at the end of this page.

### Another agent

Any other CLI that can run without a person works with `AF_AGENT_CLI=custom`:

```sh
AF_AGENT_COMMAND=my-agent --prompt-file "$AF_PROMPT_FILE" --yes
AF_AGENT_INSTALL=<how to install it in the image>
```

The command runs in the repository. It gets `AF_PROMPT_FILE` (the brief), `AF_RESULT_FILE` (where the brief tells it to write its result), `AF_ROLE` (`author` or `reviewer`) and `AF_MODEL`. Optional: `AF_AGENT_RESUME_COMMAND` to continue conversation `$AF_SESSION`, and `AF_AGENT_OUTPUT` (`antigravity` or `text`) for how to read what it prints. Without a resume command, a steered or nudged agent starts a new conversation and is told to look at the working tree.

### Claude with Podman

Keep machine-specific settings in the ignored `.env` and `config/factory.yaml` files. Each laptop can pull the same branch and run `pnpm install --frozen-lockfile` without changing the other laptop's provider.

For the Anthropic API, set these values in `.env` before running `pnpm dev`. Supply `ANTHROPIC_API_KEY` in your shell or the same file.

```dotenv
AF_PROFILE=local
AF_AGENT_ENGINE=api
AF_SANDBOX_RUNTIME=podman
AF_SANDBOX_IMAGE=docker.io/library/node:24-bookworm
AF_AUTHOR_MODEL=anthropic:claude-opus-5-5
AF_REVIEWER_MODEL=anthropic:claude-opus-5-5
```

The worker calls Claude directly. Podman runs the repository commands, so the image needs the project's tools and no agent CLI. Keep the API key out of `AF_SANDBOX_ENV` and `AF_AGENT_ENV`.

Choose a model available to your account for each role. An explicit prefix selects the provider even when `AF_MODEL_PROVIDER` defaults to Vertex. Check for `authorModel` and `reviewerModel` overrides in your catalog. You can also use `google:` or `vertex:` for Gemini with the corresponding credentials.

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

3. Restart `pnpm dev` and open **Choose repository** on **Tasks**. The repository field searches the GitLab projects you are a member of, as well as the catalog. Those you cannot push to are shown with the reason. A project picked for the first time is given to the factory when the task starts (as `gitlab/<name>`).

   Listing repositories in `config/factory.yaml` works as well, and is where `setup`, `verify` and `readOnly` are set: `scmProvider: gitlab`, with the project path as the slug, subgroups included (`my-group/payments/api`), or a clone URL of the project.

What the token does:

- **Code.** Fetching and pushing are still git, through the same mirror and bundle as plain git, so a container never holds the token. Git authenticates over HTTPS with the token, passed to each git command in its environment: it is not written to the mirror's configuration. If HTTPS git is closed on your network, `AF_SCM_GITLAB_GIT_URL_TEMPLATE=git@gitlab.example.com:{slug}.git` sends git over SSH with your own key, and the token is used for merge requests only.
- **Merge requests.** A finished task opens one from its branch to the base branch, as a draft when checks fail. Follow-ups add a commit and a comment to it. `af submit --repo KEY/payments-api --pr 12`, or "work on !12" in the prompt, continues an existing merge request.

The worker calls the GitLab API with Node's `fetch`, on the host. Behind a TLS-inspecting proxy, give Node the organisation's root certificate with `NODE_EXTRA_CA_CERTS=/path/to/root.pem` in the shell that runs `pnpm dev`; if the API is only reachable through a proxy, also `NODE_USE_ENV_PROXY=1` with `HTTPS_PROXY` set.

No token allowed? Stay on `scmProvider: git` and set `AF_SCM_GIT_PUSH_OPTIONS=merge_request.create`.

## Behind a corporate network

Everything the laptop has to reach, and the setting for when it cannot:

| What                                 | Reached by                   | When it is blocked                                                                                                                                                                                                      |
| ------------------------------------ | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base image `node:24-bookworm`        | the image build              | `AF_SANDBOX_BASE_IMAGE=<your registry>/node:24-bookworm` (any Debian or Ubuntu based image)                                                                                                                             |
| `postgres:16-alpine`                 | `pnpm dev`                   | `AF_POSTGRES_IMAGE=<your registry>/postgres:16`, or point `DATABASE_URL` at a PostgreSQL you already have                                                                                                               |
| Debian packages, the `agy` installer | the image build              | Proxy variables in your shell (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`) are passed to the build. `AF_SANDBOX_BUILD_NETWORK=host` if the proxy listens on this machine. `AF_AGENT_INSTALL` replaces the install command. |
| A TLS-inspecting proxy               | the build and every sandbox  | Put the organisation's root certificates (`*.crt`, PEM) in `deploy/sandbox/certs/` and rebuild. They are trusted by the system, Node and git.                                                                           |
| The model API                        | the agent, in the container  | `AF_SANDBOX_ENV=HTTPS_PROXY,HTTP_PROXY,NO_PROXY` gives every sandbox the proxy; `AF_SANDBOX_NETWORK=host` if it listens on this machine                                                                                 |
| Package registries                   | the repository's setup steps | The same `AF_SANDBOX_ENV`; registry settings (`.npmrc` and the like) with `AF_SANDBOX_FILES`                                                                                                                            |
| Your git remote                      | the worker, on the host      | Nothing to set: it is your own `git`                                                                                                                                                                                    |

The default CLI sandbox includes Go and stable Rust with Cargo, rustup, rustfmt and Clippy. The build downloads missing toolchains from `go.dev`, `sh.rustup.rs` and `static.rust-lang.org`.

`pnpm sandbox:build` rebuilds the image after any of these change. If the build fails, the web app still starts and says why tasks cannot run.

This was developed and run on Linux with Docker; the code paths for Podman are the same commands and are covered by the adapter's tests, but `pnpm dev` itself has not been run against Podman, macOS or Windows. On Windows, running it inside WSL 2 is the route most likely to work unchanged.

## What differs from the cloud profile

- **The agent's credentials are in the container.** With the model loop (`AF_AGENT_ENGINE=api`) the model key stays in the worker. An agent CLI has to hold its own key where it runs. It is passed to the agent's own command, not to the repository's setup or checks, but the agent runs with permission prompts off and can read its own environment. Use a key scoped to this purpose. The push credential still never enters a container.
- **No sign-in.** The API refuses to start with local auth on anything but a loopback address. Any program on this machine that can reach `127.0.0.1:8080` can submit tasks as you. Requests from web pages elsewhere are refused: the API answers only when addressed as `localhost` or `127.0.0.1`, and only to pages served from this machine.
- **Follow-ups get a summary, not the transcript.** The agent CLI's own conversation is gone with its container, so a follow-up is told what was asked and what was done in the earlier turns. Steering a running task keeps the conversation.
- **The repository does not choose its environment.** The agent is part of the image, so every task runs in `AF_SANDBOX_IMAGE` (or a `sandboxImage` from the catalog that also has the agent). A repository's `.agent-factory.yml` image, Dockerfile, dev container and version files are not used; its `setup` and `verify` commands are. See [environments.md](environments.md).
- **No pull request with plain git.** `--pr` and "work on PR #12" need an SCM that has pull or merge requests (`scmProvider: gitlab`).

## What has been run

The complete pipeline was run through `pnpm dev` with Docker and a local git remote: submit, steer mid-run, failed checks sent back for a fix, review, branch pushed, follow-up, Kill from the web app, Ctrl-C shutdown. The agent in that run was a scripted stand-in that prints the same event stream as `agy`. The real `agy` (1.5.29) was installed in the image and run through the pipeline up to the point where Google refused a made-up key. Not yet run: a task with real agent credentials, and `pnpm dev` against Podman, macOS or Windows (on Windows, WSL 2 is the route most likely to work unchanged).
