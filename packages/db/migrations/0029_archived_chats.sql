-- Archiving puts a task away without removing anything: it leaves the lists and keeps its history.
ALTER TABLE tasks ADD COLUMN archived_at timestamptz;

CREATE TRIGGER task_archive_update AFTER UPDATE OF archived_at ON tasks
  FOR EACH ROW EXECUTE FUNCTION notify_task_update();
