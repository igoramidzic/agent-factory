# A machine per task: runners

For saved, multi-repository chat environments, follow [the deployment and rollback guide](saved-environments.md). Apply migrations through [0037](../packages/db/migrations/0037_analyst_sessions.sql) and update all queue readers before enabling this release. The job must support the pinned environment contract. The process idle timer below is independent of prepared workspace retention.

In [the one-container deployment](cloud-run.md) the service that shows the web app is also the machine every task runs on. It is sized for a task (2 CPUs, 4 GiB) and it is on all day, whether or not anyone has asked for anything.

With runners, the two are apart:

- the **service** keeps the API, the web app and a **dispatcher**: a worker that runs no task. It can be small;
- every task runs on a **runner**: the same image, started as a job with its own CPUs and memory, which takes work from the queue, does it and can wait briefly for a follow-up. Idle time is billed until the runner exits.

```
 browser ──► service (small, always on)            runner (2 CPUs, 4 GiB, one per task)
             ├─ API + web app                      └─ node scripts/start.mjs runner
             └─ worker, AF_WORKER_MODE=dispatch         claims the oldest queued task,
                   │  sees a queued task                runs the pipeline, waits briefly for follow-ups
                   └─ starts a job execution ─────────►
                              both use the same PostgreSQL database
```

The runner needs [worker model access](pi-sdk.md#configure-the-worker) for both Pi roles. The dispatcher has no model or sandbox responsibilities.

## Task titles during startup

The API saves a title from the prompt and ticket as soon as it queues a new request. In parallel, it asks for a shorter title using the team's author model for background tasks or the opening model for chats. This adds one tool-free request with up to the first 4,000 characters of the opening prompt and a ten-second timeout. The request excludes attachments, repository contents and replies. The live task feed updates the list and detail page.

For general and repository chats, the title can arrive after the first answer. It replaces only the original placeholder, before a follow-up or archive. Environment setup, preparation and linked multi-repository edits keep their fixed labels.

Set `AF_TITLE_MODEL` on the **service** to a fast approved model, for example `vertex:<model>`. Configure its provider there too. Vertex uses `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` and the service identity. Runner credentials do not configure the API.

Set `AF_TITLE_MODEL=off` to skip the model request. Older local configurations may already contain this setting. Remove it and restart the API to use the default. If generation is off, unavailable or fails, the prompt title stays in place. The runner uses the author's summary for publication and leaves the task title alone.

## How it works

The queue is the `tasks` table, as before. Three things are new, and all of them are in `apps/worker`:

| Setting                   | What the worker does                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `AF_WORKER_MODE=run`      | The default, and what there was before: it runs tasks itself for as long as it lives                                |
| `AF_WORKER_MODE=dispatch` | It runs none. For each queued task it starts one runner (`AF_RUNNER`), and it recovers tasks whose runner died      |
| `AF_WORKER_MODE=once`     | It is a runner: works on one task at a time and can wait for a follow-up. `node scripts/start.mjs runner` sets this |

A new runner claims the oldest queued task without a warm reservation, so nothing has to be passed to it and the dispatcher needs no more than the right to run the job. Before starting a job, the dispatcher reserves a slot for the queued task in PostgreSQL. Every dispatcher sharing that queue sees the same reservation, even after a restart. A title change leaves the reservation in place. A runner that finds the queue empty exits within a second.

What the dispatcher takes care of:

- **A limit.** At most `AF_RUNNER_MAX` slots for running tasks, pending starts and granted follow-ups. The rest of the queue waits.
- **A runner that never arrives.** A task still queued `AF_RUNNER_START_SECONDS` after its runner was started gets another, and the task's page says so, once.
- **A task that comes back.** A task that waited for a person and was answered is queued again and can reuse its runner. The pipeline continues from its checkpoint, as it does after any restart.
- **A runner that dies.** Its lease on the task runs out, the dispatcher puts the task back in the queue (up to `AF_WORKER_MAX_ATTEMPTS`), and a new runner takes it.
- **A runner that cannot be started.** The error is written on the task, once ("Could not start a runner for this task"), with what to fix, and it is tried again every 30 s.

Cancel wakes the worker through PostgreSQL. A runner using `AF_STORE_URL` keeps one authenticated `waitForCancel` call open while it works. The service answers on cancellation or after 25 seconds, and checks for a pending cancellation on each reconnect. Heartbeats still catch missed notifications. The worker interrupts the agent and sandbox commands, then confirms cancellation. A push or merge request already sent to source control cannot be recalled.

A runner also checks the database before it takes a task. The service owns the schema and applies migrations when it starts; a runner never does. If the database lacks a migration the runner's code has, the runner takes nothing and exits with 1, saying which: its image is newer than the service's, or it looks at another database. If the database has one the runner does not know, the runner's image is older: it says so in its log and works on, as an older service would.

## Warm follow-ups

The default Cloud Run image uses `AF_SANDBOX_PROVIDER=process`. After completion, failure, cancellation or a pause for input, a `once` runner stops command groups, releases the task lease and keeps its checkout for five minutes by default, subject to capacity. The window restarts after each turn. A runner that found no work exits promptly. Long-running workers and Docker or Podman sandboxes retain their existing behavior.

A follow-up goes through the normal queue. The dispatcher grants a slot to the waiting runner, which polls once a second and takes a fresh lease on the same task. Each checkout is scoped to its task, requester, repository and image. The runner cleans the worktree, including ignored files, refreshes published branches, reruns setup and restores the saved work. A failed refresh falls back to a fresh clone. The task log records a successful reuse as **Warm workspace refreshed**.

If the requester has the task page visible in the last 15 seconds, the browser requests one more minute. This covers reading and composing without sending draft text. Hidden tabs and other viewers cannot extend the window through the UI. The server allows three extensions per idle window across all tabs, for a maximum of eight minutes with the default settings.

To release early, the requester can open **Containers**, choose the idle container and select **Release workspace**. The runner exits on its next poll. The task, pending question, saved checkpoint and draft stay available. The next follow-up uses a fresh runner.

Idle runners consume no dispatch slots. The dispatcher keeps up to two, evicting older workspaces first when new jobs need room. A new job can start while an evicted runner is exiting. A reservation expires within ten seconds of a lost runner's last renewal. The dispatcher then starts a fresh runner on its next queue check.

Set `AF_RUNNER_IDLE_SECONDS=0` on the **job** to disable retention. Set `AF_RUNNER_MAX_WARM` on the **dispatcher** to limit idle runners. The idle window counts toward the job timeout and the compute bill. At the example rates below a full five minutes costs about $0.013 per runner. Deploy the service with migrations through `0016_workspace_extensions` before updating the runner image.

## Runner storage

By default, runners connect directly to the same external PostgreSQL database and schema as the service. To keep database credentials and connectivity on the service alone, use the authenticated runner API instead.

```
 service                                            runner
 ├─ API ── /internal/runner ◄────── HTTPS ───────── └─ AF_STORE_URL=https://…/agent-factory
 │            │  AF_RUNNER_API=true                    claims, reads, writes, reports
 └─ PostgreSQL ◄                                       no database settings used
```

- **On the service:** `AF_RUNNER_API=true`. **On the runner:** `AF_STORE_URL`, the service's address with its path prefix. Nothing else in the pipeline knows the difference.
- **Who may ask.** On Google Cloud the runner sends an identity token of its service account, made for this purpose only, and the service checks its signature and that the account is its own (or `AF_RUNNER_SERVICE_ACCOUNT`). Elsewhere, or where the service cannot reach Google's public keys: one secret of at least 24 characters in `AF_RUNNER_TOKEN` on both. People's API tokens are not accepted there, nor the other way round.
- **What it may touch.** Only the task it claimed last, while it holds it. It gets the GitLab token of that task's requester, and nobody else's.
- **When the network fails.** Calls are repeated for about half a minute, and a repeated write is done once. A runner that cannot reach the service for longer loses its task, which goes back in the queue.

## Watching them

With `AF_WORKER_MODE=dispatch`, the web app has a **Containers** page: how many runners are up and how many may be, how many tasks wait, and for each runner its task, what it is doing right now, its CPU and memory, and how long it has been up. Below are the last ones that ended, with the most memory each used, which is what to size the job by. "Stop" cancels the runner's task; the runner can then wait for a follow-up.

A runner reports every 5 seconds (into the `runners` table), read from its container's own accounting (cgroups), or the machine's where there is none. One that has been silent for 45 seconds is shown as no longer responding. Nothing decides anything by these reports: the queue and its leases do. `GET /v1/runners` has the same figures.

## Debugging

`scripts/debug-runners.sh` reads what Google Cloud knows about the runners and changes nothing. It needs `gcloud` (signed in) and `node`, and four values that are the company's, so they are set in the shell rather than written here:

```sh
export AF_DEBUG_PROJECT=...   # the Google Cloud project
export AF_DEBUG_REGION=...    # e.g. us-central1
export AF_DEBUG_SERVICE=...   # the Cloud Run service (API and web app)
export AF_DEBUG_JOB=...       # the Cloud Run job the runners are executions of
scripts/debug-runners.sh all > runners-debug.txt
```

`all` runs every check below in turn, so one file holds everything. Each one also runs alone; minutes say how far back to look (60 by default):

| Command            | Shows                                                                                                            | Answers                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `config`           | The service's min/max instances and revisions with traffic, the `AF_` settings of service and job, retries       | Is there one instance and one revision? Is the job set right? |
| `revisions`        | The last revisions with their minimum instances, and which revisions and instances logged in the last 30 minutes | Is an old revision still dispatching?                         |
| `who [MIN]`        | Who started each execution of the job, from the audit log, with the caller's address                             | Is it this service, or something else with the same rights?   |
| `executions`       | The job's last executions and whether they succeeded                                                             | Are runners failing, or ending with nothing to do?            |
| `dispatcher [MIN]` | What the service logged about runners: `runner started` (with `taskId` and `again`), failed starts, recovery     | Which tasks keep getting runners?                             |
| `runner [NAME]`    | The whole log of one execution, the newest by default                                                            | Did the runner reach the service, and what did it claim?      |
| `task ID [MIN]`    | Every line of the service and the runners that names a task                                                      | What happened to one task, from both sides?                   |
| `restarts [MIN]`   | When the service's container started or stopped (last day by default)                                            | Did a restart interrupt the dispatcher?                       |

Secrets are not printed: a setting named like a token, key or password shows only `(set)`.

**A runner exits successfully without a worker log.** If the execution reports only task start, completion and exit code 0, compare its image digest with the service's and check the [runner command](#settings). A placeholder image can exit successfully without ever asking for work. If a previously working job changed, look for `DeleteJob` followed by `CreateJob` in the Cloud Run audit logs. A recreated job takes its image from the creation configuration. A manual edit to the old job is lost. Make sure the creation path selects the deployed service image even when no application deployment follows.

**Runners that keep ending with "Found nothing to do".** The dispatcher starts a runner for each queued task, and another when the task is still queued `AF_RUNNER_START_SECONDS` (180) later. A steady beat at that interval means a task that stays queued but that no runner takes. In order:

1. `who`: check whether another service or account is starting jobs.
2. `revisions`: check for older dispatchers still running during a rollout. Confirm each active dispatcher and its runners use the same queue and compatible images. With direct connections, compare database and schema settings. With `AF_STORE_URL`, check which service the runners reach.
3. `dispatcher`: the `taskId`s with `again: true` are the tasks no runner takes. Look at each with `task ID` and in the web app.
4. `runner`: an execution from the same moment. It should say it found the queue empty, or why it could not ask.

## Settings

| Variable                    | Default                      | Meaning                                                                                                      |
| --------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `AF_WORKER_MODE`            | `run`                        | `run`, `dispatch` or `once`, as above                                                                        |
| `AF_RUNNER`                 | `cloud-run-job`              | What a dispatcher starts. `process`: a `once` worker as a child process on the same machine, to try this out |
| `AF_RUNNER_CLOUD_RUN_JOB`   |                              | The job: `projects/<project>/locations/<region>/jobs/<name>`                                                 |
| `AF_RUNNER_CLOUD_RUN_API`   | `https://run.googleapis.com` | The Cloud Run Admin API, where the network reaches it at another address                                     |
| `AF_RUNNER_MAX`             | `4`                          | Runners at once                                                                                              |
| `AF_RUNNER_IDLE_SECONDS`    | `300`                        | On the job, seconds to wait after a turn. Zero disables retention.                                           |
| `AF_RUNNER_MAX_WARM`        | `2`                          | On the dispatcher, maximum idle runners after making room for queued work.                                   |
| `AF_RUNNER_START_SECONDS`   | `180`                        | How long a started runner is waited for                                                                      |
| `AF_RUNNER_API`             | `false`                      | On the service: answer runners that have no database                                                         |
| `AF_STORE_URL`              |                              | On the runner: the service's address, path prefix included. It then uses no database                         |
| `AF_RUNNER_TOKEN`           |                              | On both: a shared secret instead of Google identity tokens                                                   |
| `AF_RUNNER_SERVICE_ACCOUNT` | the service's own            | On the service: the account runners run as, if it is another one                                             |
| `AF_RUNNER_ID`              | the execution's name         | What a runner is called on the Containers page                                                               |
| `AF_RUNNER_LOGS_URL`        | the execution's console logs | On the service: where a runner's own output is read, `{id}` for its name; `none` for no link                 |

## On Cloud Run

**The job.** The same image as the service, with:

| Setting            | Value                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| Command            | `node scripts/start.mjs runner`, or the image's own command with `AF_START_ROLES=runner` in the environment |
| CPU and memory     | 2 CPUs, 4 GiB. This is now the size of one task, not of all of them                                         |
| Tasks, parallelism | 1 and 1. Each execution is one runner                                                                       |
| Retries            | 0. The factory requeues a task itself; a retried execution would only find the queue empty                  |
| Task timeout       | Long: 4 hours. The platform's default (10 minutes) would kill every task                                    |
| Service account    | The service's own, so the database, the model and the code host know it already                             |
| Environment        | Same database and schema as the service, or [runner API access](#runner-storage)                            |

**The service** gets `AF_WORKER_MODE=dispatch` and `AF_RUNNER_CLOUD_RUN_JOB`, and its service account gets `roles/run.jobsExecutor` on the job (`roles/run.invoker` works too: the permission is `run.jobs.run`, and nothing is overridden per execution, so no more is needed). Then it can shrink: 1 CPU and 1 GiB hold the API and the dispatcher. It still needs its CPU always allocated and one instance: the dispatcher watches the queue between requests.

**The job's image has to follow the service's.** A Cloud Run job keeps the image it was last deployed with. A pipeline that deploys only the service leaves the runners on old code, so every deploy must update both, the service first: it migrates the database. Where each application must have a repository and a pipeline of its own, the runner's pipeline should deploy the service's image rather than build one: [agent-factory-runner](https://github.com/igoramidzic/agent-factory-runner) is that pipeline, started by the service's with the version to deploy.

**What a task still shares.** Inside its runner a task is as in [cloud-run.md](cloud-run.md): a directory and child processes (`AF_SANDBOX_PROVIDER=process`), with the runner's service account within reach of the code it runs. What changes is that tasks no longer share a machine with each other or with the API, and that a task that runs out of memory takes only itself down.

## What it costs, roughly

At Cloud Run's list prices for an always-allocated instance (about $0.000018 per CPU-second and $0.000002 per GiB-second; a company's own rates differ):

| What                                        | Per month   |
| ------------------------------------------- | ----------- |
| Today: 2 CPUs, 4 GiB, always on             | about $115  |
| The service at 1 CPU, 1 GiB, always on      | about $52   |
| One runner, 2 CPUs and 4 GiB, per task-hour | about $0.16 |

So the fixed cost about halves, and tasks stop competing for one machine. Getting the fixed cost near zero is the next step below.

## What has been run

- The dispatcher against PostgreSQL with stand-in runners (`apps/worker/test/dispatcher.test.ts`): one runner per task, the limit, a lost runner, a task queued again, a start that fails, runners that leave without taking the task, a runner that died.
- The Cloud Run call against a stand-in for the API: the request it sends and the errors it explains.
- `node scripts/start.mjs runner` and a dispatcher with `AF_RUNNER=process` on macOS, with an empty queue: both start, the runner exits with 0, the dispatcher stops on `SIGTERM`.
- `AF_START_ROLES=runner node scripts/start.mjs` on macOS against four databases: never migrated and one migration behind (it refuses, exit code 1), matching, and one ahead (it warns and works).

- Not yet run: anything on Cloud Run itself, a Google identity token checked against Google's real keys (tests use made-up keys), and a real model in a separate runner.

## Not built yet

- **A service that costs nothing when idle.** With the dispatcher moved into the API and run on each request that queues a task, the service could be billed per request and scale to zero. Lease recovery then needs a trigger of its own (a scheduler calling an endpoint).
- **The job following the service's image by itself**, for a company where one pipeline may not start another. Until then: the runner's pipeline by hand, after each deploy.
- **A size per repository.** Every runner is the job's size.

## Private command execution

**Decision.** Hand the existing task lease from the API to a runner for one Pi tool call and back. A separate execution row records the immutable command, turn cursor, revision and result. The task stays in the same queue with the same owner and event sequence. A pending execution selects the box queue. Only the API claims a conversation without a pending execution. This releases the inference slot while the box is busy and survives either process restarting.

Reuse dispatch reservations, heartbeat and cancellation signals, the authenticated git transport and the sandbox port. Bypass the author, reviewer, patch and publication pipeline entirely. The runner receives a scoped command lease. It cannot use that lease to read the transcript or invoke general task mutations. Before starting the command, commit the running transition. Losing that lease leaves an uncertain outcome and never schedules a replay.

### Scheduling and recovery

Apply migrations through [0025](../packages/db/migrations/0025_private_publications.sql) before starting upgraded processes. Keep execution off until **all** services, dispatchers and workers sharing the schema understand `tasks.execution_id`. Older readers can misroute queued turns. Enable `AF_CONVERSATION_EXECUTION` on the API and isolated workers together. Drain pending calls before disabling workers or rolling back. Leave the migration and compatible readers in place. Older tasks have no execution destination.

`AF_CONVERSATION_MAX` covers service inference. When Pi parks, the task joins the existing box queue. A PostgreSQL lock serializes slot reservations and claims across replicas. Starts already reserved count against `AF_RUNNER_MAX`. Otherwise the oldest eligible work wins. `AF_USER_MAX_ACTIVE_TASKS` limits concurrent box work by requester. Worker concurrency still bounds local processes. Background tasks retain their ordinary pipeline. PostgreSQL locks last only through the state and event writes.

A unique task, turn and tool ID protects creation. The execution UUID identifies the request. A separate lease UUID fences the worker, revision, ordered phases and output batches. Workers renew the 30-second lease every second. Queued commands expire after 30 minutes. Cancellation interrupts checkout and the container and fences late writes. A lost lease before launch gives an infrastructure failure. Loss during the command preserves accepted output as partial evidence with an unknown outcome. The service resumes from the receipt, including after a restart. An interrupted provider request can be repeated. A recorded command cannot be dispatched a second time.

### Private workspaces

Use Docker, Podman or a configured Cloud Run sandbox template with a trusted credential-free toolchain image, resource limits and a way to supply dependencies. The repository image takes precedence over the team image, then the saved environment profile, then `AF_SANDBOX_IMAGE`. The snapshot transport caps packs at 128 MiB and omits submodule and LFS downloads. Process mode blocks private commands by default. See the [temporary exception for trusted dev jobs](cloud-run.md#temporary-dev-shell-commands). The runner checks active membership and provider access before preparation and launch, and periodically during execution. A fresh authenticated shallow fetch on the runner supplies a pack for the pinned commit. The sandbox has no transport configuration or repository token. Private containers use `--network none` on Docker and Podman. They have no added capabilities, privilege escalation, host volumes, credential files, host sockets, inherited proxy settings or inherited sandbox environment. Keep all secrets out of the image, catalog setup and tracked files. Redaction is a backstop. Only enable execution on repositories approved for sending command evidence to the model.

For pnpm, supply an [offline image](local.md#build-an-offline-pnpm-image) if neither download option below applies. Detection and plain `pnpm install` with any combination of `--frozen-lockfile`, `--ignore-scripts` and `--offline` use all three flags. Keep other trusted scripts offline-compatible. Compound shell commands are never rewritten. No automatic Node or pnpm bootstrap is planned for a detected pnpm lock. Both volumes disable Corepack downloads and pnpm's automatic install before commands. The default background verification path retains its own toolchain detection.

**Upgrade and rollback.** The setup change uses 0026 unchanged. Pause intake of private checks and publication, drain queued and active claims, reconcile ambiguous writes, and close retained workers. Upgrade compatible API, shared clients, web and queue readers before runners. Deploy immutable prepared images and matching worker versions, verify a cold check, then enable intake. Re-prepare old confirmations because the verification policy changed. To roll back, pause intake and drain again, revert the image reference and use compatible readers for the new events and nullable durations. Leave drafts intact. Process workers alongside the API must keep private execution, edits and publication off. Separate one-shot jobs can use [GitLab draft mode](cloud-run.md#gitlab-draft-jobs).

The runner freezes the setup container. Each command gets a fresh copy from its read-only volume and verifies HEAD and tracked files before starting. Temporary edits, builds and reports die with that copy. A local worker retains at most the smaller of `AF_RUNNER_MAX_WARM` and `AF_RUNNER_MAX` stopped preparations until `AF_RUNNER_IDLE_SECONDS` or earlier orphan cleanup. Set either warm count or idle time to zero to disable retention. Keys bind user, conversation, project, provider scope, revision, image and catalog configuration. Pin image digests and restart workers when changing toolchains. Misses and missing volumes prepare afresh. Shutdown drains local cache entries. The existing factory-scoped sweep removes abandoned containers after its grace period. Single-use runners can always resume cold.

See [events and timing](workspace-api.md#commands-in-a-private-chat) and the [browser measurements](workspace-v1.md#verified-private-execution).

### Public dependencies

`AF_PUBLIC_DEPENDENCIES` defaults to `true` in the local profile and `false` in the cloud profile. It applies only to automatic setup for private commands and publication checks on Docker or Podman. A worker configured with `AF_SANDBOX_NETWORK=none` stays offline. Only **Default environment** and saved environments set to **Public packages** allow this step. A configured `AF_PNPM_MIRROR_POLICY`, explicit catalog `setup` (including `[]`) and plans from `.agent-factory.yml` exclude public downloads.

**Public registries can see package names and versions, including internal names.** For private dependencies or restricted projects, set `AF_PUBLIC_DEPENDENCIES=false` on all workers and restart them. A matching public package could be unrelated to your internal one. Supply approved packages offline instead.

The runner uses package manifests at the pinned base commit to plan downloads. Draft edits cannot request new downloads. The image must include Node.js and the appropriate package manager. A temporary loopback proxy serves the package manager in a scratch directory. Only the [worker](../apps/worker/src/package-registry.ts) makes outbound HTTPS GET requests. Allow the worker to resolve the applicable hosts and reach them on TCP port 443.

- npm uses `package.json` and, when present, `package-lock.json`. pnpm uses `pnpm-lock.yaml`. Both skip install scripts and use `registry.npmjs.org`.
- pip downloads wheels from `pypi.org` and `files.pythonhosted.org` for simple requirements in `requirements.txt`, `requirements-dev.txt` or `pyproject.toml` project dependencies and dev/test extras.
- NuGet uses `api.nuget.org` for literal `PackageReference` versions in simple .NET projects. The runner generates a temporary project for restore.

The worker rejects redirects and nonpublic addresses. The pnpm fetch step uses two concurrent requests to limit peak memory while processing large lockfiles. Each download step allows up to 5,000 requests and 512 MiB transferred, with a 96 MiB response limit and a 45-second upstream request timeout. The proxy closes before repository setup and tests. Unsupported inputs and failed downloads can still use offline packages. If setup fails or times out, the check stops and publication stays blocked.

### Automatic test services

`AF_AUTOMATIC_SERVICES` defaults to `true` locally and `false` in the cloud profile. It works on Docker and Podman workers for private commands and publication checks in **Default environment**. Saved environments, file edits, read-only questions and Cloud Run sandboxes skip this step. Package access is independent. Upgrade the API and event readers before enabling workers. A policy change requires fresh publication checks.

The [detector](../packages/core/src/pipeline/test-services.ts) reads tracked regular files at the pinned base commit before applying a draft or running setup. It recognizes literal official PostgreSQL and Redis images in root Compose files, GitHub Actions services and GitLab CI services. A direct client dependency in a Node.js, Python or .NET project together with matching connection settings in test code, configuration, example templates or CI can also select a service. The detector examines up to 32 files of 32 KiB each from a tree listing up to 2 MiB. It can miss custom layouts, dynamic settings and large projects.

The container runtime may pull `docker.io/library/postgres:17` and `docker.io/library/redis:7-alpine` on first use. Preload them for offline runners. Repository declarations select service types only. The worker ignores requested image tags, ports, mounts, commands and passwords. It never runs Compose. Budget up to 512 MiB for PostgreSQL and 192 MiB for Redis per command in addition to the command box.

| Service       | Loopback endpoint | Variables available to tests                                                                                                                                                                                       |
| ------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PostgreSQL 17 | `127.0.0.1:5432`  | `TEST_DATABASE_URL`, `DATABASE_URL`, `POSTGRES_URL`, standard `PG*` client settings, `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `ConnectionStrings__DefaultConnection` |
| Redis 7       | `127.0.0.1:6379`  | `TEST_REDIS_URL`, `REDIS_URL`, `REDIS_HOST`, `REDIS_PORT`, `ConnectionStrings__Redis`                                                                                                                              |

Each [service container](../packages/sandbox-docker/src/services.ts) shares only the offline box's network namespace. It has a separate filesystem, temporary data and no published ports. PostgreSQL uses a fresh password. Redis accepts connections only on loopback. The worker waits for a successful SQL query or Redis ping before launching tests. Startup failure blocks the command. Setup scripts finish before services start. Run migrations and tests together. Hard-coded service hostnames, custom extensions and other databases may need project-specific support.

The worker removes services and their data with the command box, even when it retains the dependency cache. Publication verification uses the base service plan in two independent boxes. The reviewer gets neither service. See [execution events](workspace-api.md#commands-in-a-private-chat).

### Optional approved pnpm downloads

To supply a missing package store or metadata for a particular repository, the [worker](../apps/worker/src/pnpm-mirror.ts) can fetch an immutable pnpm bundle from an operator-approved HTTPS mirror. The worker checks the digest and streams the bundle through stdin into a fresh networkless container before running any setup scripts. The setup, test, editing and reviewer containers retain `--network none`. The worker never unpacks downloaded data on the host.

1. Follow the [offline image recipe](local.md#build-an-offline-pnpm-image) on the runner's architecture using a reviewed lockfile and public dependencies. Use only the documented toolchain and paths. Export the store and metadata from that trusted image. Check the archive for credentials, private packages and unexpected files before publishing it at a fixed, anonymous HTTPS URL. Where a credential-free bundle is inappropriate, keep an offline image.
2. Compute both digests locally. The archive is part of the trusted toolchain. Only approve bundles built and inspected by the operator.

```sh
podman run --rm --network none "$IMAGE" tar -C /home/node -czf - pnpm-store pnpm-cache >pnpm.tar.gz
sha256sum "$PROJECT/pnpm-lock.yaml" pnpm.tar.gz
```

3. Set `AF_PNPM_MIRROR_POLICY` on **each isolated worker** to the absolute path of a regular JSON file in an operator-controlled directory outside all checkouts and sandbox mounts. Use the repository UUID from the catalog database. Replace the example values below. Each repository and lockfile pair accepts one entry. Use a root-owned or worker-owned file, no group or other write access, no symlink, at most 128 KiB and 256 entries. The service and runner RPC carry no mirror URLs or credentials.

```json
{
  "bundles": [
    {
      "repositoryId": "761309ff-08e1-4c71-8874-0b1c99e2aeed",
      "lockSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "url": "https://mirror.example.org/cache/pnpm-12.4.1.tar.gz",
      "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
  ]
}
```

4. Restrict worker egress at the network boundary to trusted destinations. Use a public DNS name on HTTPS port 443 with a literal path. Credentials, queries, redirects, custom ports, proxies, IPv6 and IP literals are unsupported. The worker validates every IPv4 answer before connecting to a pinned address. It excludes local interfaces, [special-purpose addresses](https://www.iana.org/assignments/iana-ipv4-special-registry), multicast and the [Azure platform address](https://learn.microsoft.com/en-us/azure/virtual-network/what-is-ip-address-168-63-129-16). Internal services routed through public IPs must also be excluded by network policy.
5. A simple pnpm install triggers the extra preparation step. Both the checked-out commit and the restored `pnpm-lock.yaml` must match the approved digest. A different lockfile or unlisted repository uses the offline image only. No model instruction, repository URL or custom shell command can select a download. A matching download must return HTTP 200, at most 128 MiB of direct archive bytes, within the smaller of the setup limit and 60 seconds including import. An invalid policy or a failed approved import blocks setup. Both publication checks use this policy.
6. Replace the file atomically across workers. To revoke, remove the repository entries or use `{"bundles":[]}`. The worker rereads the policy before taking a warm workspace, before importing a download and before starting a command. Changing a repository's policy invalidates its previous warm command preparations and publication checks. Prepare outstanding confirmations again. In-flight requests can complete. Drain workers and clear the environment setting to restore image-only operation.

The [worker tests](../apps/worker/test/pnpm-mirror.test.ts) cover private and mixed DNS answers, redirects, malformed policy, tampering and cancellation. For the [Podman fixture](testing.md#offline-private-checks), set `AF_TEST_PNPM_BUNDLE` to the archive exported from the fixture's `:ready` image. With simulated DNS and HTTPS, the [command test](../apps/worker/test/execution.test.ts) ran Vitest with missing metadata, reused the warm installation, then stopped before running tests after revocation. The [remote publication test](../apps/worker/test/publication.test.ts) supplied missing packages for both checks and refused a push after the policy changed. A live mirror and deployment routing remain unverified.

### GitLab jobs without commands

Follow the [Cloud Run rollout](cloud-run.md#gitlab-draft-jobs) for `AF_GITLAB_DRAFTS_ONLY`. The API and job must agree on `limits.gitlabDraftsOnly`. The queue filters private claims to GitLab edit batches and GitLab publication. The worker rejects command claims before reading credentials. Under the active lease it reads the pinned branch and blobs with the requester's token, replays the batch over the validated prior draft and checks the resulting digest. The normal checkpoint and final branch check still apply. No command evidence is produced. The job exits after one claim.

Confirmed GitLab MRs use the [hosted publication flow](#publishing-private-drafts) with repository CI. Keep shell execution disabled. The following checkout and isolation requirements apply to runners with private command execution.

### Reconstructing private drafts

1. Apply migrations through 0025 even when editing is disabled. Upgrade services, dispatchers and workers sharing a schema with the flags off. Enable execution on isolated workers. Enable `AF_CONVERSATION_EDITS` on those workers before enabling it on the API. Both ends must support draft claims. An older `claimWork` without `limits.drafts` skips them. The authenticated claim response can carry both a current and a proposed delta, each up to 2 MiB, plus operation and repository metadata. Never log these bodies. A successful edit requires the matching `captured` digest on `executionUpdate`. Drain before rollback and retain the new readers and schema.
2. The service pins provider, repository identity, ref and base SHA. Recheck the catalog and provider, then check the authenticated checkout against that SHA. The current base is the expected target for editing. If the branch moves or vanishes, preserve the saved work. Start a new conversation to use a different head. Authorized diff inspection uses stored before and after bytes. If neither branch nor pin can establish access, fail closed.
3. Validate the SHA-256 digest over provider, ref, SHA and path-sorted file records. Each record retains original and proposed UTF-8 text, mode and optional rename source. Limit a revision to 80 paths counting both sides of a rename, 256 KiB per text and 2 MiB of serialized deltas. Reject an entire invalid batch, including binary, symlink, special, traversal, protected or sensitive files. Preserve executable bits. New files use 100644. No mode-only changes. The panel can omit a large hunk without truncating stored content.
4. For edits, a stopped pristine checkout can be shared across revisions **within the same authorized chat**. It never contains draft bytes, setup output or writable command state. In an isolated copy, a fixed Node program consumes data over stdin, checks each parent and regular file, restores and validates the prior revision and applies the expected cumulative delta against the base. It compares exact bytes and executable bits before capture. No shell output or project script supplies the edit set.
5. For commands, resolve setup from trusted catalog settings or the base before overlaying files. Stage only the explicit delta locally and record the tree before running offline setup. In each disposable copy, reject a different index, restore tracked setup side effects, check HEAD, tree and draft bytes again, then run the command. If validation fails on a warm copy, evict it and try one fresh preparation before the running transition. Never replay a launched operation. Command preparations add draft revision and digest to the existing key. Manifest, lockfile or other changes therefore force new setup. A base comparison omits the overlay. All command copies die after use, including snapshot updates, formatter writes, generated reports and build products. To keep a change, request a file edit.
6. A task lock fences the lease, parent, digest and capture. Each successful batch replaces the one incomplete checkpoint. The highest completed sequence is the saved pointer. Marking completion, saving the transcript, changing task status and appending the saved and completion events commit together. Stop before this transaction preserves an earlier completed revision and any captured partial. Stop after it cannot undo the save. A lost runner cannot write late. The API resumes recorded calls from receipts. If recovery fails, inspect partial work before continuing. Resume explicitly creates a new completed revision. Drop removes only the checkpoint. Undo, restore and discard append history, with discard recording an empty delta.

Keep the database and backups private. Revisions and check evidence accumulate until conversation deletion, which cascades to draft records and receipts. Per-revision caps do not bound total lifetime storage. Monitor growth. See [contract and recovery examples](workspace-api.md#private-drafts) and [measured cold and warm runs](workspace-v1.md#verified-private-drafts).

## Publishing private drafts

Apply [0025](../packages/db/migrations/0025_private_publications.sql) before starting this version, including deployments with publication off. Upgrade all API, dispatcher and runner instances sharing a schema before queuing work. Older readers can mistake a conversation with `tasks.publication_id` for a chat turn. Keep the upgraded readers and schema in place during rollback.

1. Enable isolated execution and editing as above. Configure a trusted offline image, verification commands and a reviewer model. Use a writable catalog entry and provider. Plain git supports local paths and file URLs. GitHub requires the local profile, local auth and the CLI connector. GitLab requires the enabled connector with the standard HTTPS URL. Keep unused connectors off.
2. Set `AF_CONVERSATION_PUBLICATION=true` on compatible workers first and on the service last. Both ends of [claimWork](../packages/core/src/runner-contract.ts) must allow `limits.publication`. An authenticated runner receives the draft, policy inputs, receipt and a fresh lease. Keep RPC bodies private. Use `publicationUpdate` with that lease and worker identity. The lease lasts 30 seconds and renews every two seconds. A lost lease fences late updates. A unique branch reservation persists until the write is resolved, including after a crash.
3. To stop new writes turn the publication flag off on the API and workers. Stop pending actions, account for any dispatched sends and retain compatible workers with editing enabled. A running process keeps its startup configuration until replaced. The flag cannot recall an in-flight operation. With `limits.publicationRecovery`, a read-only reconciliation claim can inspect the destination while publication is disabled. Keep repository access and the same provider and policy available. A missing creation step needs publication re-enabled and explicit confirmation. Never clear a reservation by hand to retry a send.

[Preparation](../packages/core/src/pipeline/publication.ts) builds a candidate commit from durable files in a separate bare Git directory. It compares the original blobs, modes, resulting tree and complete diff. The complete patch must fit the 80,000-character preview limit. Neither setup nor a private command supplies bytes to the push.

For hosted chat drafts and follow-up commits, the service attaches matching private command results to the preview. GitHub and GitLab rely on repository CI for further checks. Preparation skips image resolution, dependency downloads, sandbox checks and independent review. Failed or missing chat checks are advisory. Check the repository’s pipeline triggers and merge rules for draft requests. Upgrade API and workers together before enabling this path.

For plain Git, offline boxes run the plan from the catalog or clean base on the base and on the staged candidate. A fresh third copy is available to the independent reviewer. Failed, skipped, truncated, reduced or unrecognized test evidence blocks publication. Recognized static checks can complete silently. Editing the package manifest or Makefile that drives the selected checks can require a different trusted plan.

[Dispatch](../packages/scm-git/src/publication.ts) rebuilds the identical commit with the action marker and original timestamp. Only the trusted transport gets write access. The source ref must be absent or match the sole parent at receive time. Target and request checks are preflights because git and the host API do not share a transaction. The worker records intent before each send. On loss of acknowledgement, [reconciliation](workspace-api.md#recovery-and-replay) checks the exact commit and hosted request. Ambiguous absence, a changed target or an unrelated request can leave a chat locked. Preserve the receipt until the host state can be verified.
