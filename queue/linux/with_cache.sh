#!/bin/bash
# with_cache.sh <script> [arguments]: runs a repo's own build script with the compile cache on
# (compile_cache.sh), for a gate that doesn't go through app_gate.sh: honuware's.
. "$(dirname "$0")/compile_cache.sh"
use_compile_cache
# Its tests run in the gate's own Postgres, once that answers (wait_for_database.sh).
. "$(dirname "$0")/wait_for_database.sh"
wait_for_database && bash "$@"
code=$?
compile_cache_line
exit $code
