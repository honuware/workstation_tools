#!/bin/bash
# Builds an app's test program and runs the whole suite split over GATE_SHARDS copies at once,
# each on its own in-memory Postgres (test_databases.sh). On 12/15 knottyyoga's 6,477 tests took
# 290 s in one copy and 36 s in eight. Run by app_gate.sh, with its environment, and:
#   GATE_TEST_DATABASES  the container with the databases
#   GATE_SHARDS          how many copies (default 8)
#   GATE_FLOOR           fewer tests than this fails: tests that stopped linking vanish silently
#   GATE_TOGETHER        optional gtest filter: tests that run together, in order, in a copy of
#                        their own, because one of them needs what an earlier one did
# Prints each copy's output in turn, then one summary in gtest's own words, which the queue reads.
set -uo pipefail
shards=${GATE_SHARDS:-8}
. docker/build_common.sh
( "$GATE_BUILD_FUNCTION" "$GATE_TESTS" ) || exit 1
bin=$(find /build -name "$GATE_TESTS" -type f -perm -u+x | head -n 1)
[ -n "$bin" ] || { echo "ERROR: $GATE_TESTS not found under /build" >&2; exit 1; }
# The tests read certs/cacert.pem from where they run: the build folder.
cd /build || exit 1
out=/tmp/split; rm -rf "$out"; mkdir -p "$out"

for i in $(seq 0 $((shards - 1))); do
  for try in $(seq 1 60); do
    (exec 3<> "/dev/tcp/$GATE_TEST_DATABASES/$((5432 + i))") 2> /dev/null && break
    [ "$try" = 60 ] && { echo "ERROR: $GATE_TEST_DATABASES doesn't answer on port $((5432 + i))" >&2; exit 1; }
    sleep 1
  done
done

# run <name> <database port> <gtest arguments...>
run() {
  local name=$1 port=$2; shift 2
  HONUWARE_DB_HOST="$GATE_TEST_DATABASES" HONUWARE_DB_PORT="$port" "$bin" "$@" > "$out/$name.log" 2>&1
  echo $? > "$out/$name.exit"
}
rest=()
[ -n "${GATE_TOGETHER:-}" ] && rest=("--gtest_filter=-$GATE_TOGETHER")
echo "Running $GATE_TESTS in $shards parts at once."
for i in $(seq 0 $((shards - 1))); do
  GTEST_TOTAL_SHARDS=$shards GTEST_SHARD_INDEX=$i run "part-$i" $((5432 + i)) "${rest[@]}" &
done
wait
[ -n "${GATE_TOGETHER:-}" ] && run together 5432 "--gtest_filter=$GATE_TOGETHER"

failed=0; asked=0; ran=0; passed=0; names=""
for log in "$out"/*.log; do
  name=$(basename "$log" .log); code=$(cat "$out/$name.exit")
  # gtest's closing lines are said once, for the whole run, below.
  echo "---- $name (exit $code)"; grep -vE '^\[==========\] [0-9]+ tests? from|^\[  PASSED  \]|^\[  FAILED  \] [0-9]+ tests?, listed' "$log"
  asked=$((asked + $(sed -n 's/^\[==========\] Running \([0-9]*\) test.*/\1/p' "$log" | head -n 1 | grep . || echo 0)))
  ran=$((ran + $(sed -n 's/^\[==========\] \([0-9]*\) tests\{0,1\} from .* ran\..*/\1/p' "$log" | tail -n 1 | grep . || echo 0)))
  passed=$((passed + $(sed -n 's/^\[  PASSED  \] \([0-9]*\) test.*/\1/p' "$log" | tail -n 1 | grep . || echo 0)))
  names+=$(sed -n 's/^\[  FAILED  \] \([A-Za-z_][A-Za-z0-9_/.]*\)\(, where .*\)\{0,1\}$/\1/p' "$log" | sort -u; echo x)
  names=${names%x}
  if [ "$code" != 0 ]; then
    failed=1
    grep -qE '^\[==========\] [0-9]+ tests? from .* ran\.' "$log" || echo "ERROR: $name stopped before its tests finished (exit $code)."
  fi
done
echo "[==========] $ran tests from 1 test suites ran."
echo "[  PASSED  ] $passed tests."
if [ -n "$names" ]; then
  echo "[  FAILED  ] $(printf '%s' "$names" | grep -c .) tests, listed below:"
  printf '%s' "$names" | sed 's/^/[  FAILED  ] /'
fi
if [ "$ran" -ne "$asked" ]; then echo "ERROR: $asked tests started, $ran finished." >&2; failed=1; fi
if [ "$ran" -lt "${GATE_FLOOR:-1}" ]; then echo "ERROR: only $ran tests ran, expected at least ${GATE_FLOOR:-1}: the suite didn't fully link." >&2; failed=1; fi
echo "tests executed: $ran (floor: ${GATE_FLOOR:-none})"
exit $failed
