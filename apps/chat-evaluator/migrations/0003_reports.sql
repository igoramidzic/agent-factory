-- What evaluations came to, as it was when somebody saved it. A report has all of its numbers in it, so
-- it says the same whatever happens to its evaluations.
CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Empty: it goes by what it says.
  name text NOT NULL DEFAULT '',
  -- Those that it is about. They can be gone, so nothing holds on to them.
  evaluations uuid[] NOT NULL CHECK (cardinality(evaluations) BETWEEN 1 AND 4),
  -- How the content is laid out, for whoever changes that and still has to read what is here.
  format integer NOT NULL,
  -- Not jsonb, which would put what is in it into another order.
  content json NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_newest ON reports(created_at DESC, id);

-- Somebody decided by what a report says. So it stays, and stays as it is.
CREATE FUNCTION keep_report() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A saved report can be neither changed nor deleted.';
END $$;
CREATE TRIGGER reports_stay BEFORE UPDATE OR DELETE ON reports
  FOR EACH ROW EXECUTE FUNCTION keep_report();
CREATE TRIGGER reports_stay_all BEFORE TRUNCATE ON reports
  FOR EACH STATEMENT EXECUTE FUNCTION keep_report();

-- A hash of all files that the chats ran on. The commit alone does not tell what was not committed
-- yet, and most commits change something else. Null: it is from before this, or there was no git.
ALTER TABLE evaluations ADD COLUMN code text;
