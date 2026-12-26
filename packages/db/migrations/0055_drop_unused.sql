-- What the worker, its runner jobs and the first suggestions left behind. Nothing reads any of it.
-- A question that a task asked, and its answer, are among the task's events.
-- `tasks` comes first, in the order in which an instance of the last version locks the tables.
DROP TRIGGER IF EXISTS reserve_warm_runner ON tasks;
DROP TRIGGER IF EXISTS workspace_update ON tasks;
DROP TRIGGER IF EXISTS reset_runner_start ON tasks;
DROP FUNCTION IF EXISTS reserve_warm_runner();
DROP FUNCTION IF EXISTS reset_runner_start();
ALTER TABLE tasks
  DROP COLUMN IF EXISTS warm_worker,
  DROP COLUMN IF EXISTS warm_until,
  DROP COLUMN IF EXISTS warm_granted,
  DROP COLUMN IF EXISTS warm_expires_at,
  DROP COLUMN IF EXISTS warm_extensions,
  DROP COLUMN IF EXISTS warm_runner_id,
  DROP COLUMN IF EXISTS dispatch_id,
  DROP COLUMN IF EXISTS dispatch_until,
  DROP COLUMN IF EXISTS workspace_route;

-- The queue is served in this order. Renames and other edits keep a chat's place.
CREATE FUNCTION set_queued_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.queued_at := CASE WHEN NEW.status = 'queued' THEN now() END;
  RETURN NEW;
END
$$;
CREATE TRIGGER set_queued_at BEFORE UPDATE OF status ON tasks
  FOR EACH ROW WHEN (OLD.status <> NEW.status AND (OLD.status = 'queued' OR NEW.status = 'queued'))
  EXECUTE FUNCTION set_queued_at();

DROP TABLE IF EXISTS input_requests, runner_samples, runners, suggestion_automation,
  suggestion_check_dismissals, suggestion_dismissals, suggestion_starts;

-- An agent pushes first and proposes a reply about the change after that, so none waits any more.
ALTER TABLE plugin_actions DROP COLUMN IF EXISTS awaits;
