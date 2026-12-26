-- Tasks from before chats are only kept to be read. No process works on one any more and no
-- answer can reach one, so end those that were still queued, running or waiting for an answer.
WITH closed AS (
  UPDATE tasks SET status = 'cancelled', cancel_requested = false, finished_at = updated_at,
                   locked_by = NULL, lease_expires_at = NULL
  WHERE status = 'awaiting_input'
     OR (options->>'workflow' IS DISTINCT FROM 'conversation' AND status IN ('queued', 'running'))
  RETURNING id
)
INSERT INTO task_events (task_id, type, payload)
SELECT id, 'task.cancelled',
       '{"reason": "Tasks from before chats no longer run. Start a new chat to continue."}'
FROM closed;
