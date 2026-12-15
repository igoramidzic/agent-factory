# A machine per task on Cloud Run: tasks for an agent

Today the Cloud Run service is the machine every task runs on, so it is large and always on. These tasks add a Cloud Run **job** that runs one task and exits, and make the service start it. Background is in [../runners.md](../runners.md); you do not need to read it to do the tasks.

Like [../cloud-run/](../cloud-run/README.md), these files are written for the coding agent on the company laptop, one task file per session.

## Igor: how to start the agent

The agent-factory folder on the laptop is connected to GitLab, not to the upstream repository, so it does not have these files. The agent reads them from a fresh copy of the upstream repository. Start it with this message, putting the upstream address in place of the words in brackets and changing only the task file name each time:

> The upstream repository is [its address]. That is `<UPSTREAM_REPO_URL>`. In the folder that holds the agent-factory folder, run `rm -rf agent-factory-upstream && git clone --depth 1 --branch keybank <UPSTREAM_REPO_URL> agent-factory-upstream`. Read `agent-factory-upstream/docs/cloud-run/README.md` and `agent-factory-upstream/docs/runners/README.md` completely. Then do `agent-factory-upstream/docs/runners/[TASK FILE]` and nothing else. Never edit, commit or push in `agent-factory-upstream`. Follow the task's steps exactly, in order. Stop at the end and give me the report it asks for.

Add this line to every message:

> The product is called [the company name for the factory] here. That is `<PRODUCT_NAME>`.

The messages to paste, task by task, are in [prompts.md](prompts.md).

**Bring each report back before starting the next task.** If a report shows something these files did not expect, the files are corrected upstream first.

## What task 01 found

Task 01 has been done once. Tasks 03 to 05 are written from its report:

- **The database.** The Terraform for the service already has the Cloud SQL settings (`AF_DB_AUTH`, `AF_DB_HOST`, `AF_DB_NAME`, `AF_DB_SCHEMA`, `AF_DB_USER` and the Cloud SQL connection), but no `AF_DB_EMBEDDED = "false"`. The image turns `AF_DB_EMBEDDED` on by itself, so the service still uses the database inside its container.
- **The job module** exists, but it always creates a service account of its own for the job, it cannot mount the Cloud SQL connection, and it has `args` but no `command`. So task 03 does not call the module. It writes the job as one resource in `agent_factory.tf`, copied from the module's own job resource, with the service's service account and the Cloud SQL connection. The other jobs that use the module are not touched.
- **The image.** Terraform creates a service or a job with a stand-in image and ignores the image afterwards. For a service, the pipeline sets the real one. For a **job** it only copies the image to a fixed address, `<JOB_IMAGE>`, and leaves the job alone (found later, with the first deploy). The job is pointed at that address once, by hand: agent-factory-runner, `docs/04-first-deploy.md`, step 4.
- **The pipeline.** The shared deploy jobs ask the company's deployment registry what an application name is (a service or a job, and its Cloud Run name). The runner therefore has a registration of its own, `codi-boxes-runner`. The company wants one such application per GitLab project, so the runner also has a repository of its own: see below.
- **The role** other projects here give a service that starts a job is `roles/run.jobsExecutor`, on the job.

## The runner's own repository

The job's image is deployed from a second repository, [agent-factory-runner](https://github.com/igoramidzic/agent-factory-runner), which has a GitLab project of its own on the company side. There is no code in it: its pipeline takes the image this project built and deploys it to the job, so the service and the runner are always the same code. Its README says why it was done this way and what the alternatives were.

It has its own task files, in its `docs/` folder. They come **between task 03 and task 04** here.

## Without the Cloud SQL database

Task 05 needs the service on the Cloud SQL database, and the permission for that is not there yet. Tasks 06 and 07 turn the jobs on without it: the job asks the service for everything over HTTPS, and the database stays inside the service's container. Task 08 moves to Cloud SQL when it can be used.

So the order now is: **02** again (newer code), **06**, **07**, and later **08**. Task 05 is then not done at all. **09** (everyone sees every task) can be done any time after 02. **10** (a page per container, with its CPU and memory over time) any time after 07.

## Rules for the agent

The rules in `docs/cloud-run/README.md` ("Rules for the agent") apply to every task here. In short: one task per session, never guess a value, change only what the task says, check `pwd` and `git remote get-url origin` before every `git` command that writes, push only to `<GITLAB_REPO_URL>` on `igor-dev`, never write a secret into a file, and stop when a command fails.

Two more:

1. **The product has a company name.** Never undo it. See `docs/sign-in/README.md`.
2. **Nothing is switched on before task 05 or 07.** Tasks 02 to 04 and 06 add code, a job, a pipeline and a connection that nothing uses yet. The service keeps running tasks itself until then, and those two tasks say how to go back.

## Values used in these tasks

| Name                   | Value                                                                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<GITLAB_FOLDER>`      | The `agent-factory` folder in your workspace (connected to GitLab, branch `igor-dev`)                                                                      |
| `<UPSTREAM_FOLDER>`    | `../agent-factory-upstream` from `<GITLAB_FOLDER>`: the fresh upstream copy. Read only                                                                     |
| `<GITLAB_REPO_URL>`    | What `git remote get-url origin` prints in `<GITLAB_FOLDER>`. Ask Igor if unsure                                                                           |
| `<RESOURCES_FOLDER>`   | The `gcp-resources` clone (Terraform). Ask Igor for the path                                                                                               |
| `<TEMPLATES_FOLDER>`   | A clone of the shared pipeline project that `.gitlab-ci.yml` includes. Ask Igor for the path                                                               |
| `<JOB_NAME>`           | The name of the new Cloud Run job. Igor gives it in his message. It is new, so it can carry the company's name for the product. Use it exactly, everywhere |
| `<JOB_MODULE>`         | The Terraform module for Cloud Run jobs, under `terraform/modules/` (task 01's report, step 2)                                                             |
| `<SERVICE_MODULE>`     | The Terraform module the service block uses: the last part of its `source`                                                                                 |
| `<JOB_MODEL_FILE>`     | The Terraform file with a job that a service starts on demand (task 01's report, step 2)                                                                   |
| `<JOB_IMAGE>`          | The address the company's deploy script copies the runner's image to, ending in `:latest`. Igor gives it (task 04)                                         |
| `<RUNNER_APPNAME>`     | The runner's application name in ServiceNow: `codi-boxes-runner`                                                                                           |
| `<RUNNER_GITLAB_PATH>` | The runner's GitLab project as a pipeline file writes it: its address without the host in front and without `.git` at the end. Igor gives it               |
| `<FIRST_DEPLOY_JOB>`   | The shared job that deploys to the first environment. Igor gives it (task 04)                                                                              |
| `<ENV_VARIABLE>`       | The variable that chooses the environment, without `$`. Igor gives it (task 04)                                                                            |
| `<FIRST_ENV>`          | The first environment, as that variable writes it. Igor gives it (task 04)                                                                                 |
| `<APP_ADDRESS>`        | The address people open the app at in a browser. Ask Igor                                                                                                  |
| `<RUNNER_SECRET>`      | The name of a secret. Only if Igor chooses the shared secret in task 06                                                                                    |

## The tasks

| File                                                                   | What it does                                                                                       | Needs from Igor first                                                            |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [01-collect-facts.md](01-collect-facts.md)                             | Reads how jobs are made and deployed here, and whether the database is ready. Changes nothing      | The folders above                                                                |
| [02-bring-in-the-code.md](02-bring-in-the-code.md)                     | Brings in the upstream code that has the dispatcher and the runner. Nothing changes yet            | Nothing new                                                                      |
| [03-the-job.md](03-the-job.md)                                         | Adds the Cloud Run job to the Terraform repository, as a merge request                             | Task 01's report                                                                 |
| agent-factory-runner, `docs/01` to `docs/04`                           | The runner's own GitLab project and pipeline; deploys the service's image to the job once, by hand | Task 03 applied; the runner's GitLab project; the shared pipeline project cloned |
| [04-pipeline.md](04-pipeline.md)                                       | Makes the service's pipeline start the runner's, so every deploy updates both                      | agent-factory-runner's tasks 01 to 04 done                                       |
| [05-turn-it-on.md](05-turn-it-on.md)                                   | Makes the service start a runner per task, and makes it smaller. Checks one task end to end        | Tasks 02 to 04 done; the service on the Cloud SQL database                       |
| [06-connect-the-job.md](06-connect-the-job.md)                         | Without Cloud SQL: lets the job ask the service for everything. Proves it with one run by hand     | Tasks 02 (again) and 04 done; `<APP_ADDRESS>`                                    |
| [07-turn-it-on-with-the-service.md](07-turn-it-on-with-the-service.md) | Task 05 without Cloud SQL. Checks one task end to end, and the Containers page                     | Task 06 done                                                                     |
| [08-move-to-cloud-sql.md](08-move-to-cloud-sql.md)                     | Moves the service and then the jobs to the Cloud SQL database                                      | Task 07 done; the database permission                                            |
| [09-everyone-sees-tasks.md](09-everyone-sees-tasks.md)                 | Everyone sees all tasks and containers; only a task's author can steer it                          | Task 02 (again) done; a decision about who may read the code                     |
