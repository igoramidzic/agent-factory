-- Human GitLab actions are independent of private coding and model turns.
-- An inserted intent fences the external write, including across a crash.
CREATE TABLE discussion_actions (
  requester_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  scope jsonb NOT NULL,
  pin jsonb NOT NULL,
  thread text NOT NULL,
  version text NOT NULL,
  action text NOT NULL CHECK (action IN ('reply','resolve','reopen')),
  reply_digest text,
  existing_notes jsonb NOT NULL,
  status text NOT NULL DEFAULT 'uncertain' CHECK (status IN ('uncertain','confirmed','rejected')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(requester_id,request_id)
);
CREATE UNIQUE INDEX pending_discussion_action ON discussion_actions(requester_id,scope,thread)
  WHERE status='uncertain';
-- Absolute state changes can cycle back to an identical visible version.
-- Only a new comment must never be duplicated for the same version.
CREATE UNIQUE INDEX sent_discussion_reply ON discussion_actions(requester_id,scope,thread,version)
  WHERE action='reply' AND status<>'rejected';
