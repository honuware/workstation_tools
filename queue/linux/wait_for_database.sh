#!/bin/bash
# wait_for_database: for a gate with a Postgres of its own (HONUWARE_DB_HOST, set by the queue:
# core/src/gatedefs.ts, "its own test database"). That server is started a moment before the
# gate, and a test program that starts sooner than it finds nothing to connect to. Waits until
# it answers, GATE_DATABASE_WAIT seconds at most (default 60). Without HONUWARE_DB_HOST there
# is nothing to wait for: the tests use the Postgres that is always running.
wait_for_database() {
  [ -n "${HONUWARE_DB_HOST:-}" ] || return 0
  local port=${HONUWARE_DB_PORT:-5432} try
  for try in $(seq 1 "${GATE_DATABASE_WAIT:-60}"); do
    (exec 3<> "/dev/tcp/$HONUWARE_DB_HOST/$port") 2> /dev/null && return 0
    sleep 1
  done
  echo "ERROR: this gate's own database, $HONUWARE_DB_HOST, doesn't answer on port $port" >&2
  return 1
}
