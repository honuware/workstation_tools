#!/bin/bash
# `wst dev <app> build` (plan 6e.4): every program in one configure, with the app's own
# server/docker/build_common.sh, so it builds exactly as the gates and CI do.
#   bash /tools/build.sh <build function> <target>...
# A build stopped part-way through linking leaves a half-written program that make thinks is up
# to date; the marker says the last build on this volume didn't finish, so those are relinked.
cd /src || exit 1
function_name="$1"
shift
if [ -f /build/.dev_build_running ]; then
  echo "The last build on this volume was stopped part-way; relinking its programs."
  for t in "$@"; do find /build -name "$t" -type f -delete; done
fi
touch /build/.dev_build_running
if [ -f /queue/compile_cache.sh ]; then . /queue/compile_cache.sh; use_compile_cache; fi
. docker/build_common.sh
"$function_name" "$@"
code=$?
type compile_cache_line > /dev/null 2>&1 && compile_cache_line
if [ $code -eq 0 ]; then
  rm -f /build/.dev_build_running
  echo "BUILT $*"
fi
exit $code
