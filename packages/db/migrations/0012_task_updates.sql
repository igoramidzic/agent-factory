-- Wake the API only for visible changes. Lease heartbeats don't change the UI.
-- Notifications are delivered at commit, including when history is deleted.
CREATE FUNCTION notify_task_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'api_tokens' THEN
    PERFORM pg_notify('af_tasks', json_build_object(
      'schema', TG_TABLE_SCHEMA, 'reauthenticate', OLD.user_id
    )::text);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM pg_notify('af_tasks', json_build_object(
      'schema', TG_TABLE_SCHEMA, 'id', OLD.id, 'deletedByOwner', OLD.requester_id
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

-- Long-lived subscribers must reauthenticate when a credential is revoked.
CREATE TRIGGER task_stream_auth AFTER UPDATE OF revoked_at OR DELETE ON api_tokens
  FOR EACH ROW EXECUTE FUNCTION notify_task_update();

CREATE TRIGGER task_update AFTER INSERT OR DELETE OR UPDATE OF updated_at, status ON tasks
  FOR EACH ROW EXECUTE FUNCTION notify_task_update();

-- A list row needs only the latest step, tool start and memory sample since
-- the last stop. Never replay tool output or a whole conversation for the list.
CREATE TRIGGER task_activity AFTER INSERT ON task_events FOR EACH ROW
  WHEN (NEW.type = 'step.started'
    OR (NEW.type = 'agent.tool' AND NEW.payload->>'phase' IS DISTINCT FROM 'finished')
    OR (NEW.type = 'task.log' AND NEW.payload->>'kind' = 'sandbox.stats'))
  EXECUTE FUNCTION notify_task_update();

CREATE INDEX task_activity_idx ON task_events (task_id, type, seq DESC)
  WHERE type IN ('step.started', 'task.completed', 'task.failed', 'task.cancelled', 'input.requested')
    OR (type = 'agent.tool' AND payload->>'phase' IS DISTINCT FROM 'finished')
    OR (type = 'task.log' AND payload->>'kind' = 'sandbox.stats');

CREATE INDEX tasks_recent_idx ON tasks (created_at DESC, id DESC);
CREATE INDEX tasks_active_idx ON tasks (created_at DESC, id DESC)
  WHERE status IN ('queued','running','awaiting_input');
