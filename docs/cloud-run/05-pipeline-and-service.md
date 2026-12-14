# Task 05: the pipeline file

Read [README.md](README.md) first. Its rules apply to this task.

> **One value in this task is a best guess:** the word `service` in step 2. Step 3 checks it. If step 3 shows a different word, use the word step 3 shows and say so in your report.

## Goal

After this task the GitLab project's pipeline builds the image from the root `Dockerfile` and deploys it to the Cloud Run **service** named `agent-factory`. That service is created by Terraform in another repository ([task 06](06-cloud-resources.md)); this task only edits the pipeline file that the new GitLab project came with.

All commands run inside `<GITLAB_FOLDER>`.

## Steps

### 1. Look at the file

```sh
cat .gitlab-ci.yml
```

Expected: a short file with two parts.

- An `include:` block that names one shared pipeline file. The file name contains `cloud_run`.
- A `variables:` block with these four names: `APP_NAME`, `VERSION`, `CS_IMAGE`, `CLOUD_RUN_TYPE`.

If the file does not look like this, STOP and show Igor the file. (Task 01 kept this file from the GitLab project. A copy is also in `../agent-factory-template-backup/`.)

### 2. Change two values

In the `variables:` block, change only the values of these two lines. Keep the quoting style each line already has.

| Variable         | New value       |
| ---------------- | --------------- |
| `APP_NAME`       | `agent-factory` |
| `CLOUD_RUN_TYPE` | `service`       |

Do not change `VERSION`. Do not change `CS_IMAGE`. Do not change the `include:` block. Do not add jobs.

`APP_NAME` must be exactly `agent-factory`: it is the name of the Cloud Run service that task 06 creates.

### 3. Check the word `service`

The shared pipeline file decides which words `CLOUD_RUN_TYPE` accepts. Ask Igor for `<TEMPLATES_FOLDER>`: a clone of the project that the `include:` block names. If he has none, skip to step 4 and say in your report that this check was not done.

```sh
grep -rn "CLOUD_RUN_TYPE" <TEMPLATES_FOLDER> | head -40
```

Read the output. You are looking for the comparisons, for example `$CLOUD_RUN_TYPE == "job"`. Write down every word it is compared with. If one of them means a service and is not spelled `service`, change the value from step 2 to that spelling.

### 4. Compare with a project that already deploys a service

Ask Igor for `<SERVICE_REPO_FOLDER>`: a clone of a project in the **same GitLab group** that deploys a Cloud Run service. Then:

```sh
cat <SERVICE_REPO_FOLDER>/.gitlab-ci.yml
```

Do not copy anything from it. Write down, for your report:

- Does its `include:` block name the same shared file as ours?
- Which variables does it set that ours does not?
- Does it have jobs of its own? Their names only.

### 5. Check the Dockerfile is where the pipeline looks

```sh
ls Dockerfile
grep -n "^EXPOSE\|PORT=" Dockerfile
```

Expected: `Dockerfile` exists at the top of the repository, and the output shows port `8080`.

### 6. Commit. Do not push

```sh
git diff --stat
git add .gitlab-ci.yml
git commit -m "Pipeline: deploy the agent-factory Cloud Run service"
```

Expected from `git diff --stat`: one file, two lines changed.

## Report

Tell Igor:

1. The output of `git show --stat HEAD`.
2. The full `variables:` block as it is now.
3. What step 3 showed, or that it was skipped.
4. The three answers from step 4.

Then stop. Do not push: the first push is task 07.
