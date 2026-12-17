-- One dispatch per queued turn. Never persist the bearer value sent to the job.
CREATE TABLE runner_assignments (
  task_id uuid PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  grant_hash text NOT NULL UNIQUE,
  execution text UNIQUE,
  claim_request text,
  session_hash text UNIQUE,
  valid_until timestamptz NOT NULL,
  last_update text,
  input_request text,
  final_event text
);

-- Retry receipts store only event pointers, not another copy of the payload.
CREATE TABLE runner_event_requests (
  task_id uuid NOT NULL REFERENCES runner_assignments(task_id) ON DELETE CASCADE,
  request_id text NOT NULL,
  seq bigint NOT NULL,
  PRIMARY KEY (task_id, request_id)
);

-- A new turn, including lease recovery, must never inherit an old assignment.
CREATE FUNCTION reset_runner_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM runner_assignments WHERE task_id = NEW.id;
  RETURN NULL;
END
$$;
CREATE TRIGGER reset_runner_assignment AFTER UPDATE OF status ON tasks
  FOR EACH ROW WHEN (NEW.status = 'queued') EXECUTE FUNCTION reset_runner_assignment();
