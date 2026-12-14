# Task 06: the first deploy

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

Push the GitLab folder, get a green pipeline, and check that the service answers.

## Before you start, Igor must confirm all of these

Ask him each question. Continue only when every answer is yes.

1. Does a PostgreSQL database for agent-factory exist, and is its connection string stored as a secret the service can read?
2. Is the GitLab access token stored as a secret?
3. Is the `AF_BOOTSTRAP_TOKEN` secret stored?
4. May the service's service account call the model API (Vertex AI)?
5. Is task 05 finished, and does the Cloud Run service exist (created from the `gcp-resources` repository)?

## Steps

All commands run inside `<GITLAB_FOLDER>`.

### 1. Check what will be pushed

```sh
git status --short --branch
git remote -v
git log --oneline origin/main..HEAD | head -20
```

Expected: no changed files, the only remote is `origin` at the GitLab address, and the log lists the commits of tasks 01 to 05.

Check that no secret is in the files you changed:

```sh
git diff origin/main..HEAD -- Dockerfile .gitlab-ci.yml deploy/cloud-run | grep -n -i -E "password|glpat-|af_[A-Za-z0-9_-]{20}|postgres://[^<]"
```

Expected: no output. If there is output: STOP and show Igor the lines.

### 2. Push

```sh
git push origin main
```

- If the push is rejected because `main` is protected: STOP and tell Igor. Do not force. Do not push to another branch unless Igor says which one.

### 3. Watch the pipeline

You may not be able to see GitLab. Ask Igor to tell you when the pipeline has finished, and to paste the log of any job that failed.

If a job failed, find its error in this table. Do only what the row says.

| The log shows                                                           | What to do                                                                                                                                       |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The base image cannot be pulled (`manifest unknown`, `unauthorized`)    | Compare the `ARG BASE_IMAGE=` line with the reference Dockerfile's `FROM` line. If they differ, fix it as in task 02 step 2. If they match, STOP |
| `apt-get update` or `apt-get install` fails                             | STOP and report. Do not remove the step                                                                                                          |
| `npm install -g` fails                                                  | Look at how the reference Dockerfile installs pnpm. Report the difference. STOP                                                                  |
| `pnpm install --frozen-lockfile` fails with a network or registry error | Check whether `<REFERENCE_FOLDER>` has a file named `.npmrc`. Report yes or no, and the error. STOP                                              |
| The step with `AGENT_INSTALL` fails (`curl`, `antigravity.google`)      | STOP. Ask Igor how the Antigravity CLI (`agy`) is installed on company machines. He gives you the new command for `ARG AGENT_INSTALL=`           |
| `pnpm --filter @af/web build` fails                                     | STOP and report the full error                                                                                                                   |
| A security or image scan job fails                                      | STOP and report the findings exactly                                                                                                             |
| A `deploy_` job fails                                                   | STOP and report the full error                                                                                                                   |
| Anything else                                                           | STOP and report the full error                                                                                                                   |

After a fix: commit it with a message that says what you changed, push, and go back to the start of step 3. If the same job fails twice with the same error, STOP.

### 4. Check the running service

Ask Igor for `<SERVICE_URL>` (the address of the deployed service).

```sh
curl -sS -m 20 <SERVICE_URL>/healthz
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
- If `/healthz` gives `503` or times out: ask Igor for the service's logs and look for the first line with `"level":50` or the word `Error`. Report that line.

What common log errors mean:

| Log line contains                              | Meaning                                                  |
| ---------------------------------------------- | -------------------------------------------------------- |
| `ECONNREFUSED` or `ETIMEDOUT` with port `5432` | The service cannot reach the database                    |
| `password authentication failed`               | The database secret is wrong                             |
| `AF_BOOTSTRAP_TOKEN must be`                   | That secret is not in the form `<email>:<token>`         |
| `The API did not answer on /healthz`           | The API did not start; the real error is above this line |
| `worker started`                               | Good: the worker is running                              |
| `registered the bootstrap token`               | Good: first start with a new token                       |

### 5. Igor signs in and runs one task

This step is Igor's. Tell him:

1. Open `<SERVICE_URL>` in the browser.
2. Choose "Use an API token" and paste the token part of the bootstrap secret (the part after the colon).
3. Press "New task", pick a repository, and ask for a very small change (for example: "Add a sentence to the README saying this repository is connected to the agent factory").
4. Watch the task's page until it ends, and tell you how it ended.

## Report

Tell Igor:

1. The pipeline result, and every fix you made in step 3.
2. The three outputs of step 4.
3. How the first task ended, in Igor's words, and the last error shown on the task's page if it failed.

Then stop.
