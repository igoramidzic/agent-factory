-- Under the task row lock, the greatest completed sequence is the saved pointer.
CREATE TABLE private_drafts (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL UNIQUE,
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  requester_id uuid NOT NULL REFERENCES users(id),
  repo_id uuid NOT NULL REFERENCES repos(id),
  slug text NOT NULL,
  base jsonb NOT NULL,
  parent uuid,
  turn integer NOT NULL,
  action text NOT NULL,
  digest text NOT NULL,
  files jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz
);
CREATE UNIQUE INDEX private_attempt ON private_drafts(task_id) WHERE completed_at IS NULL;
CREATE INDEX private_history ON private_drafts(task_id, seq DESC) WHERE completed_at IS NOT NULL;
CREATE TABLE draft_actions (
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  input jsonb NOT NULL,
  PRIMARY KEY(task_id, request_id)
);
