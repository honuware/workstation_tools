#!/bin/bash
# hidden_names.sh <script> [arguments]: runs a repo's own gate script, then looks for the hidden names that
# Windows refuses and GCC doesn't mention. The queue puts it before the script (gatedefs.ts hiddenNames).
#
# MSVC's /W4 /WX stops at a name that hides another (C4456 to C4459). GCC's -Wshadow has the same warning, but
# says nothing when the hidden name is in an unnamed namespace, so a `second` in a test that hid the `second` at
# the top of its file passed the gate and stopped the nightly Windows build (12/26). So each source with an
# unnamed namespace is read once more by the compiler, with its own flags and nothing built, as if the names in
# it were outside: `extern "C++" {` takes the place of `namespace {`, on the same line.
#
# Only a tree built with -Wshadow is looked at (creator_studio's app): the others don't ask for it. A file is
# looked at again only once it has been compiled again, so the first run on a volume takes minutes and later ones
# seconds. Prints "STEP hidden-names exit=<code>", which the build queue reads.
BUILD=${BUILD_DIR:-/build}
SEEN="$BUILD/.hidden_names"
UNNAMED='^([[:space:]]*)namespace[[:space:]]*\{'

# One file: the folder it's compiled in, the file, what it's compiled into, the command, and where its mark goes.
look() {
  local folder=$1 file=$2 object=$3 command=$4 mark=$5 compiled said argument
  local -a given kept=()
  local whole=1
  cd "$folder" || return 1
  # Not compiled: the gate stopped before it, and says so itself.
  [ -f "$object" ] || return 0
  compiled="$(stat -c %y "$object") $CHECK"
  [ -f "$mark" ] && [ "$(cat "$mark")" = "$compiled" ] && return 0
  eval "given=($command)"
  set -- "${given[@]}"
  while [ $# -gt 0 ]; do
    argument=$1; shift
    case "$argument" in
      # What it's written to, and the list of its headers that Ninja reads: nothing is written here.
      -o|-MF|-MT) shift ;;
      -c|-MD|-W*|"$file") ;;
      *) kept+=("$argument") ;;
    esac
  done
  # Read from the pipe, so the file's own folder is named for its #include "..." lines, and its name for the messages.
  said=$({ printf '#line 1 "%s"\n' "$file"; sed -E "s/$UNNAMED/\1extern \"C++\" {/" "$file"; } \
    | LC_ALL=C "${kept[@]}" -iquote "$(dirname "$file")" -Wshadow -fsyntax-only -x c++ - 2>&1)
  if [ $? -ne 0 ]; then
    # Two names that only the namespace kept apart: what the compiler did find still counts. It gets no mark, so
    # each run's log says so.
    whole=0
    echo "NOT ALL LOOKED AT $file: $(grep -m 1 -E 'error:' <<< "$said" || head -n 1 <<< "$said")"
  fi
  if grep -q '\[-Wshadow' <<< "$said"; then
    # With the lines that show the place, and where the hidden name is.
    awk '/ (warning|error): / { ours = /\[-Wshadow/ } ours' <<< "$said" | sed 's/: warning: /: error: /'
    return 1
  fi
  [ $whole = 0 ] && return 0
  mkdir -p "$SEEN" && printf '%s\n' "$compiled" > "$mark"
}

if [ "$1" = --look ]; then shift; look "$@"; exit $?; fi

bash "$@"
code=$?

# Each compiled source of ours that has an unnamed namespace, once for each set of the -D names it mentions: a second
# tree of the same code (the app without its preview) differs only in the few files that ask about that. Five lines
# each, as look() takes them.
sources() {
  find "$BUILD" -maxdepth 2 -name compile_commands.json 2>/dev/null | sort | while read -r database; do
    awk -v build="$BUILD/" '
      function value(line) { sub(/^[^:]*: "/, "", line); sub(/",?\r?$/, "", line); gsub(/\\"/, "\"", line); gsub(/\\\\/, "\\", line); return line }
      /^ *"directory": / { folder = value($0) }
      /^ *"command": / { command = value($0) }
      /^ *"file": / { file = value($0) }
      /^ *"output": / { object = value($0) }
      /^ *}/ { if (command ~ / -Wshadow( |$)/ && index(file, build) != 1) print folder "\n" file "\n" object "\n" command }
    ' "$database"
  done | while IFS= read -r folder && IFS= read -r file && IFS= read -r object && IFS= read -r command; do
    grep -qE "$UNNAMED" "$file" 2>/dev/null || continue
    asked=$(grep -oE -- ' -D[A-Za-z_0-9]+' <<< "$command" | cut -c 4- | grep -oxFf <(grep -oE '[A-Z][A-Z_0-9]{3,}' "$file") | sort -u)
    printf '%s\n' "$folder" "$file" "$object" "$command" "$(md5sum <<< "$file $asked" | cut -d ' ' -f 1)"
  done | awk '{ line[NR % 5] = $0 } NR % 5 == 0 && !seen[$0]++ { print line[1] "\n" line[2] "\n" line[3] "\n" line[4] "\n" SEEN "/" $0 }' SEEN="$SEEN"
}

list=$(mktemp)
sources > "$list"
if [ -s "$list" ]; then
  echo "Looking for hidden names in $(($(wc -l < "$list") / 5)) files with an unnamed namespace."
  # A change to this check looks at every file again.
  CHECK=$(md5sum < "$0" | cut -d ' ' -f 1) xargs -d '\n' -n 5 -P "$(nproc)" bash "$0" --look < "$list"
  hidden=$?
  [ $hidden -ne 0 ] && hidden=1 && echo "ERROR: a name above hides one in an unnamed namespace. Windows refuses that (C4456 to C4459), and GCC alone doesn't say so: give one of them another name."
  echo "STEP hidden-names exit=$hidden"
  [ $code -eq 0 ] && code=$hidden
fi
rm -f "$list"
exit $code
