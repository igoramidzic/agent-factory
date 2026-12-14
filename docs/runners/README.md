# A machine per task on Cloud Run: tasks for an agent

Today the Cloud Run service is the machine every task runs on, so it is large and always on. These tasks add a Cloud Run **job** that runs one task and exits, and make the service start it. Background is in [../runners.md](../runners.md); you do not need to read it to do the tasks.

Like [../cloud-run/](../cloud-run/README.md), these files are written for the coding agent on the company laptop, one task file per session.

## Igor: how to start the agent

The agent-factory folder on the laptop is connected to GitLab, not to the upstream repository, so it does not have these files. The agent reads them from a fresh copy of the upstream repository. Start it with this message, putting the upstream address in place of the words in brackets and changing only the task file name each time:

> The upstream repository is [its address]. That is `<UPSTREAM_REPO_URL>`. In the folder that holds the agent-factory folder, run `rm -rf agent-factory-upstream && git clone --depth 1 --branch keybank <UPSTREAM_REPO_URL> agent-factory-upstream`. Read `agent-factory-upstream/docs/cloud-run/README.md` and `agent-factory-upstream/docs/runners/README.md` completely. Then do `agent-factory-upstream/docs/runners/[TASK FILE]` and nothing else. Never edit, commit or push in `agent-factory-upstream`. Follow the task's steps exactly, in order. Stop at the end and give me the report it asks for.

Add this line to every message:

> The product is called [the company name for the factory] here. That is `<PRODUCT_NAME>`.

**Bring each report back before starting the next task.** Tasks 03 and 04 depend on what task 01 finds; if its report shows something these files did not expect, the files are corrected upstream first.

## Rules for the agent

The rules in `docs/cloud-run/README.md` ("Rules for the agent") apply to every task here. In short: one task per session, never guess a value, change only what the task says, check `pwd` and `git remote get-url origin` before every `git` command that writes, push only to `<GITLAB_REPO_URL>` on `igor-dev`, never write a secret into a file, and stop when a command fails.

Two more:

1. **The product has a company name.** Never undo it. See `docs/sign-in/README.md`.
2. **Nothing is switched on before task 05.** Tasks 02 to 04 add code, a job and a pipeline step that nothing uses yet. The service keeps running tasks itself until task 05, and task 05 says how to go back.

## Values used in these tasks

| Name                 | Value                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `<GITLAB_FOLDER>`    | The `agent-factory` folder in your workspace (connected to GitLab, branch `igor-dev`)        |
| `<UPSTREAM_FOLDER>`  | `../agent-factory-upstream` from `<GITLAB_FOLDER>`: the fresh upstream copy. Read only       |
| `<GITLAB_REPO_URL>`  | What `git remote get-url origin` prints in `<GITLAB_FOLDER>`. Ask Igor if unsure             |
| `<RESOURCES_FOLDER>` | The `gcp-resources` clone (Terraform). Ask Igor for the path                                 |
| `<TEMPLATES_FOLDER>` | A clone of the shared pipeline project that `.gitlab-ci.yml` includes. Ask Igor for the path |
| `<JOB_NAME>`         | `agent-factory-runner`: the name of the new Cloud Run job                                    |
| `<APP_ADDRESS>`      | The address people open the app at in a browser. Ask Igor                                    |

## The tasks

| File                                               | What it does                                                                                  | Needs from Igor first                                      |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| [01-collect-facts.md](01-collect-facts.md)         | Reads how jobs are made and deployed here, and whether the database is ready. Changes nothing | The folders above                                          |
| [02-bring-in-the-code.md](02-bring-in-the-code.md) | Brings in the upstream code that has the dispatcher and the runner. Nothing changes yet       | Nothing new                                                |
| [03-the-job.md](03-the-job.md)                     | Adds the Cloud Run job to the Terraform repository, as a merge request                        | Task 01's report accepted                                  |
| [04-pipeline.md](04-pipeline.md)                   | Makes every deploy update the job's image as well as the service's                            | Task 03 merged and applied                                 |
| [05-turn-it-on.md](05-turn-it-on.md)               | Makes the service start a runner per task, and makes it smaller. Checks one task end to end   | Tasks 02 to 04 done; the service on the Cloud SQL database |
