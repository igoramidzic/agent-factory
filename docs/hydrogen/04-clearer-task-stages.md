# Task 04: Clearer stages while a task starts

Read [README.md](README.md) first.

**Why:** a task used to say "Queued" the whole time its container was starting, and its first stage was called "Resolve". Now the service marks a task the moment it starts a container for it, so "Queued" only means no container is free yet. The bar on a task reads Start, Set up, Implement, Review, Publish, and the line under it says what is happening now: waiting for a free container, starting a container, finding the repository, setting up the sandbox, installing dependencies. Nothing changes in Terraform or the database.

**Values used:** `<GITLAB_FOLDER>`, `<UPSTREAM_FOLDER>`, `<GITLAB_REPO_URL>`, `<PRODUCT_NAME>`, `<APP_ADDRESS>`.

## 1. Deploy the newest code

Do [update-the-code.md](update-the-code.md), all its steps. If it says the code is already there (a task before this one deployed it), go on to step 2.

## 2. Watch a task start

Ask Igor to start a small task in the app, open its page right away, and tell you what he sees, in order:

1. The badge next to the title says "Starting" (not "Queued") while its container comes up, and the line under the bar says "Starting a container".
2. Then the badge says "Working", and the line goes through "Finding the repository", "Setting up the sandbox" and, when the repository has setup commands, "Installing dependencies", before "Writing the change".
3. The bar has five parts: Start, Set up, Implement, Review, Publish. Start fills first, then Set up, then Implement.
4. On the Floor, the card of a starting task shows the same words.

"Queued" with "Waiting for a free container" is expected only when every container is taken.

## Report

1. The report of [update-the-code.md](update-the-code.md), or that the code was already there.
2. For each of the four checks in step 2: what Igor saw, and anything that looked wrong.

Then stop.
