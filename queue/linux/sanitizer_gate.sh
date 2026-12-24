#!/bin/bash
# A sanitizer gate (plan 6b.5 Sanitizers, 6d.1 libFuzzer), run by gate.ps1 in the sanitizer
# image (sanitizer.Dockerfile) with the repo at /src and the gate's own build volume at /build.
#
# Builds the C++ tests with clang, AddressSanitizer and UndefinedBehaviorSanitizer, and runs
# them. For honuware it also builds the libFuzzer targets (components/testing/fuzz) and runs
# each for GATE_FUZZ_SECONDS.
#   GATE_PROJECT       honuware or knottyyoga
#   GATE_FUZZ_SECONDS  how long each fuzzer runs (default 60; 0 skips them)
#   HONUWARE_SRC_DIR   knottyyoga only: a honuware checkout to build against instead of the pin
#
# Each step prints "STEP <name> exit=<code>". UBSan reports and carries on, so one run lists
# every finding: the ubsan step's exit code is how many "runtime error:" lines the tests
# printed. ASan stops a program at its first error. Leak checking is off: the test harness
# keeps its singletons (the database support, the thread pool) to the end on purpose.
# A fuzzer's crash input is kept in /build/fuzz-artifacts, its corpus in /build/fuzz-corpus.
set -uo pipefail
project=${GATE_PROJECT:?GATE_PROJECT is honuware or knottyyoga}
fuzz_seconds=${GATE_FUZZ_SECONDS:-60}
build=/build
failed=0

case "$project" in
  honuware)   source_dir=/src;                  tests=honuware_test_runner ;;
  knottyyoga) source_dir=/src/knottyyoga_server; tests=knottyyoga_tests ;;
  *) echo "Unknown GATE_PROJECT '$project'"; exit 2 ;;
esac

# --- Conan: the same packages as the gcc gates (built by gcc 14, cached in honuware-conan2) ---
conan install "$source_dir" --output-folder="$build" --lockfile="$source_dir/conan.lock" \
  --build=missing -s build_type=Release -s compiler.cppstd=17 \
  -c tools.cmake.cmaketoolchain:user_presets='' > /tmp/conan.log 2>&1
code=$?
echo "STEP conan exit=$code"
if [ $code -ne 0 ]; then tail -n 40 /tmp/conan.log; exit 1; fi
toolchain=$(find "$build" -maxdepth 3 -name conan_toolchain.cmake | head -n 1)

# --- Configure with clang and the sanitizers ---
gcc_dir=$(dirname "$(gcc -print-libgcc-file-name)")
# -fsanitize-recover=address with halt_on_error=0 below: ASan reports each error
# and carries on, so one run lists them all, as UBSan does.
sanitize="-fsanitize=address,undefined -fsanitize-recover=address -fno-sanitize=vptr,function -fno-omit-frame-pointer"
extra=()
if [ "$project" = honuware ]; then
  # Coverage for libFuzzer in every library the fuzzers link, not only their own files.
  sanitize="$sanitize -fsanitize=fuzzer-no-link"
  extra+=(-DHONUWARE_BUILD_FUZZERS=ON)
fi
if [ "$project" = knottyyoga ]; then
  # Always set, so a volume last used for co-dev goes back to the pin (and the other way).
  extra+=("-DFETCHCONTENT_SOURCE_DIR_HONUWARE=${HONUWARE_SRC_DIR:-}")
fi
flags="--gcc-install-dir=$gcc_dir $sanitize"
cmake -S "$source_dir" -B "$build" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_TOOLCHAIN_FILE="$toolchain" -DCMAKE_POLICY_DEFAULT_CMP0091=NEW \
  -DCMAKE_C_COMPILER=clang-19 -DCMAKE_CXX_COMPILER=clang++-19 \
  "-DCMAKE_C_FLAGS=$flags" "-DCMAKE_CXX_FLAGS=$flags" \
  "-DCMAKE_C_FLAGS_RELEASE=-O1 -g -DNDEBUG" "-DCMAKE_CXX_FLAGS_RELEASE=-O1 -g -DNDEBUG" \
  "-DCMAKE_EXE_LINKER_FLAGS=--gcc-install-dir=$gcc_dir -fsanitize=address,undefined" \
  "${extra[@]}" > /tmp/configure.log 2>&1
code=$?
echo "STEP configure exit=$code"
if [ $code -ne 0 ]; then tail -n 60 /tmp/configure.log; exit 1; fi

# --- Build and run the tests ---
cmake --build "$build" -j"$(nproc)" --target "$tests" > /tmp/build.log 2>&1
code=$?
echo "STEP build exit=$code"
if [ $code -ne 0 ]; then grep -n -m 40 -E 'error|Error' /tmp/build.log; tail -n 40 /tmp/build.log; exit 1; fi

test_bin=$(find "$build" -name "$tests" -type f -perm -u+x | head -n 1)
cd "$(dirname "$test_bin")"
# Run where the gcc gate runs it, for the certs/ folder the HTTP client reads.
[ "$project" = knottyyoga ] && cd "$build"
export ASAN_OPTIONS=detect_leaks=0:abort_on_error=0:halt_on_error=0:symbolize=1
export UBSAN_OPTIONS=print_stacktrace=1:halt_on_error=0
# The gate's own Postgres (wait_for_database.sh) has had the whole build to start.
. /tools/wait_for_database.sh
wait_for_database && "$test_bin" --gtest_brief=1 "$@" 2>&1 | tee /tmp/tests.log
code=${PIPESTATUS[0]}
echo "STEP tests exit=$code"
[ $code -ne 0 ] && failed=1
ubsan=$(grep -c 'runtime error:' /tmp/tests.log)
echo "STEP ubsan exit=$ubsan"
if [ "$ubsan" -ne 0 ]; then
  failed=1
  grep 'runtime error:' /tmp/tests.log | sort | uniq -c | sort -rn | head -n 40
fi
asan=$(grep -c 'ERROR: AddressSanitizer' /tmp/tests.log)
echo "STEP asan exit=$asan"
if [ "$asan" -ne 0 ]; then
  failed=1
  # Each error's kind and the first frame in our own code.
  grep -A 40 'ERROR: AddressSanitizer' /tmp/tests.log \
    | grep -E 'ERROR: AddressSanitizer|#[0-9]+ .* in .* /(src|honuware)/' \
    | grep -v -E '/usr/|_deps/' | awk '/ERROR: AddressSanitizer/ { print; n = 0; next } n++ < 1' | head -n 40
fi

# --- The fuzzers (honuware) ---
if [ "$project" = honuware ] && [ "$fuzz_seconds" -gt 0 ]; then
  for name in json cookies query_string format_string; do
    target=honuware_fuzz_$name
    cmake --build "$build" -j"$(nproc)" --target "$target" > "/tmp/build_$target.log" 2>&1
    code=$?
    if [ $code -ne 0 ]; then
      echo "STEP $target exit=$code"; failed=1; tail -n 30 "/tmp/build_$target.log"; continue
    fi
    mkdir -p "$build/fuzz-corpus/$name" "$build/fuzz-artifacts"
    fuzzer=$(find "$build" -name "$target" -type f -perm -u+x | head -n 1)
    # A fuzzer stops at its first error and keeps the input that caused it.
    (cd "$build" && ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 "$fuzzer" -max_total_time="$fuzz_seconds" -max_len=4096 -timeout=10 \
        -rss_limit_mb=2048 -print_final_stats=1 \
        -artifact_prefix="$build/fuzz-artifacts/$name-" "$build/fuzz-corpus/$name") \
      > "/tmp/fuzz_$name.log" 2>&1
    code=$?
    echo "STEP $target exit=$code"
    grep -E '^(stat::number_of_executed_units|stat::new_units_added|cov:|#[0-9]+ +DONE)' "/tmp/fuzz_$name.log" | tail -n 4
    if [ $code -ne 0 ]; then
      failed=1
      grep -E -A 25 'ERROR:|fuzz check failed|deadly signal|Test unit written' "/tmp/fuzz_$name.log" | head -n 60
    fi
  done
fi

if [ "$project" = knottyyoga ]; then
  if [ -n "${HONUWARE_SRC_DIR:-}" ]; then
    echo "HONUWARE local $HONUWARE_SRC_DIR"
  else
    for d in $(find "$build" -maxdepth 3 -type d -name honuware-src); do
      echo "HONUWARE pinned $(git -C "$d" rev-parse --short HEAD)"
    done
  fi
fi
exit $failed
