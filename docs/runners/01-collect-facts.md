# Task 01: collect facts

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

A report. You change **no file** in this task, in any folder. Do not commit. Do not push.

The next tasks add a Cloud Run job. This task finds out how this company makes and deploys one, so that the next tasks copy what is already here instead of inventing it.

Ask Igor for `<RESOURCES_FOLDER>` and `<TEMPLATES_FOLDER>` before you start.

## Steps

### 1. Is the service on the real database?

In `<RESOURCES_FOLDER>`:

```sh
git checkout main
git pull --ff-only
grep -n "AF_DB_EMBEDDED\|AF_DB_\|cpu \|memory\|cpu_idle\|min_instances\|max_instances\|AF_WORKER\|AF_RUNNER" terraform/agent_factory.tf
```

Write down the whole output. The line that matters most: is there a line `AF_DB_EMBEDDED = "false"`?

- **Yes:** the service uses the Cloud SQL database. Good.
- **No:** the service still uses a database inside its own container. A job cannot reach that one. Tasks 02 to 04 can still be done; task 05 cannot. Say this clearly at the top of your report.

### 2. Is there a Terraform module for a Cloud Run job?

```sh
ls terraform/modules
grep -rln "google_cloud_run_v2_job\|google_cloud_run_job" terraform | sort
```

- If a module folder is listed whose files contain `google_cloud_run_v2_job` (its name probably contains `job`): that is `<JOB_MODULE>`. Then run:

  ```sh
  cat terraform/modules/<JOB_MODULE>/variables.tf
  grep -rn "modules/<JOB_MODULE>" terraform --include="*.tf" | grep -v "^terraform/modules/"
  ```

  The second command lists the files that already make a job with it. Pick the one that looks most like a small program run on demand. That file is `<JOB_MODEL_FILE>`. Print it whole:

  ```sh
  cat <JOB_MODEL_FILE>
  ```

- If no file contains `google_cloud_run_v2_job`: there is no job in this repository yet. Write that down and go on to step 3.

### 3. How does the service get its service account, and can a job use the same one?

```sh
grep -n "service_account" terraform/modules/cloud_run_service/*.tf
```

If step 2 found `<JOB_MODULE>`:

```sh
grep -n "service_account" terraform/modules/<JOB_MODULE>/*.tf
```

For your report, answer in words:

1. Does the service module **create** a service account for each service, or is it **given** one?
2. Does the job module create its own, or can it be given an existing one (is there a variable for it, and what is its name)?

### 4. How does the service module set the image?

```sh
grep -n "image" terraform/modules/cloud_run_service/*.tf
grep -n "image\|lifecycle\|ignore_changes" terraform/agent_factory.tf terraform/modules/cloud_run_service/main.tf
```

Write down the output. The question for the report: is the image written in Terraform, or does Terraform start with a stand-in image and ignore later changes because the pipeline deploys the real one?

### 5. How does the shared pipeline deploy a job?

In `<TEMPLATES_FOLDER>`:

```sh
git pull --ff-only
grep -rn "CLOUD_RUN_TYPE" . | grep -v "^./.git/" | head -60
```

Find the file that the agent-factory `.gitlab-ci.yml` includes (its name contains `cloud_run`). In that file, find the lines that run when `CLOUD_RUN_TYPE` is the word for a job. Print that part of the file with 30 lines around it:

```sh
grep -n "gcloud run jobs\|gcloud run deploy\|gcloud beta run" -r . | grep -v "^./.git/"
```

For your report, answer:

1. Which exact `gcloud` command does the pipeline run for a **service**? Copy the whole command, all its lines.
2. Which exact `gcloud` command does it run for a **job**? Copy the whole command.
3. Which variables do those commands read (`$APP_NAME`, the image, the region, the project)? List them.
4. What are the names of the pipeline jobs (the top-level keys) that build the image and that deploy?

### 6. Does any project deploy both a service and a job?

Ask Igor: "Is there a project in this GitLab group whose pipeline deploys a Cloud Run service and a Cloud Run job from the same repository? If yes, where is its clone?" If he gives a folder:

```sh
cat <THAT_FOLDER>/.gitlab-ci.yml
```

Copy it into your report. If he says no, write "none known".

### 7. The agent-factory pipeline file as it is now

In `<GITLAB_FOLDER>`:

```sh
cat .gitlab-ci.yml
```

Copy it into your report.

## Report

Tell Igor, under these seven headings, the outputs and answers of steps 1 to 7. Put at the very top:

- `Database: Cloud SQL` or `Database: still inside the container`.
- `Job module: <JOB_MODULE>` or `Job module: none`.
- `Job can use the service's service account: yes / no / not clear`.

Then stop.
