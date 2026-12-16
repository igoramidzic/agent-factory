# Compare company code with upstream

Read the [review rules and report format](README.md) first. The company repository stays on `igor-dev`. Use a separate read-only copy of upstream `main`. Never connect the remotes, import upstream Git history into GitLab or push company changes.

## Identify the source

Use the company checkout (`<GITLAB_FOLDER>`), the upstream copy (`<UPSTREAM_FOLDER>`) and any relevant company repository such as `<RESOURCES_FOLDER>`. Existing locations and the upstream URL may be recorded in `codi-boxes-values.md` next to the checkout. Leave that file unchanged.

Before every review, confirm the company checkout is clean, on `igor-dev`, with no Git operation in progress and the expected GitLab origin. Stop if any check fails. From the company checkout run

```sh
git pull --ff-only origin igor-dev
```

A branch already ahead of origin may contain a previous local snapshot. Keep those commits. Stop on divergence or any failure. For every assignment, clone upstream into a new, unused directory outside the company checkout. Leave existing copies intact.

```sh
git clone --depth 1 --branch main --single-branch <UPSTREAM_REPO_URL> <UPSTREAM_FOLDER>
```

Record the full upstream SHA with `git -C <UPSTREAM_FOLDER> rev-parse HEAD` and read the assigned task from that copy. If required source is unavailable or the relevant upstream change has not reached `main`, stop and report the limitation using the [report format](README.md#report).

## Update the local snapshot

The company repository records imports as local commits named `Upstream snapshot: agent-factory <SOURCE_COMMIT>`. The commit contains a copy of the upstream files and retains company CI. Its Git hash is local to the company repository.

From `<GITLAB_FOLDER>`, locate the most recent snapshot on the company branch and compare its recorded source revision with the fresh upstream SHA.

```sh
git log igor-dev --no-merges --grep="^Upstream snapshot:" -1 --format="%H %s"
```

Use the full company commit hash from the first command for `<LAST_SNAPSHOT>`. If the baseline is missing or ambiguous, stop and report the blocker. If the recorded source revision matches the upstream SHA or its unambiguous short form, skip the import.

Otherwise, create a new local snapshot in a disposable Git worktree outside both checkouts. Use the last snapshot as its parent so Git can merge company edits separately.

1. Run `git worktree add --detach <NEW_WORKTREE> <LAST_SNAPSHOT>` from the company repository. In that new worktree only, replace the tracked tree with the contents of `git -C <UPSTREAM_FOLDER> archive HEAD`. Preserve the baseline company `.gitlab-ci.yml` and exclude upstream CI replacements. Stop on any extraction error.
2. Stage the snapshot in the disposable worktree. Verify it matches the archive except for company CI and contains no local files or credentials. Commit with the subject `Upstream snapshot: agent-factory <SOURCE_COMMIT>` using the full upstream SHA. Use an empty commit if the revision changed but its imported files are identical. Record the resulting local commit as `<NEW_SNAPSHOT>`.
3. In the disposable worktree, detach at `igor-dev` and run `git merge --no-edit <NEW_SNAPSHOT>`. On conflict, abort the merge and report the affected components. Never overwrite company edits. Verify company CI, branding, certificates, mirrors and authentication remain intact.
4. Record the disposable worktree’s HEAD as `<MERGE_RESULT>`. From the original clean company checkout, fast-forward `igor-dev` to the verified merge result with `git merge --ff-only <MERGE_RESULT>`. Verify the latest snapshot subject on `igor-dev` records the expected upstream SHA. Remove the clean disposable worktree with `git worktree remove <NEW_WORKTREE>`.

## Review the updated source

Use the current snapshot's local commit as `<CURRENT_SNAPSHOT>`. Compare company edits with the imported source.

```sh
git diff --name-status <CURRENT_SNAPSHOT> igor-dev
git diff <CURRENT_SNAPSHOT> igor-dev -- <RELEVANT_FILE>
```

Read the relevant files in upstream `main` alongside the company versions. Trace private callers, shared CI includes and infrastructure definitions even when absent from the diff. An unchanged wrapper can still depend on an older contract. Preserve intentional differences such as branding, certificates, registry mirrors and authentication.

Report only changes that would still be needed with the upstream code in place. Make no further changes.
