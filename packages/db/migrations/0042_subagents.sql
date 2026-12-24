-- A sub-agent is an ordinary chat with a parent. Its name is its handle among its siblings
-- and its ordinal, counted from zero, keeps its icon stable when a sibling is deleted.
ALTER TABLE tasks
  ADD COLUMN parent_task_id uuid REFERENCES tasks (id) ON DELETE CASCADE,
  ADD COLUMN agent_name text,
  ADD COLUMN agent_ordinal integer,
  -- What the last turn left for the parent, until the service hands it over.
  ADD COLUMN agent_report jsonb,
  ADD CONSTRAINT tasks_agent CHECK (
    (parent_task_id IS NULL) = (agent_name IS NULL)
    AND (parent_task_id IS NULL) = (agent_ordinal IS NULL)
    AND (parent_task_id IS NOT NULL OR agent_report IS NULL)
  );

CREATE UNIQUE INDEX tasks_agent_name ON tasks (parent_task_id, lower(agent_name))
  WHERE parent_task_id IS NOT NULL;
CREATE INDEX tasks_agent_report ON tasks (updated_at) WHERE agent_report IS NOT NULL;
