# GitLab discussions in Reviews

Open a merge request in Reviews. The number beside a note links to `/reviews/<project>/<iid>?thread=<id>`. Opening the link repeats the personal access checks, fetches the thread separately if it is outside the first page and focuses it. The link carries no note text. The [personal reader](../packages/scm-gitlab/src/reviews.ts) excludes system, internal and confidential notes.

## Human actions

**Reply** opens an empty editor next to the thread and shows the GitLab username. **Post reply** sends only the text in that editor. The service trims the message, limits it to 4,000 characters and rejects suspected credentials, hidden control characters and lines beginning with a slash to prevent GitLab quick actions. Read the reply before posting. Secret detection cannot identify every credential.

**Resolve thread** and **Reopen thread** each require a separate confirmation. A reply leaves the resolution decision to the developer. These operations go directly to the [GitLab Discussions API](https://docs.gitlab.com/api/discussions/) with the developer's personal token. They start no model, task or runner. They never send chat history, a proposed edit or a build log.

### Enable and roll back

1. Apply [migration 0027](../packages/db/migrations/0027_discussion_actions.sql) after 0026. Keep the flags off while updating all replicas. Start with [personal Reviews](cloud-run.md#read-only-gitlab-reviews) and check read access first.
2. Use `AF_GITLAB_DISCUSSIONS=true` on the API only where `AF_SCM_GITLAB_MODE=read-write` and personal GitLab credentials allow API writes. The switch defaults to false. Changing the SCM mode can enable other workflows. Check those workflows before changing an existing read-only deployment.
3. The developer needs a writable GitLab project in their accessible catalog plus Reporter or higher project or group access. Resolution also requires Developer or higher access or authorship of the MR. GitLab remains the final authority. A protected branch does not prevent a reviewer from replying. Forks, closed MRs, archived projects and missing revision pins are ineligible. Projects outside the catalog remain readable under the personal Reviews policy.
4. To stop new mutations, turn off `AF_GITLAB_DISCUSSIONS` across the API. Leave the migration in place. An already dispatched request may finish. Authenticated status checks remain available through the client while Reviews is enabled. Turning off Reviews also stops those reads.

### Requests and recovery

The [client](../packages/client/src/client.ts) accepts `reviewDetail({ project, iid, thread? })`. An eligible response includes `discussionActions` with `actor`, `login`, `canResolve` and pending receipts for this requester and GitLab account. A complete thread includes an opaque `version` tied to its visible notes, edits, placement and resolution. Protected or shortened threads do not expose a version.

Use `client.discussionAction(input)` or `POST /v1/reviews/discussions/action` with the [strict request schema](../packages/core/src/review-contract.ts).

| Action                | Other input fields                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `reply`               | New UUID `requestId`, numeric `actor`, current MR `pin`, `thread: { id, version }`, public `body` |
| `resolve` or `reopen` | New UUID `requestId`, numeric `actor`, current MR `pin`, `thread: { id, version }`                |
| `check`               | Original `requestId`, numeric `project` and `iid`                                                 |

The [service](../apps/api/src/discussion-actions.ts) checks the account, project, current MR revision, thread version, resolution state and permissions before reserving a write. GitLab can still change after the last read because the external write has no atomic revision precondition. A stale draft requires inspecting the updated thread again.

Each receipt contains `requestId`, `thread`, `action` and `status`. A definite GitLab refusal returns `rejected`. Expected success returns `confirmed`. Reusing the same request ID and payload retrieves the result. Changed inputs conflict. If the response is lost, choose **Check GitLab again**. An `uncertain` receipt blocks another action by this account on the thread, including after restart. Checks perform reads only. They look for a new note ID by the same GitLab author with the same text digest, or observe the requested resolution state. Observing the state cannot prove who changed it. If delivery remains ambiguous, inspect GitLab directly. The service keeps the block in place and never resends automatically.

The [receipt store](../packages/db/src/discussion-actions.ts) records the requester, GitLab instance and subject, project, MR, pin, thread and version, action, request ID, timestamps, outcome, prior note IDs and a SHA-256 digest for a reply. It stores no reply text or token. Rows survive chat deletion and are removed with the user account. Protect them as user data.

## Fix selected discussions in chat

Enable `AF_GITLAB_REVIEW_FIXES` independently of human discussion writes on an installation with conversation execution, editing and isolated runners. Select one to eight open threads in a merge request published from your own linked chat. **Fix in chat** sends only the selected thread IDs and versions alongside the task, request ID and MR pin. The service fetches those threads again with personal credentials. Duplicates, changed or inaccessible notes, closed threads, outdated anchors and over 24,000 characters of serialized evidence fail the selection as a whole. Review and publish the resulting draft separately. Publication does not reply or resolve a discussion.

## Verification

The [provider tests](../packages/scm-gitlab/test/review-discussions.test.ts), [API and PostgreSQL fixture](../apps/api/test/discussions.test.ts) and [web tests](../apps/web/test/reviews.test.tsx) cover selecting two of four threads, stale evidence, identity changes, duplicate requests, lost acknowledgements and reopening a resolved thread. A browser trial used the built app, real API, disposable PostgreSQL and simulated GitLab. At 1,440 × 940 in light mode and 320 × 780 in dark mode the controls stayed within the viewport. One public reply survived reload, confirmation resolved and reopened only its thread, and a thread link restored focus. Expiring personal credentials cleared the review and blocked re-entry. Live GitLab writes, enterprise permissions and deployment behavior remain unverified.
