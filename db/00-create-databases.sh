#!/bin/sh
# =============================================================================
# SmartTrip AI - PostgreSQL bootstrap (database-per-service)
#
# Executed once by the postgres image on first start (empty data volume), as the
# superuser. One PostgreSQL server, two isolated databases with their own roles:
#
#   booking_db  <- booking_user  (booking-service: hotels, user_wallets, bookings)
#   ai_db       <- ai_user       (ai-service: pgvector document_chunks, processed_events)
#
# Neither role can connect to the other database (CONNECT revoked from PUBLIC), so
# a service can only reach another service's data through its API or an event.
# In production each database would typically live on its own server / managed instance.
# =============================================================================
set -eu

: "${BOOKING_DB_NAME:=booking_db}"
: "${BOOKING_DB_USER:=booking_user}"
: "${BOOKING_DB_PASSWORD:=booking_pass}"
: "${AI_DB_NAME:=ai_db}"
: "${AI_DB_USER:=ai_user}"
: "${AI_DB_PASSWORD:=ai_pass}"
BOOKING_SCHEMA_FILE="${BOOKING_SCHEMA_FILE:-/opt/smarttrip/booking-init.sql}"

echo "smarttrip: creating databases ${BOOKING_DB_NAME} and ${AI_DB_NAME}"

# psql variables (:'x' literals, :"x" identifiers) keep passwords and names safely quoted.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
     -v booking_db="$BOOKING_DB_NAME" -v booking_user="$BOOKING_DB_USER" -v booking_pw="$BOOKING_DB_PASSWORD" \
     -v ai_db="$AI_DB_NAME" -v ai_user="$AI_DB_USER" -v ai_pw="$AI_DB_PASSWORD" <<'EOSQL'
CREATE ROLE :"booking_user" LOGIN PASSWORD :'booking_pw';
CREATE ROLE :"ai_user"      LOGIN PASSWORD :'ai_pw';

CREATE DATABASE :"booking_db" OWNER :"booking_user";
CREATE DATABASE :"ai_db"      OWNER :"ai_user";

REVOKE ALL ON DATABASE :"booking_db" FROM PUBLIC;
REVOKE ALL ON DATABASE :"ai_db"      FROM PUBLIC;
GRANT  CONNECT, TEMPORARY ON DATABASE :"booking_db" TO :"booking_user";
GRANT  CONNECT, TEMPORARY ON DATABASE :"ai_db"      TO :"ai_user";
EOSQL

# pgvector needs a superuser to install; ai-service's own CREATE EXTENSION IF NOT EXISTS is then a no-op.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$AI_DB_NAME" \
     -c 'CREATE EXTENSION IF NOT EXISTS vector;'

# booking-service schema + seed data, created AS booking_user so it owns its tables.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$BOOKING_DB_NAME" \
     -v booking_user="$BOOKING_DB_USER" <<EOSQL
SET ROLE :"booking_user";
\i ${BOOKING_SCHEMA_FILE}
EOSQL

echo "smarttrip: databases ready"
