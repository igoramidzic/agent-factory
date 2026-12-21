-- A side chat's clearer name, generated from its first question.
-- Chats without one are named by their first question.
CREATE TABLE side_chat_titles (
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  chat_id uuid NOT NULL,
  title text NOT NULL,
  PRIMARY KEY (task_id, chat_id)
);
