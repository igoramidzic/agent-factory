-- What the open pull or merge requests of a project's repositories need from their author.
-- Everything here is one person's own: their access decides what is read, and their account
-- what counts as theirs. A repository in several of their projects is looked at once.
CREATE TABLE repository_watches (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_id uuid NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  -- When the person last looked at a project with it. Watching pauses after a while without.
  viewed_at timestamptz NOT NULL DEFAULT now(),
  -- The next look. A running one holds it in the future, so no other service starts the same.
  check_at timestamptz NOT NULL DEFAULT now(),
  -- The look in progress. Only it may write what it found.
  claim uuid,
  checked_at timestamptz,
  PRIMARY KEY (user_id, repo_id)
);
CREATE INDEX repository_watches_due ON repository_watches(check_at);

CREATE TABLE watched_requests (
  user_id uuid NOT NULL,
  repo_id uuid NOT NULL,
  number integer NOT NULL,
  -- What the host's list said at the last complete look. Null: look again whatever it says.
  fingerprint text,
  -- The signals already judged. One that is gone from the request leaves this list.
  seen jsonb NOT NULL DEFAULT '[]',
  title text NOT NULL,
  url text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('github', 'gitlab')),
  PRIMARY KEY (user_id, repo_id, number),
  FOREIGN KEY (user_id, repo_id) REFERENCES repository_watches(user_id, repo_id) ON DELETE CASCADE
);

CREATE TABLE request_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  repo_id uuid NOT NULL,
  number integer NOT NULL,
  -- Its place among those found at the same time, most important first.
  position integer NOT NULL,
  signals jsonb NOT NULL,
  action text NOT NULL CHECK (action IN ('fix', 'reply')),
  title text NOT NULL,
  reason text NOT NULL,
  reply text,
  created_at timestamptz NOT NULL DEFAULT now(),
  dismissed_at timestamptz,
  -- The chat that took it on. A deleted chat brings the suggestion back while it still holds.
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id, repo_id, number)
    REFERENCES watched_requests(user_id, repo_id, number) ON DELETE CASCADE
);
CREATE INDEX request_suggestions_request ON request_suggestions(user_id, repo_id, number);
CREATE INDEX request_suggestions_task ON request_suggestions(task_id) WHERE task_id IS NOT NULL;
