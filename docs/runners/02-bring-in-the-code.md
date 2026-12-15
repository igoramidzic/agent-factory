# Task 02: bring in the code

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

The newest upstream files are in `<GITLAB_FOLDER>` on `igor-dev` and deployed. They contain the dispatcher and the runner, switched off: the service behaves exactly as before, because `AF_WORKER_MODE` is not set anywhere yet.

## Steps

### 1. Do the update task

Do [sign-in task 02](../sign-in/02-bring-in-the-code.md), all its steps, with these changes:

- You are already reading from `<UPSTREAM_FOLDER>`. Do not clone it again.
- Skip its step 9 (signing in with a token). Do step 2 of this file instead.
- Skip its step 10 until the end of this file.

Files you can expect to be new or changed in that merge: `apps/worker/src/dispatcher.ts`, `apps/worker/src/runners.ts`, `apps/worker/src/main.ts`, `apps/worker/src/worker.ts`, `scripts/start.mjs`, `packages/core/src/config.ts`, `packages/core/src/ports/store.ts`, `packages/db/src/store.ts`, `packages/db/src/pool.ts`, `packages/db/src/migrate.ts`, `packages/db/src/index.ts`, tests, and `docs/`. None of them contains the product name, so none should conflict. If one does, follow that task's step 5 as written.

### 2. Check the new code is there and nothing was switched on

In `<GITLAB_FOLDER>`:

```sh
grep -n "AF_WORKER_MODE" packages/core/src/config.ts scripts/start.mjs | head
grep -rn "AF_WORKER_MODE\|AF_RUNNER" Dockerfile .gitlab-ci.yml
```

Expected: the first command prints several lines. The second prints **nothing**. If the second prints a line: STOP and show Igor.

Ask Igor for the service's logs since the deploy. Find the line that contains `worker started`.

- It contains `"mode":"run"`: correct. The service runs tasks itself, as before.
- It contains another mode, or there is no such line: STOP and give Igor the lines around it.

Ask Igor to start one small task in the web app and to tell you whether it finished as it did before.

### 3. Clean up

```sh
rm -rf ../agent-factory-upstream
```

## Report

Tell Igor:

1. The report sign-in task 02 asks for (without its step 9).
2. The two outputs of step 2 and the `worker started` line.
3. Igor's answer about the small task.

Then stop.
