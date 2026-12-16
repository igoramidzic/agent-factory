# Task 05: Branch names, Conventional Commits and merge request threads

Read [README.md](README.md) first.

**Why:** branches used to be called `agent-factory/<task id>-<title>`, and the commit and merge request title were the agent's plain title. Now:

- The branch is `codi-boxes/<subject>`, or `codi-boxes/AIC-1234-<subject>` when the task names a ticket.
- The commit and the merge request title follow Conventional Commits: `feat: AIC-1234 - add retry to uploads`, or `feat: add retry to uploads` without a ticket.
- The description is short: what changed, the decisions the agent made and why (each rated Low, Medium or High), what Igor still has to decide, an approval call, and the checks. The review rounds are folded away.
- **Approval call:** the reviewer agent says whether the change could merge without a human review. Nothing acts on it yet: it is recorded, to see whether the agent can tell which changes could be approved automatically.
- **Threads:** the agent's questions for Igor, and review findings left open, are comment threads on their lines of the diff. A follow-up message is posted on the merge request as a thread, and the agent answers in it. After Igor replies in a thread and sends the task a message, the agent reads the replies, acts on them, and answers in each thread.

Nothing changes in Terraform or the database. The same GitLab token is used: it already has the `api` scope.

**Values used:** `<GITLAB_FOLDER>`, `<UPSTREAM_FOLDER>`, `<GITLAB_REPO_URL>`, `<PRODUCT_NAME>`, `<APP_ADDRESS>`.

## 1. Deploy the newest code

Do [update-the-code.md](update-the-code.md), all its steps. If it says the code is already there (a task before this one deployed it), go on to step 2.

## 2. Check that no setting overrides the new branch prefix

```sh
git grep -n "AF_BRANCH_PREFIX" -- . ':!README.md' ':!docs'
```

Expected: no output, or only `packages/core/src/config.ts`. Anything else (a pipeline file, a deploy file) sets the old prefix: do not change it. Put the lines in the report.

## 3. Watch a task

Ask Igor to start a small task in the app that names a ticket, for example: "In <a test repository>, AIC-1234: fix a typo in the README, and ask me whether to also update the changelog". Then ask him to open the merge request and tell you what he sees:

1. The branch is `codi-boxes/AIC-1234-...`.
2. The title starts with a type and the ticket, like `docs: AIC-1234 - fix typo in readme`.
3. The description has "What changed", "Decisions" (if the agent made any), "Approval" and "Checks", with "Adversarial review" and "Original request" folded.
4. If the agent asked something, there is a comment thread with "Decision for you", on a line of the diff or on the merge request.

Then ask Igor to reply in that thread, send the task "Read the comments on the MR" in the app, and tell you:

5. His message shows on the merge request as a new thread, with the agent's answer as a reply under it.
6. The agent replied in the thread he answered, and that thread is resolved.

## Report

1. The report of [update-the-code.md](update-the-code.md), or that the code was already there.
2. The output of step 2.
3. For each of the six checks in step 3: what Igor saw, and anything that looked wrong. If a GitLab call failed, the task's log line that starts with "Could not".

Then stop.
