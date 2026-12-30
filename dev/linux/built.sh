#!/bin/bash
# Whether a build volume (at /build) still holds the programs built from one exact source, so a slot
# whose code hasn't changed needn't wait in the build queue for a build with nothing to do.
#   bash /tools/built.sh stamp <key> <program>...   after a build: writes down what is there
#   bash /tools/built.sh check <key> <program>...   prints "STILL-BUILT <key>" when nothing has built there since
# Any other build on the volume (a gate, a replay of an older commit) configures again, which writes its
# build files anew, or relinks a program: either one ends the stamp. So does a build that is running or was stopped.
action="$1"
key="$2"
shift 2
stamp=/build/.slot_built
now() {
  echo "$key"
  local found=0
  for f in /build/CMakeCache.txt /build/Makefile /build/build.ninja; do
    [ -f "$f" ] && { stat -c '%n %s %y' "$f"; found=1; }
  done
  [ $found -eq 1 ] || return 1
  for program in "$@"; do
    # The same search as run.sh, so it's the program that would run.
    local bin
    bin=$(find /build -name "$program" -type f -perm -u+x -not -path '*/CMakeFiles/*' 2>/dev/null | head -n 1)
    [ -n "$bin" ] || return 1
    stat -c '%n %s %y' "$bin"
  done
}
[ -n "$key" ] && [ $# -gt 0 ] || exit 2
if [ -f /build/.gate_running ] || [ -f /build/.dev_build_running ]; then exit 1; fi
state=$(now "$@") || exit 1
case "$action" in
  stamp) printf '%s\n' "$state" > "$stamp" ;;
  check) [ -f "$stamp" ] && [ "$state" = "$(cat "$stamp")" ] && echo "STILL-BUILT $key" ;;
  *) exit 2 ;;
esac
