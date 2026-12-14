# Task 07: the first deploy

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

Push the GitLab folder, get a green pipeline, and check that the service answers.

## Before you start, Igor must confirm all of these

Ask him each question. Continue only when every answer is yes.

1. Is the merge request from task 06 merged, and has its pipeline created the Cloud Run service `agent-factory`?
2. Is task 05 finished and its report accepted?

## Steps

All commands run inside `<GITLAB_FOLDER>`.

### 1. Check what will be pushed

```sh
git status --short --branch
git remote -v
git remote get-url origin
git log --oneline origin/igor-dev..HEAD | head -20
```

Expected: no changed files, the only remote is `origin`, and `git remote get-url origin` prints exactly `<GITLAB_REPO_URL>` (the address Igor gave in task 01). If it prints anything else, and above all the upstream address: STOP. Do not push.

Also expected: the branch is `igor-dev`, and the log lists the commits of tasks 02 and 05 (task 01 was already pushed).

Check that no secret is in the files you changed:

```sh
git diff origin/main..HEAD -- Dockerfile .gitlab-ci.yml deploy/cloud-run | grep -n -i -E "password|glpat-|af_[A-Za-z0-9_-]{20}|postgres://[^<]"
```

Expected: no output. If there is output: STOP and show Igor the lines.

### 2. Push

```sh
git push origin igor-dev
```

This push starts a pipeline: there is no `-o ci.skip` this time.

- Push only `igor-dev`. Never push to `main`.
- If the push is rejected: STOP and tell Igor. Do not force.

### 3. Watch the pipeline

You may not be able to see GitLab. Ask Igor to tell you when the pipeline for the branch `igor-dev` has finished, and to paste the log of any job that failed.

- If Igor says no pipeline started, or that it built the image but did not deploy: the shared pipeline may deploy only from `main`. Report that and STOP. Merging `igor-dev` into `main` is Igor's decision, made in GitLab with a merge request.

If a job failed, find its error in this table. Do only what the row says.

| The log shows                                                           | What to do                                                                                                                                       |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The base image cannot be pulled (`manifest unknown`, `unauthorized`)    | Compare the `ARG BASE_IMAGE=` line with the reference Dockerfile's `FROM` line. If they differ, fix it as in task 02 step 2. If they match, STOP |
| `apt-get update` or `apt-get install` fails                             | STOP and report. Do not remove the step                                                                                                          |
| `npm install -g` fails                                                  | Look at how the reference Dockerfile installs pnpm. Report the difference. STOP                                                                  |
| `pnpm install --frozen-lockfile` fails with a network or registry error | Check whether `<REFERENCE_FOLDER>` has a file named `.npmrc`. Report yes or no, and the error. STOP                                              |
| The step with `AGENT_INSTALL` fails                                     | Check that the line reads `ARG AGENT_INSTALL="true"` (task 02 step 4). If it does, STOP and report                                               |
| `pnpm --filter @af/web build` fails                                     | STOP and report the full error                                                                                                                   |
| A security or image scan job fails                                      | STOP and report the findings exactly                                                                                                             |
| A `deploy_` job fails                                                   | STOP and report the full error                                                                                                                   |
| Anything else                                                           | STOP and report the full error                                                                                                                   |

After a fix: commit it with a message that says what you changed, push, and go back to the start of step 3. If the same job fails twice with the same error, STOP.

### 4. Check the running service

Ask Igor for `<SERVICE_URL>`. It is the load balancer's address followed by `/agent-factory`, with no `/` at the end. The service is reachable only from inside the company network.

```sh
curl -sS -m 20 <SERVICE_URL>/health
```

Expected: `{"ok":true}`

```sh
curl -sS -m 20 -o /dev/null -w "%{http_code}\n" <SERVICE_URL>/v1/me
```

Expected: `401`

```sh
curl -sS -m 20 -o /dev/null -w "%{http_code} %{content_type}\n" <SERVICE_URL>/
```

Expected: `200 text/html; charset=utf-8`

- If `curl` cannot connect, or you get a sign-in page or `403` from something that is not agent-factory: the service is not open to this laptop. Report exactly what you got. STOP.
- If `/health` gives `503` or times out: ask Igor for the service's logs and look for the first line with `"level":50` or the word `Error`. Report that line.

What common log errors mean:

| Log line contains                                       | Meaning                                                                                                      |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `ENOENT` with a path that starts with `/cloudsql/`      | The database is not attached to the service (task 06: the model block's `cloud_sql_instances` line was lost) |
| `Cloud SQL IAM` or `password authentication failed`     | The service account is not a database user (task 06 step 6)                                                  |
| `permission denied for database` or `for schema`        | The service account may not create its schema. Igor has to get that granted                                  |
| `AF_DB_EMBEDDED is on, but PostgreSQL is not installed` | The image has no PostgreSQL: the `apt-get install ... postgresql` step of the `Dockerfile` is missing        |
| `initdb failed` or `The database stopped`               | The database inside the container could not start. Report the lines around it                                |
| `metadata server`                                       | The service is not running as a service account, or cannot reach the platform's metadata server              |
| `cannot send fetch through`                             | The base image's Node is too old to use the proxy. It needs Node 22.21 or newer                              |
| `GOOGLE_VERTEX_PROJECT`                                 | The model settings are missing (task 06 step 5)                                                              |
| `The API did not answer on /health`                     | The API did not start; the real error is above this line                                                     |
| `worker started`                                        | Good: the worker is running                                                                                  |

Then check that the page knows its address:

```sh
curl -sS -m 20 <SERVICE_URL>/ | grep -o '<base[^>]*>'
```

Expected: `<base href="/agent-factory/" />`. If it shows `<base href="/" />`, the `AF_WEB_BASE_PATH` line of task 06 is missing.

### 5. Igor signs in and runs one task

This step is Igor's. Tell him:

1. In GitLab, create a personal access token with the `api` scope. Your GitLab username must be in the list given in task 06.
2. Open `<SERVICE_URL>/` in the browser, choose "Use an API or GitLab token", and paste the GitLab token.
3. Open "Repositories" and add one project you can push to.
4. Press "New task", pick that project, and ask for a very small change (for example: "Add a sentence to the README saying this repository is connected to the agent factory").
5. Watch the task's page until it ends, and tell you how it ended.

From a terminal instead of the browser, the same sign-in is:

```sh
af login --url <SERVICE_URL> --token <the GitLab token>
```

Never paste the GitLab token into this conversation or into a file.

If the task fails with `ETIMEDOUT`, `ECONNRESET` or `fetch failed` while talking to GitLab or to the model: the proxy lines of task 06 are the first thing to check. Report the task's last error exactly.

## Report

Tell Igor:

1. The pipeline result, and every fix you made in step 3.
2. The three outputs of step 4.
3. How the first task ended, in Igor's words, and the last error shown on the task's page if it failed.

Then stop.
