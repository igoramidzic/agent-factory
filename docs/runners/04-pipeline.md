# Task 04: every deploy updates the job too

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

Terraform created the job `agent-factory-runner` with a stand-in image, and a Cloud Run job keeps the image it was last deployed with. The pipeline today deploys only the service. After this task, every pipeline run on `igor-dev` deploys the image it built to **both**: the service `agent-factory` and the job `agent-factory-runner`.

Nothing uses the job yet. This task cannot break the running service, as long as the lines that deploy the service are not touched.

This task has two parts. **Part 1 only reads.** You report, and Igor says "go on" before Part 2 changes anything.

## Before you start, Igor must confirm

1. The merge request of task 03 is merged and applied, and the job `agent-factory-runner` exists in the cloud console.
2. The shared pipeline project (the first `project:` under `include:` in `.gitlab-ci.yml`) is cloned on this laptop. Its folder is `<TEMPLATES_FOLDER>`.
3. He gave you `<JOB_PROJECT>` and `<TWO_PROJECT>` (see the README's values).

If 2 is no: STOP. Without that project this task would be a guess.

## What Part 1 found the first time

Part 1 has been done once. Its findings, so that Part 2 is not a guess:

- The shared deploy jobs do not decide between a service and a job themselves. Each one asks the company's **deployment registry** about the application name (`APPNAME`), gets back a platform and a deployment project, and runs that project's deploy script. The Cloud Run resource's name also comes from that registration, not from our files.
- So the runner needs **a registration of its own** in that registry, as a Cloud Run job whose Cloud Run name is `agent-factory-runner`. Only Igor can get that made. Its application name is `<RUNNER_APPNAME>`. Until it exists, Part 2 must not start: the new jobs would fail with "platform not found".
- The image comes from `CS_IMAGE`, which does not contain the application name. The runner's jobs set `CS_IMAGE` to the service's image, written out, as `<TWO_PROJECT>` does.
- The package job (the one before the deploy jobs) makes one package per application name, so the runner needs a `_runner` copy of it too, and the `_runner` deploy jobs must name that copy in `dependencies:` and `needs:`.

Before Part 2, Igor confirms: `<RUNNER_APPNAME>` is registered, and what its exact text is.

## Part 1: read

All commands in Part 1 only read. Change no file.

### 1. Our pipeline file

```sh
cd <GITLAB_FOLDER>
pwd
git status --short --branch
git pull --ff-only origin igor-dev
cat .gitlab-ci.yml
ls .gitlab/ci 2>/dev/null
```

### 2. The shared project

In `<TEMPLATES_FOLDER>`, read every file that our `.gitlab-ci.yml` includes from it, completely. Then:

```sh
cd <TEMPLATES_FOLDER>
git pull --ff-only
grep -rn "CLOUD_RUN_TYPE" .
grep -rn "gcloud run\|run jobs\|run deploy\|run services" .
```

Answer these, each with the file name and the lines that prove it:

1. Which jobs of the shared files build the deploy package and deploy it? Give their names in pipeline order. Call them **the base jobs**.
2. How does a base job decide between a Cloud Run **service** and a Cloud Run **job**? (A variable such as `CLOUD_RUN_TYPE` and the words it is compared with; or separate jobs; or something else.)
3. From which variable does a base job take **the name of the Cloud Run service or job** it deploys to? (For example `APPNAME`, `APP_NAME`, or a name built from several.) Quote the line.
4. From which variable does it take **the image** it deploys? Does that variable's value contain the variable of answer 3?
5. Which variables does a base job need in all? List them.

If answer 2 or 3 cannot be found in the files: say so. Do not guess.

### 3. The project that deploys a Cloud Run job

In `<JOB_PROJECT>`, read `.gitlab-ci.yml` and every file under `.gitlab/ci/`. Answer:

1. Which base jobs does it override or extend, and with which variables?
2. Which of its variables holds the name of the Cloud Run job? What is the Cloud Run job called in Terraform (Igor can tell you, or look in `<RESOURCES_FOLDER>`)? Are the two the same text? If not, how is one made from the other?
3. Does it set the variable of step 2, answer 2, anywhere? Quote the line.

### 4. The project that deploys two things from one image

In `<TWO_PROJECT>`, read `.gitlab-ci.yml` and every file under `.gitlab/ci/`. Quote, completely:

1. One of its jobs that turns a base job off (`when: never`).
2. One pair of its own jobs that replace that base job, one per Cloud Run service, with their `extends:` and `variables:`.
3. The line that makes both use the same image.

### 5. Propose the change, do not make it

The change will be: **add** jobs to our `.gitlab-ci.yml`, one for each base job that step 4's project replaced, each with the suffix `_runner`, each extending the same base job, with only the variables that must differ for the job `agent-factory-runner`:

- the name variable of step 2, answer 3, set so that the Cloud Run job's name comes out as `agent-factory-runner` (use step 3, answer 2, for how);
- the service-or-job variable of step 2, answer 2, set to the word for a job, if there is such a variable;
- the image variable set to the same value the service uses, written out the way step 4, answer 3, does, if the image name would otherwise change with the name variable.

Unlike step 4's project, **the base jobs stay on**: they deploy the service. Do not add `when: never` anywhere. Do not change the `variables:` block at the top of the file.

Write the lines you would add, as a YAML block in your report. Do not save them to the file yet.

### Part 1 report

Give Igor:

1. The answers of steps 2, 3 and 4, with the quoted lines.
2. The proposed YAML.
3. Every point where you are not sure. Say "not sure" plainly.

**STOP here.** Wait until Igor says "go on". He may bring corrected instructions instead.

## Part 2: change

Only after Igor said "go on".

### 6. Add the jobs

In `<GITLAB_FOLDER>`, at the end of `.gitlab-ci.yml`, after an empty line, add this comment and then the YAML Igor agreed to:

```yaml
# The runner job (agent-factory-runner) runs the same image as the service:
# every deploy updates it too.
```

Change nothing else in the file.

```sh
git diff
```

Expected: only added lines, all at the end of the file.

### 7. Commit and push

```sh
git add .gitlab-ci.yml
git commit -m "Pipeline: deploy the runner job with every deploy of the service"
git remote get-url origin
git push origin igor-dev
```

The remote must be `<GITLAB_REPO_URL>`.

### 8. Watch the pipeline

Ask Igor to tell you when the pipeline has finished, and to paste the log of each new `_runner` job, and of any job that failed.

| The log shows                                                           | What to do                                                                                                             |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| The service's jobs are green and the `_runner` jobs are green           | Go to step 9                                                                                                           |
| A `_runner` job did not start at all                                    | The shared file's rules did not match. Report the pipeline's job list. STOP                                            |
| `PERMISSION_DENIED` on `run.jobs.update` or `iam.serviceaccounts.actAs` | The pipeline's own identity may not deploy this job. Report the full error: this is fixed in Terraform, not here. STOP |
| `NOT_FOUND` for the job                                                 | The name the pipeline used differs from `agent-factory-runner`. Report the command line from the log. STOP             |
| An image could not be found                                             | The image name changed with the name variable. Report the line. STOP                                                   |
| A `_runner` job deployed a **service** named like the runner            | The pipeline did not treat it as a job. Report the log, and tell Igor a stray service may need deleting. STOP          |
| One of the **service's** jobs failed                                    | Run `git revert --no-edit HEAD` and `git push origin igor-dev`, then report the log. STOP                              |

### 9. Check the job has the new image

Ask Igor to open the job `agent-factory-runner` in the cloud console and read you the image it uses now, and to open the service `agent-factory` and read you its image. They must end in the same code (the part after `@sha256:` or after the last `:`). If they differ, report both. STOP.

Ask Igor to run the job by hand once, and to paste its log.

| The log shows                                                                                   | Meaning                                                                                                                                              |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worker started` with `"mode":"once"`, then `queue empty`, and the execution ends successfully  | Correct: the job has the right image, reaches the database and finds the factory's tables                                                            |
| An error about a missing table or schema (`relation ... does not exist`, `schema ... does not`) | The job reached Cloud SQL, but the service has not moved to it yet, so the tables are not there. Expected until then. Report it; this is not a fault |
| It starts the API or a database (`AF_DB_EMBEDDED: PostgreSQL ... is running`)                   | `AF_START_ROLES` did not arrive, or the image is older than task 02. Report the job's environment. STOP                                              |
| A connection or sign-in error for the database                                                  | Report the whole log and the job's `AF_DB_` settings. STOP                                                                                           |

## Report

Tell Igor:

1. The diff as committed.
2. The pipeline result, with each `_runner` job's last 20 lines.
3. The two images of step 9, and the row of the last table that matched.

Then stop.
