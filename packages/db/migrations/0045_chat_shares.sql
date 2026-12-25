-- A read-only copy of a chat for signed-in people with the link. Events are only ever added,
-- so the copy is the last event it covers. The title can change and is kept as it was.
-- Turning sharing off deletes the row, so an old link never works again.
CREATE TABLE chat_shares (
  token text PRIMARY KEY,
  task_id uuid NOT NULL UNIQUE REFERENCES tasks (id) ON DELETE CASCADE,
  title text NOT NULL,
  through_seq bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
