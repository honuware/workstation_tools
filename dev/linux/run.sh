#!/bin/bash
# Runs one of an app's programs from its build volume (mounted at /build), from the program's own
# folder (the database helper reads img/ beside itself, the server certs/ beside itself), with the
# rest of the arguments. Used by `wst dev` (plan 6e.4) and the slots' servers (6e.3).
#   bash /tools/run.sh knottyyoga_database_helper --recreate_database
program="$1"
shift
bin=$(find /build -name "$program" -type f -perm -u+x -not -path '*/CMakeFiles/*' 2>/dev/null | head -n 1)
if [ -z "$bin" ]; then
  echo "ERROR: $program isn't built in this volume. Build it first (wst dev <app> build, or the slot's Linux gate)." >&2
  exit 127
fi
cd "$(dirname "$bin")" || exit 1
exec "$bin" "$@"
