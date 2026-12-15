# Task 09: everyone sees every task, only its author steers it

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply, with one change: in this task you work in `<RESOURCES_FOLDER>` (the Terraform repository).

This can be done any time after task 02 was done with the upstream code of 2026-12-15 or later. It does not depend on tasks 05 to 08.

## Goal

Everyone who is signed in sees all tasks and containers, and whose they are. Answering a task's question, sending it a message, cancelling, stopping its container and deleting it stay with the person who started the task. Administrators are no exception.

## Igor must decide first

A task's page shows the request, the agents' work and parts of the code. With this on, **everyone who can sign in to `<PRODUCT_NAME>` can read that, also for repositories they have no access to in GitLab.** If that is not acceptable for a repository here: do not do this task.

Ask Igor: "Is that fine for all repositories used here?" If the answer is not a clear yes: STOP.

## Steps

All commands run inside `<RESOURCES_FOLDER>`.

### 1. The change

```sh
git status --short --branch
git checkout main
git pull --ff-only
git checkout -b feat/agent-factory-visible-tasks
grep -n "AF_TASKS_VISIBLE_TO" terraform/agent_factory.tf
```

Expected: no changed files before the checkout, and no output from `grep`. If there is a line already: STOP and show it.

In the block `module "agent_factory" {`, add to `env_vars`, in alphabetical order:

```hcl
    AF_TASKS_VISIBLE_TO = "everyone"
```

Only in the service block. The job does not need it.

### 2. Format, check, commit, push

```sh
terraform -chdir=terraform fmt -recursive
git diff
git add terraform/agent_factory.tf
git commit -m "Agent Factory: everyone signed in can see every task"
git remote get-url origin
git push -u origin feat/agent-factory-visible-tasks
```

Expected in the diff: one added line in the service block. Use `<PRODUCT_NAME>` in place of "Agent Factory". Igor opens and merges the merge request. Applying it restarts the service: while the database is inside its container, that empties it, so Igor chooses the moment.

### 3. Check it with two people

This needs a second person who can sign in. Ask Igor to find one.

1. The second person starts a task that takes a few minutes.
2. Igor opens **Tasks**. Expected: a switch **Everyone / Mine** at the top, and the other person's task in the list with their name.
3. Igor opens that task. Expected: its activity, "Asked by" and the name, and at the bottom "You can follow this task. Only ... can steer it." There is no message box and no Cancel button.
4. If the service starts jobs (task 05 or 07 is done): Igor opens **Containers**. Expected: the other person's container with their name, and no Stop button next to it.
5. Igor presses **Mine** on the Tasks page. Expected: the other person's task is gone from the list.

| What is seen                                               | What to do                                                                                                                              |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| No switch, and only Igor's own tasks                       | Ask him to reload the page. Still so: the setting did not arrive, or the image is older. Report the image's date and the variable. STOP |
| The other person's task has a message box, or Cancel works | Do "Going back" now. Report it. STOP                                                                                                    |
| The service does not start, and its log names the variable | The value must be exactly `everyone`. Report the log. Do "Going back". STOP                                                             |

## Going back

Remove the line on a new branch, push it, and tell Igor to merge it. Everyone then sees only their own tasks again.

## Report

Tell Igor:

1. His answer to the question above.
2. The diff of step 2.
3. What was seen at each point of step 3.

Then stop.
