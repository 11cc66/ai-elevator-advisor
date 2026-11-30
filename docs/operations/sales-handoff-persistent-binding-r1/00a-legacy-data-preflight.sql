-- Read-only Phase 3.5 legacy-data preflight.
-- Run before any migration after ordinal 8.
-- The approved P1-3 path currently supports an empty file history only.

\set ON_ERROR_STOP on

SELECT set_config(
  'sales_upgrade.expected_database',
  :'expected_database',
  false
);

DO $legacy_data_preflight$
DECLARE
  v_files bigint;
  v_versions bigint;
  v_intents bigint;
  v_extractions bigint;
BEGIN
  IF current_database() IS DISTINCT FROM
       current_setting('sales_upgrade.expected_database') THEN
    RAISE EXCEPTION 'database identity mismatch' USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.file') IS NULL
     OR to_regclass('public.file_version') IS NULL
     OR to_regclass('public.file_upload_intent') IS NULL
     OR to_regclass('public.file_extraction') IS NULL THEN
    RAISE EXCEPTION
      'Phase 3.5 file tables are incomplete; preflight must run after migration 8'
      USING ERRCODE = '42P01';
  END IF;

  SELECT count(*) INTO v_files FROM public.file;
  SELECT count(*) INTO v_versions FROM public.file_version;
  SELECT count(*) INTO v_intents FROM public.file_upload_intent;
  SELECT count(*) INTO v_extractions FROM public.file_extraction;

  IF v_files <> 0
     OR v_versions <> 0
     OR v_intents <> 0
     OR v_extractions <> 0 THEN
    RAISE EXCEPTION
      'legacy file history requires an approved Intent/FileVersion backfill; files=%, versions=%, intents=%, extractions=%',
      v_files, v_versions, v_intents, v_extractions
      USING ERRCODE = '23514';
  END IF;
END;
$legacy_data_preflight$;

SELECT current_database() AS database_name,
       (SELECT count(*) FROM public.file) AS files,
       (SELECT count(*) FROM public.file_version) AS versions,
       (SELECT count(*) FROM public.file_upload_intent) AS upload_intents,
       (SELECT count(*) FROM public.file_extraction) AS extractions;
