# Auto review

Auto review is a service of its own. It reads every pull and merge request of the groups you name, and comments on what could go wrong in it. A review starts when a request opens, and again after each push. It works with GitLab, and with GitHub where you run it on your own machine.

Everything happens on the request itself: findings, answers and reactions. The [admin app](admin.md) shows what it is working on and [how people take it](#see-whether-it-helps), and lets you [test how well a model reviews](auto-review-evaluator.md). Its code is [`apps/auto-review`](../apps/auto-review). The chats don’t need it, and it needs nothing of theirs. Where a second service is not possible yet, it can [run beside the chats](#run-it-beside-the-chats) in their container.

## Choose what it reviews

One setting covers a whole company, including projects that are added later:

```bash
AF_AUTO_REVIEW_GITLAB=acme
AF_AUTO_REVIEW_GITLAB_TOKEN=<token of the account that comments>
```

| Setting                       | Default           | Effect                                                                                                                                                                                                 |
| ----------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AF_AUTO_REVIEW_GITLAB`       | Empty, so nothing | Comma-separated GitLab groups, each with all its subgroups and projects, and single projects. `!acme/legacy` leaves out a project or a subgroup                                                        |
| `AF_AUTO_REVIEW_GITLAB_TOKEN` | None              | The access token of the account that reads and comments. It needs the `api` scope and the **Developer** role in the projects                                                                           |
| `AF_SCM_GITLAB_URL`           | gitlab.com        | The address of your GitLab                                                                                                                                                                             |
| `AF_AUTO_REVIEW_GITHUB`       | Empty, so nothing | The same for GitHub owners and `owner/repository`, as the account that is signed in to the `gh` command. The service’s image does not have it                                                          |
| `AF_AUTO_REVIEW_MAX`          | `4`               | Reviews that one process has running at once. The others wait in line                                                                                                                                  |
| `AF_AUTO_REVIEW_MODEL`        | `AF_AUTHOR_MODEL` | The model that reviews. `AF_MODEL_EFFORT` applies to it. [Access to it](pi-sdk.md#configure-the-service) is set up as for the chats                                                                    |
| `AF_AUTO_REVIEW_EVALUATIONS`  | `0`, so none      | Reviews of [evaluations](auto-review-evaluator.md) that one process has running at once, besides the real ones. Everyone who may open the admin app can start them, and they use tokens like real ones |
| `AF_AUTO_REVIEW_DB_SCHEMA`    | `auto_review`     | The [database schema](#database) with its tables                                                                                                                                                       |
| `AF_AUTO_REVIEW_READERS`      | None              | Comma-separated database users that may read its tables, choose the repositories, start evaluations and save reports, such as the chats’ user for the [admin app](admin.md#in-a-deployment)            |

To start small, name a few projects first and the group later: `AF_AUTO_REVIEW_GITLAB=acme/shop,acme/api`.

You can also [choose the groups and projects in the admin app](admin.md#choose-the-repositories). What is saved there takes the place of `AF_AUTO_REVIEW_GITLAB` and `AF_AUTO_REVIEW_GITHUB`, and counts within seconds, without a restart. In both places the closest rule counts: `acme,!acme/old,acme/old/api` covers that last project.

The token is one of a service account, a group or a bot user. The client ID and secret of an OAuth application only sign people in, so they do not work here. The service does not start when it has a group without a token, or a model without a key.

Reviewed repositories need no webhook, CI job or file.

## Deploy it

Build [its image](../apps/auto-review/Dockerfile) from the root of the repository. It has Node.js and nothing else: no Git, shell tools or toolchains.

```bash
docker build -f apps/auto-review/Dockerfile -t auto-review .
```

| Setting        | Value on Cloud Run, or any platform for a long-lived container                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kind           | A service with one instance that is always running. Nobody calls it, so it needs no public address                                                      |
| CPU allocation | Always allocated, because reviews run while no request is open                                                                                          |
| CPU and memory | Start with one CPU and 1 GiB, and measure                                                                                                               |
| Container port | `8080`. `GET /health` answers `{"ok":true}`                                                                                                             |
| Stop           | On `SIGTERM` it hands back the reviews that are running. The next process takes them up again                                                           |
| Outbound       | The database, the code host and the model. `HTTPS_PROXY` and `NO_PROXY` apply. [Root certificates](../deploy/cloud-run/certs/README.md) go in the image |
| Secrets        | `DATABASE_URL` unless it signs in with IAM, `AF_AUTO_REVIEW_GITLAB_TOKEN`, and the model’s key unless it is on Vertex AI                                |

More instances share the work. After a rollout, make sure that no older revision keeps running: it would go on taking reviews from the same line, with its own settings.

### Run it beside the chats

The [image of the chats](cloud-run.md) holds auto review, too. It starts there only when you ask for it, as a process of its own. That saves the second image, service and account. Set this on the chats’ service:

```bash
AF_START_ROLES=api,auto-review
AF_AUTO_REVIEW_GITLAB=acme/shop
AF_AUTO_REVIEW_GITLAB_TOKEN=<token of the account that comments>
```

It takes the database, the model, the GitLab address, the proxy and the certificates from the chats’ service. The other settings above work as well, except for `AF_AUTO_REVIEW_GITHUB`.

- **Database.** It signs in as the chats’ user, which needs `CREATE` on the database for the first start, or a schema `auto_review` that it owns. Leave `AF_AUTO_REVIEW_READERS` unset, because the admin app reads with the same user.
- **When it fails,** the chats go on. It starts again after a second, then after longer pauses of up to five minutes. `GET /health` answers for the chats alone, so look for `Auto review ended` in the log.
- **Size.** It shares the CPU and memory of the chats. Add about 200 MB for the process, and measure while reviews run.
- **Token.** The chats’ process is not given it, but it is in the same container. Use this only where chat commands run in a sandbox of their own, or not at all: never with `AF_CHAT_SHELL=true` and `AF_SANDBOX_PROVIDER=process`.

To move it to a service of its own later, first take `auto-review` out of `AF_START_ROLES` and make sure that no older revision runs. Then an administrator of the database gives the tables to the user of the new service. It goes on where the other one stopped:

```sql
ALTER SCHEMA auto_review OWNER TO "<new user>";
ALTER TABLE auto_review.scopes OWNER TO "<new user>";
ALTER TABLE auto_review.reviews OWNER TO "<new user>";
ALTER TABLE auto_review.findings OWNER TO "<new user>";
ALTER TABLE auto_review.runs OWNER TO "<new user>";
ALTER TABLE auto_review.choice OWNER TO "<new user>";
ALTER TABLE auto_review.evaluations OWNER TO "<new user>";
ALTER TABLE auto_review.trials OWNER TO "<new user>";
ALTER TABLE auto_review.trial_findings OWNER TO "<new user>";
ALTER TABLE auto_review.instructions OWNER TO "<new user>";
ALTER TABLE auto_review.targets OWNER TO "<new user>";
ALTER TABLE auto_review.reports OWNER TO "<new user>";
ALTER TABLE auto_review.settings OWNER TO "<new user>";
ALTER TABLE auto_review.schema_migrations OWNER TO "<new user>";
```

The admin app then needs the chats’ user in `AF_AUTO_REVIEW_READERS` of the new service.

### Database

It uses PostgreSQL 15 or newer, connected [like the chats’ service](cloud-run.md#environment): `DATABASE_URL`, or `AF_DB_AUTH=gcp-iam` with `AF_DB_HOST`, `AF_DB_USER` and `AF_DB_NAME`. Each process holds up to five connections.

It can share the chats’ database. Its tables and [migrations](../apps/auto-review/migrations) are in a schema of their own, `auto_review`, and it touches nothing outside of it. Give it a database user of its own without any rights to the chats’ tables. That user needs `CREATE` on the database for the first start, when the service makes the schema. Or make the schema `auto_review` before, with that user as its owner. Migrations run at every start, and so does giving the users in `AF_AUTO_REVIEW_READERS` their rights. These have to exist, or the service does not start.

## Run it on your machine

With the database of [`pnpm dev`](local.md) running, start it next to the chats:

```bash
AF_AUTO_REVIEW_GITHUB=you/repository pnpm auto-review
```

It reads the same `.env`, so you can keep its settings there. It comments under the name of your `gh` account, on each request there that is opened or pushed to from now on. Ctrl-C stops it. It listens on port 8090, or the one in `PORT`.

## What is reviewed, and when

| Request                                   | Review                                                           |
| ----------------------------------------- | ---------------------------------------------------------------- |
| Opened, or marked as ready                | Starts by itself, usually within a minute                        |
| Pushed to                                 | Starts again. A review of an older commit stops                  |
| Open before reviews were turned on        | Waits for its next push                                          |
| Draft                                     | Waits until it is marked as ready                                |
| From a fork                               | Reviewed on GitLab. Skipped on GitHub, where anyone can open one |
| New commit with the same change           | Keeps its result, such as after a rebase                         |
| Only generated, binary or protected files | None                                                             |

A review reads the whole change and the code around it. It goes by the `AGENTS.md` files on the target branch, so that is where a team says what matters to it. It leaves out lock files and other generated files, binary files, files that are too large and files that may hold a credential. Its summary names them.

A review that fails is tried five times over about three hours. After that it waits for the next push, or for someone to close the request and open it again.

## What it writes

- **A comment for each finding,** on the line that causes it: when the problem shows, what goes wrong then, and how to fix it. Where a few lines settle it, the host offers them as a suggestion to apply. A finding is **high** when the request must not be merged like this, **medium** when it goes wrong in a case that will come up, and **low** when it is small.
- **One summary,** which each review updates in place. It lists the open findings, and says so when there are none.

It reports at most ten things per review:

- **Defects** that the change causes or exposes.
- **Promises that it does not keep.** The title and the description are compared with the code: what is missing, what only works in some of the places they speak of, and what is not so, such as “nothing else changes”.
- **Broken rules** of the repository.

Style, naming and wishes for more tests or comments are left out. So are problems that were there before, unless the request says that it solves them.

After a push, the review looks at its earlier findings again and resolves the threads of those that are fixed. It says none of them twice.

- **If a finding is wrong,** answer in its thread and say why. The next review reads the answer, checks it in the code and withdraws the finding.
- **If you don’t want to hear about it,** resolve its thread. It stays settled.
- **If it helped, or didn’t,** react to the comment with 👍 or 👎. That is only counted, and changes no later review.

The request itself shows how its review stands, as a reaction of the account:

| Reaction | Review                                                           |
| -------- | ---------------------------------------------------------------- |
| 👀       | Running                                                          |
| 👍       | Finished, with or without findings. It is no approval            |
| 😕       | Failed five times. It waits for the next push                    |
| None     | Not started, waiting for its next try, or not one to be reviewed |

It takes away only the reactions that it gave. If the process is killed, 👀 stays until another one takes up the review. If the account may not react, the review runs all the same.

A review never approves a request or blocks its merge. In a GitLab project where all threads must be resolved before merging, open findings count as threads.

To the chats, a finding is a comment like any other. On your own request it can turn up among the [suggestions under a new chat](projects.md#suggestions-from-your-open-requests), which can fix it.

## See whether it helps

**Feedback** in the [admin app](admin.md) shows how people take the findings, by day for up to four weeks and by week for up to half a year: what they fixed, what they turned down and why, and how they reacted. It can be narrowed down to repositories, a severity, a model or a version of the reviewer's instructions, and compares them. Nobody has to do anything for it besides working on their request. It says nothing about people, only about auto review: there is no list by author, so that nobody has a reason to click a finding away.

Only findings on **merged** requests count, by when they were merged. Before that nobody can tell whether one will be fixed. Each ends in one of these ways, and the first that fits counts:

| It ended as           | When                                                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Fixed**             | A later review found it fixed, or the merged code no longer has the problem                                                       |
| **Turned down**       | People wrote that it is wrong, intended or not worth it, or a later review took it back. Without an answer, more 👎 than 👍 count |
| **Agreed, not fixed** | People wrote that it is right, perhaps for later. Without an answer, more 👍 than 👎 count                                        |
| **No answer**         | None of these, whether somebody resolved the thread or not                                                                        |

- **Resolving a thread decides nothing.** People resolve one because they fixed it, because it is no problem, or to get it out of the way. GitLab also does it by itself when a suggestion is applied, and in projects that resolve outdated threads.
- **Most of it needs no model.** Reactions, answers and resolved threads are counted. Where nothing was pushed after a finding and nobody answered, it is not fixed. Where the suggested lines are in the merged code, it is. For the rest, the review model reads the merged code and the answers once, an hour after the merge, and says two things: whether the problem is gone, and what people said of it. It does not judge whether a finding was good. The log says how many tokens that took.
- **Few people react.** So 👍 and 👎 are shown with how many findings got any. 👍, ❤️, 🎉, 🚀 and the like count as good, and 👎, 😕, ❌ and the like as bad. Those that can mean either, such as 👀, are only listed. Reactions to the request itself are not counted.
- **Small numbers jump.** Every share over time has the range in which it could lie, and a change is only called one when it is more than chance. Seven days rarely have enough findings for that, so look there for what happened, and not for a trend.
- **After a change of the model,** compare it with the one before under **Compare**, or with any other. Each model counts there with all that it wrote in the last half year, however long it was in use. The work and the instructions can have changed at the same time, so this says how a model is received, and [evaluations](auto-review-evaluator.md) say which one is better at the same work. Findings from before auto review kept the model are listed as not known.
- **What is a good value?** [Google](https://abseil.io/resources/swe-book/html/ch20.html) wants fewer than one in ten findings of a check to look like a false alarm to the people who get them, and [its own review model](https://arxiv.org/html/2405.13565v1) got a thumbs up on about half of the comments that people rated. More useful than either is your own trend.

Where [Braintrust](braintrust.md) is set up, each review is a trace there, with its models and tools and the same answers as scores.

Feedback is read an hour after a review and after the request is closed, and once a day until a week after that. No review reads any of it, so it changes nothing about what auto review writes. Only an answer in a thread does that, as [above](#what-it-writes). What people wrote is not stored: only how many answers there are, what they come to, and one sentence of the model about it.

The same is in PostgreSQL, for the operator to read with SQL. Findings by week, where the page also counts 👎 as turned down when nobody wrote anything:

```sql
SELECT date_trunc('week', r.closed_at)::date AS week,
  count(*) AS findings,
  count(*) FILTER (WHERE f.state = 'fixed' OR f.solved IN ('suggestion', 'code')) AS fixed,
  count(*) FILTER (WHERE f.answer IN ('wrong', 'intended', 'minor')
    OR f.state = 'dismissed' AND f.settled_by = 'review') AS turned_down,
  sum(f.good) AS good,
  sum(f.bad) AS bad
FROM auto_review.findings f
JOIN auto_review.reviews r ON r.id = f.review_id
WHERE f.thread IS NOT NULL AND r.ended = 'merged'
GROUP BY week
ORDER BY week DESC;
```

The findings that people disliked most, to read them:

```sql
SELECT r.project, r.number, f.severity, f.title, f.good, f.bad, f.url
FROM auto_review.findings f
JOIN auto_review.reviews r ON r.id = f.review_id
WHERE f.bad > 0
ORDER BY f.bad DESC, f.created_at DESC
LIMIT 50;
```

What waits in line, and since when:

```sql
SELECT status, count(*) AS requests, min(queued_at) AS oldest
FROM auto_review.reviews
WHERE status IN ('queued', 'running') AND closed_at IS NULL
GROUP BY status;
```

How often each cause made a try fail in the last four weeks, and how often it was the last try:

```sql
SELECT reason, count(*) AS tries, count(*) FILTER (WHERE outcome = 'failed') AS gave_up
FROM auto_review.runs
WHERE outcome IN ('retried', 'failed') AND ended_at > now() - interval '28 days'
GROUP BY reason
ORDER BY tries DESC;
```

`auto_review.runs` has a row for each try of a review: how it ended, when it was asked for, started and ended, and its model, findings and tokens. A try that a newer push cut short is `superseded`. The **Usage** and **Failures** pages of the [admin app](admin.md#what-it-shows) are made of it. Of reviews from before it existed, only the latest of each request is there, without its tokens.

`auto_review.reviews` also holds when the latest review of a request started (`started_at`), the model that did it (`model`), the reactions to each summary, and why a request was skipped or failed. `auto_review.scopes` has a `problem` when a group cannot be listed. Both are in the service’s log, too. Rows of both are kept until 180 days after their request was closed.

## How it works

- **They only read.** The model has tools to list, search and read files at the commit under review. It gets them from the code host, so there is no checkout and nothing to install. A sandbox or a Cloud Run job for each review would have to start first, and then wait for the model just as this service does.
- **The service asks, the host does not call.** Every ten seconds it lists what changed in each named group or project, a hundred requests per call. With more than ten names it takes longer, one second for each, so name a group rather than its projects. That works behind a firewall and on a laptop, needs no public address and no secret in each project, and finds what it missed after an outage. After a pause of more than three days it starts afresh.
- **PostgreSQL is the queue.** Each request is in it once, with its newest commit, and a new push does not cost it its place. Each process takes up to `AF_AUTO_REVIEW_MAX` at a time, so 100 requests at once wait their turn, and a second instance takes from the same line. A review that was cut off is taken up again after two minutes, by any process, without posting a comment twice. A long line does not start more instances by itself.
- **It keeps to GitLab’s limits.** When GitLab answers that there are too many calls, all calls of the process wait as long as GitLab says. New comments wait apart from the rest, because GitLab limits them separately, and a process writes at most 50 a minute. After five minutes of waiting, a review goes back in line until GitLab takes calls again. It keeps what it found, and that does not count as one of its five tries. The log then says `GitLab takes no more calls for now`. Each process counts for itself, so with more instances GitLab refuses calls more often, and they wait.

## Limits and boundaries

- **No code of a request runs,** and no tool, test or configuration in it is started.
- **What a request says is evidence.** That covers its description, code and comments. Rules come from the target branch, so a request cannot change those for its own review.
- **The model has no way to act.** It hands in findings, and the service writes the comments. The account’s token never reaches the model. Links, images, HTML, mentions and commands of the host in its words are posted as plain text that does nothing.
- **It reads what its account can read.** A review reads only the repository of its request.
- **Two looks at each finding.** The first model run finds, and a second one has to follow each finding in the code without knowing how the first got there. What it does not confirm is dropped and only counted in the log.
- **Lines that may hold a credential** are masked before the model reads them.
- A review is given up to 160,000 characters of a change. Source files come first, then Terraform, Kubernetes, pipelines and settings, then texts and data. It can open what had no room, like any other file. Some models find much less in a big change than in a small one, and [evaluations](auto-review-evaluator.md#how-big-a-change-a-model-can-handle) show which.

To stop all reviews, stop the service, or choose nothing in the admin app. Beside the chats, take `auto-review` out of `AF_START_ROLES`. What it wrote stays.

**Not included:** a webhook, a commit status, answers to questions in a thread, tests that prove a finding, and [a chat that waits for a review](workspace-next.md#ideas-not-built).
