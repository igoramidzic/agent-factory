# Check: the first deploy was green, but the job kept its old image

**Answered on 2026-12-15.** The company's deploy script only copies a job's image to `<JOB_IMAGE>` and never updates the job. The fix is step 4 of agent-factory-runner's `docs/04-first-deploy.md`. This file is kept for the next time a deploy is green and changes nothing.

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

Find out why the runner's first deploy (agent-factory-runner, `docs/04-first-deploy.md`) ended without an error and did not put the service's image on the job `<JOB_NAME>`. The log shows that the deploy script recognized the job and copied the image. The job still has the stand-in image from Terraform.

**Only read and report.** Do not change, commit, push or deploy anything, and do not run any script of the company. Ask Igor not to execute the job and not to start the pipeline again until the report is read.

In everything you show, replace a token, a password or an `Authorization` value by `[REMOVED]`.

## Steps

### 1. Which files were changed?

Task 04 of agent-factory-runner changes no file, but the session that did it showed "2 files changed". From the folder that holds all the folders:

```sh
for d in agent-factory codi-boxes-runner agent-factory-runner-upstream; do
  echo "== $d"
  git -C "$d" status --short --branch
  git -C "$d" diff --stat
  git -C "$d" log --oneline -3
done
```

Say which two files it was, in which folder, what changed in them, and whether that was committed or pushed. If you cannot tell, say so. Do not undo anything.

### 2. The job's image now

Ask Igor to refresh `<JOB_NAME>` in the cloud console, in the project of `<FIRST_ENV>`, and to read you the image of its **current configuration**, not of an old execution. If it is the service's image now, the update was only slow: report that and stop.

### 3. The runner's deploy log

Ask Igor for the full log of `<FIRST_DEPLOY_JOB>` in the runner's pipeline. Show every line from the one that names the job `<JOB_NAME>` to the end, unchanged: warnings, skipped steps and `gcloud` commands too.

### 4. The same log of a job that works

`autoreview` is a Cloud Run job too. Ask Igor for the log of a successful `<FIRST_DEPLOY_JOB>` of that project. Show the same part, then list every difference in the steps that ran.

### 5. The deploy script

The log names the script that deploys to Cloud Run, and the repository it was cloned from. If that repository is not on this laptop, ask Igor to open the script in GitLab and paste it. Show:

- the whole part that handles jobs;
- every condition that decides whether the job's image is updated;
- where each variable in those conditions comes from: the pipeline, the application's registration, or the script.

### 6. The cause

Say which condition was not met for `<JOB_NAME>`, and quote the line that proves it. If nothing proves it, write "not known". Do not guess, and do not fix it.

## Report

Tell Igor the results of steps 1 to 6, in that order. Then stop.
