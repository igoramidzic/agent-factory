# Task 03: Container history, a task's containers, notifications

Read [README.md](README.md) first.

**Why:** the web app now keeps every container (it used to forget them after 7 days), lists them all on the Containers page, shows on a task's page the containers it ran in, and can notify Igor in the browser when a task of his finishes or needs him. A new database migration, `0008_runner_history`, adds two indexes; the service applies it when it starts. Nothing changes in Terraform.

**Values used:** `<GITLAB_FOLDER>`, `<UPSTREAM_FOLDER>`, `<GITLAB_REPO_URL>`, `<PRODUCT_NAME>`, `<APP_ADDRESS>`.

## 1. Deploy the newest code

Do [update-the-code.md](update-the-code.md), all its steps. If it says the code is already there (a task before this one deployed it), go on to step 2.

## 2. Check that the migration ran

Ask Igor to open `<APP_ADDRESS>/v1/runners/history?limit=1` in the browser where he is signed in to the app, and to paste what it shows.

Expected: JSON that starts with `{"runners":[` and has `"nextCursor"`.

- `Not found` or a 404 page: the old version is still serving. Ask Igor whether the deploy was green, report it, and STOP.
- Anything with `error`: STOP, and report it whole.

## 3. Check the pages

Ask Igor to do these in the app, and to tell you what he sees in each:

1. **Containers:** below the running ones, a "History" list grouped by day ("Today", "Yesterday", dates). Scrolling to the bottom loads older ones until there are no more.
2. **One container:** clicking one opens its page, with "Worked on", the figures, "Where the time went" (a coloured bar, and a table of steps with time, CPU and memory) and "Load over time".
3. **A task:** on a task that ran after the deploy, expand **Task details**. The **Containers** section lists its runs. Clicking a container opens its page.
4. **Notifications:** open the profile menu and choose Notifications. "Turn on" asks the browser for permission. With it on, start a small task, switch to another tab, and wait until it finishes: a notification should come.

If the browser says notifications are blocked by the company's policy, that is expected on managed laptops: report it, and do not try to change the browser's settings.

## Report

1. The report of [update-the-code.md](update-the-code.md), or that the code was already there.
2. The output from step 2.
3. For each of the four checks in step 3: what Igor saw, and anything that looked wrong.

Then stop.
