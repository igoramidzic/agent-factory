# GitLab CI in Reviews

Open an MR in Reviews to see its pipeline, tested commit, job status, stage, duration and links to GitLab. **View excerpt** reads selected lines from a failed job. **Explain failure** asks for the observed command, likely cause, confidence and a next check. Its citations link to the job. Check the numbered lines before acting. Infrastructure failures and flaky tests may call for further investigation.

For a merge request published from your own coding chat, **Fix in chat** can bring one failed job into an Edit turn. Review the resulting diff and checks. Publication still needs a separate decision. After pushing an update, refresh Reviews to follow the next pipeline. Local checks and GitLab CI are separate results.

## Enable and roll back

Start with [personal GitLab Reviews](cloud-run.md#read-only-gitlab-reviews). Deploy compatible API and conversation workers together before enabling job requests. CI extends the existing review pin JSON with an optional job reference and needs no additional migration. These switches default to false.

| API setting              | Enables                                                                                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `AF_GITLAB_CI`           | Read current pipeline and jobs with personal GitLab credentials.                                                                               |
| `AF_GITLAB_CI_TRACES`    | With CI enabled, allow explicit excerpt requests and diagnoses.                                                                                |
| `AF_GITLAB_REVIEW_FIXES` | With execution, editing and isolated runners enabled, allow eligible linked chats to request a draft. Job fixes also require both CI switches. |

Turn off traces to stop new excerpts and diagnoses while keeping job links and ordinary chat. Disable CI to stop job enumeration. In-flight requests may complete. Disabling review fixes also stops fixes from [selected discussions](workspace-discussions.md). No CI feature retries, cancels or modifies GitLab jobs. The existing security pipeline detector is independent.

## Evidence and access

The [reader](../packages/scm-gitlab/src/review-ci.ts) uses the [MR head pipeline](https://docs.gitlab.com/api/merge_requests/) and the [GitLab Jobs API](https://docs.gitlab.com/api/jobs/). Branch and detached MR pipelines must match the source head and expected ref. A merged-result pipeline requires a synthetic merge ref for this MR and a commit whose parents include its source head. It is labeled separately. Missing, superseded, cross-project and unverifiable runs cannot supply job evidence. The reader checks each job's project, pipeline and commit and reads up to three pages of 100 jobs, excluding retried attempts. Check GitLab for later pages.

A link such as `/reviews/81/7?job=901` rechecks access and focuses a current job. It carries no log data and never requests a trace. For an open MR, the [client](../packages/client/src/client.ts) can send `reviewTrace(pin, ref)` to `POST /v1/reviews/trace` with a current pin and `{ kind: "job", pipeline, job }`. The same reference selects evidence for a diagnosis or fix. The [service](../apps/api/src/reviews.ts) checks identity, revision, failed status and log availability again around trace reads and before accepting a diagnosis. It withdraws old diagnoses from the current review when the job is replaced or no longer accessible.

The reader accepts complete plain-text UTF-8 responses up to 512 KiB within eight seconds. It refuses redirects and binary content, removes terminal formatting and drops lines with suspected credentials or hidden controls. At most eleven diagnostic lines and one preceding command survive, each at most 256 characters. Erased, oversized and unsafe logs leave the status and GitLab link available when permitted. Filtering cannot detect every secret. Enable excerpts only where sending selected output to the configured model is acceptable.

Raw traces stay out of task records, telemetry, transcripts and browser storage. A diagnosis sends the filtered evidence and bounded MR diff to a tool-free model. Chat stores the request, identifiers, answer and verified citations. The answer may describe selected output. A fix rechecks the evidence digest and passes the selected material to the authorized editing turn. The normal chat and draft retention rules apply.

## Verification

The [reader tests](../packages/scm-gitlab/test/review-ci.test.ts), [API tests](../apps/api/test/review-ci.test.ts), [editing tests](../apps/api/test/review-fixes.test.ts) and [web tests](../apps/web/test/review-ci.test.tsx) cover access loss, stale revisions, malformed logs, cancellation, retries, citation checks and settings.

A browser trial used the built app, API, disposable PostgreSQL, simulated GitLab, a scripted model and simulated execution. A 1,440 × 940 light view and 320 × 780 dark view fit the viewport. Keyboard activation opened the excerpt. The diagnosis cited line 2. Reload restored job focus without rereading the trace. Expired credentials cleared the review. A simulated push withdrew the old diagnosis, then the page showed a missing pipeline followed by a green pipeline on the replacement head. A linked job fix opened the existing chat and showed the saved one-file draft in Changes with no GitLab writes. Planted credential markers stayed out of the displayed excerpt and model inputs. Live GitLab permissions, real trace formats and publication to a test project still need deployment verification.
