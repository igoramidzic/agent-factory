-- Private normalized files waiting for a message. Claiming a file removes it
-- in the transaction that writes the message and its permanent preview.
CREATE TABLE chat_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file jsonb NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '1 hour'
);
CREATE INDEX chat_uploads_requester ON chat_uploads(requester_id);
CREATE INDEX chat_uploads_expiry ON chat_uploads(expires_at);
