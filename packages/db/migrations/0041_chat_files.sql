-- Keep the normalized previews out of event replay and the model's transcript.
CREATE TABLE chat_files (
  message_seq bigint PRIMARY KEY REFERENCES task_events (seq) ON DELETE CASCADE,
  files jsonb NOT NULL
);
