# Prompts for the runner tasks

For Igor: the messages to paste into a new agent session, one per session, in this order. Two values are still in brackets: fill them in before pasting.

The order is: tasks 02 and 03 here; then tasks 01 to 04 of the [agent-factory-runner](https://github.com/igoramidzic/agent-factory-runner) repository, with the prompts in its `docs/prompts.md`; then tasks 04 and 05 here.

**Where things stand (2026-12-15):** tasks 02 to 04 are done, and the Cloud SQL permission is not there yet. Next, one session each: `02-bring-in-the-code.md` again and a deploy, then `06-connect-the-job.md`, then `07-turn-it-on-with-the-service.md`. `09-everyone-sees-tasks.md` any time after the first. `08-move-to-cloud-sql.md` when the permission is there. Not task 05.

## The values block

Put this at the end of every prompt, with the brackets filled in:

```text
Values:
- <UPSTREAM_REPO_URL> is https://github.com/igoramidzic/agent-factory.git
- <PRODUCT_NAME> is Codi Boxes
- <JOB_NAME> is codi-boxes-runner
- <RUNNER_APPNAME> is codi-boxes-runner
- <RUNNER_GITLAB_PATH> is [the runner's GitLab project: its address without the host in front and without .git at the end; only task 04 needs it]
- <RESOURCES_FOLDER> is ../odi-gcp-resources (next to the agent-factory folder)
- <TEMPLATES_FOLDER> is ../cicd_templates
- <JOB_MODULE> is cloud_run_job
- <SERVICE_MODULE> is cloud_run_service
- <JOB_MODEL_FILE> is terraform/autoreview.tf
- <APP_ADDRESS> is [the address of the web app with its path: https://, the host, /agent-factory, and no / at the end]
```

## The start of every task prompt

```text
In the folder that holds the agent-factory folder, run `rm -rf agent-factory-upstream && git clone --depth 1 --branch keybank <UPSTREAM_REPO_URL> agent-factory-upstream`. Read `agent-factory-upstream/docs/cloud-run/README.md` and `agent-factory-upstream/docs/runners/README.md` completely. Then do `agent-factory-upstream/docs/runners/[TASK FILE]` and nothing else. Never edit, commit or push in `agent-factory-upstream`. Follow the task's steps exactly, in order. Stop at the end and give me the report it asks for.
```

`[TASK FILE]` is `02-bring-in-the-code.md`, `03-the-job.md`, `04-pipeline.md`, `05-turn-it-on.md`, `06-connect-the-job.md`, `07-turn-it-on-with-the-service.md`, `08-move-to-cloud-sql.md` or `09-everyone-sees-tasks.md`. They need nothing more than this and the values block; task 04 has one addition below.

## Give the job its final name (only if task 03 used another name)

```text
In <RESOURCES_FOLDER>, the resource google_cloud_run_v2_job.agent_factory_runner in terraform/agent_factory.tf has a `name`. Change only that name to "<JOB_NAME>". Do not rename the resource label, the locals, or anything else. If the branch feat/agent-factory-runner is not merged yet, commit on it and push it. If it is merged, make a new branch feat/runner-job-name from an up-to-date main, commit there and push it. Never commit on main. Run `terraform -chdir=terraform fmt -recursive`, show me the diff and which branch you pushed, then stop.
```

Merge and apply it, then check in the cloud console that the job exists under the new name.

## The first deploy was green, but the job kept its old image

**Answered on 2026-12-15; no need to run it again.** The deploy script only copies a job's image and never updates the job. The fix is step 4 of agent-factory-runner's `docs/04-first-deploy.md`. The check only reads. Use the start of every task prompt with `check-first-deploy.md`, then the values block, then:

```text
- <FIRST_DEPLOY_JOB> is [the deploy job of the first environment]
- <FIRST_ENV> is [the first environment]
```

## Task 04: one addition

Only after the runner's pipeline has deployed the job once, by hand (agent-factory-runner, `docs/04-first-deploy.md`). Use the start of every task prompt with `04-pipeline.md`, then the values block, then:

```text
The tasks 01 to 04 of the agent-factory-runner repository are done. Its docs folder is at https://github.com/igoramidzic/agent-factory-runner.git: clone it next to the agent-factory folder as agent-factory-runner-upstream if it is not there, and only read it.

- <FIRST_DEPLOY_JOB> is [the deploy job of the first environment]
- <ENV_VARIABLE> is [the variable that chooses the environment, without $]
- <FIRST_ENV> is [the first environment, as that variable writes it]
- <JOB_IMAGE> is [the address the deploy script copies the job's image to, ending in :latest]
```

## Before task 05

- Task 02 is done and deployed, with the upstream code of 2026-12-14 or later (the runner then checks the database before it takes a task).
- Task 04 is done: a deploy of the service starts the runner's pipeline, and both are green.
- The service block in Terraform has `AF_DB_EMBEDDED = "false"`, applied, and the web app keeps its accounts across a deploy.
- A run of the job by hand ends with `queue empty`.
