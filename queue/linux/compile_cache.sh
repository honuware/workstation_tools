#!/bin/bash
# Sourced by the Linux gates that compile C++ (app_gate.sh, with_cache.sh). With a volume at /ccache, every
# compiler call goes through ccache, so a file one slot has compiled is copied, not compiled
# again, by the next one on this machine: a changed honuware header had every slot rebuild
# 1,875 files, 35 to 60 minutes each (12/20 to 12/22). ccache compares the source and all it
# includes, the flags and the compiler, so a changed file is always compiled. Without the volume,
# or when ccache can't be fetched, the gate compiles as before. On 12/22 a whole build into an empty
# folder took 918 s, and 15 s with the cache filled; one build is about 170 MB of it.
#   GATE_COMPILE_CACHE=0  leaves it off for one run
CCACHE_ROOT=${CCACHE_ROOT:-/ccache}   # the volume; a test points it at a folder
CCACHE_VERSION=4.14.4
CCACHE_SHA256=fd8e69ccb112308b60e4d2af96dab4f862f92118d115a10510bd6bfd8f52285b

# A program that runs: another gate may be fetching it at the same moment, so it's put in place by a rename.
fetch_ccache() {
  local name="ccache-$CCACHE_VERSION-linux-x86_64-musl-static" work
  work=$(mktemp -d "$CCACHE_ROOT/fetch.XXXXXX") || return 1
  if curl -fsSL --retry 3 --max-time 120 -o "$work/ccache.tar.xz" "https://github.com/ccache/ccache/releases/download/v$CCACHE_VERSION/$name.tar.xz" \
    && echo "$CCACHE_SHA256  $work/ccache.tar.xz" | sha256sum -c --quiet - \
    && tar -xJf "$work/ccache.tar.xz" -C "$work" \
    && mkdir -p "$CCACHE_ROOT/bin" && mv -f "$(find "$work" -type f -name ccache | head -n 1)" "$1"; then
    rm -rf "$work"
  else
    rm -rf "$work"; return 1
  fi
}

use_compile_cache() {
  local program="$CCACHE_ROOT/bin/ccache-$CCACHE_VERSION" build="${BUILD_DIR:-/build}" launcher file name
  if [ "${GATE_COMPILE_CACHE:-1}" = 0 ] || [ ! -d "$CCACHE_ROOT" ]; then echo "COMPILE CACHE off"; return 0; fi
  if [ ! -x "$program" ] && ! fetch_ccache "$program"; then echo "COMPILE CACHE off: ccache couldn't be fetched"; return 0; fi
  if ! "$program" --version > /dev/null 2>&1; then echo "COMPILE CACHE off: ccache doesn't run here"; return 0; fi
  export CCACHE_DIR="$CCACHE_ROOT/cache" CCACHE_MAXSIZE="${CCACHE_MAXSIZE:-10G}" CCACHE_COMPILERCHECK=content CCACHE_STATSLOG=/tmp/ccache.stats
  # The build tree remembers its launcher, and is also built in by containers without this volume: so the launcher
  # lives in the tree, and calls the compiler itself when the cache isn't there.
  launcher="$build/.compile_launcher"
  mkdir -p "$build" && printf '#!/bin/sh\n[ -n "$CCACHE_DIR" ] && [ -x %s ] && exec %s "$@"\nexec "$@"\n' "$program" "$program" > "$launcher.$$" \
    && chmod +x "$launcher.$$" && mv -f "$launcher.$$" "$launcher"
  # CMake reads these at a tree's first configure only; a tree made before the cache gets them in its CMakeCache.txt.
  export CMAKE_C_COMPILER_LAUNCHER="$launcher" CMAKE_CXX_COMPILER_LAUNCHER="$launcher"
  file="$build/CMakeCache.txt"
  if [ -f "$file" ]; then
    # Changed in place: CMake writes a comment over each entry, and one left without its entry is a parse error that
    # fails the configure (12/22, the third gate of a tree). The first line takes out the ones left that way.
    awk '/^\/\// { c = c $0 "\n"; next } !/^$/ { printf "%s", c } { c = ""; print }' "$file" > "$file.$$" && cat "$file.$$" > "$file"; rm -f "$file.$$"
    for name in CMAKE_C_COMPILER_LAUNCHER CMAKE_CXX_COMPILER_LAUNCHER; do
      if grep -q "^$name:" "$file"; then sed -i "s|^$name:.*|$name:STRING=$launcher|" "$file"
      else printf '%s:STRING=%s\n' "$name" "$launcher" >> "$file"; fi
    done
  fi
  COMPILE_CACHE_PROGRAM="$program"
  echo "COMPILE CACHE on"
}

# What this run took from the cache, for the log.
compile_cache_line() {
  [ -n "$COMPILE_CACHE_PROGRAM" ] && [ -s /tmp/ccache.stats ] || return 0
  "$COMPILE_CACHE_PROGRAM" --show-log-stats 2>/dev/null | awk '/Hits:/ && !n++ { print "COMPILE CACHE hits " $2 " of " $4 }'
}
