#!/bin/bash
# An app's Linux gate (knottyyoga or CommunityFinder), run by gate.ps1 in the app's build
# image, with the app's server/ folder at /src and its build volume at /build.
#   GATE_BUILD_FUNCTION  knotty_yoga_build or cf_build (from docker/build_common.sh)
#   GATE_TESTS           the test program's name
#   GATE_PROGRAMS        the programs to build after the tests
#   GATE_TEST_DATABASES  optional: the container running test_databases.sh. With it, a full run
#                        is split over GATE_SHARDS test programs at once (split_tests.sh),
#                        and a filtered one uses the first of its databases
#   HONUWARE_DB_HOST     optional: this gate's own Postgres. The queue starts one for a gate
#                        that names none (gatedefs.ts), so no two gates share a test database
# Each step prints "STEP <name> exit=<code>", and every step runs even when one before it
# failed, so a failing test never hides a program that doesn't build. A filtered run (arguments
# for the test program) is a quick look at a few tests and passes nothing: it builds no programs.
cd /src
failed=0

# A gate stopped part-way through linking leaves a half-written program that make thinks
# is up to date. The marker says the last gate on this volume didn't finish.
if [ -f /build/.gate_running ]; then
  echo "The last gate on this volume was stopped part-way; relinking its programs."
  for t in "$GATE_TESTS" $GATE_PROGRAMS; do find /build -name "$t" -type f -delete; done
fi
touch /build/.gate_running

# What another slot on this machine has compiled is copied, not compiled again.
if [ -f /tools/compile_cache.sh ]; then . /tools/compile_cache.sh; use_compile_cache; fi

# The test program drops and makes its database by a fixed name, so it never runs in the
# Postgres every gate can reach: a filtered run uses the gate's own too (12/23: two slots'
# gates stopped each other with "database is being accessed by other users").
[ -n "$GATE_TEST_DATABASES" ] && export HONUWARE_DB_HOST="$GATE_TEST_DATABASES"
. "$(dirname "$0")/wait_for_database.sh"
if [ -n "$GATE_TEST_DATABASES" ] && [ $# -eq 0 ]; then
  bash /tools/split_tests.sh
else
  wait_for_database && bash docker/build_and_test.sh "$@"
fi
code=$?
echo "STEP tests exit=$code"
[ $code -ne 0 ] && failed=1

. docker/build_common.sh
[ $# -gt 0 ] && GATE_PROGRAMS=
for t in $GATE_PROGRAMS; do
  "$GATE_BUILD_FUNCTION" "$t" > "/tmp/build_$t.log" 2>&1
  code=$?
  echo "STEP $t exit=$code"
  if [ $code -ne 0 ]; then failed=1; tail -n 40 "/tmp/build_$t.log"; fi
done

type compile_cache_line > /dev/null 2>&1 && compile_cache_line
if [ -n "$HONUWARE_SRC_DIR" ]; then
  echo "HONUWARE local $HONUWARE_SRC_DIR"
else
  for d in $(find /build -maxdepth 3 -type d -name honuware-src); do
    echo "HONUWARE pinned $(git -C "$d" rev-parse --short HEAD)"
  done
fi
rm -f /build/.gate_running
exit $failed
