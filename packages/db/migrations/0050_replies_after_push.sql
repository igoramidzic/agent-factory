-- A reply that tells of a change holds the draft with that change here, until it is pushed.
ALTER TABLE plugin_actions ADD COLUMN IF NOT EXISTS awaits uuid;
