-- What people start in the admin app is called an evaluation now. Its rows stay as they are.
ALTER TABLE experiments RENAME TO evaluations;
ALTER TABLE evaluations RENAME CONSTRAINT experiments_pkey TO evaluations_pkey;
ALTER TABLE evaluations RENAME CONSTRAINT experiments_kind_check TO evaluations_kind_check;
ALTER TABLE evaluations
  RENAME CONSTRAINT experiments_stopped_because_check TO evaluations_stopped_because_check;

ALTER TABLE trials RENAME COLUMN experiment_id TO evaluation_id;
ALTER TABLE trials RENAME CONSTRAINT trials_experiment_id_fkey TO trials_evaluation_id_fkey;
ALTER TABLE trials
  RENAME CONSTRAINT trials_experiment_id_position_key TO trials_evaluation_id_position_key;

ALTER TABLE settings RENAME COLUMN experiments TO evaluations;
