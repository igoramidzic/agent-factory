# Task 03: write the catalog

Read [README.md](README.md) first. Its rules apply to this task.

> **Optional.** With GitLab sign-in (task 06 turns it on) people sign in and pick their own projects, and the service starts without this file. Do this task only if Igor asks for a fixed list of people and repositories.

## Goal

Create the file `deploy/cloud-run/factory.yaml` in `<GITLAB_FOLDER>`. It lists who may use the factory and which GitLab repositories it may work on. The service reads it when it starts.

## Before you start, ask Igor for

1. His work email address and his name as it should be shown.
2. For each repository the factory should work on:
   - the GitLab project path (everything after the GitLab host name in the project's address, for example `group/subgroup/project`);
   - a short name for it (letters, digits, dash);
   - one sentence that says what it is;
   - the commands that install its dependencies (may be none);
   - the commands that check a change (tests, lint; may be none).
3. Any other people who should be listed (email and name).

Do not continue until you have at least item 1 and one repository.

## Steps

All commands run inside `<GITLAB_FOLDER>`.

### 1. Start from the example

```sh
cp deploy/cloud-run/factory.example.yaml deploy/cloud-run/factory.yaml
```

### 2. Edit `deploy/cloud-run/factory.yaml`

Keep `version: 1` and the `defaults:` block as they are.

Under `users:`, replace the example person with Igor, and keep `admin: true`:

```yaml
users:
  - email: <IGOR_EMAIL>
    name: <IGOR_NAME>
    admin: true
```

Add one more `- email:` entry (without `admin: true`) for each other person Igor named.

Under `tlas:`, write exactly one entry. The `key` is three upper-case letters with no digits:

```yaml
tlas:
  - key: ODI
    name: <TEAM_NAME_FROM_IGOR>
    submission: any-user
    repos:
      - name: <SHORT_NAME>
        slug: <GITLAB_PROJECT_PATH>
        description: <ONE_SENTENCE>
        setup: ["<INSTALL_COMMAND>"]
        verify: ["<CHECK_COMMAND_1>", "<CHECK_COMMAND_2>"]
```

Rules for this file:

- Indent with two spaces. Never use tabs.
- Repeat the block that starts with `- name:` once per repository.
- If a repository has no install command, delete its `setup:` line. If it has no check command, delete its `verify:` line.
- `slug` is a path, not an address: no `https://`, no host name, no `.git` at the end.
- Delete every comment line that came from the example.

### 3. Check that the file is valid

```sh
pnpm install --frozen-lockfile
```

Then run these three commands, one at a time:

```sh
cd apps/api
```

```sh
node --import tsx -e 'import("@af/core").then(m => { const c = m.loadFactoryConfig("../../deploy/cloud-run/factory.yaml"); console.log("OK", c.users.length, "users,", c.tlas[0].repos.length, "repos"); })'
```

```sh
cd ../..
```

Expected: a line that starts with `OK` and shows the right counts.

- If `pnpm install` fails: STOP and put the error in your report. Do not try `npm install`.
- If the second command prints an error that names a line or a field: fix that line in `factory.yaml` and run it again. If it still fails after two tries, STOP and report.

### 4. Commit

```sh
git add deploy/cloud-run/factory.yaml
git commit -m "chore: add the catalog"
```

Do not push.

## Report

Tell Igor:

1. The `OK` line from step 3.
2. The list of repository `name` and `slug` values you wrote.
3. Anything that did not match what a step expected.

Then stop.
