# Workspace handoff

Where the web workspace is going, what was delivered, and the next assignment. What exists now is described in [chats](workspace-chat.md), [projects](projects.md), [reviews](gitlab-reviews.md) and [the API](workspace-api.md). [Auto review](auto-review.md) is a service of its own beside it, and a job of its own fills the [codebase index](codebase-index.md) that chats read.

**No assignment is selected.** See [Next PR](#next-pr).

| What you want               | What to ask the agent                                                               |
| --------------------------- | ----------------------------------------------------------------------------------- |
| Start a selected assignment | **Implement the next workspace PR in `docs/workspace-next.md`.**                    |
| Prepare the next one        | **Write the next workspace PR.** Add new priorities or constraints to that request. |

## What we are building

A developer asks a question, talks through a plan, edits, tests, looks at the actual diff, publishes, and answers review and CI in one chat. It ends at a reviewable, passing request. Approving and merging stay with the code host.

A change should keep to these decisions:

- One chat has one owner, ID, address, transcript and ordered stream of events. PostgreSQL holds everything that must last. The API runs the model and all authorized reads and writes. Commands run in replaceable workspaces.
- Only the user's own words, or a skill they wrote or approved, allow an edit, a push or a post. What the agent proposes is plain text in its answer. A button under it only sends a message for the user, and the agent then acts and reports.
- Projects are folders with instructions and repositories. There is no coordinating chat above them.
- Improvements work for any repository. Never change a target repository to help the agent.
- Clients that are already out there, such as the macOS app, the CLI and automation, keep working.

## What was delivered

| Since       | What                                                                                                                                                          | Commits                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 19 Dec 2026 | Private chats with repository reads, saved drafts, publishing with receipts, GitLab reviews, discussions and CI                                               | `ecd5dc9`, `e8b6631`, `4acb329`, `4cf1d18`, `0ad3830` |
| 20 Dec 2026 | Chats without a repository, finding repositories, queued messages, side chats, the requests panel, the macOS app                                              | `a9c962d`, `5d9408e`, `fea78e2`, `94f847c`, `3bd1231` |
| 21 Dec 2026 | **All chat work moved into the API.** Workers, the dispatcher and runner jobs are gone. Lasting workspaces, Cloud Run sandboxes, Jira, publishing in one step | `8d09f79`, `2538907`, `2300ba4`, `a39bda7`            |
| 24 Dec 2026 | Sub-agents, documents, dictation, attached files                                                                                                              | `1c4aa8a`, `07de8b7`                                  |
| 25 Dec 2026 | Projects in place of environments, changes in several repositories, memory, skills, shared copies, suggestions from open requests                             | `1a8464a`, `f68eef4`, `b7194fb`, `b6ea2de`, `ef75291` |
| 26 Dec 2026 | Prompts rewritten for Gemini models, one set of reading tools for all repositories of a chat. Leftovers of workers, plan turns and linked chats removed       |                                                       |
| 26 Dec 2026 | [Auto review](auto-review.md), a second service that comments on new requests and pushes. It shares the repository and can share the database, nothing else   |                                                       |
| 26 Dec 2026 | [Codebase index](codebase-index.md): a nightly job reads all repositories of a group, and chats search them                                                   |                                                       |

**Not verified:** the prompts of 26 December, auto review and the codebase index with a live Gemini model, and auto review writing to a real GitLab. The codebase index was tried on 190 public repositories with Claude models. Its job has not run on Cloud Run or over a private GitLab group, the check of a person’s rights has not met a real GitLab sign-in, and nobody has run Terraform on its module yet. Tests use scripted models and simulated hosts. [Open tasks for the company deployment](hydrogen/README.md) are listed apart.

## Ideas, not built

- **Chat:** fork a chat to try another approach. Search the text inside chats.
- **Changes:** give feedback on a line of the diff. Preview a running app. Help with merge conflicts. Signed commits.
- **Reviews:** saved filters, new discussions, approving or merging, reviews of requests from forks. Retry or cancel a CI job. Let failures and comments wake a chat by themselves.
- **A chat that follows its auto review:** a chat opens a request, knows that [auto review](auto-review.md) has started on it, looks at the findings once it is done, and tells the user what to fix or offers to. The service keeps what that needs: for each request the project, number, commit and status, and its findings, in the schema `auto_review`. Its comments start with `<!-- auto-review:` and the ID of the finding, or `summary`, which names the reviewed commit at its end. To decide: whether chats read that schema, ask the service, or go by the comments, which say nothing while a review is still running.
- **Auto review:** answer questions in a thread. Start from a webhook instead of up to a minute later. Run a test in a sandbox to prove a finding. A commit status that can hold up a merge.
- **Codebase index:** read a repository again soon after a push. Show which repositories depend on each other, from recorded calls: [a proposal](repository-connections.md) that needs a check at the company first. Projects that name their owner and system in a catalog file could be grouped by them.
- **Agent:** shared skills, hooks before and after its actions, external tools through MCP, schedules.
- **Operations:** export metrics, shared budgets, cost per chat or request.

## Next PR

None selected. Ask for one with the prompt above.

## How to keep this current

**After an implementation,** compare the diff and the test results with the brief. Add a line to [what was delivered](#what-was-delivered), or say what is missing and where to go on. Note what differs from the plan and why, and what was not verified. Correct the pages that describe the behavior. Replace the finished brief with "None selected", and leave choosing the next one to the next request. Keep the `Next PR` heading.

**When asked to write the next PR,**

1. Read the request, the instructions and this page. Compare them with the branch, the working tree and the recent commits, and correct what is no longer true.
2. Pick the next outcome that a user can check by themselves. Say why it comes next and what moves later.
3. Replace the section above with one brief: where it starts, what the user does, what stays out, the code it touches, failures to handle, tests that prove it, rollout and what to record at the end.
4. Check links and formatting. Writing a brief is planning only. Implementation, commits and pushes need their own request.
