#!/bin/bash
# with_cache.sh <script> [arguments]: runs a repo's own build script with the compile cache on
# (compile_cache.sh), for a gate that doesn't go through app_gate.sh: honuware's.
. "$(dirname "$0")/compile_cache.sh"
use_compile_cache
bash "$@"
code=$?
compile_cache_line
exit $code
