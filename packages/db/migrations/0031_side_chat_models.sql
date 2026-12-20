-- Earlier side turns inherited the main model at the time of the answer.
-- Leave those settings unknown rather than guessing from today's task.
ALTER TABLE side_chat_turns
  ADD COLUMN model text,
  ADD COLUMN effort text CHECK (effort IN ('low', 'medium', 'high'));
