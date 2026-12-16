# Task 07 — Verify repository links

Read [README.md](README.md) first. This task needs an upstream snapshot from `main` that includes the repository link changes. No migration or new setting is required.

1. In `<GITLAB_FOLDER>`, review company changes since the last upstream snapshot to the API task projection, GitLab instance configuration, web task views and any wrappers consuming task responses. Check that the API uses the company GitLab web base including any path prefix and that consumers accept the optional `repoUrl` field. Stop and report a conflict, unknown host or strict consumer before deploying. Preserve company edits.
2. Follow [update-the-code.md](update-the-code.md) for approval and deployment of the API and web app. If already deployed, verify the revision and health.
3. At `<APP_ADDRESS>`, compare a nested project in the picker with an existing task for that project. No new task or push is needed. The task row, title area and repository selection event should show the same project path, including subgroups and case. Older events without a path may show the catalog name.
4. Inspect each link before opening it. Stop if it includes credentials, points outside the expected company instance or omits a path prefix. Open the row's project link and the task header link. Both should open the correct repository in a separate tab. Clicking the task title should still open the task.

Report the snapshot revision, any integration conflicts and which checks passed or failed. Keep private paths, hostnames and credentials on the laptop.
