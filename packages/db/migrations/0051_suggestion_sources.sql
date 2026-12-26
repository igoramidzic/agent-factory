-- The comments and failed checks a suggestion is about, as they were when it was found. A chat
-- that takes it on shows them at once, before the request is read again.
ALTER TABLE request_suggestions ADD COLUMN IF NOT EXISTS sources jsonb NOT NULL DEFAULT '[]';
