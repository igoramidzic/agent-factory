# Task 06: let the job reach the service, with nothing switched on

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply, with one change: in this task you work in `<RESOURCES_FOLDER>` (the Terraform repository).

## Goal

The Cloud SQL database is not available yet, and the job cannot reach the database inside the service's container. So the job asks the **service** for everything instead, over HTTPS: which task is next, what it knows about it, and it sends back everything it does.

After this task the service answers the job, and a run of the job by hand proves it. The service still runs all tasks itself. Task 07 changes that.

## Before you start, Igor must confirm

1. Task 02 was done again with the upstream code of 2026-12-15 or later, and it is deployed. The service's log since that deploy has a line with `applied migrations` and `0006_runners`.
2. `start_runner_pipeline` was green in that deploy, so the job has the same image.
3. `<APP_ADDRESS>`: the address people open the app at, up to and including its path. It starts with `https://` and does **not** end with `/` or with a page name like `/tasks`. Example of the form: `https://<host>/agent-factory`.

If one is missing: STOP.

## Steps

All commands run inside `<RESOURCES_FOLDER>`.

### 1. A branch

```sh
git status --short --branch
git checkout main
git pull --ff-only
git checkout -b feat/agent-factory-runner-api
grep -n "AF_DB_EMBEDDED\|AF_WORKER_MODE\|AF_RUNNER\|AF_STORE_URL\|AF_START_ROLES\|NO_PROXY\|no_proxy\|max_instances\|min_instances" terraform/agent_factory.tf
```

Expected:

- No changed files before the checkout.
- `AF_START_ROLES = "runner"` once, inside `agent_factory_runner_env`.
- `AF_DB_EMBEDDED = "false"` once, inside `agent_factory_runner_env`. The service block has no such line: it is on the database inside its container.
- No `AF_WORKER_MODE`, no `AF_RUNNER...` and no `AF_STORE_URL`.
- The service block has `max_instances = 1` and `min_instances = 1`.

If the **service block** has `AF_DB_EMBEDDED = "false"`: the service is on Cloud SQL already and this task is not needed. STOP and tell Igor that task 05 is the one to do. If anything else differs: STOP and show Igor the output.

### 2. The service: answer the job

In the block `module "agent_factory" {`, add one line to `env_vars`, in alphabetical order with the others:

```hcl
    AF_RUNNER_API = "true"
```

Add nothing else there.

### 3. The job: ask the service

In `agent_factory_runner_env`, add one line, in alphabetical order with the others:

```hcl
    AF_STORE_URL = "<APP_ADDRESS>"
```

Put the real address in place of `<APP_ADDRESS>`. Leave the `AF_DB_` lines as they are: the job ignores them while `AF_STORE_URL` is there.

### 4. The job: go to the service directly, not through the proxy

Look at the lines `NO_PROXY` and `no_proxy` in `agent_factory_runner_env`. Take the host of `<APP_ADDRESS>`: what is between `https://` and the next `/`.

- There is no `HTTP_PROXY`, `HTTPS_PROXY` or lower-case version of them in `agent_factory_runner_env`: change nothing. Go to step 5.
- The list in `NO_PROXY` has that host, or an entry that the host ends with (for example the entry `.corp.example` and the host `apps.corp.example`): change nothing. Go to step 5.
- Otherwise: add `,` and the host to the end of the value, in both `NO_PROXY` and `no_proxy` if both are there. Only in `agent_factory_runner_env`, not in the service block.

### 5. Format, check, commit, push

```sh
terraform -chdir=terraform fmt -recursive
git diff
```

Expected: one file. One added line in the service block, one added line in `agent_factory_runner_env`, and at most the changed `NO_PROXY` and `no_proxy` lines there. `fmt` may also move `=` signs.

```sh
git add terraform/agent_factory.tf
git commit -m "Agent Factory: the runner job asks the service instead of a database"
git remote get-url origin
git push -u origin feat/agent-factory-runner-api
```

Use `<PRODUCT_NAME>` in place of "Agent Factory" in the commit message. The remote must be the `gcp-resources` project. Igor opens and merges the merge request. Wait until he says it is applied and the service has restarted.

### 6. Check the service

Ask Igor for the service's logs since the restart. Find the first row that matches.

| Line                                                                                      | What it means, and what to do                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runner API ready`, and `accepts` is the service's service account                        | Correct. Go to step 7                                                                                                                                                                          |
| `The runner API cannot check runners yet: The service could not get Google's public keys` | The service cannot reach `www.googleapis.com`. Report the full line and the service's `NO_PROXY` line. STOP. Igor decides between opening that address and "The shared secret" below           |
| `The runner API cannot check runners yet: ... metadata server`                            | Report the full line. STOP                                                                                                                                                                     |
| Neither line                                                                              | `AF_RUNNER_API` did not arrive, or the service has an older image. Report what the cloud console shows for the service's environment variable `AF_RUNNER_API`, and the date of its image. STOP |

The log must also still say `worker started` with `"mode":"run"`.

### 7. Run the job by hand

Ask Igor to open the job `<JOB_NAME>` in the cloud console, press **Execute** once, wait until the execution ends, and paste its whole log.

Expected, in this order, and the execution ends successfully within about a minute:

1. `[start] AF_STORE_URL is set: this runner uses no database.`
2. `using the service instead of a database`
3. `worker started` with `"mode":"once"`
4. `shutting down` with `"signal":"queue empty"`
5. `worker stopped`

If a task was waiting at that moment, the job takes it (`task claimed`) and works on it. That is fine: wait for it to end.

If it ends another way, find the row. Do only what the row says.

| In the job's log                                                                   | What it means, and what to do                                                                                                                                            |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No line about `AF_STORE_URL`, and an error about the database                      | The setting did not arrive, or the job has an older image. Report the job's environment variables (names only) and the three codes of task 04, step 6. STOP              |
| `Could not reach the service at ...`                                               | The network. Report the full line: the reason is after the address. Report also the job's `NO_PROXY` line and its `vpc_access` block from Terraform. STOP                |
| The same line with `certificate` in the reason                                     | The image does not trust the certificate of `<APP_ADDRESS>`. Report the full line. STOP                                                                                  |
| `answered HTTP ..., but not as the service does`                                   | Something else answered: a sign-in page, the proxy, or Cloud Run itself. Report the full line. Check that `AF_STORE_URL` is exactly `<APP_ADDRESS>`, with its path. STOP |
| `refused this runner: HTTP 404 ... The service has no runner API`                  | Step 6 was not right after all, or the path in `AF_STORE_URL` is wrong. Report it. STOP                                                                                  |
| `refused this runner: HTTP 403 The runner runs as ..., and this service takes ...` | The job and the service have different service accounts. Report the line and both `service_account` lines from Terraform. STOP                                           |
| `refused this runner: HTTP 401`                                                    | Report the full line. STOP                                                                                                                                               |
| `refused this runner: HTTP 503 ... could not get Google's public keys`             | The same as the second row of step 6. STOP                                                                                                                               |
| `speaks version ... of the runner protocol`, or `the database lacks migrations`    | The images differ. Report the three codes of task 04, step 6. STOP                                                                                                       |

## The shared secret: only if Igor says so

Normally the job proves who it is with an identity token from Google, and the service checks it with Google's public keys. If the service cannot get those keys, both can use one shared secret instead.

Igor creates it himself. You never see it and never ask for it:

1. He makes a value of at least 24 characters (`openssl rand -hex 32` prints one) and stores it in the company's secret store, where the service's other secrets are.
2. He gives you the secret's **name**. That is `<RUNNER_SECRET>`.

You then add it on a new branch `feat/agent-factory-runner-secret`:

1. In the service block, find the argument that passes secrets. Add an entry for the environment variable `AF_RUNNER_TOKEN` with the secret `<RUNNER_SECRET>`, in exactly the form of the entries that are there.
2. Do the same in the job's resource, in the form its secrets have.

If the service block passes no secrets, or the job's resource has no place for them: STOP and show Igor both blocks. Never put the value itself in a file.

Then do steps 5, 6 and 7 again. Step 6 now expects `runner API ready` with `"accepts":"whoever has AF_RUNNER_TOKEN"`.

## Going back

Nothing uses this yet, so nothing has to be undone if it fails. To remove it anyway: delete the line `AF_RUNNER_API` from the service block and the line `AF_STORE_URL` from `agent_factory_runner_env`, on a new branch.

## Report

Tell Igor:

1. The diff of step 5.
2. The line of step 6.
3. The job's log of step 7, or the row you found.
4. What you did in step 4, and why.

Then stop.
