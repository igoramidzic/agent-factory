-- Side exchanges never enter the task queue, agent transcript or event stream.
CREATE TABLE side_chat_turns (
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  chat_id uuid NOT NULL,
  id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  question text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('answer', 'request')),
  text text NOT NULL,
  tokens integer NOT NULL,
  sent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, chat_id, position),
  UNIQUE (task_id, id)
);
