# Opening it to other people

Out of the box the factory is operated by hand: an operator lists people and repositories in `config/factory.yaml` and creates each person's token. This page turns on self-service instead. A person runs one command, signs in with GitHub in their browser, picks the repositories the factory may work on, and starts giving it tasks. Nothing is installed.

```sh
npx agent-factory-cli login     # sign in with GitHub, then choose repositories
npx agent-factory-cli connect   # choose repositories
npx agent-factory-cli           # describe a change; it opens a pull request
```

## How it works

Everything hangs off one **GitHub App** that you create once.

- **Signing in.** `af login` asks the API to start a GitHub device sign-in and shows a short code. The person enters it at github.com. The API learns who they are from GitHub, creates their user, and hands the CLI an Agent Factory token. The CLI never holds a GitHub credential and there is no web page of yours to host.
- **Choosing repositories.** `af connect` opens the App's installation page. The person installs it on their account or organisation and selects all or some repositories, which is GitHub's own screen for exactly this choice. They can change it there at any time.
- **What a person can use** is every repository where both are true: the App is installed on it, and they can push to it. The API reads that list from GitHub with the person's own token, at sign-in, on `af connect`, and again whenever it is more than ten minutes old and they list repositories or submit a task. Someone who loses access on GitHub loses it here. Someone who can only read a repository cannot have the factory push to it for them.
- **Workspaces.** Each person's repositories appear in a workspace of their own, named after their GitHub login, which nobody else can see (admins included). Catalog TLAs keep working alongside: a person who is listed in `factory.yaml` and signs in with GitHub is the same user, matched by verified email or by the `scm.github` login in the file.
- **Pull requests** are opened by the App (they show as `your-app[bot]`), say who asked for them, and request that person as reviewer. The worker gets a token scoped to the one repository and operation at hand; no token enters a sandbox.

What the database holds for each person: their GitHub id and login, and their GitHub token encrypted with `AF_SECRET_KEY` (AES-256-GCM). That token can only do what the App's permissions allow, and the API uses it only to read the repository list.

## Set it up

### 1. Create the GitHub App

On GitHub: **Settings → Developer settings → GitHub Apps → New GitHub App** (for an organisation, the organisation's settings).

| Field                                                  | Value                                                                                              |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Name                                                   | What people will see on pull requests, e.g. `Acme Agent Factory`                                   |
| Homepage URL                                           | Your API's address or the repository                                                               |
| Callback URL                                           | Leave empty                                                                                        |
| Expire user authorization tokens                       | Leave on                                                                                           |
| Request user authorization (OAuth) during installation | Off                                                                                                |
| **Enable Device Flow**                                 | **On**                                                                                             |
| Webhook → Active                                       | Off                                                                                                |
| Repository permissions                                 | **Contents: Read and write**, **Pull requests: Read and write** (Metadata: Read-only is automatic) |
| Account permissions                                    | **Email addresses: Read-only**                                                                     |
| Where can this GitHub App be installed?                | **Any account**, unless only your own organisation will use it                                     |

Add **Workflows: Read and write** only if agents should be able to change files under `.github/workflows`; GitHub rejects such a push without it.

After creating it, collect four things from the App's page:

- **App ID** (a number) and **Client ID** (starts with `Iv`).
- **Generate a new client secret**, used to renew people's sign-ins.
- **Generate a private key**, which downloads a `.pem` file.
- The **slug**: the last part of the App's public URL, `github.com/apps/<slug>`.

### 2. Configure the deployment

On Fly (see [fly.md](fly.md)), from the repository root. Each value is read from your terminal or a file, so none ends up in shell history:

```sh
fly secrets set -a agent-factory --stage GITHUB_APP_PRIVATE_KEY="$(cat path/to/your-app.private-key.pem)"
```

```sh
openssl rand -base64 48 | fly secrets set -a agent-factory --stage AF_SECRET_KEY=-
```

```sh
read -rs SECRET && echo "$SECRET" | fly secrets set -a agent-factory --stage GITHUB_APP_CLIENT_SECRET=-
```

```sh
fly secrets set -a agent-factory --stage AF_SCM_GITHUB_AUTH=app GITHUB_APP_ID=<app id> GITHUB_APP_CLIENT_ID=<client id> GITHUB_APP_SLUG=<slug> AF_SIGNUP_ALLOW=<your-github-login>
```

```sh
fly deploy --ha=false
```

Anywhere else, the same variables go wherever the API and worker get their environment; `.env.example` lists them.

Two things change for what you already run:

- **The worker now acts as the App, not as your personal token.** `GITHUB_TOKEN` is no longer used. Repositories listed in `factory.yaml` keep working once the App is installed on them, so install it on those first.
- **Keep `AF_SECRET_KEY`.** Changing it makes every stored GitHub sign-in unreadable; people would have to run `af login` again.

### 3. Decide who may sign up

Every task spends your model budget, so sign-up is closed by default.

- `AF_SIGNUP=allowlist` (default): only the GitHub logins in `AF_SIGNUP_ALLOW` (comma-separated), plus anyone already in the catalog file. Adding someone is `fly secrets set AF_SIGNUP_ALLOW=you,alice,bob`.
- `AF_SIGNUP=open`: anyone with a GitHub account.

`AF_USER_MAX_ACTIVE_TASKS` (default 5) caps how many tasks one person can have queued, running or waiting at once; admins are exempt. The sign-in start endpoint is limited to 20 attempts per address per ten minutes.

### 4. Publish the CLI

The published package is one bundled file with no dependencies and your API's address compiled in, so `login` needs no `--url`.

```sh
AF_DEFAULT_API_URL=https://agent-factory.fly.dev pnpm --filter @af/cli run pack
```

```sh
npm publish apps/cli/npm
```

The name defaults to `agent-factory-cli` (free on npm at the time of writing); set `AF_NPM_NAME` for another, for instance a scoped `@acme/af`, which needs `npm publish --access public`. Bump `version` in `apps/cli/package.json` before publishing again.

People who prefer a real command install it once with `npm install -g agent-factory-cli` and get `af`. Messages from the CLI say `af …`; with npx that is `npx agent-factory-cli …`.

### 5. Try it as a new person would

```sh
npx agent-factory-cli login
```

```sh
npx agent-factory-cli connect
```

```sh
npx agent-factory-cli repos
```

Then `npx agent-factory-cli` and ask for a change in one of the listed repositories.

## Day to day

- **Let someone in:** add their GitHub login to `AF_SIGNUP_ALLOW`.
- **Cut someone off:** remove them from the list and revoke their tokens: `fly ssh console -a agent-factory --process-group api -C "pnpm admin token revoke <email>"`. Removing them from the list alone does not end an existing login.
- **"My repository is missing":** they run `af connect` and select it; they need push access to it.
- **"Your sign-in is no longer valid":** they revoked the App's authorisation or it lapsed; `af login` again. Until then their workspace is empty.
- **Operator tokens still work.** `pnpm admin token create` and `af login --token` are unchanged, for service accounts and for people you would rather add by hand.

## What is not there yet

- **GitLab.** Sign-in and repository access are behind two ports (`AccountProvider` for the person, `ScmProvider` for the factory's own reads and writes), and GitHub is the only adapter of each. GitLab needs both: its device authorization grant and project membership for the first, commits and merge requests for the second.
- **Pull requests authored by the person.** They are authored by the App and name the requester. Using the person's own token to open them would also stop them being requested as reviewer.
- **Per-person spending limits.** There is a cap on tasks in progress, not on tokens or money.
- **A web sign-up page, billing, teams.** A workspace belongs to one person; sharing a set of repositories between people is still a catalog TLA.
- **Instant revocation.** Access removed on GitHub takes effect at the next sync, up to ten minutes later for someone actively using it. There are no webhooks.
