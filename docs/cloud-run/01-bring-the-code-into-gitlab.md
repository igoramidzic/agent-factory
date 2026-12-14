# Task 01: bring the code into the GitLab project

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

The GitLab project `agent-factory` currently holds a small Python template. When this task is done it holds the agent-factory code instead, and it still has the template's own `.gitlab-ci.yml`. A copy of the template's files is kept outside the repository, because later tasks read values from them.

## Before you start, ask Igor for

- `<GITHUB_FOLDER>`: the path of the GitHub clone on this laptop.
- `<GITLAB_REPO_URL>`: the clone address of the GitLab project.
- `<PARENT>`: the folder where the new GitLab clone should be made. It must NOT be inside `<GITHUB_FOLDER>`.

Do not continue until you have all three.

## Steps

Run each command by itself and read its output before the next one.

### 1. Check the GitHub folder

```sh
git -C <GITHUB_FOLDER> status --short --branch
```

The first line must start with `## keybank`. There must be no other lines.

- If the branch is not `keybank`: STOP and tell Igor.
- If there are other lines (changed files): STOP and tell Igor.

Then update it:

```sh
git -C <GITHUB_FOLDER> pull --ff-only
```

Check that the files you need exist:

```sh
ls <GITHUB_FOLDER>/Dockerfile <GITHUB_FOLDER>/scripts/start.mjs <GITHUB_FOLDER>/docs/cloud-run/README.md
```

All three paths must be printed with no error. If one is missing: STOP and tell Igor.

### 2. Clone the GitLab project

```sh
cd <PARENT>
git clone <GITLAB_REPO_URL> agent-factory-gitlab
cd agent-factory-gitlab
```

From now on, `<GITLAB_FOLDER>` is `<PARENT>/agent-factory-gitlab`. Every later command in this task runs inside it.

```sh
git status --short --branch
ls -a
```

Expected: branch `main`, and these files: `.gitignore`, `.gitlab-ci.yml`, `Dockerfile`, `README.md`, `main.py`, `requirements.txt`.

- If there are many more files (folders named `apps` and `packages`): this task was already done. STOP and tell Igor.

### 3. Keep a copy of the template outside the repository

```sh
mkdir -p ../agent-factory-template-backup
cp .gitlab-ci.yml Dockerfile README.md ../agent-factory-template-backup/
ls ../agent-factory-template-backup
```

Expected: the three file names are listed.

### 4. Remove the template's files, except the pipeline file

```sh
git rm Dockerfile README.md main.py requirements.txt .gitignore
git status --short
```

Expected: five lines that start with `D`. The file `.gitlab-ci.yml` must NOT be in that list.

```sh
git commit -m "Remove the Python template files"
```

### 5. Bring in the agent-factory code

```sh
git pull --no-rebase --allow-unrelated-histories <GITHUB_FOLDER> keybank
```

If git opens an editor for a merge message, save and close it without changing anything.

- If the output says `CONFLICT`: STOP. Run `git status` and put its output in your report. Do not try to fix the conflict.

### 6. Check the result

```sh
git status --short --branch
ls -a
git remote -v
```

Expected:

- No changed files.
- Folders `apps`, `packages`, `deploy`, `docs`, `scripts`, and files `Dockerfile`, `package.json`, `.gitlab-ci.yml`.
- `git remote -v` shows only `origin`, and its address is the GitLab address. If any line shows a GitHub address: STOP and tell Igor.

```sh
diff .gitlab-ci.yml ../agent-factory-template-backup/.gitlab-ci.yml && echo SAME
```

Expected: `SAME`.

### 7. Do not push yet

The pipeline file still describes the Python template, and a push would start it. Pushing happens in task 06.

## Report

Tell Igor:

1. The full path of `<GITLAB_FOLDER>`.
2. The output of `git log --oneline -3`.
3. The output of step 6.
4. Anything that did not match what a step expected.

Then stop.
