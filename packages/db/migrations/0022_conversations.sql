-- Keep private task IDs out of shared deletion feeds after the row is gone.
CREATE OR REPLACE FUNCTION notify_task_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'api_tokens' THEN
    PERFORM pg_notify('af_tasks', json_build_object(
      'schema', TG_TABLE_SCHEMA, 'reauthenticate', OLD.user_id
    )::text);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM pg_notify('af_tasks', json_build_object(
      'schema', TG_TABLE_SCHEMA, 'id', OLD.id, 'deletedByOwner', OLD.requester_id,
      'private', OLD.options->>'workflow' = 'conversation'
    )::text);
  ELSIF TG_TABLE_NAME = 'task_events' THEN
    PERFORM pg_notify('af_tasks', json_build_object(
      'schema', TG_TABLE_SCHEMA, 'id', NEW.task_id, 'activity', true
    )::text);
  ELSE
    PERFORM pg_notify('af_tasks', json_build_object(
      'schema', TG_TABLE_SCHEMA, 'id', NEW.id
    )::text);
  END IF;
  RETURN NULL;
END
$$;

CREATE UNIQUE INDEX conversation_message_request
  ON task_events (task_id, (payload->>'requestId'))
  WHERE type = 'user.message' AND payload ? 'requestId';

-- Fail closed if an older runner still tries to take a private task.
ALTER TABLE tasks ADD CONSTRAINT conversation_lease CHECK (
  options->>'workflow' IS DISTINCT FROM 'conversation'
  OR status <> 'running' OR coalesce(locked_by LIKE 'conversation:%', false)
);
