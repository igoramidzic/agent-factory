# Task 04 — Verify the task page and startup stages

Read [README.md](README.md) first. This check needs an upstream snapshot from `main` containing the single-column task page and the container startup events. No new Terraform settings or database changes are required.

## 1. Check the company integration

In `<GITLAB_FOLDER>`, check company-only changes since the last snapshot to the app shell, task page, timeline, task events and any wrappers that embed or link to a task. Check for custom navigation heights, scroll containers, references to the former sidebar and changes to step names or event timestamps. Preserve company branding and edits. Stop and report any conflict that would hide the toolbar or composer, break a consumer or change the meaning of the stages.

Follow [update-the-code.md](update-the-code.md), including the approval and deployment steps. If already deployed, verify the revision and health first.

## 2. Watch a task start

Use an approved test task at `<APP_ADDRESS>`. Ask Igor before starting one or sending any message. A run can push a branch or open a merge request.

1. Check the task row and open the task right away. Expect **Pending** and “Waiting for a free container” when capacity is full. Once the container starts, expect **In progress** and “Starting a container”.
2. Expect **Working** when the worker takes the task. Watch for repository checks, sandbox setup, dependency installation if configured, then writing the change.
3. Check that Start, Set up, Implement, Review and Publish are visible from the beginning. On narrow screens Implement reads Code. Longer stages should grow, short stages should stay readable and the clock should stop on completion or while waiting for input. Reload a running and a finished task. Each bar should open at its recorded proportions without an initial resize animation. Compare the finished durations before and after reloading.

## 3. Check the task thread

1. Check a long task on wide and narrow screens in the company browser. Scroll both ways. The progress toolbar should meet the opaque navigation at a single divider and cast a shadow over the thread. Agent updates should show the time above the first entry of each minute. The follow-up box should stay at the bottom. Scroll up and use the arrow above the box to return to the newest activity. The box should stay the same width. Confirm the last message, tool output and keyboard focus remain visible. Open **Task details** to reach container history.
2. Check a published result. Inspect the primary action's destination before opening it. Stop if the host or project is unexpected or the URL contains credentials. The action should open the correct company merge request in a separate tab.
3. On an approved follow-up, check that the message appears once on the right, the draft clears and the stages time the new run. Check a shared task if available. Only the requester should be able to answer, steer or cancel it. Stop immediately if those controls appear for another viewer.
4. Check a finished task as its owner. Open **Task details** and confirm that the history is readable and the web app offers no **Delete** action. Stop and report any company override that still exposes deletion. Leave the API, CLI and MCP commands unchanged.

Report the deployment revision, any company edits or affected consumers, and which startup, scrolling, messaging, link and permission checks passed, failed or could not be exercised. Keep private paths, names and messages on the laptop.
