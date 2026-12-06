#!/bin/bash
# Create the backend test database (idempotent) in any Postgres.
#
# By default it targets the compose-managed Postgres on host port 5433
# (mapped 5433->5432; local 5432 is a separate Astromedia cluster).
# Override with PG* vars if your setup differs. Must be run when the
# compose Postgres is up.
set -euo pipefail

DB_USER="${PGUSER:-commuteng}"
DB_PASS="${PGPASSWORD:-commuteng_dev}"
DB_HOST="${PGHOST:-localhost}"
DB_PORT="${PGPORT:-5433}"
TEST_DB="${TEST_DB_NAME:-commute_ng_test}"

# If running under compose, exec into the container so no host psql is needed.
if docker compose exec -T postgres true 2>/dev/null; then
  echo "Using compose Postgres container..."
  EXISTS=$(docker compose exec -T postgres psql -U "$DB_USER" -d postgres -tAc \
    "SELECT 1 FROM pg_database WHERE datname='${TEST_DB}'")
  if [ "${EXISTS:-}" = "1" ]; then
    echo "Test DB '${TEST_DB}' already exists."
  else
    docker compose exec -T postgres psql -U "$DB_USER" -d postgres -c \
      "CREATE DATABASE ${TEST_DB};"
    echo "Created test DB '${TEST_DB}'."
  fi
  exit 0
fi

# Fallback: direct psql on the host.
if ! command -v psql >/dev/null 2>&1; then
  echo "psql not found and compose Postgres is not running." >&2
  echo "Start the stack: docker compose up -d postgres" >&2
  exit 1
fi

export PGPASSWORD="$DB_PASS"
if psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d postgres -tAc \
  "SELECT 1 FROM pg_database WHERE datname='${TEST_DB}'" | grep -q 1; then
  echo "Test DB '${TEST_DB}' already exists."
else
  psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d postgres -c \
    "CREATE DATABASE ${TEST_DB};"
  echo "Created test DB '${TEST_DB}'."
fi
