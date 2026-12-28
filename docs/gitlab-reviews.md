# GitLab Reviews

**Reviews** shows the merge requests you opened or were asked to review on GitLab, with their diff, discussions, approvals and pipeline. You can ask questions about one, reply to its discussions and, for a request that one of your chats published, have a fix prepared. Everything is read and written with your own GitLab account.

For findings that a model posts on every merge request by itself, see [Auto review](auto-review.md), a service of its own.

An operator [turns it on](cloud-run.md#read-only-gitlab-reviews). You need to have [connected GitLab](workspace-chat.md#connect-gitlab), or to have signed in with it. The rest of this page is what happens underneath, for people who change or integrate it.

## Read and ask

- Every request checks your linked GitLab account and the project again. A shared token or an entry in the catalog cannot authorize a review. Projects outside the catalog are readable where GitLab lets you read them.
- A review link is `/reviews/<project>/<iid>` under the web app's path. `?thread=<id>` focuses a discussion and `?job=<id>` a pipeline job. A link carries no content, and each visitor is authorized separately.
- A **pin** names the exact diff: project, request, GitLab's diff version and its three commits. Questions, diffs and actions send it, and the service refuses one that is no longer current. An answer to an older pin is marked as stale.
- A question goes to a [step without tools](../packages/core/src/agent/pi/review.ts). It sees up to 40,000 characters of numbered patch, 8,000 characters of notes and the last three answers on the same pin. It sees no coding transcript. It has to cite the hunks or notes it used, and an answer without a valid citation is refused.
- System, internal and confidential notes are left out. So are binary, collapsed, protected and oversized files, which show the reason instead.

An unrelated merge request gets a private conversation of its own that cannot edit, run commands or publish. A request that one of your chats published keeps its questions with that chat, apart from its coding messages.

## Discussions

**Reply** opens an empty editor beside the thread and shows the GitLab username. **Post reply** sends exactly that text, up to 4,000 characters. Text with suspected credentials, hidden control characters or lines that start with a slash is refused, because GitLab would run those as quick actions. **Resolve thread** and **Reopen thread** each ask for a confirmation. No model is involved.

These need `AF_SCM_GITLAB_MODE=read-write`, a writable project in your catalog, and Reporter access or higher. Resolving also needs Developer access or authorship of the request. Forks, closed requests and archived projects are read-only.

The service checks the account, project, pin, thread version and permissions before it reserves a write. Each action has a receipt that is `confirmed`, `rejected` or `uncertain`. An uncertain one blocks further actions by that account on that thread. **Check GitLab again** only reads: it looks for a new note by the same author with the same text, or for the requested state. The service never sends an action a second time. [Receipts](../packages/db/src/discussion-actions.ts) hold a digest of a reply, not its text, and stay when the chat is deleted.

## Pipelines and jobs

A review shows the pipeline of the request's head commit, with its jobs, status and duration. A merged-result pipeline is labelled as such and counts only when its commit has the request's head as a parent. Outdated, cross-project and unverifiable pipelines supply no evidence. The [reader](../packages/scm-gitlab/src/review-ci.ts) reads up to 300 jobs and leaves out retried ones.

**View excerpt** reads the log of a failed job on demand. The reader accepts plain text up to 512 KiB within eight seconds, removes terminal formatting, and drops lines with suspected credentials or hidden controls. At most eleven diagnostic lines and the command before them are kept, up to 256 characters each. Filtering cannot detect every secret, so turn Reviews on only where a selected excerpt may reach the configured model.

**Explain failure** sends that excerpt and the diff to the step without tools. Raw logs never enter chats, telemetry or browser storage. An answer may describe what the excerpt showed.

## Fix in chat

For a request that your own chat published, choose one failed job or up to eight open threads, then **Fix in chat**. The browser sends only references: the IDs and versions of the threads, or the pipeline and job. The service reads the evidence again with your account, before and after the model works, and passes it on as untrusted text. A changed, inaccessible or oversized selection fails as a whole.

The result is a draft in that chat, to review and publish like any other. A fix never replies to a discussion, resolves it or restarts a pipeline. After a push, refresh the review to follow the next pipeline.

## For client authors

Check `reviewsAvailable` on `GET /v1/me`. The [schemas](../packages/core/src/review-contract.ts) define every field, and [the client](../packages/client/src/client.ts) has a method for each route.

| Client call                    | HTTP under `/v1`                   | Use                                                                                           |
| ------------------------------ | ---------------------------------- | --------------------------------------------------------------------------------------------- |
| `reviews(role, page)`          | `GET /reviews`                     | Open requests you were asked to review (`requested`) or opened (`authored`)                   |
| `openReview(url)`              | `POST /reviews/open`               | Turns a full merge request link of the configured instance into its project and IID           |
| `reviewDetail(key)`            | `POST /reviews/detail`             | The request, its pin, first discussions, pipeline and chat. `thread` adds one more discussion |
| `reviewDiff(pin)`              | `POST /reviews/diff`               | Files with numbered lines                                                                     |
| `reviewDiscussions(pin, page)` | `POST /reviews/discussions`        | Further pages of discussions                                                                  |
| `reviewTrace(pin, ref)`        | `POST /reviews/trace`              | The excerpt of one failed job                                                                 |
| `askReview(body)`              | `POST /reviews/ask`                | Queues a question, or a diagnosis with `job`                                                  |
| `discussionAction(input)`      | `POST /reviews/discussions/action` | `reply`, `resolve`, `reopen`, or `check` for an uncertain receipt                             |
| `fixReview(body)`              | `POST /reviews/fix`                | Starts a fix in the linked chat and returns its `taskId`                                      |

- **Pages** hold 25 items. Follow `next` until it is null, and start again at page one after a refresh. Treat `partial` as incomplete evidence, and a null conflict, reviewer or approval field as unknown.
- **Answers** arrive as [chat events](workspace-api.md#events) that only say that something ended. Read the review again for the text. A null answer that is no longer pending was interrupted or failed.
- **Retries** reuse the request ID with the same body. A different body for that ID, work in progress on that chat or a changed pin yields 409. Lost access yields 403: clear the evidence at once. Disabled routes yield 404, oversized answers 413, a job log without a safe excerpt 422, limits 429 and GitLab failures 502.
- **Storage.** Responses are private. Keep them out of persistent browser caches.
- **Limits.** GitLab responses are read up to 6 MiB within 15 seconds. A diff holds up to 200 files, 5,000 lines and 256,000 characters, 64,000 per file.
