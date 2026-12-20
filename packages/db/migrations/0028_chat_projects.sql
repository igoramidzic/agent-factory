CREATE TABLE chat_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80)
);
CREATE UNIQUE INDEX chat_project_name ON chat_projects (requester_id, lower(name));

-- Removing a folder keeps its chats and all their history.
ALTER TABLE tasks ADD COLUMN project_id uuid REFERENCES chat_projects (id) ON DELETE SET NULL;
CREATE INDEX tasks_by_project ON tasks (project_id) WHERE project_id IS NOT NULL;

CREATE TRIGGER chat_project_update AFTER UPDATE OF project_id ON tasks
  FOR EACH ROW EXECUTE FUNCTION notify_task_update();
