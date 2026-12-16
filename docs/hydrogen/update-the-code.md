# Compare company code with upstream

Read the [review rules and report format](README.md) first. The company repository stays on `igor-dev`. Use a separate read-only copy of upstream `main`. Never connect the remotes, import upstream Git history into GitLab or apply a snapshot as part of a review.

## Identify the source

Use the company checkout (`<GITLAB_FOLDER>`), the upstream copy (`<UPSTREAM_FOLDER>`) and any relevant company repository such as `<RESOURCES_FOLDER>`. Existing locations and the upstream URL may be recorded in `codi-boxes-values.md` next to the checkout. Leave that file unchanged.

Use a fresh upstream copy. If one is needed and the upstream URL is known, clone into a new, unused directory outside the company checkout. Leave existing copies intact.

```sh
git clone --depth 1 --branch main --single-branch <UPSTREAM_REPO_URL> <UPSTREAM_FOLDER>
```

Read the assigned task from that copy. If required source is unavailable or the relevant upstream change has not reached `main`, report the limitation using the [report format](README.md#report).

## Separate private changes from upstream changes

The company repository records imports as local commits named `Upstream snapshot: agent-factory <SOURCE_COMMIT>`. The commit contains a copy of the upstream files and retains company CI. Its Git hash is local to the company repository.

From `<GITLAB_FOLDER>`, locate the most recent snapshot on the company branch and compare it with the branch tip.

```sh
git log igor-dev --no-merges --grep="^Upstream snapshot:" -1 --format="%H %s"
git diff --name-status <LAST_SNAPSHOT> igor-dev
git diff <LAST_SNAPSHOT> igor-dev -- <RELEVANT_FILE>
```

Use the full company commit hash from the first command for `<LAST_SNAPSHOT>`. If no baseline exists, skip the diff and limit findings to differences that can be attributed directly to company code.

Read the relevant files in upstream `main` alongside the company versions. Trace private callers, shared CI includes and infrastructure definitions even when absent from the diff. An unchanged wrapper can still depend on an older contract. Preserve intentional differences such as branding, certificates, registry mirrors and authentication.

Report only changes that would still be needed with the upstream code in place. Leave all files, branches and running systems as found.
