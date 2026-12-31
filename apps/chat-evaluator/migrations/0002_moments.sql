-- What happens in a test chat, one thing after the other, so that a page can show it while it goes on.
-- Chats from before this have none.
CREATE TABLE moments (
  trial_id uuid NOT NULL REFERENCES trials(id) ON DELETE CASCADE,
  id text NOT NULL,
  -- Of two that began at the same time, the one that was seen first comes first.
  position bigint GENERATED ALWAYS AS IDENTITY,
  -- When it began, in milliseconds since 1970.
  at double precision NOT NULL,
  -- Changes while the moment goes on.
  moment jsonb NOT NULL,
  PRIMARY KEY (trial_id, id)
);
