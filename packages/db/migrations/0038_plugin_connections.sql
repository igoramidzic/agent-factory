-- A pending reconnect leaves the previous encrypted grant usable until consent.
CREATE TABLE plugin_connections (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plugin text NOT NULL,
  sealed text,
  state_hash text UNIQUE,
  state_expires_at timestamptz,
  PRIMARY KEY (user_id, plugin),
  CHECK ((state_hash IS NULL) = (state_expires_at IS NULL))
);
