#!/bin/bash
# GATE_SHARDS (default 8) throwaway Postgres servers in one postgres:13.1 container, on ports
# 5432 and up: one for each part of a split test run (split_tests.sh). Each keeps its data in
# memory (the container's --tmpfs /data) and writes nothing safely to disk: it lives for one gate.
# A test program drops and makes its database by a fixed name, so parts can't share a server.
for i in $(seq 0 $((${GATE_SHARDS:-8} - 1))); do
  mkdir -p "/data/$i"
  PGPORT=$((5432 + i)) PGDATA="/data/$i" docker-entrypoint.sh postgres -p $((5432 + i)) \
    -c fsync=off -c synchronous_commit=off -c full_page_writes=off &
done
# Gone after 2 hours, the longest a gate may run, in case the gate that started it was stopped.
trap 'kill $(jobs -p)' TERM INT EXIT
sleep 7200 &
wait $!
