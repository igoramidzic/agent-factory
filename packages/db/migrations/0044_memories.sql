-- What the agent remembers about a person, in every chat of theirs. A memory outlives the
-- chat it came from. Turning memory off keeps what is there without using it.
CREATE TABLE memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text text NOT NULL,
  task_id uuid REFERENCES tasks (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Also keeps two chats that learn the same thing at once from saving it twice.
CREATE UNIQUE INDEX memories_text ON memories (user_id, lower(text));
-- Deleting a chat looks its memories up.
CREATE INDEX memories_task ON memories (task_id) WHERE task_id IS NOT NULL;

ALTER TABLE users ADD COLUMN memory_enabled boolean NOT NULL DEFAULT true;
