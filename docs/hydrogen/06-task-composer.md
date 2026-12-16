# Task 06 — Start a task in a selected repository

Read [README.md](README.md) first. This task has no prerequisites.

The Tasks page now starts a task directly. Every new task needs an explicit repository, including tasks from scripts, the CLI and MCP. Scout and prompt-based selection are gone. Older questions can still be answered. No database migration or Terraform change is required.

Use `<GITLAB_FOLDER>`, `<UPSTREAM_FOLDER>`, `<GITLAB_REPO_URL>`, `<PRODUCT_NAME>` and `<APP_ADDRESS>` from the laptop.

## 1. Check company integrations before deploying

In `<GITLAB_FOLDER>`, check the company-only changes since the last snapshot. Use read-only commands.

```sh
git log --grep="^Upstream snapshot" -1 --format="%H %s"
```

Use the long hash as `<LAST_SNAPSHOT>`. If the command prints nothing, STOP.

```sh
git diff --name-only <LAST_SNAPSHOT> HEAD
git grep -l -E '(/v1/tasks|createTask\(|submit_task|af submit|AF_RESOLVER_MODEL)' -- .
```

Check the files common to both lists and any company wrappers Igor identifies. A search with no matches is fine. Keep private values and file contents on the laptop.

- Any company caller that creates tasks must pass the user's explicit choice. HTTP and MCP require `repo` alongside `prompt`. Use `TLA/repo` or separate `tla` and `repo` fields. The CLI requires `--repo`. If any caller relies on guessing, STOP before deploying. Report which interface needs updating without sharing private paths or values.
- The app ignores any leftover `AF_RESOLVER_MODEL`. Report its presence and leave deployment settings alone.
- Check company navigation and task list overrides for a custom search field or a dependency on the old page heading. Preserve company links and branding. Stop and report any conflict that would hide or duplicate search or block the account menu.

## 2. Deploy the upstream snapshot

Follow [update-the-code.md](update-the-code.md), including the checks for company edits, the deployment approval and the runner pipeline. If already deployed, continue after its health check. Use the CLI and MCP server from the same snapshot for any client checks.

## 3. Check the deployed app

Ask Igor to use a safe test repository and harmless sample text at `<APP_ADDRESS>`. A successful task can create a branch or merge request. Use no secrets in drafts.

On wide and narrow screens, check that **Search tasks** sits next to the account button on the task list, with no duplicate heading above the composer. Search within a status filter, reload, then clear the query. The filter should remain selected. Open a task and go back. Search should only appear on the list.

1. Open Tasks. The composer is above the list. Type a request and press Enter three times without choosing a repository. The draft stays in place, a reminder appears and no menu opens or task starts.
2. Open **Choose repository** and search. Enter in the search box must leave the selection empty. Use Arrow Down then Enter or click a result. Confirm the full repository path. Shift+Enter in the message adds a line.
3. Reload and navigate away and back. The same draft and selection should return. If browser storage is blocked, report it and leave browser policy alone.
4. With Igor's approval, press Enter in the composer once. Check that exactly one task opens in the chosen repository. Back on Tasks, both fields should be clear.
5. Type a follow-up without sending it. Reload the task and check that the text returns. Open a different task and check that its message box does not show this draft. Return to the first task and erase the test draft.

6. Check any company overrides of the task summary and timeline. In the company browser, double-click **Task details** and a tool or check with output. Each should return to its initial state without selecting the label. Use Enter and Space to toggle them. Check that opening and closing animate unless reduced motion is enabled, and that output remains selectable. If a company override breaks these controls, stop and report the affected section.

If the wrong repository is selected or a task starts unexpectedly, STOP and tell Igor immediately.

## Report

Give Igor the deployment report from step 2, the outcome of the company client check, and the result of each browser check. Flag any blocked checks or company-only changes needed. Keep sample text, repository names and account details private. Then stop.
