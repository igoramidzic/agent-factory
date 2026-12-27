-- Which repositories are reviewed, in one row. The service writes what its settings name. The admin app
-- writes what somebody picked there, and that counts instead. Null: nobody picked anything.
CREATE TABLE choice (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  -- {"gitlab": {"names": [], "except": []}, "github": {"names": [], "except": []}}
  settings jsonb,
  chosen jsonb,
  chosen_by text,
  chosen_at timestamptz
);
INSERT INTO choice DEFAULT VALUES;

-- When it was no longer to be watched. Its reviews stay.
ALTER TABLE scopes ADD COLUMN dropped_at timestamptz;
