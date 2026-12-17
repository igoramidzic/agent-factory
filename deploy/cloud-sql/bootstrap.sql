-- Once, as database owner on a new, dedicated codi_boxes database.
-- psql -X -v ON_ERROR_STOP=1 -v app_schema=... -v migrator=... -v runtime=... -f bootstrap.sql
BEGIN;
-- Abort before changing privileges if connected to the wrong database.
DO $$
BEGIN
  IF current_database() <> 'codi_boxes' THEN
    RAISE EXCEPTION 'Expected codi_boxes';
  END IF;
END $$;
CREATE SCHEMA :"app_schema";
REVOKE ALL ON DATABASE codi_boxes FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA :"app_schema" FROM PUBLIC;
GRANT CONNECT ON DATABASE codi_boxes TO :"migrator", :"runtime";
GRANT USAGE, CREATE ON SCHEMA :"app_schema" TO :"migrator";
GRANT USAGE ON SCHEMA :"app_schema" TO :"runtime";
COMMIT;
