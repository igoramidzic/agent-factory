# Task 04: every deploy updates the job too

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

> **This task is written from a best guess of what task 01 would find:** that the shared pipeline can deploy a job when `CLOUD_RUN_TYPE` says so, with the same image it built. Step 1 checks it against task 01's report. If the report shows something else, STOP there.

## Goal

A Cloud Run job keeps the image it was last deployed with. The pipeline today deploys only the service, so the job would run old code for ever. After this task, every pipeline run on `igor-dev` deploys the image it built to **both**: the service `agent-factory` and the job `agent-factory-runner`.

Nothing uses the job yet. This task cannot break the running service, as long as the lines that deploy the service are not touched.

## Before you start, Igor must confirm

1. Is the merge request of task 03 merged and applied, and does the job `agent-factory-runner` exist?
2. Did he run it by hand once, and did it end successfully?

Continue only when both answers are yes. Ask Igor for task 01's report (its steps 5, 6 and 7).

## Steps

All commands run inside `<GITLAB_FOLDER>`. Run `pwd` first.

### 1. Decide which case this is

Read task 01's report, step 5, and `.gitlab-ci.yml` as it is now:

```sh
git status --short --branch
git pull --ff-only origin igor-dev
cat .gitlab-ci.yml
```

- **Case A.** The shared file has one deploy job, and what it deploys is decided by the variables `APP_NAME` and `CLOUD_RUN_TYPE`. Go to step 2.
- **Case B.** The shared file has a separate, named deploy job for Cloud Run jobs (task 01's report, step 5, answer 4 lists two different deploy job names). Go to step 3.
- **Neither, or you are not sure.** STOP. Tell Igor which part of the report does not fit A or B.

If task 01's report, step 6, showed a project that deploys both a service and a job: its `.gitlab-ci.yml` is the model. Do what it does, with our names, instead of step 2 or 3, and say so in your report.

### 2. Case A: a second deploy job that extends the first

`<DEPLOY_JOB>` is the name of the shared file's deploy job (task 01's report, step 5, answer 4). At the end of `.gitlab-ci.yml`, after an empty line, add:

```yaml
# The runner job runs the same image as the service: deploy it on every run too.
deploy-runner:
  extends: <DEPLOY_JOB>
  variables:
    APP_NAME: "agent-factory-runner"
    CLOUD_RUN_TYPE: "<THE WORD FOR A JOB>"
```

- `<THE WORD FOR A JOB>`: the exact word the shared file compares `CLOUD_RUN_TYPE` with for a job (task 01's report, step 5). Often `job`.
- If `<DEPLOY_JOB>` starts with a dot (a hidden job, for example `.deploy`), the line is `extends: .deploy`.
- Use the quoting style the `variables:` block at the top of the file already has.

Change nothing else in the file. Do not change the top `variables:` block: it is what deploys the service.

The image: the shared deploy job must deploy **the image this pipeline run built**, not build another under the new `APP_NAME`. Look at the deploy command in task 01's report, step 5. If the image name in it is made from `$APP_NAME`, the job above would look for an image named `agent-factory-runner`, which nobody built. Then STOP: show Igor the deploy command and say "the image name depends on APP_NAME". Do not commit.

Go to step 4.

### 3. Case B: use the shared job for Cloud Run jobs

At the end of `.gitlab-ci.yml`, after an empty line, add a job that extends the shared file's deploy job for Cloud Run jobs, the same way as in step 2, with only `APP_NAME: "agent-factory-runner"` under `variables:`. The same check about the image applies.

### 4. Show Igor before you commit

```sh
git diff
```

Give Igor the whole diff and wait for him to say "go on". This file decides what gets deployed; he reads it first.

### 5. Commit and push

```sh
git add .gitlab-ci.yml
git commit -m "Pipeline: deploy the runner job with every deploy of the service"
git remote get-url origin
git push origin igor-dev
```

The remote must be `<GITLAB_REPO_URL>`.

### 6. Watch the pipeline

Ask Igor to tell you when the pipeline has finished, and to paste the log of the new `deploy-runner` job, and of any job that failed.

| The log shows                                                           | What to do                                                                                                             |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| The service deploy is green and `deploy-runner` is green                | Go to step 7                                                                                                           |
| `deploy-runner` did not start at all                                    | The shared file's rules did not match. Report the pipeline's job list. STOP                                            |
| `PERMISSION_DENIED` on `run.jobs.update` or `iam.serviceaccounts.actAs` | The pipeline's own identity may not deploy this job. Report the full error: this is fixed in Terraform, not here. STOP |
| `NOT_FOUND` for the job                                                 | The name or region differs from task 03. Report the command line from the log. STOP                                    |
| An image could not be found                                             | The image name depended on `APP_NAME` after all. Report the line. STOP                                                 |
| The **service** deploy failed                                           | Run `git revert --no-edit HEAD` and `git push origin igor-dev`, then report the log. STOP                              |

### 7. Check the job has the new image

Ask Igor to open the job `agent-factory-runner` in the cloud console and read you the image it uses now, and to open the service `agent-factory` and read you its image. They must end in the same code (the part after `@sha256:` or after the last `:`). If they differ, report both. STOP.

Ask Igor to run the job by hand once more. Expected in its log: `worker started` with `"mode":"once"`, then `queue empty`, and a successful end.

## Report

Tell Igor:

1. Which case it was, and why.
2. The diff as committed.
3. The pipeline result, with the `deploy-runner` log's last 20 lines.
4. The two images of step 7 and the result of the run by hand.

Then stop.
