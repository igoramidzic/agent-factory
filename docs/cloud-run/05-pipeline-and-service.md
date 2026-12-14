# Task 05: the pipeline file and the service definition

Read [README.md](README.md) first. Its rules apply to this task.

> **This task was written before anyone outside the company had seen the company's pipeline.** Part A is fixed. Part B is the most likely procedure and may be replaced after task 04.
>
> Do not start until Igor says: "Task 05 is confirmed." If he gives you different steps for Part B, his steps win.

## Goal

After this task the GitLab project builds the image from the root `Dockerfile` and deploys it to Cloud Run as a **service** with the settings in Part A.

## Part A: what the deployed service must have

Whatever the pipeline looks like, the result must match every row. When you write the report, give the file and line that makes each row true.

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

### 4. Copy and edit the service definition

Task 04 found the reference project's service file (a YAML file with `serving.knative.dev`). Copy it to the same relative path in `<GITLAB_FOLDER>`.

Edit the copy:

1. `metadata.name`: replace the reference project's name with `agent-factory`, keeping any prefix or suffix pattern around it.
2. Under `spec.template.metadata.annotations`: add or change the annotations of rows A4, A5, A6 and A10. Keep every other annotation.
3. Under `spec.template.spec`: set `timeoutSeconds: 3600` (row A9). Keep `serviceAccountName` as it is and list it in your report: Igor has to confirm it.
4. Under the container: `ports` has `containerPort: 8080`; `resources.limits` has `cpu: "2"` and `memory: 4Gi`.
5. Replace the container's whole `env:` list with the variables of Part A. Write non-secret ones as `name` and `value`. Write secret ones in exactly the form the reference file uses for a secret, with the secret names Igor gave you.
6. Add or change the startup check (row A11):

   ```yaml
   startupProbe:
     httpGet:
       path: /healthz
       port: 8080
     periodSeconds: 10
     failureThreshold: 30
   ```

7. Do not change the `image:` line.

- If the reference project has no such file: STOP. The pipeline passes settings another way, and Igor has to give you new steps.

### 5. Check and commit

```sh
git status --short
git diff --stat
```

Expected: `.gitlab-ci.yml` and the service file, nothing else.

```sh
git add .gitlab-ci.yml <SERVICE_FILE>
git commit -m "Pipeline and Cloud Run service definition"
```

Do not push.

## Report

Tell Igor:

1. The full `.gitlab-ci.yml`.
2. The full service file.
3. For each row A1 to A11: the file and line that makes it true, or `NOT SET` if you could not set it.
4. The service account name in the service file.
5. Every job you deleted in step 2.

Then stop.
