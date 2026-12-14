# Task 01: bring the code into the GitLab project

Read [README.md](README.md) first. Its rules apply to this task.

## Goal

The folder `agent-factory` in your workspace is a clone of the upstream repository. When this task is done:

- the folder no longer has the upstream history or any link to the upstream repository;
- it is connected to the company GitLab project instead;
- its files are one new commit, on a branch named `igor-dev`, on top of what the GitLab project already has;
- that branch is pushed to GitLab, without starting a pipeline.

The GitLab project currently holds a small Python template. Its `.gitlab-ci.yml` is kept. Its other files are replaced.

## Before you start, you need

- `<GITLAB_REPO_URL>`: the address of the company GitLab project. Igor gives it in his message. If his message does not contain it, STOP and ask.
- `<GITLAB_FOLDER>`: the `agent-factory` folder in your workspace.

## Steps

Run each command by itself and read its output before the next one. All commands run inside `<GITLAB_FOLDER>`.

### 1. Check the folder

```sh
pwd
git status --short --branch
git remote get-url origin
ls Dockerfile scripts/start.mjs docs/cloud-run/README.md
```

Expected:

- `pwd` ends in `agent-factory`. It must NOT be the `gcp-resources` folder.
- The status has one line, and it starts with `## keybank`. No other lines, and no words `ahead` or `behind`.
- The remote address is the upstream repository, not the company GitLab.
- The three paths are printed with no error.

If anything is different: STOP and tell Igor. In particular:

- If the remote address already is `<GITLAB_REPO_URL>`, this task was already done.
- If there are other lines in the status, there are changes that are not saved anywhere else. The next step would lose their history.

### 2. Write down where the files come from

```sh
git rev-parse --short HEAD
```

This prints a short code such as `1a2b3c4`. It is `<SOURCE_COMMIT>`. Write it down now: after the next step it cannot be looked up.

### 3. Remove the upstream history

Check once more that `pwd` ends in `agent-factory`. Then:

```sh
rm -rf .git
ls -a | head -20
```

Expected: the files are all still there. There is no `.git` in the list.

Only the folder named exactly `.git` is removed. Do not remove anything else.

### 4. Connect the folder to GitLab

```sh
git init -b igor-dev
git remote add origin <GITLAB_REPO_URL>
git remote -v
```

Expected: two lines, both `origin`, both with `<GITLAB_REPO_URL>`.

```sh
git config user.name
git config user.email
```

Expected: Igor's name and his **company** email address. If either is empty or is not a company address: STOP and tell Igor.

### 5. Put the branch on top of what GitLab has

```sh
git fetch origin main
git reset origin/main
```

This changes no file in the folder. It only tells git that the branch `igor-dev` starts where GitLab's `main` is.

- If `git fetch` fails (no access, wrong address): STOP and tell Igor. Do not continue.

### 6. Keep a copy of the template outside the repository

Later tasks read values from the template's files.

```sh
mkdir -p ../agent-factory-template-backup
git show origin/main:.gitlab-ci.yml > ../agent-factory-template-backup/.gitlab-ci.yml
git show origin/main:Dockerfile > ../agent-factory-template-backup/Dockerfile
ls -l ../agent-factory-template-backup
```

Expected: two files, neither of size 0.

### 7. Keep the template's pipeline file

```sh
git checkout origin/main -- .gitlab-ci.yml
ls -l .gitlab-ci.yml
```

Expected: the file exists.

### 8. Commit everything as one commit

```sh
git add -A
git status --short | head -30
```

Expected: many lines that start with `A`; a few that start with `M` (`Dockerfile`, `README.md`, `.gitignore`); two that start with `D` (`main.py`, `requirements.txt`). No line names `.gitlab-ci.yml`. No line names `node_modules`.

The message must start with the words `Upstream snapshot`, exactly: task 08 looks for them.

```sh
git commit -m "Upstream snapshot: agent-factory <SOURCE_COMMIT>"
```

### 9. Check the result

```sh
git status --short --branch
git log --format='%an <%ae> %s'
diff .gitlab-ci.yml ../agent-factory-template-backup/.gitlab-ci.yml && echo SAME
```

Expected:

- The status has one line: `## igor-dev`.
- The log has a few lines only. The first is `Upstream snapshot: ...` by Igor with his company address. The others are the template's own commits. If there are dozens of lines, the old history is still there: STOP and tell Igor.
- `SAME`.

### 10. Push the branch, without a pipeline

The pipeline file still describes the Python template, so no pipeline may run yet. The option `-o ci.skip` tells GitLab not to start one.

```sh
git remote get-url origin
```

Expected: exactly `<GITLAB_REPO_URL>`. If not: STOP.

```sh
git push -o ci.skip -u origin igor-dev
```

- Push only `igor-dev`. Never push to `main`.
- If the push is rejected: STOP and give Igor the full output. Do not force.

## Report

Tell Igor:

1. `<SOURCE_COMMIT>`.
2. The outputs of step 9.
3. The output of the push.
4. Anything that did not match what a step expected.

Then stop.
