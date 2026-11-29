-- Read-only terminal-state check for one acceptance maintenance job.
-- Run after the Worker is started:
--   psql ... -v job_id=<uuid> -f 12-pgboss-schedule-consumption-check.sql

\set ON_ERROR_STOP on

SELECT set_config('elevator.pgboss_job_id', :'job_id', false);

SELECT
  id,
  name,
  state,
  created_on,
  started_on,
  completed_on
FROM pgboss.job
WHERE id = current_setting('elevator.pgboss_job_id')::uuid
  AND name = 'file-maintenance';

DO $verify$
DECLARE
  v_state text;
  v_completed timestamptz;
BEGIN
  SELECT state, completed_on
  INTO v_state, v_completed
  FROM pgboss.job
  WHERE id = current_setting('elevator.pgboss_job_id')::uuid
    AND name = 'file-maintenance';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'maintenance acceptance job is missing'
      USING ERRCODE = '55000';
  END IF;
  IF v_state <> 'completed' OR v_completed IS NULL THEN
    RAISE EXCEPTION
      'maintenance acceptance job is not completed: state=%',
      v_state USING ERRCODE = '55000';
  END IF;
END;
$verify$;
