-- A hint for routing a follow-up, never authority to read or write a task.
ALTER TABLE tasks
  ADD COLUMN warm_worker text,
  ADD COLUMN warm_until timestamptz,
  ADD COLUMN warm_granted boolean NOT NULL DEFAULT false;

CREATE INDEX tasks_warm_idx ON tasks (warm_until) WHERE warm_until IS NOT NULL;

-- Reserve atomically with completion, including a follow-up sent before the
-- runner has finished cleanup. A dead runner misses its first renewal.
CREATE FUNCTION reserve_warm_runner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.locked_by = OLD.warm_worker AND OLD.lease_expires_at > now()
     AND NEW.status IN ('completed','failed','cancelled','awaiting_input') THEN
    NEW.warm_until := now() + interval '10 seconds';
  ELSE
    NEW.warm_until := NULL;
  END IF;
  NEW.warm_granted := false;
  RETURN NEW;
END
$$;

CREATE TRIGGER reserve_warm_runner BEFORE UPDATE OF status ON tasks
  FOR EACH ROW WHEN (OLD.status = 'running' AND NEW.status <> 'running')
  EXECUTE FUNCTION reserve_warm_runner();
