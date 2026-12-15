# Task 04: the service's pipeline starts the runner's

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

The job `<JOB_NAME>` runs the image at one fixed address, `<JOB_IMAGE>`. The runner has a GitLab project of its own, **agent-factory-runner**, whose pipeline copies an image to that address. It builds nothing: it takes the image of the service, and has to be told its version.

After this task, every pipeline that deploys the service to the first environment also starts that pipeline, after the deploy, and tells it the version. (A push only builds an image and deploys nothing; it does not start the runner's pipeline either.) The service and the job then always get the same image.

Nothing uses the job yet. In `.gitlab-ci.yml` you remove the three jobs of an earlier try, add one job, and change nothing else.

## Why this is not two more jobs in our own pipeline

An earlier version of this task added `_runner` copies of the shared package and deploy jobs to this file. That did not work out: the company wants one ServiceNow application per GitLab project, and the runner is an application of its own (`<RUNNER_APPNAME>`). Those jobs are still in the file. This task removes them.

## Before you start, Igor must confirm

1. Tasks 01 to 04 of the **agent-factory-runner** repository (its `docs/` folder) are done. In the last of them he started the runner's pipeline by hand, and the job then ran the service's image from `<JOB_IMAGE>`.
2. Everyone who starts the service's pipeline (by pushing, or by pressing a button) has a role in the runner's GitLab project that is at least what it shows under Settings > CI/CD > Variables, "Minimum role to use pipeline variables". GitLab uses that person's rights to start the other pipeline.
3. He gave you `<RUNNER_GITLAB_PATH>`, `<FIRST_DEPLOY_JOB>`, `<ENV_VARIABLE>` and `<FIRST_ENV>`.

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

Expected: the branch `igor-dev`, `<GITLAB_REPO_URL>`, and no changed files. One exception: `docs/runners/prompts.md` may be changed. That is Igor's own edit: leave it, and never `git add` it.

Check two things:

- The line for `appVersion` is `1-0-${CI_PIPELINE_IID}`, with or without quotes, and the tag at the end of `CS_IMAGE` is `appVersion`, or the same text. If not: STOP and show Igor both lines. The version we pass would not be the image's tag.
- The jobs whose names end in `_runner` are exactly three: one package job and two deploy jobs, at the end of the file, below a comment that says the runner runs the same image as the service. If there are others, or they are somewhere else: STOP and show Igor.

### 2. Remove the three old jobs

Delete that comment and the three `_runner` jobs below it, each from its name to the line before the next job or the end of the file. Nothing else. Then:

```sh
git diff -- .gitlab-ci.yml
grep -n "_runner" .gitlab-ci.yml
```

Expected: only removed lines, and no output from `grep`.

```sh
git add .gitlab-ci.yml
git commit -m "Pipeline: the runner is deployed from its own project"
```

Do not push yet.

### 3. Add the job

At the end of `.gitlab-ci.yml`, after an empty line, add this. Replace the placeholders: `<FIRST_DEPLOY_JOB>` once, `<ENV_VARIABLE>` twice, `<FIRST_ENV>` twice, `<RUNNER_GITLAB_PATH>` once. Change nothing else.

```yaml
# The runner (the Cloud Run job) runs the same image as the service. Its own
# project deploys it: start that pipeline and say which version. It runs after the
# service's deploy because the service brings the database up to date when it starts.
start_runner_pipeline:
  stage: deployment
  needs:
    - job: <FIRST_DEPLOY_JOB>
      optional: true
  # The same condition as the service's own deploy to this environment.
  rules:
    - if: '($CI_PIPELINE_SOURCE == "web" || $CI_PIPELINE_SOURCE == "api") && $<ENV_VARIABLE> =~ /\b<FIRST_ENV>/'
  # Without this, all our variables (APPNAME too) would be passed along and would
  # win over the runner's own: it would deploy as the service.
  inherit:
    variables: false
  variables:
    SERVICE_VERSION: "1-0-${CI_PIPELINE_IID}"
    <ENV_VARIABLE>: "<FIRST_ENV>"
  trigger:
    project: "<RUNNER_GITLAB_PATH>"
    branch: igor-dev
    strategy: mirror
```

`strategy: mirror` gives this job the same result as the runner's pipeline, so ours fails when that one fails. That is wanted: a runner left on old code must not go unnoticed. The service is already deployed by then, so it is not affected.

Compare the condition in `rules:` with the one of `<FIRST_DEPLOY_JOB>` in the shared pipeline file (`<TEMPLATES_FOLDER>`). They must say the same. If not: STOP and show Igor both.

If the file's `stages:` has no `deployment`: STOP and show Igor the stages. Do not choose another.

### 4. Check, commit, push

```sh
git diff
grep -n -A 2 "inherit:" .gitlab-ci.yml
```

Expected: only added lines, all at the end of `.gitlab-ci.yml`, and `variables: false` below `inherit:`. **Do not push without that line.**

```sh
git add .gitlab-ci.yml
git commit -m "Pipeline: start the runner's pipeline with the service's version"
git remote get-url origin
git push origin igor-dev
```

The remote must be `<GITLAB_REPO_URL>`.

### 5. Deploy, and watch both pipelines

The push starts a pipeline that only builds. Expected: it has no `start_runner_pipeline`, and it is created without an error.

Then ask Igor to deploy the service to the first environment the way he always does (Build > Pipelines > New pipeline, branch `igor-dev`, `<ENV_VARIABLE>` = `<FIRST_ENV>`), to tell you when that pipeline has finished, and what `start_runner_pipeline` shows. In the pipeline's picture, the runner's pipeline appears to its right.

| What is seen                                                                          | What it means, and what to do                                                                                                                   |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `start_runner_pipeline` is green, and so is the runner's pipeline                     | Go to step 6                                                                                                                                    |
| No pipeline was created at all (`yaml invalid`, or `needs` a job that is not there)   | The name in `needs:` is wrong or that job is not in this pipeline. Do "Going back", report the message. STOP                                    |
| `start_runner_pipeline` failed: `Insufficient permissions to set pipeline variables`  | Point 2 of "Before you start" is not true for the person who pushed. Report who it was. STOP                                                    |
| It failed: the project was not found, or no permission to start a pipeline            | The path is wrong, or that person may not start pipelines there. Report the full message. STOP                                                  |
| It failed, and the runner's project shows no pipeline (it may mention workflow rules) | The runner's pipeline did not accept what it was given: the version's form, or `APPNAME` was passed along. Show Igor the job as committed. STOP |
| The runner's pipeline started, and one of its jobs failed                             | Use the table in step 3 of agent-factory-runner's `docs/04-first-deploy.md`. STOP after it                                                      |
| The service's pipeline keeps running because the runner's waits for a person          | A deploy job for a later environment holds it. Report its name. STOP: Igor decides whether `strategy: mirror` goes                              |
| One of the **service's** own jobs failed, and it did not fail before                  | Do "Going back", report the log. STOP                                                                                                           |

### 6. Check the job has the new image

The address in the job's configuration does not change: it is always `<JOB_IMAGE>`. What has to change is what a new run takes from it.

Ask Igor to run the job by hand once. Then ask him for three codes (`sha256:...`): of the service's image, of `<JOB_IMAGE>` in the registry, and of the image on the job's **new execution**.

- All three are the same: correct.
- The registry has the new code and the execution an older one: a job does not take a newer image by itself. Report it. STOP: every deploy then also has to update the job, and the upstream files have to be changed for that.
- The registry has an older code than the service: the runner's pipeline copied another version. Report all three. STOP.
- The execution does not show a code: say so, and report the `worker started` line of its log.

Ask him to paste the execution's log. Compare it with the table in step 5 of agent-factory-runner's `docs/04-first-deploy.md`.

## Going back

```sh
git log -1 --format=%s
git revert --no-edit HEAD
git remote get-url origin
git push origin igor-dev
```

The first command must print `Pipeline: start the runner's pipeline with the service's version`. If not: STOP. Only the new job goes; the old `_runner` jobs stay away. The service deploys as before, and the runner's pipeline can still be started by hand.

## Report

Tell Igor:

1. The diff as committed.
2. The row of step 5 that matched, with the two pipelines' lists of jobs.
3. The three codes of step 6, and the row for the job's log.

Then stop.

## For Igor: later environments, and going back to an older version

- This starts the runner's pipeline only for the **first** environment. For a later one: deploy the service there, then start the runner's pipeline by hand with the same version and the same environment. A runner that is ahead of the service's database refuses to take tasks and says so in its log; nothing is lost, the tasks wait.
- Running an old deploy job of the service again does not start the runner's pipeline again. Run `start_runner_pipeline` of that same old pipeline too, or start the runner's pipeline by hand with that version.
