-- Whether each test chat is held `tries` times, also when it passes at once.
ALTER TABLE runs ADD COLUMN every_try boolean NOT NULL DEFAULT false;
