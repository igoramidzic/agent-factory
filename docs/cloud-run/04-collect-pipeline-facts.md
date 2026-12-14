# Task 04: collect facts about the company pipeline

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

Nobody outside the company can see how its GitLab pipeline builds an image and deploys it to Cloud Run. In this task you read the files that show it and write down what you find. **You change nothing in any repository.** Igor uses your notes to finish task 05.

Write your notes into one file OUTSIDE the repositories:

```
<GITLAB_FOLDER>/../agent-factory-pipeline-facts.md
```

Copy text exactly as it is in the files. Do not summarise code. Do not leave anything out because it looks unimportant.

## Steps

### 1. The template pipeline file

Read `<GITLAB_FOLDER>/../agent-factory-template-backup/.gitlab-ci.yml`.

In the notes file, under the heading `## 1. Template .gitlab-ci.yml`, paste the whole file.

### 2. The reference project's pipeline file

Read `<REFERENCE_FOLDER>/.gitlab-ci.yml` (ask Igor for `<REFERENCE_FOLDER>` if you do not have it).

Under `## 2. Reference .gitlab-ci.yml`, paste the whole file.

### 3. The reference project's service definition

Run:

```sh
grep -rlE "serving.knative.dev|kind: Service|kind: Job" <REFERENCE_FOLDER> --include="*.yaml" --include="*.yml" --exclude-dir=node_modules --exclude-dir=.git
```

Under `## 3. Reference service files`, write the list of files it printed. Then paste the whole content of each one, with its path above it.

- If a value in such a file looks like a password or a token (a long random string that is not a name), replace it with `<REDACTED>` in your notes.
- If the command prints nothing, write `none found` and also paste the output of `ls -a <REFERENCE_FOLDER>`.

### 4. How the reference project gets its settings and secrets

Run each command and paste its output under `## 4. Settings and secrets`:

```sh
grep -rnE "secretKeyRef|secretName|cloudsql|DATABASE|POSTGRES" <REFERENCE_FOLDER> --include="*.yaml" --include="*.yml" --include="*.md" --exclude-dir=node_modules --exclude-dir=.git
```

```sh
grep -rnE "cpu-throttling|minScale|maxScale|timeoutSeconds|containerPort|serviceAccountName|execution-environment|vpc-access" <REFERENCE_FOLDER> --include="*.yaml" --include="*.yml" --exclude-dir=node_modules --exclude-dir=.git
```

If a command prints nothing, write `nothing`.

### 5. The shared pipeline templates

The `include:` block at the top of each pipeline file names a GitLab project (`project:`) and one or more files in it (`file:`). That project holds the real pipeline.

Ask Igor: "May I clone the shared pipeline templates project to read it?" If he says no, write `not allowed` under `## 5. Shared templates` and go to step 6.

If he says yes, build its clone address: take `<GITLAB_REPO_URL>`, keep the part up to and including the host name, and add the `project:` path and `.git`. Then:

```sh
cd <GITLAB_FOLDER>/..
git clone --depth 1 <TEMPLATES_URL> pipeline-templates
```

- If the clone fails: write the error under `## 5. Shared templates` and go to step 6.

For EACH file named under `file:` in the template pipeline file and in the reference pipeline file:

1. Paste the whole file under `## 5. Shared templates`, with its path above it.
2. If that file has its own `include:` lines that name other files in the same project, paste those files too. Go at most two levels deep.

Then run this inside `pipeline-templates` and paste the output:

```sh
grep -rnE "CLOUD_RUN_TYPE|gcloud run|gcloud beta run|services replace|--set-env-vars|--set-secrets|--no-cpu-throttling|--min-instances|--add-cloudsql" . --include="*.yml" --include="*.yaml" --include="*.sh"
```

### 6. Finish

Check that the notes file has all five headings, `## 1.` to `## 5.`, and that nothing in it is your own summary.

Do not commit the notes file anywhere. It is outside both repositories on purpose.

## Report

Tell Igor:

1. The full path of the notes file.
2. For each step, one line: done, or what stopped you.
3. Your answer to this question, with the line you found it on: in the shared templates, what values may `CLOUD_RUN_TYPE` have?

Then stop.
