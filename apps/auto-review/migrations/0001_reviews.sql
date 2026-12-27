-- Whose pull and merge requests are reviewed. The settings name them. These tables are in a schema
-- of their own, which the connection names.
CREATE TABLE scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('github', 'gitlab')),
  -- A group, project, owner or repository, as the settings name it.
  name text NOT NULL,
  -- What was open by then waits for its next commit.
  started_at timestamptz NOT NULL DEFAULT now(),
  -- The next look lists what changed since. It goes over the last minutes again.
  changed_since timestamptz NOT NULL DEFAULT now(),
  -- When that is. A running look holds it in the future.
  check_at timestamptz NOT NULL DEFAULT now(),
  claim uuid,
  problem text CHECK (problem IN ('no_access', 'unreachable')),
  UNIQUE (provider, name)
);

-- One row for each request, whatever its commits. A new commit takes the place of the last one,
-- so only the newest is ever reviewed.
CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_id uuid NOT NULL REFERENCES scopes(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('github', 'gitlab')),
  -- The host's ID of the repository stays when the repository moves. Its name does not.
  project_id text NOT NULL,
  project text NOT NULL,
  number integer NOT NULL,
  url text NOT NULL,
  author text,
  closed_at timestamptz,
  head_sha text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'skipped')),
  reason text CHECK (reason IN ('draft', 'fork', 'excluded', 'old', 'nothing', 'unreachable',
    'no_access', 'model', 'unknown')),
  -- Reviewed only if its commit was pushed after this. Null: whenever that was.
  pushed_after timestamptz,
  -- Its place in line, which a new commit does not lose.
  queued_at timestamptz NOT NULL DEFAULT now(),
  -- It does not start before.
  due_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  -- The run in progress. A new commit clears it, which ends that run.
  claim uuid,
  lease_until timestamptz,
  -- The commit whose findings are kept below, and the one whose findings are all posted.
  found_sha text,
  reviewed_sha text,
  reviewed_at timestamptz,
  overview text,
  -- The changed files it did not read, and whether the host has more than it listed.
  omitted jsonb NOT NULL DEFAULT '[]',
  partial boolean NOT NULL DEFAULT false,
  -- What identified the change to each file then. An unchanged one is not reviewed again.
  digests jsonb NOT NULL DEFAULT '{}',
  -- The host's ID of the one comment that sums up.
  summary_note text,
  -- The next time to read what people made of the comments, and their reactions to the summary.
  -- Only for reports: no review reads them.
  feedback_at timestamptz,
  good integer NOT NULL DEFAULT 0,
  bad integer NOT NULL DEFAULT 0,
  UNIQUE (provider, project_id, number)
);
CREATE INDEX reviews_queue ON reviews(queued_at) WHERE status IN ('queued', 'running');
CREATE INDEX reviews_feedback ON reviews(feedback_at) WHERE feedback_at IS NOT NULL;
CREATE INDEX reviews_closed ON reviews(scope_id, closed_at);

CREATE TABLE findings (
  -- Also stands unseen in its comment, so that one is never posted twice.
  id uuid PRIMARY KEY,
  review_id uuid NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  position integer NOT NULL,
  severity text NOT NULL CHECK (severity IN ('high', 'medium', 'low')),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'fixed', 'dismissed')),
  title text NOT NULL,
  problem text NOT NULL,
  fix text NOT NULL,
  path text NOT NULL,
  line integer NOT NULL,
  -- Where in the change its comment goes. Null: to the request itself.
  place jsonb,
  replacement jsonb,
  -- The host's ID of its thread. Null until it is posted.
  thread text,
  url text,
  -- Whether that thread was resolved when it was last read or changed.
  resolved boolean NOT NULL DEFAULT false,
  -- The reactions to its comment that say it is good, and that it is bad.
  good integer NOT NULL DEFAULT 0,
  bad integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX findings_review ON findings(review_id);
