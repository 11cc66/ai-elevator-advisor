-- Pre-bootstrap pg-boss verification.
-- Accepts an empty schema or an existing queue installation. Schedule is not
-- required before bootstrap.

\set ON_ERROR_STOP on
\set pgboss_verification_phase pre
\ir 11-pgboss-installation-verification.sql
