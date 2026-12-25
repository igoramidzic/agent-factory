-- Projects take the place of saved environments and of chat folders. The environment records
-- become the projects and keep their IDs, so the chats started from one stay with it. The table
-- keeps its name, so a server from before this migration can still read it.
ALTER TABLE workspace_environments
  DROP CONSTRAINT workspace_environments_repositories_check,
  -- A project needs no repository.
  ADD CONSTRAINT workspace_environments_repositories_check CHECK (
    jsonb_typeof(repositories) = 'array' AND jsonb_array_length(repositories) <= 5
  ),
  DROP CONSTRAINT workspace_environments_instructions_check,
  ADD CONSTRAINT workspace_environments_instructions_check
    CHECK (char_length(btrim(instructions)) BETWEEN 1 AND 16000);

-- A folder becomes a project without repositories, or joins the one that has its name.
INSERT INTO workspace_environments (id, requester_id, name, profile, repositories, binding)
SELECT id, requester_id, name, 'auto', '[]', encode(sha256('[]'), 'hex') FROM chat_projects
ON CONFLICT DO NOTHING;

-- Nobody has to hear of each chat that moves here.
DROP TRIGGER chat_project_update ON tasks;
ALTER TABLE tasks DROP CONSTRAINT tasks_project_id_fkey;

UPDATE tasks SET project_id = project.id
FROM chat_projects folder
JOIN workspace_environments project
  ON project.requester_id = folder.requester_id AND lower(project.name) = lower(folder.name)
WHERE tasks.project_id = folder.id AND project.id <> folder.id;

-- From here on this is where a chat belongs, and `environment` only what it was launched with.
-- The environment wins over a folder. A chat whose environment is gone stays as it is.
UPDATE tasks SET project_id = project.id
FROM workspace_environments project
WHERE project.requester_id = tasks.requester_id
  AND tasks.environment ->> 'id' = project.id::text
  AND tasks.project_id IS DISTINCT FROM project.id;

DROP TABLE chat_projects;

-- Removing a project keeps its chats and all their history.
ALTER TABLE tasks ADD CONSTRAINT tasks_project_id_fkey
  FOREIGN KEY (project_id) REFERENCES workspace_environments (id) ON DELETE SET NULL;
CREATE TRIGGER chat_project_update AFTER UPDATE OF project_id ON tasks
  FOR EACH ROW EXECUTE FUNCTION notify_task_update();
