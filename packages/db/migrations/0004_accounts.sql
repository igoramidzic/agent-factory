-- Self-service: a person signs in with their source-control account and connects
-- their own repositories, instead of an operator listing them in the catalog file.

-- The person's account at a provider. `subject` is the provider's immutable id;
-- `credentials` is their token, encrypted by the API (the database never sees it
-- in the clear), used only to read which repositories they have given the factory.
CREATE TABLE scm_accounts (
  provider        text NOT NULL,
  subject         text NOT NULL,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  login           text NOT NULL,
  credentials     text,
  repos_synced_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject)
);
CREATE UNIQUE INDEX scm_accounts_user_key ON scm_accounts (user_id, provider);

-- A workspace is a TLA that belongs to one person: only they can use it, and the
-- catalog file does not manage it. Its key is their login, not three letters.
ALTER TABLE tlas ADD COLUMN owner_user_id uuid REFERENCES users (id) ON DELETE CASCADE;
CREATE UNIQUE INDEX tlas_owner_key ON tlas (owner_user_id) WHERE owner_user_id IS NOT NULL;
ALTER TABLE tlas DROP CONSTRAINT tlas_key_check;
ALTER TABLE tlas ADD CONSTRAINT tlas_key_check
  CHECK (key ~ '^[A-Z]{3}$' OR owner_user_id IS NOT NULL);
