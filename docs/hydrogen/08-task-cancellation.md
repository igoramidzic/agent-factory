# Task 08 — Verify task cancellation

Read [README.md](README.md) first. Wait until upstream `main` contains the cancellation changes. No database migration or new setting is needed.

1. In `<GITLAB_FOLDER>`, compare company changes to the API, runner authentication, store, worker, sandbox and task views. Check company clients for strict parsing of the optional `cancelling` field on task details. Preserve company changes. Stop and report any conflict or incompatible client.
2. Follow [update-the-code.md](update-the-code.md) for approval and deployment. Verify that the service and runner job use the updated image. If runners use `AF_STORE_URL`, confirm that the existing authenticated runner route permits the new `waitForCancel` call to remain open for 25 seconds. Stop if the route is blocked or times out early. Keep authentication and ownership checks in place.
3. At `<APP_ADDRESS>`, use an approved disposable test repository and a task that runs a long harmless command without editing or publishing anything. If none is available, stop and report that. Cancel your own task during Implement. Check that the command stops promptly, the runner releases the task and exactly one cancellation appears in the outcome. Expect a neutral cancelled stage, no failure alert and no new branch or merge request. Stop if work continues, another task stops, or a task requeues by itself.
4. Send a read-only follow-up and confirm it can run. Compare with an existing failed task, which should retain its red stage. Both appear under Stopped. If task sharing is enabled, verify that a different viewer cannot cancel the task.

Report the snapshot and deployed revisions, runner connection mode, time from cancellation request to the cancelled event, and results of each check. Flag delays approaching a heartbeat interval or runner log warnings about the cancellation listener. Keep private details on the laptop.
