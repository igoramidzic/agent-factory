# Task 04: the service's pipeline starts the runner's

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

Terraform created the job `<JOB_NAME>` with a stand-in image, and a Cloud Run job keeps the image it was last deployed with. The runner has a GitLab project of its own, **agent-factory-runner**, whose pipeline deploys an image to that job. It builds nothing: it deploys the image of the service, and has to be told its version.

After this task, every pipeline of the service on `igor-dev` starts that pipeline, once the service is deployed to the first environment, and tells it the version. The service and the job then always get the same image.

Nothing uses the job yet. You add one job to `.gitlab-ci.yml` and change nothing else in it.

## Why this is not two more jobs in our own pipeline

An earlier version of this task added `_runner` copies of the shared package and deploy jobs to this file. That did not work out: the company wants one ServiceNow application per GitLab project, and the runner is an application of its own (`<RUNNER_APPNAME>`). Do not add such jobs.

## Before you start, Igor must confirm

1. Tasks 01 to 04 of the **agent-factory-runner** repository (its `docs/` folder) are done. In the last of them he started the runner's pipeline by hand, and the job got the service's image.
2. Everyone who starts the service's pipeline (by pushing, or by pressing a button) has a role in the runner's GitLab project that is at least what it shows under Settings > CI/CD > Variables, "Minimum role to use pipeline variables". GitLab uses that person's rights to start the other pipeline.
3. He gave you `<RUNNER_GITLAB_PATH>`.

If one is no: STOP.

## Steps

### 1. Read our pipeline file

```sh
cd <GITLAB_FOLDER>
pwd
git status --short --branch
git remote get-url origin
git pull --ff-only origin igor-dev
cat .gitlab-ci.yml
grep -n "appVersion\|_runner\|CS_IMAGE" .gitlab-ci.yml
```

Expected: no changed files, the branch `igor-dev`, `<GITLAB_REPO_URL>`.

Check two things:

- The line for `appVersion` is `1-0-${CI_PIPELINE_IID}`, with or without quotes, and the tag at the end of `CS_IMAGE` is `appVersion`, or the same text. If not: STOP and show Igor both lines. The version we pass would not be the image's tag.
- No job has a name that ends in `_runner`. If there is one, it is left from the earlier try: STOP and show Igor those jobs. Remove them only when he says so, in a commit of their own.

### 2. The name of the first deploy job

Find, in the report of agent-factory-runner's task 01, the table of jobs: the deploy job of the first environment. Ask Igor to confirm it by reading you the name from the service's last pipeline. That is `<FIRST_DEPLOY_JOB>`. It must be the job that deploys the **service**, and it must have run in that pipeline by itself, without anyone pressing a button.

- It waits for a person: STOP. Tell Igor. The new job would wait with it, and he has to decide whether that is what he wants.

### 3. Add the job

At the end of `.gitlab-ci.yml`, after an empty line, add this. Replace the two placeholders. Change nothing else.

```yaml
# The runner (the Cloud Run job) runs the same image as the service. Its own
# project deploys it: start that pipeline and say which version. It runs after the
# service's deploy because the service brings the database up to date when it starts.
start_runner_pipeline:
  stage: deployment
  needs: ["<FIRST_DEPLOY_JOB>"]
  rules:
    - if: '$CI_COMMIT_BRANCH == "igor-dev"'
  # Without this, all our variables (APPNAME too) would be passed along and would
  # win over the runner's own: it would deploy as the service.
  inherit:
    variables: false
  variables:
    SERVICE_VERSION: "1-0-${CI_PIPELINE_IID}"
  trigger:
    project: "<RUNNER_GITLAB_PATH>"
    branch: igor-dev
    strategy: depend
```

`strategy: depend` makes our pipeline wait for the runner's and fail when it fails. That is wanted: a runner left on old code must not go unnoticed. The service is already deployed by then, so it is not affected.

If the file's `stages:` has no `deployment`: STOP and show Igor the stages. Do not choose another.

### 4. Check, commit, push

```sh
git diff
grep -n -A 2 "inherit:" .gitlab-ci.yml
```

Expected: only added lines, all at the end of the file, and `variables: false` below `inherit:`. **Do not push without that line.**

```sh
git add .gitlab-ci.yml
git commit -m "Pipeline: start the runner's pipeline with the service's version"
git remote get-url origin
git push origin igor-dev
```

The remote must be `<GITLAB_REPO_URL>`.

### 5. Watch both pipelines

Ask Igor to tell you when the service's pipeline has finished, and what `start_runner_pipeline` shows. In the pipeline's picture, the runner's pipeline appears to its right.

| What is seen                                                                          | What it means, and what to do                                                                                                                   |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `start_runner_pipeline` is green, and so is the runner's pipeline                     | Go to step 6                                                                                                                                    |
| No pipeline was created at all (`yaml invalid`, or `needs` a job that is not there)   | The name in `needs:` is wrong or that job is not in this pipeline. Do "Going back", report the message. STOP                                    |
| `start_runner_pipeline` failed: `Insufficient permissions to set pipeline variables`  | Point 2 of "Before you start" is not true for the person who pushed. Report who it was. STOP                                                    |
| It failed: the project was not found, or no permission to start a pipeline            | The path is wrong, or that person may not start pipelines there. Report the full message. STOP                                                  |
| It failed, and the runner's project shows no pipeline (it may mention workflow rules) | The runner's pipeline did not accept what it was given: the version's form, or `APPNAME` was passed along. Show Igor the job as committed. STOP |
| The runner's pipeline started, and one of its jobs failed                             | Use the table in step 3 of agent-factory-runner's `docs/04-first-deploy.md`. STOP after it                                                      |
| The service's pipeline keeps running because the runner's waits for a person          | A deploy job for a later environment holds it. Report its name. STOP: Igor decides whether `strategy: depend` goes                              |
| One of the **service's** own jobs failed, and it did not fail before                  | Do "Going back", report the log. STOP                                                                                                           |

### 6. Check the job has the new image

Ask Igor to open the service and the job `<JOB_NAME>` in the cloud console and to read you both images. They must end in the same code, and it must not be the one the job had before. If not: report both. STOP.

Ask him to run the job by hand once, and to paste the log. Compare it with the table in step 5 of agent-factory-runner's `docs/04-first-deploy.md`.

## Going back

```sh
git revert --no-edit HEAD
git remote get-url origin
git push origin igor-dev
```

The service deploys as before, and the runner's pipeline can still be started by hand.

## Report

Tell Igor:

1. The diff as committed.
2. The row of step 5 that matched, with the two pipelines' lists of jobs.
3. The two images of step 6, and the row for the job's log.

Then stop.

## For Igor: later environments, and going back to an older version

- This starts the runner's pipeline once, after the **first** environment. If later environments are deployed by pressing a button, press the service's first, then the runner's, in the pipeline to the right. A runner that is ahead of the service refuses to take tasks and says so in its log; nothing is lost, the tasks wait.
- Running an old deploy job of the service again does not start the runner's pipeline again. Run `start_runner_pipeline` of that same old pipeline too, or start the runner's pipeline by hand with that version.
