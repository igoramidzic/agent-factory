# Task 05: the pipeline file

Read [README.md](README.md) first. Its rules apply to this task.

> **Not final.** The Cloud Run service itself (its CPU, memory, environment variables, secrets, database) is not defined in this repository: it is created with Terraform in the company's `gcp-resources` repository. That work is a separate task that is not written yet. This task only writes the pipeline file.
>
> Do not start until Igor says: "Task 05 is confirmed." If he gives you different steps for Part B, his steps win.

## Goal

After this task the GitLab project's pipeline builds the image from the root `Dockerfile` and deploys it to the Cloud Run **service** that Terraform created. Part A lists what that service must have; it is here so that you can check it, not so that you set it.

## Part A: what the deployed service must have

These are set in the `gcp-resources` repository, not here. Do not try to set them in this task.

| #   | Setting               | Required value                                                                                    |
| --- | --------------------- | ------------------------------------------------------------------------------------------------- |
| A1  | Kind                  | A Cloud Run **service**. Not a job                                                                |
| A2  | Dockerfile            | The file `Dockerfile` at the top of the repository                                                |
| A3  | Container port        | `8080`                                                                                            |
| A4  | CPU allocation        | Always allocated. In a service YAML: annotation `run.googleapis.com/cpu-throttling: "false"`      |
| A5  | Minimum instances     | `1`. In a service YAML: annotation `autoscaling.knative.dev/minScale: "1"`                        |
| A6  | Maximum instances     | `1`. In a service YAML: annotation `autoscaling.knative.dev/maxScale: "1"`                        |
| A7  | CPU                   | `2`                                                                                               |
| A8  | Memory                | `4Gi`                                                                                             |
| A9  | Request timeout       | `3600` seconds                                                                                    |
| A10 | Execution environment | Second generation. In a service YAML: annotation `run.googleapis.com/execution-environment: gen2` |
| A11 | Startup check         | HTTP `GET /healthz` on port `8080`                                                                |

Environment variables that are NOT secret. Igor gives you each value:

| Variable                  | Value                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| `AF_SCM_GITLAB_URL`       | The address of the company GitLab, with `https://` and nothing after the host name              |
| `AF_AGENT_ENV`            | `AGY_ADC_AUTH=true,GOOGLE_CLOUD_QUOTA_PROJECT=<GCP_PROJECT>,GOOGLE_CLOUD_LOCATION=<GCP_REGION>` |
| `AF_SCM_GIT_AUTHOR_NAME`  | `Agent Factory`                                                                                 |
| `AF_SCM_GIT_AUTHOR_EMAIL` | An email address Igor gives you                                                                 |
| `LOG_LEVEL`               | `info`                                                                                          |

Environment variables that ARE secret. You never see or write their values. You only write the reference to the secret, copying the way the reference project refers to its secrets. Igor gives you each secret's name:

| Variable             | What it holds                       |
| -------------------- | ----------------------------------- |
| `DATABASE_URL`       | The PostgreSQL connection string    |
| `GITLAB_TOKEN`       | A GitLab access token               |
| `AF_BOOTSTRAP_TOKEN` | `<email>:<token>` for first sign-in |

Do not add any other environment variable. The image already sets the rest.

## Part B: procedure when the reference project's pipeline is used

All commands run inside `<GITLAB_FOLDER>`.

### 1. Copy the reference pipeline file

```sh
cp <REFERENCE_FOLDER>/.gitlab-ci.yml .gitlab-ci.yml
```

(The template's pipeline file is still in `../agent-factory-template-backup/`.)

### 2. Remove the reference project's own check jobs

In `.gitlab-ci.yml`, delete every job whose `script:` runs the reference project's own checks: lint, format check, type check, tests. Delete the whole job: its name line and every indented line under it.

Also delete a hidden job (its name starts with a dot, like `.node_base`) if, after that, no remaining job has `extends:` with its name.

Do NOT delete: the `include:` block, `stages:`, the job named `kaniko`, any job whose name starts with `deploy_`, or the `variables:` block.

### 3. Change the variables

In the `variables:` block, change only these. In each value, the reference project's own name and TLA are replaced; everything else on the line stays.

| Variable     | New value                |
| ------------ | ------------------------ |
| `TLA`        | `odi00`                  |
| `APPNAME`    | `odi00_agent-factory`    |
| `IMAGE`      | `odi00_agent-factory`    |
| `DOCKERFILE` | `Dockerfile` (unchanged) |

Delete the variable `BUILD_IMAGE` only if you deleted every job that used it in step 2.

Then search the whole file for the reference project's name and for its TLA. `<REFERENCE_PROJECT_NAME>` is the name of the folder `<REFERENCE_FOLDER>`. `<REFERENCE_TLA>` is the value `TLA:` had in the file before you changed it.

```sh
grep -n -i "<REFERENCE_PROJECT_NAME>\|<REFERENCE_TLA>" .gitlab-ci.yml
```

Expected: no output. If there is output, list those lines in your report and do not change them yourself.

### 4. The `include:` block

Leave the `include:` block exactly as it came from the reference project. In your report, list every `project:` line in it, so Igor can confirm this project may use each one.

### 5. Check and commit

```sh
git status --short
git diff --stat
```

Expected: `.gitlab-ci.yml`, nothing else.

```sh
git add .gitlab-ci.yml
git commit -m "Pipeline for agent-factory"
```

Do not push.

## Report

Tell Igor:

1. The full `.gitlab-ci.yml`.
2. Every `project:` line of the `include:` block.
3. Every job you deleted in step 2.

Then stop.
