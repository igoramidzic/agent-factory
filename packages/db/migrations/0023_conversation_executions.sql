-- A task lease covers exactly one destination at a time. The execution row
-- survives the handoff back to the service and is never a publishing task.
CREATE TABLE conversation_executions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 turn integer NOT NULL,
 tool_call_id text NOT NULL,
 requester_id uuid NOT NULL REFERENCES users(id),
 repo_id uuid NOT NULL REFERENCES repos(id),
 slug text NOT NULL,
 revision jsonb NOT NULL,
 operation jsonb NOT NULL,
 checkpoint jsonb NOT NULL,
 phase text NOT NULL CHECK (phase IN ('queued','provisioning','checkout','setup','reused','running','completed','failed','expired','cancelled')),
 worker_id text,
 lease uuid,
 batch integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 claimed_at timestamptz,
 completed_at timestamptz,
 result jsonb,
 UNIQUE(task_id, turn, tool_call_id)
);
CREATE INDEX pending_execution ON conversation_executions(created_at) WHERE phase='queued';
ALTER TABLE tasks ADD COLUMN execution_id uuid REFERENCES conversation_executions(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD CONSTRAINT execution_destination CHECK (
 execution_id IS NULL OR (options->>'workflow'='conversation' AND status IN ('queued','running'))
);
