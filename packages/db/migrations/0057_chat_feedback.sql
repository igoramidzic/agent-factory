-- What a person thought of a response, or of the chat so far under seq 0. The latest word counts.
-- It can quote the chat, so it is deleted with it.
CREATE TABLE chat_feedback (
  task_id uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  seq bigint NOT NULL CHECK (seq >= 0),
  rating text NOT NULL CHECK (rating IN ('bad', 'fine', 'good')),
  reasons text[] NOT NULL DEFAULT '{}',
  details text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, seq)
);
