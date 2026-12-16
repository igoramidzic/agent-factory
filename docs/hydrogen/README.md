# Tasks for Hydrogen

Instructions for the coding agent on the company laptop. The work itself is done upstream; what is here is only what has to happen on the company side.

This folder holds **open tasks only**. A finished task is deleted, and numbers are never used again.

## Open tasks, in order

| Task                                                                                   | What it does                                                                | Needs first |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------- |
| [01-python-and-dotnet.md](01-python-and-dotnet.md)                                     | Deploys the newest code, with Python and .NET in the image tasks use        | Nothing     |
| [02-one-copy-of-the-service.md](02-one-copy-of-the-service.md)                         | Keeps old revisions from running on after a deploy                          | Nothing     |
| [03-container-history-and-notifications.md](03-container-history-and-notifications.md) | Deploys and checks container history, a task's containers and notifications | Nothing     |
| [04-clearer-task-stages.md](04-clearer-task-stages.md)                                 | Checks startup, timed stages, task conversations and web task actions       | Nothing     |
| [05-merge-request-names-and-threads.md](05-merge-request-names-and-threads.md)         | Deploys and checks branch names, commit titles and merge request threads    | Nothing     |
| [06-task-composer.md](06-task-composer.md)                                             | Checks task search, repository selection, drafts and company task clients   | Nothing     |
| [07-repository-links.md](07-repository-links.md)                                       | Checks task paths and links on the company GitLab instance                  | Nothing     |
| [08-task-cancellation.md](08-task-cancellation.md)                                     | Checks cancellation in the worker, runner and web app                       | Nothing     |
| [09-kaniko-memory.md](09-kaniko-memory.md)                                             | Checks Kaniko memory settings and verifies both SDK layers, Go and Rust     | Nothing     |

[update-the-code.md](update-the-code.md) is not a task of its own. Tasks that need newer code say when to do it.

## Igor: how to start a task

A new session for each task, opened in the agent-factory folder, with this message:

```text
Read docs/hydrogen/README.md and do task [NUMBER].
```

Bring the report back upstream before starting the next task.

## Agent: get the newest files first

Use **`main`** for every upstream snapshot. The company branch stays **`igor-dev`**.

The files in `<GITLAB_FOLDER>` can be older than the task you were given. If you are already in a fresh upstream clone, run `git branch --show-current`. If it prints `main`, continue with the task. If older instructions cloned another branch, return to `<GITLAB_FOLDER>` first.

From `<GITLAB_FOLDER>`, refresh the read-only copy:

```sh
rm -rf ../agent-factory-upstream
git clone --depth 1 --branch main <UPSTREAM_REPO_URL> ../agent-factory-upstream
```

Then read `../agent-factory-upstream/docs/hydrogen/README.md` and do the task from that folder. Only that one task, and stop at the end with its report.

"Pull from upstream" always means this copy and [update-the-code.md](update-the-code.md). Never `git pull`, `git merge` or `git remote add` with the upstream address.

## Rules for the agent

They are more important than finishing the task.

1. **One task.** Do its steps in order and skip none. Do not start another task.
2. **Do not guess.** `<THIS>` is a placeholder: its real value comes from "Values" below. Never invent an address, a name, a version or a ticket number.
3. **Change only what the task says.** No reformatting, renaming, upgrading or fixing. If something looks wrong, say so in the report.
4. **STOP means stop.** Change nothing more, and give Igor the full output. Also stop when a command fails or prints something the task did not expect, unless the task says what to do then.
5. **Know where you are.** Run `pwd` before every `git` command that changes something, and `git remote get-url origin` before every push.
6. **Never edit, commit or push in `<UPSTREAM_FOLDER>`.** It is only read.
7. **Push only to the branch `igor-dev`.** Never push to `main`, and never force a push.
8. **Company values stay on this laptop and in the company's GitLab.** Not in `<UPSTREAM_FOLDER>`, not in a web search.
9. **Never write a secret in a file or in this conversation.** Passwords and tokens are Igor's to create and store.
10. **The product has a company name**, `<PRODUCT_NAME>`. Upstream says "Agent Factory". Never undo the company name.
11. **Commit messages** look like `feat: AIC-1234 - message`, or `feat: message` when Igor gave no ticket.

## Values

The company's values are in one file on this laptop, `codi-boxes-values.md`, in the folder that holds the agent-factory folder. It is outside every repository on purpose: never copy it into one.

At the start of a task, read it. If the file does not exist, create it: Igor does not have to. If a value the task uses is not in it, take it from Igor's message or from the folder itself (`git remote get-url origin` prints `<GITLAB_REPO_URL>`; have Igor confirm it). Only otherwise ask Igor. Then write it there as a line `- <NAME>: value`.

| Name                                          | What it is                                                                                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `<GITLAB_FOLDER>`                             | The agent-factory folder: the company's copy of the code, on the branch `igor-dev`                                      |
| `<UPSTREAM_FOLDER>`                           | `agent-factory-upstream`, next to it: the fresh copy you are reading this in                                            |
| `<UPSTREAM_REPO_URL>`                         | The address the upstream copy is cloned from. If Igor cloned it or gave the address in his message, write that one down |
| `<GITLAB_REPO_URL>`                           | The company GitLab project of `<GITLAB_FOLDER>`                                                                         |
| `<RESOURCES_FOLDER>`                          | The company's Terraform repository                                                                                      |
| `<PRODUCT_NAME>`                              | The company's name for the product                                                                                      |
| `<GCP_PROJECT>`, `<REGION>`, `<SERVICE_NAME>` | The Google Cloud project, its region, and the Cloud Run service of the app                                              |
| `<APP_ADDRESS>`                               | The address the app is opened at: `https://`, the host and the path, with no `/` at the end                             |
