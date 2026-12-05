-- A task is a conversation: the requester can send follow-up messages to a task
-- that has stopped, and each one starts another turn of the same task.

-- Follow-ups themselves are `user.message` rows in task_events (append-only, like
-- everything else the requester sees), so they need no table of their own.

-- Asking which open pull request a task should update.
ALTER TABLE input_requests DROP CONSTRAINT input_requests_kind_check;
ALTER TABLE input_requests ADD CONSTRAINT input_requests_kind_check
  CHECK (kind IN ('repo_confirmation', 'pr_confirmation', 'escalation'));

-- An agent's conversation with the model, kept so the next pass or turn continues
-- it on whichever worker picks the task up. One row per task and role, replaced
-- whenever a run of that agent finishes.
CREATE TABLE task_transcripts (
  task_id    uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  role       text NOT NULL,
  messages   jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, role)
);
