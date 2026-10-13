-- PostgreSQL official image runs this only when initializing an EMPTY data volume.
-- psql reads the app secret internally; the password is not a shell command argument.
\set app_password `cat /run/secrets/database_password`
CREATE ROLE trade_kit LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE trade_kit OWNER TO trade_kit;
\connect trade_kit
ALTER SCHEMA public OWNER TO trade_kit;
