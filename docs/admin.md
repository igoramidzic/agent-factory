# Admin app

The admin app shows an operator how Agent Factory is doing: what the chats, the [codebase index](codebase-index.md) and [auto review](auto-review.md) work on, and what went wrong and why. It also lets you browse the index, [test how well a model reviews](auto-review-evaluator.md), and [see whether everything in a chat works and how well long chats go](chat-evaluator.md).

It reads their tables in PostgreSQL. None of the three has to run for that. You can start it [on your machine](#on-your-machine), and [a deployment](#in-a-deployment) can serve it next to the chats.

## On your machine

```bash
pnpm admin:web
```

It builds the pages and serves them at <http://localhost:8100>. Ctrl-C stops it, and with it a run or the evaluations that it started. (`pnpm admin` without `:web` is the [operator's command](../README.md#operator-commands).)

It needs `pnpm install` and the database of Agent Factory. Like the other services it takes `DATABASE_URL`, or the `AF_DB_*` settings, from the environment and from `.env`. The bottom of its navigation names the database. To look at another one:

```bash
DATABASE_URL=postgres://user:password@localhost:5432/agent_factory pnpm admin:web
```

The app writes three things to the database: [which repositories are chosen](#choose-the-repositories), evaluations [of auto review](auto-review-evaluator.md) and [of the chats](chat-evaluator.md), and the [reports](auto-review-evaluator.md#reports) that people save on these. For all else an account that may only read is enough. A run of the codebase index does write, with the same account. Tables that are not there yet are no problem: each page says how its part begins.

| Setting                       | Default          | Effect                                                                                         |
| ----------------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| `AF_ADMIN_PORT`               | `8100`           | The port that it listens on                                                                    |
| `AF_ADMIN_HOST`               | `127.0.0.1`      | The address that it listens on. By default nobody else can reach it. See [below](#who-sees-it) |
| `AF_ADMIN_URL`                | None             | The address that people open, if it is not one of this machine                                 |
| `AF_CODEBASE_INDEX_DB_SCHEMA` | `codebase_index` | Where the index has its tables, if they are not in the usual schema                            |
| `AF_AUTO_REVIEW_DB_SCHEMA`    | `auto_review`    | The same for auto review                                                                       |
| `AF_CHAT_EVALUATOR_DB_SCHEMA` | `chat_evaluator` | The same for the evaluator of the chats                                                        |
| `AF_SCM_GITLAB_URL`           | gitlab.com       | The address of your GitLab, for links to its code                                              |

## In a deployment

The service of the chats can serve the admin app as well, from the same image and on the same port:

| Address      | What is there                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `/admin`     | The pages                                                                                      |
| `/admin/api` | What the pages ask. These addresses are the app's own, and no other client should rely on them |

With `AF_WEB_BASE_PATH=/factory`, people open `/factory/admin`. A load balancer that sends everything under that path to the service needs no new rule.

| Setting                                                   | Default                         | Effect                                                                                                                   |
| --------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `AF_ADMIN_ENABLED`                                        | `false`                         | Turns it on. Read [who sees it](#who-sees-it) first                                                                      |
| `AF_CODEBASE_INDEX_JOB`                                   | None                            | The [job of the index](#on-cloud-run), as `projects/<project>/locations/<region>/jobs/<name>`. Lets people start it here |
| `AF_START_ROLES`                                          | `api`                           | With `chat-evaluator` in it, people can [evaluate the chats](chat-evaluator.md#in-a-deployment) here                     |
| `AF_CODEBASE_INDEX_DB_SCHEMA`, `AF_AUTO_REVIEW_DB_SCHEMA` | `codebase_index`, `auto_review` | Set them on this service too, if the job or auto review has another name for its schema                                  |

The database is that of the chats, with the same account. That account has to be allowed to read the tables of the other two, which sign in with accounts of their own. Name it in `AF_CODEBASE_INDEX_READERS` on the [job](codebase-index.md#database) and in `AF_AUTO_REVIEW_READERS` on [auto review](auto-review.md#database). Whenever one of them starts, it lets that account read its tables and [choose the repositories](#choose-the-repositories). Auto review also lets it start [evaluations](auto-review-evaluator.md#start-one) and save reports on them, if it runs any. A part that is not deployed, or not readable, says so on its page, and the others go on.

It is made to leave the chats alone:

- Its connections are read-only, whatever the account may do. Only saving a choice or an evaluation writes. There are at most two connections for each part, and none while nobody looks.
- A query gives up after ten seconds.
- If its database does not answer, or its pages are not in the image, the chats still start and work.
- Runs of the codebase index never happen in this service. It can only ask Cloud Run to start their [job](codebase-index.md), which has its own account, token and schedule.
- Evaluations of auto review do not run in it either. Auto review does them, as far as `AF_AUTO_REVIEW_EVALUATIONS` allows.
- Evaluations of the chats run in [a process of their own](chat-evaluator.md#in-a-deployment). That one shares the CPU and memory of the service, so turn it on only in a test environment.

## What it shows

The navigation has three parts with their pages, and an evaluator in two of them. The name of a part or an evaluator only opens and closes it. Everything below it is a page. The ones that you go to open by themselves and stay open, and the browser remembers what you opened or closed yourself. What needs a look is written in a few words right below its part, such as **Not running**, and leads to the page that says more. The way back is at the top of every page. Where it is long, it names only the page right above, and a menu before that has those further up.

The start page has what needs a look in all three parts. It also says [whether the latest changes were evaluated](#whether-the-latest-changes-were-evaluated).

### Codebase index

| Page             | What it is for                                                                                                                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview         | How old the index is, how many repositories it has, and how the last run went                                                                                                                                                    |
| Repositories     | All that the index has read. The page of each one shows the names that its code provides and uses, with the lines that do. It does not show [which others it works with](codebase-index.md#it-does-not-know-who-depends-on-whom) |
| Names            | The packages, endpoints, services, topics, tables, images and repositories that code names: which repositories have each, and in which versions                                                                                  |
| What a chat gets | The exact text that the agent of a chat gets for a question to the index. It explains odd answers                                                                                                                                |
| Runs             | The run in progress, earlier runs, and the repositories that could not be read. Starts a run, and resets the index                                                                                                               |
| Settings         | [Which groups and repositories](#choose-the-repositories) it reads                                                                                                                                                               |

### Auto review

| Page              | What it is for                                                                                                                                                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview          | What needs a look, what goes on now, the reviews of the last four weeks, the latest ones, and the model and instructions in use                                                                                                                                                                             |
| Queue             | Requests that auto review is working on and for how long, those in line in their order, and those that wait, with the reason                                                                                                                                                                                |
| Reviews, Findings | What became of each request and of each finding, and the reactions to its comments                                                                                                                                                                                                                          |
| Feedback          | [How people take the findings](auto-review.md#see-whether-it-helps) over time: what they fix, what they turn down and why, and how they react, by repository, severity, model or version of the instructions                                                                                                |
| Usage             | Reviews, findings, tokens and the time from a push to its review over time, how many requests got a review before they were merged or closed, and the same by repository and model. It counts people, and lists none                                                                                        |
| Failures          | How many reviews it gave up on or needed another try for, why, since when and in which repositories, and what became of the last ones                                                                                                                                                                       |
| Repositories      | The groups and repositories that it watches, whether it can get at them, and what it did in each                                                                                                                                                                                                            |
| Evaluator         | [Tests of a model](auto-review-evaluator.md) on pull requests whose bugs are known. What runs now is on top, then the queue, then what has ended. Beside these **Evaluations** it has [the reports](auto-review-evaluator.md#reports), the models, the instructions, the test pull requests and the grading |
| Settings          | [Which groups and repositories](#choose-the-repositories) it watches                                                                                                                                                                                                                                        |

### Chats

Chats are private. These pages show who, when and how it went, the ID of a chat that failed, and nothing else of them.

| Page      | What it is for                                                                                                                                                                                                                                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Overview  | The last day in short, the answers of the last four weeks, and the newest evaluation                                                                                                                                                                                                                                                       |
| Activity  | Chats that work or wait right now, and the latest answers                                                                                                                                                                                                                                                                                  |
| Usage     | People, chats, turns and tokens over time, how far chats get from a question to a merge request, which features people use and when, whether new people come back, and how they rate the answers. What they wrote to a rating is not shown                                                                                                 |
| Failures  | How many answers failed, why and since when, commands that could not run, pushes that were refused, and how long people wait                                                                                                                                                                                                               |
| Evaluator | [Tests of a model](chat-evaluator.md) in chats whose outcome is known: whether everything works, and how well long chats go. Starts them. Beside these **Evaluations** it has [the reports](chat-evaluator.md#reports), the test chats and the grading. In a deployment only where [the evaluator runs](chat-evaluator.md#in-a-deployment) |

### Whether the latest changes were evaluated

The start page and **Reports** in each evaluator say whether anybody has tried what is new, and lead to what comes next: to evaluate it, to the evaluation that is running, to a report on it, or to the one that was saved.

- **Auto review** has changed when its reviewer is told something else than in all evaluations that are over. **What changed** lists the parts. The instructions count, and not the model: if the one in use was not tried with them, the text says so.
- **The chats** have changed when the code that they run on is not the same as in any evaluation that is over. **What changed** lists the commits, and the files without a commit. That code is `apps/api` and all packages that it needs, without tests and Markdown. A deployment has no Git, so there it only says whether something changed, and not what.
- **Evaluated in part** means that fewer than 80% of the tests were tried, for instance only the short chats.

### Numbers over time

Usage and Failures go back up to half a year, by day for up to four weeks and by week beyond that, in your time zone. Each number is compared with the same length of time before it. A share is only called better or worse when the change is more than chance.

⌘K or Ctrl-K goes to a page, a repository or a name from anywhere.

## Choose the repositories

The codebase index and auto review each have a choice of their own, under **Settings** in their part of the menu.

- Tick a group to have everything in it, also what is added later. Open it to go on to its subgroups and repositories, and untick what should be left out.
- The closest rule counts. With `acme` ticked, `acme/old` left out and `acme/old/api` ticked, that last repository is in.
- Until somebody saves a choice, the settings count: `AF_CODEBASE_INDEX_GITLAB` and `AF_AUTO_REVIEW_GITLAB`, and those that end in `GITHUB`. A saved choice takes their place, and **Use the default again** goes back to them.
- Auto review goes by a new choice within seconds. The index does at its next run, which also removes the repositories that are no longer chosen. The page says how many before you save.
- In a deployment the lists show what your own GitLab account can see, which you connect under **Settings → Plugins** in the chats. On your machine they show what the tokens in `.env` and your `gh` account can see. A path that is on no list can be typed in.
- Whoever can open the app can change the choice. The page says who did it last, and when.

The choice opens nothing up: the index and auto review still use their own accounts, which need access to what is chosen. When the app signs in to the database as another user than they do, name that user in `AF_CODEBASE_INDEX_READERS` and `AF_AUTO_REVIEW_READERS`. At their next start they let it read their tables and save the choice.

## Start a run of the codebase index

### On your own machine

**Runs** starts the same job as `pnpm codebase-index`. It takes the [settings of the job](codebase-index.md#choose-what-it-reads) from the environment and from `.env`, afresh for each run.

- The page shows what a run will read before it starts: what is new or has changed, or everything again if the job finds more now than when it last ran. The index keeps only [what is chosen](#choose-the-repositories), so it asks first when a run would remove repositories.
- Its log is on the page, and a button stops it. What it had read is kept, and the next run goes on.
- A run goes on when you close the page. It ends when the admin app ends.
- The nightly job and runs from a terminal show up as well. They can only be stopped where they were started. While one goes on, the app starts no other.

### On Cloud Run

**Runs** asks Cloud Run to start the job, once `AF_CODEBASE_INDEX_JOB` on the chats’ service names it. The job runs with its own settings, account and log, as if its schedule had started it.

The account of the chats’ service needs a right on this job:

| Role on the job                                                               | Allows                             |
| ----------------------------------------------------------------------------- | ---------------------------------- |
| Cloud Run Invoker, `roles/run.invoker`                                        | To start a run                     |
| Cloud Run Jobs Executor With Overrides, `roles/run.jobsExecutorWithOverrides` | To start a run and reset the index |

- Everyone who [may open the app](#who-sees-it) can do both. The page names who started a run until it is in progress, and the log of the service keeps it.
- While a run is starting or in progress, no other can be started. If one says nothing for three minutes, the page links to its log and lets you start another.
- A run that has started can be stopped only in Google Cloud.

### Reset the index

**Reset the index** starts a run that deletes what was read of every repository and reads it all again. Use it when the index looks wrong. An ordinary run is enough for changed code and for a newer version of the job.

- It takes as long as the first run, and summaries cost their tokens again. Until a repository was read again, chats do not find it.
- The job lists all repositories first. If that fails anywhere, for instance because its token has expired, it deletes nothing, and the run says so.
- The list of runs stays, and so do the settings and the choice of repositories.
- If the run is cut off, the next one goes on where it ended and does not start over.

## Who sees it

**In a deployment, everyone who is signed in to the chats.** There is no other right to it yet. They see the names of all repositories in the index and what is in them, with links to the code. They see the findings of auto review with what people made of them, and who uses the chats how much. With `AF_CODEBASE_INDEX_JOB` they can also start runs and reset the index, and with `AF_AUTO_REVIEW_EVALUATIONS` on auto review start evaluations, which use tokens. With `chat-evaluator` in `AF_START_ROLES` they can evaluate the chats, too. Leave these off where not everyone may do that. The app uses the sign-in that the chats keep in the browser. Whoever has none is sent there first.

**On your machine there is no sign-in.** The app listens on this machine only, and it answers only requests that name one of the machine's own addresses or `AF_ADMIN_URL`, and that do not come from another web site.

To let in fewer people, add a check beside the one for the sign-in in [`admin-app.ts`](../apps/api/src/admin-app.ts). Every request for data passes it.

No page shows a message, title or answer of a chat, nor a token, a key or a password. An error text that may quote one of these stays where it is, and the page says so.

## Change it

`pnpm --filter @af/admin run dev` serves the pages from their source and shows a change at once.

| Where                                                       | What is there                                                                                |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [`packages/admin-api`](../packages/admin-api/src)           | What the pages ask, with a file for each part, and what asks Cloud Run for a run             |
| [`apps/admin/src/web`](../apps/admin/src/web)               | The pages. One build works under any path                                                    |
| [`apps/admin/src/server`](../apps/admin/src/server)         | The server on your machine: who gets in, and the runs of the index and of evaluations        |
| [`apps/api/src/admin-app.ts`](../apps/api/src/admin-app.ts) | The same addresses and pages in the service of the chats, behind its sign-in                 |
| [`packages/review-cases`](../packages/review-cases)         | The [test pull requests](auto-review-evaluator.md#the-test-pull-requests) of the evaluations |

The two evaluators look alike, so their code is sorted the same way everywhere. `packages/admin-api/src` has these three folders, and so does `lib` in `apps/admin/src/web`. There, `pages` has the last two, and `components/evaluations` has what the pages share:

| Folder               | What is there                 |
| -------------------- | ----------------------------- |
| `evaluations`        | Only what both evaluators use |
| `review-evaluations` | The Evaluator of auto review  |
| `chat-evaluations`   | The Evaluator of the chats    |

A change to one of them belongs in its own folder. When the other needs the same thing, move it to `evaluations`. The addresses keep their older names: `/evaluations` is auto review's, and `/chat-evaluations` is the chats'.

It reads the tables of other services, so a change of those can break it. Its [tests](../packages/admin-api/test) run against their migrations.
