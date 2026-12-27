-- The reaction on the request itself that this service gave and not yet took away. One that its
-- account gave by hand is not in here, so nothing takes that away.
ALTER TABLE reviews ADD COLUMN progress text
  CHECK (progress IN ('reviewing', 'done', 'failed'));
