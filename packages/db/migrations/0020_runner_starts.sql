-- A start belongs to one stay in the queue. Renames and other edits do not
-- release it. Claims and cancellations do, even for a very fast follow-up.
ALTER TABLE tasks
  ADD COLUMN queued_at timestamptz,
  ADD COLUMN dispatch_id uuid,
  ADD COLUMN dispatch_until timestamptz;

UPDATE tasks SET queued_at = updated_at WHERE status = 'queued';
ALTER TABLE tasks ALTER COLUMN queued_at SET DEFAULT now();

CREATE FUNCTION reset_runner_start() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.queued_at := CASE WHEN NEW.status = 'queued' THEN now() END;
  NEW.dispatch_id := NULL;
  NEW.dispatch_until := NULL;
  RETURN NEW;
END
$$;

CREATE TRIGGER reset_runner_start BEFORE UPDATE OF status ON tasks
  FOR EACH ROW WHEN (OLD.status <> NEW.status AND (OLD.status = 'queued' OR NEW.status = 'queued'))
  EXECUTE FUNCTION reset_runner_start();
