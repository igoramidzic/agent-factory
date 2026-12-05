-- Transcripts are replayed to the model as they were written. jsonb reorders object
-- keys, so tool call inputs came back in a different order and the provider's
-- prompt cache missed from the first changed byte. json keeps the text as stored.
ALTER TABLE task_transcripts ALTER COLUMN messages TYPE json USING messages::json;
