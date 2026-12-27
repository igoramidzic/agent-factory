# Admin app

The admin app shows an operator how Agent Factory is doing: what the chats, the [codebase index](codebase-index.md) and [auto review](auto-review.md) work on, and what went wrong and why. It also lets you browse the index, and start a run of it.

It reads their tables in PostgreSQL. None of the three has to run for that, and none of them knows about it.

## Start it

```bash
pnpm admin:web
```

It builds the pages and serves them at <http://localhost:8100>. Ctrl-C stops it, and with it a run that it started. (`pnpm admin` without `:web` is the [operator's command](../README.md#operator-commands).)

It needs `pnpm install` and the database of Agent Factory. Like the other services it takes `DATABASE_URL`, or the `AF_DB_*` settings, from the environment and from `.env`. The bottom of its navigation names the database. To look at another one:

```bash
DATABASE_URL=postgres://user:password@localhost:5432/agent_factory pnpm admin:web
```

The app itself writes nothing, so an account that may only read is enough. A run of the codebase index does write, with the same account. Tables that are not there yet are no problem: each page says how its part begins.

| Setting                       | Default          | Effect                                                                                         |
| ----------------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| `AF_ADMIN_PORT`               | `8100`           | The port that it listens on                                                                    |
| `AF_ADMIN_HOST`               | `127.0.0.1`      | The address that it listens on. By default nobody else can reach it. See [below](#who-sees-it) |
| `AF_ADMIN_URL`                | None             | The address that people open, if it is not one of this machine                                 |
| `AF_CODEBASE_INDEX_DB_SCHEMA` | `codebase_index` | Where the index has its tables, if they are not in the usual schema                            |
| `AF_AUTO_REVIEW_DB_SCHEMA`    | `auto_review`    | The same for auto review                                                                       |
| `AF_SCM_GITLAB_URL`           | gitlab.com       | The address of your GitLab, for links to its code                                              |

## Look at the dev environment

`pnpm admin:web:dev` runs the app on your machine with the database of the dev environment. The app asks no other service, so that address is all it needs:

| Setting                     | Default  | Effect                                                                 |
| --------------------------- | -------- | ---------------------------------------------------------------------- |
| `AF_ADMIN_DEV_DATABASE_URL` | None     | The database of the dev environment, as you reach it from your machine |
| `AF_ADMIN_DEV_DB_SCHEMA`    | `public` | The `AF_DB_SCHEMA` of the chats’ service there                         |

If that database is in Cloud SQL, the [Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/postgres/connect-auth-proxy) opens a connection as you, without a password:

1. Get access once. Your Google account needs the roles Cloud SQL Client and Cloud SQL Instance User, has to be an IAM user of the instance, and needs `USAGE` on the three schemas and `SELECT` on their tables. A page whose tables you may not read shows the commands for that.
2. Sign in with `gcloud auth application-default login`.
3. Leave the proxy running in a terminal. The port is not 5432, where the database of your own machine listens. Add `--private-ip` if the instance has no public address. Your machine then has to be on its network.

   ```bash
   cloud-sql-proxy --auto-iam-authn --port 5433 <project>:<region>:<instance>
   ```

4. Put the address in `.env`, with your account as the user and `%40` for its `@`:

   ```dotenv
   AF_ADMIN_DEV_DATABASE_URL=postgres://you%40example.com@127.0.0.1:5433/agent_factory
   ```

5. Run `pnpm admin:web:dev`. Next to its name the app says **dev**.

Everything else in `.env` stays as it is, and `pnpm admin:web` still shows your own machine. To have both open, start one with another `AF_ADMIN_PORT`. The app only reads the dev environment: it starts no run of the index there, because a run goes by the settings of your machine and removes what they do not name. Use the version that is deployed there, or a page may say that the tables do not fit.

## What it shows

| Page               | What it is for                                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview           | What needs a look, each with the page that explains it, and a few numbers of each part                                                                                            |
| Repositories       | All that the index has read. The page of each one shows what it provides, what it uses and who uses it, with the lines of code that say so, and what a change of it can reach     |
| Shared names       | The packages, endpoints, services, topics, tables, images and shared repositories that tie code together: who provides each, who uses it, and in which versions                   |
| What a chat gets   | The exact text that the agent of a chat gets for a question to the index. It explains odd answers                                                                                 |
| Runs               | How old the index is, the run in progress, earlier runs, and the repositories that could not be read                                                                              |
| Queue              | Requests that auto review is working on and for how long, those in line in their order, and those that wait, with the reason                                                      |
| Reviews, Findings  | What became of each request and of each finding, and the reactions to its comments                                                                                                |
| What it watches    | The groups and repositories of auto review, and whether it can get at them                                                                                                        |
| Activity and Usage | Chats that work or wait right now, what failed lately and why, and people, turns and tokens over time. Chats are private: it shows who, when and how it went, and nothing of them |

⌘K or Ctrl-K goes to a page, a repository or a name from anywhere.

## Start a run of the codebase index

**Runs** starts the same job as `pnpm codebase-index`, on the machine that the admin app runs on. It takes the [settings of the job](codebase-index.md#choose-what-it-reads) from the environment and from `.env`, afresh for each run.

- The page shows what a run will read before it starts: what is new or has changed, or everything again if the job finds more now than when it last ran. The index keeps only what the settings name, so it asks first when a run would remove repositories.
- Its log is on the page, and a button stops it. What it had read is kept, and the next run goes on.
- A run goes on when you close the page. It ends when the admin app ends.
- The nightly job and runs from a terminal show up as well. They can only be stopped where they were started. While one goes on, the app starts no other.

## Who sees it

There is no sign-in yet. It listens on this machine only, and it answers only requests that name one of the machine's own addresses or `AF_ADMIN_URL`, and that do not come from another web site. Before others can reach it, put a proxy in front of it that lets in the right people. A sign-in of its own belongs in [`guard.ts`](../apps/admin/src/server/guard.ts), which every request passes.

No page shows a message, title or answer of a chat, nor a token, a key or a password. An error text that may quote one of these stays where it is, and the page says so.

## Change it

`pnpm --filter @af/admin run dev` serves the pages from their source and shows a change at once. The server is in [`src/server`](../apps/admin/src/server), with a file for each part, and the pages are in [`src/web`](../apps/admin/src/web).

It reads the tables of other services, so a change of those can break it. Its [tests](../apps/admin/test) run against their migrations. What ties two repositories together is decided in [`@af/codebase-index`](../packages/codebase-index/src/reader.ts) for the chats and for this app.
