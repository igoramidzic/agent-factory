# Running on one machine

`AF_PROFILE=local` runs the factory on your laptop for one person: no sign-in, your own GitHub login and Git, and commands in Podman containers. It is the same code as a deployment, and [chats](workspace-chat.md) work the same way. A profile is only a set of defaults (`PROFILES` in [`config.ts`](../packages/core/src/config.ts)), so every setting can still be set on its own.

| Setting              | `cloud`, the default                                      | `local`                                                   |
| -------------------- | --------------------------------------------------------- | --------------------------------------------------------- |
| `AF_AUTH_PROVIDER`   | `token`: [sign-in or API tokens](cloud-run.md#signing-in) | `local`: you are the one user                             |
| `AF_GITHUB_ENABLED`  | `false`                                                   | `true`                                                    |
| `AF_GITLAB_ENABLED`  | `true`                                                    | `false`                                                   |
| `AF_SANDBOX_RUNTIME` | `docker`                                                  | `podman`                                                  |
| `AF_SANDBOX_IMAGE`   | `node:24-bookworm`                                        | `agent-factory-sandbox:latest`, built on your machine     |
| `AF_JIRA_DEMO`       | `false`                                                   | `true`: [a made-up Jira](agent-integrations.md#jira-demo) |

**Anything on this machine can act as you.** Without a sign-in, any local program that reaches `127.0.0.1:8080` can start chats. The API refuses to start on another address, and it answers only pages that are served from this machine. [GitLab reviews](gitlab-reviews.md) need [a GitLab account that you connected](#gitlab).

## Quick start

You need Node.js 24, pnpm (`corepack enable`), Git and [Podman](https://podman.io). Docker is used only if you set `AF_SANDBOX_RUNTIME=docker`.

```sh
pnpm install
cp .env.local.example .env
```

Set up [model access](pi-sdk.md#configure-the-service) in `.env`. For Claude, for example:

```dotenv
AF_AUTHOR_MODEL=anthropic:claude-opus-5-5
ANTHROPIC_API_KEY=<key>
```

Then sign in to [GitHub](#github) with `gh auth login`, or add [local repositories](#local-git-repositories) to `config/factory.yaml`, and start everything.

```sh
pnpm dev
```

It does the following, and says what it is doing.

1. Creates `.env` and `config/factory.yaml` from the local examples if they are missing.
2. Checks that Podman runs.
3. Starts PostgreSQL in the container `af-postgres`, unless `DATABASE_URL` already answers.
4. Builds the [default image for commands](environments.md#images) if it is missing, which takes a few minutes. `AF_DEV_SKIP_IMAGE=1` skips that. If the build fails, chats can still read and edit.
5. Starts the API and the web app, and opens `http://localhost:5173`. `AF_DEV_NO_OPEN=1` leaves the browser alone.

Restart it after a change to `.env`. The catalog, `config/factory.yaml`, is read again whenever you save it. With `AF_AUTO_MIGRATE=false` the API does neither that nor the database migrations: run `pnpm admin migrate` and `pnpm admin sync` yourself.

Ctrl-C stops the API and the web app. Chats that were at work go on at the next start. PostgreSQL keeps running. `pnpm dev:stop` stops it as well and removes the containers of chats. Another checkout may use the same database container, so check that first.

`.env` and `config/factory.yaml` are ignored by Git. Keep keys and settings of this machine there.

## GitHub

Chats read and publish through the GitHub CLI's active account on the machine that runs the API. Sign in with `gh auth login --hostname github.com` and check with `gh auth status`. A `GH_TOKEN` or `GITHUB_TOKEN` in the API's environment takes the place of that login.

[Create a project](projects.md#create-a-project) and pick its repositories. The picker searches those of your account by name and description. Archived repositories and those you cannot push to are listed with the reason. The list is up to a minute old.

Repositories need no entry in the catalog. Add one for a repository that needs settings of its own, such as `setup` or `readOnly`:

```yaml
version: 1
tlas:
  - key: DEV
    name: Personal
    scmProvider: github
    repos:
      - name: demo
        slug: your-login/demo
        readOnly: true # chats can read it, never change it
```

A chat [opens a pull request](workspace-chat.md#publish-deliberately) when you ask for one, and adds later commits to the same branch.

[Auto review](auto-review.md#run-it-on-your-machine) is a program of its own that comments on the pull requests of the repositories you name. `pnpm dev` does not start it.

`pnpm codebase-index` reads all repositories of the GitHub accounts you name into the [codebase index](codebase-index.md#run-it-on-your-machine), so that chats know what is in them and how they are linked. Run it whenever you like, or every night.

`pnpm admin:web` starts the [admin app](admin.md) at <http://localhost:8100>. It shows how your chats, auto review and the index are doing.

## Local Git repositories

A team with `scmProvider: git`, the default of the local example, uses repositories on this machine. `slug` is an absolute path or a `file://` URL, to a checkout or a bare repository.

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

Chats read what is committed there. Changes in the working tree are left out. Publishing pushes a new branch to that same repository. There is no request to open.

## GitLab

1. Turn it on in `.env`, then restart.

   ```sh
   AF_GITLAB_ENABLED=true
   AF_SCM_GITLAB_URL=https://gitlab.example.com   # leave out for gitlab.com
   ```

2. Add an application in GitLab under **Preferences → Applications**, with the redirect URI `http://localhost:5173/`, the `api` scope and **Confidential** turned off. Put its ID in `.env` as `AF_GITLAB_OAUTH_CLIENT_ID` and restart.
3. Connect your account under **Settings → Plugins → GitLab**, as in a deployment. You need the Developer role or higher in each project.

To use an access token with the `api` scope instead, set it in `.env` as `GITLAB_TOKEN`. The plugin is then gone. This also takes the token of a project or group, whose bot user opens the merge requests.

The picker then also searches the GitLab projects you are a member of. One that you pick for the first time is saved as `gitlab/<name>`. To list projects in the catalog instead, set `scmProvider: gitlab` on the team and use the project path with its groups as the slug, such as `my-group/payments/api`.

Leave `AF_SCM_GITLAB_GIT_URL_TEMPLATE` unset. With another address for Git, such as SSH, chats can read but not publish.

## What chats may publish

| Setting                                             | Effect                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------- |
| `AF_SCM_GIT_MODE=read-only`                         | Nothing is pushed to GitHub or local repositories                    |
| `AF_SCM_GITLAB_MODE=read-only`                      | Nothing is pushed to GitLab                                          |
| `readOnly: true` on a repository in the catalog     | Chats cannot change it                                               |
| `AF_CHAT_AUTO_PUBLISH=false`                        | Publishing always takes a click, also when your message asked for it |
| `AF_SCM_GIT_AUTHOR_NAME`, `AF_SCM_GIT_AUTHOR_EMAIL` | The author of the commits. Default: your Git identity                |

`AF_CHAT_SHELL=false` turns commands off. The [other chat settings](workspace-chat.md#choose-the-deployment-settings) and [dictation](cloud-run.md#dictation) work as in a deployment. Browsers offer the microphone on `localhost`.

## Behind a corporate network

| What                          | Reached by                               | When it is blocked                                                                                                                                                     |
| ----------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base image `node:24-bookworm` | the image build                          | `AF_SANDBOX_BASE_IMAGE=<your registry>/node:24-bookworm`, or another image based on Debian or Ubuntu                                                                   |
| `postgres:16-alpine`          | `pnpm dev`                               | `AF_POSTGRES_IMAGE=<your registry>/postgres:16`, or point `DATABASE_URL` at a PostgreSQL you already have                                                              |
| Debian packages, Go and Rust  | the image build                          | Proxy variables in your shell (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`) are passed to the build. `AF_SANDBOX_BUILD_NETWORK=host` if the proxy listens on this machine. |
| A TLS-inspecting proxy        | the build and every sandbox              | Put the organisation's root certificates (`*.crt`, PEM) in `deploy/sandbox/certs/` and rebuild. The system, Node and Git then trust them.                              |
| The same proxy                | the API, the codebase index, auto review | Set `NODE_EXTRA_CA_CERTS` in `.env` to a file with those certificates, or `NODE_USE_SYSTEM_CA=1` to trust those of this machine.                                       |
| Package registries            | commands in a chat                       | `AF_SANDBOX_ENV=HTTPS_PROXY,HTTP_PROXY,NO_PROXY` for a proxy, and `AF_SANDBOX_FILES` for settings without secrets                                                      |
| GitLab, GitHub and the model  | the API, the codebase index, auto review | `HTTPS_PROXY` and `NO_PROXY` in `.env` or your shell. `NODE_USE_ENV_PROXY=0` leaves the proxy out                                                                      |
| Public web pages              | the API                                  | Behind a proxy, chats read them only with `AF_CHAT_WEB_PROXY=true`                                                                                                     |

Go and Rust come from `go.dev`, `sh.rustup.rs` and `static.rust-lang.org`. Run `pnpm sandbox:build` to rebuild the image after a change.
