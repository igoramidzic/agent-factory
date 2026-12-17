# Hydrogen handoffs

Read [README.md](README.md) first. Hydrogen first updates local `igor-dev` using the [snapshot guide](update-the-code.md). The review that follows is read-only and identifies changes that depend on code unavailable upstream.

## Writing a review upstream

- Open a review only for a specific question about a private integration, consumer, override or infrastructure definition. A release, a new feature or a need for testing alone does not warrant a task.
- Name the upstream behavior and the company source that could conflict with it. Explain what would require a company change and which intentional differences should remain. Use placeholders for private values.
- Link the [comparison guide](update-the-code.md). Keep each task limited to source inspection and the finding. Exclude implementation, tests, builds, deployments, runtime checks and requests for Igor to do anything.
- Treat numbered reviews as one-time instructions. Never add work to an existing review, even if it still appears in the index. For each new question, check the working tree and Git history, use the number after the highest ever assigned and append the new review to the index. Include any source prerequisites.
- Once the review is complete, remove its file and index entry together and check remaining links. Completion depends on the finding alone.
