-- The idle deadline stays fixed while warm_until renews every few seconds.
ALTER TABLE tasks ADD COLUMN warm_expires_at timestamptz;

CREATE TRIGGER workspace_update AFTER UPDATE OF warm_expires_at ON tasks
  FOR EACH ROW WHEN (OLD.warm_expires_at IS DISTINCT FROM NEW.warm_expires_at)
  EXECUTE FUNCTION notify_task_update();
