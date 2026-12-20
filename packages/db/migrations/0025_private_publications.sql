-- Only active work has a queue pointer. Receipts and uncertain reservations
-- survive loss of a runner, independent of the conversation transcript.
ALTER TABLE tasks ADD COLUMN publication_id uuid;
CREATE TABLE private_publications (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL UNIQUE,
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  receipt jsonb NOT NULL,
  policy jsonb NOT NULL,
  worker_id text,
  read_only_claim boolean NOT NULL DEFAULT true,
  previous_status text NOT NULL,
  reservation text UNIQUE
);
CREATE INDEX publication_history ON private_publications(task_id,seq DESC);
CREATE TABLE publication_actions (
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  input jsonb NOT NULL,
  PRIMARY KEY(task_id,request_id)
);
