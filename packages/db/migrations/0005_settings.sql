-- Values the factory makes for itself and has to find again after a restart.
CREATE TABLE factory_settings (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
