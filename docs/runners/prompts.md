# Prompts for the runner tasks

For Igor: the messages to paste into a new agent session, one per session, in this order. Company values are not kept in this repository, so each prompt starts with a block of values in brackets. Fill those in once, in a copy outside the repository, and paste from there.

## The values block

Put this at the end of every prompt, with the brackets filled in:

```text
Values:
- <UPSTREAM_REPO_URL> is [address of the upstream repository]
- <PRODUCT_NAME> is [the company's name for the product]
- <JOB_NAME> is [name of the Cloud Run job for runners]
- <RUNNER_APPNAME> is [the runner's application name in the deployment registry]
- <RESOURCES_FOLDER> is [path of the Terraform repository]
- <TEMPLATES_FOLDER> is [path of the shared pipeline project]
- <JOB_PROJECT> is [path of the project whose pipeline deploys a Cloud Run job]
- <TWO_PROJECT> is [path of the project that deploys two Cloud Run services from one image]
- <JOB_MODULE> is [name of the Terraform module for Cloud Run jobs]
- <SERVICE_MODULE> is [name of the Terraform module for Cloud Run services]
- <JOB_MODEL_FILE> is [the Terraform file with a job that a service starts]
- <APP_ADDRESS> is [the address of the web app]
```

## The start of every task prompt

```text
In the folder that holds the agent-factory folder, run `rm -rf agent-factory-upstream && git clone --depth 1 --branch keybank <UPSTREAM_REPO_URL> agent-factory-upstream`. Read `agent-factory-upstream/docs/cloud-run/README.md` and `agent-factory-upstream/docs/runners/README.md` completely. Then do `agent-factory-upstream/docs/runners/[TASK FILE]` and nothing else. Never edit, commit or push in `agent-factory-upstream`. Follow the task's steps exactly, in order. Stop at the end and give me the report it asks for.
```

`[TASK FILE]` is `02-bring-in-the-code.md`, `03-the-job.md`, `04-pipeline.md` or `05-turn-it-on.md`. Tasks 02, 03 and 05 need nothing more than this and the values block.

## Give the job its final name (only if task 03 used another name)

```text
In <RESOURCES_FOLDER>, the resource google_cloud_run_v2_job.agent_factory_runner in terraform/agent_factory.tf has a `name`. Change only that name to "<JOB_NAME>". Do not rename the resource label, the locals, or anything else. If the branch feat/agent-factory-runner is not merged yet, commit on it and push it. If it is merged, make a new branch feat/runner-job-name from an up-to-date main, commit there and push it. Never commit on main. Run `terraform -chdir=terraform fmt -recursive`, show me the diff and which branch you pushed, then stop.
```

Merge and apply it, then check in the cloud console that the job exists under the new name.

## Task 04, when Part 1 was already done

Use the start of every task prompt with `04-pipeline.md`, then add:

```text
The runner is registered in the deployment registry as a Cloud Run job. Its application name is <RUNNER_APPNAME>.

Part 1 was done in an earlier session; its findings are in the task file under "What Part 1 found the first time". Do not repeat all of Part 1. Do only this before Part 2:
1. In <TWO_PROJECT>, quote completely the job that replaces the shared package job for its first service. Do exactly what it does about appVersion in our `_runner` package job: change appVersion only if that job does.
2. Our `.gitlab-ci.yml` includes a file from a second shared project. If that project is cloned in this workspace, read the file and tell me whether jobs that extend the shared package job and the shared deploy jobs will run on igor-dev without rules of their own. If it is not cloned, say so.
3. Write the final YAML: a `_runner` copy of the shared package job, and of the deploy jobs for the first two environments only. Each has APPNAME set to <RUNNER_APPNAME> and CS_IMAGE set to the service's image, written out. The deploy copies name the `_runner` package job in `dependencies:` and `needs:`. The base jobs stay on.
Show me that YAML and STOP until I say "go on". Then do Part 2.
```

## Before task 05

- Task 02 is done and deployed.
- The service block in Terraform has `AF_DB_EMBEDDED = "false"`, applied, and the web app keeps its accounts across a deploy.
- A run of the job by hand ends with `queue empty`.
