-- Post-bootstrap pg-boss verification.
-- Requires the registered file-maintenance schedule and terminal ACL state.

\set ON_ERROR_STOP on
\set pgboss_verification_phase post
\ir 11-pgboss-installation-verification.sql
