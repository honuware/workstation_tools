#!/bin/bash
# hidden_names.sh <script> [arguments]: runs a repo's own gate script, then looks for the hidden names that
# Windows refuses and GCC doesn't mention. The queue puts it before the script (gatedefs.ts hiddenNames).
#
# MSVC's /W4 /WX stops at a name that hides another (C4456 to C4459). GCC's -Wshadow has the same warning, but
# says nothing when the hidden name is in an unnamed namespace, so a `second` in a test that hid the `second` at
# the top of its file passed the gate and stopped the nightly Windows build (12/26). So each source with an
# unnamed namespace is read once more by the compiler, with its own flags and nothing built, as if the names in
# it were outside: `extern "C++" {` takes the place of `namespace {`, on the same line. GCC also looks only in the
# namespace a function is in, not in those around it, so each named namespace that opens after those names, where they
# can be seen, is given them with a `using ::second;`.
#
# Only a tree built with -Wshadow is looked at (creator_studio's app): the others don't ask for it. A file is
# looked at again only once it has been compiled again, so the first run on a volume takes minutes and later ones
# seconds. Prints "STEP hidden-names exit=<code>", which the build queue reads.
BUILD=${BUILD_DIR:-/build}
SEEN="$BUILD/.hidden_names"
# A line that may open an unnamed namespace; OUTSIDE decides.
UNNAMED='namespace[[:space:]]*($|[{[/\\]|__attribute__)'

# perl -e "$OUTSIDE" <file>: prints the file as the compiler is to read it, and exits 1 if it has no unnamed namespace.
# It gives a namespace every name that might be a variable or a type; the compiler refuses the others at a line
# of "<hidden names>", which look() passes over.
read -r -d '' OUTSIDE <<'PERL'
my $file = shift;
open(my $source, '<:raw', $file) or exit 1;
local $/;
$_ = <$source>;
my %keyword = map { $_ => 1 } qw(alignas asm auto bool char class const constexpr decltype default delete double enum
  explicit extern false final float int long mutable noexcept nullptr operator override requires short signed sizeof
  static static_assert struct template this true try typename union unsigned using void volatile);
my $gap = qr{(?:\s|//[^\n]*|/\*.*?\*/|\[\[.*?\]\]|__attribute__\s*\(\(.*?\)\))*}s;
my $name = qr{(?:inline\s+)?\w+(?:\s*::\s*(?:inline\s+)?\w+)*};
# The braces we're in: the named namespaces around, whether it's an unnamed one itself, and how many ( and [ are open.
my @in = ({ path => '', unnamed => 0, round => 0 });
my (@branches, %names, $found);
my @out = ("#line 1 \"$file\"\n");
my ($line, $last, $last_at, $previous) = (1, '', 0, '');
pos($_) = 0;
while (/\G(?:(?<skip>\s+|\/\/(?:[^\n\\]|\\\r?\n|\\)*|\/\*.*?\*\/)|(?<directive>\#(?:[^\n\\]|\\\r?\n|\\)*)|(?<string>(?:u8|[uUL])?R"([^\s()\\]*)\(.*?\)\4"|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\.?\d(?:'?[\w.])*|(?<word>\w+)|::|.)/gcs) {
  my $text = $&;
  my ($skip, $directive, $word) = @+{qw(skip directive word)};
  if (defined $skip || defined $directive) {
    push @out, $text;
    $line += ($text =~ tr/\n//);
    next if defined $skip;
    my ($kind) = $text =~ /^#\s*(if|elif|else|endif)/ or next;
    # Each branch starts from the same braces.
    push @branches, [map { { %$_ } } @in] if $kind eq 'if';
    @in = map { { %$_ } } @{ $branches[-1] } if $kind =~ /^el/ && @branches;
    pop @branches if $kind eq 'endif';
    # The compiler doesn't read a #line in a branch that's left out, so the count starts again after it.
    push @out, "\n#line " . ($line + 1) . " \"$file\"" if $kind ne 'if';
    next;
  }
  my $top = $in[-1];
  if (defined $word && $word eq 'namespace' && $last ne 'using' && /\G($gap)($name)?($gap)\{/gc) {
    my ($before, $called, $after) = ($1, $2 // '', $3);
    $line += ("$before$called$after" =~ tr/\n//);
    if ($called ne '') {
      (my $path = $called) =~ s/\binline\s+|\s+//g;
      $path = "$top->{path}::$path";
      push @out, "namespace$before$called$after\{";
      # The names of the unnamed namespaces around it, the nearest first.
      my %given = %{ $names{$path} || {} };
      my @give;
      for my $around (sort { length $b <=> length $a } grep { index($path, $_ . '::') == 0 } keys %names) {
        push @give, map { "#ifndef $_\nusing ${around}::$_;\n#endif\n" } grep { !$given{$_}++ } sort keys %{ $names{$around} };
      }
      push @out, "\n#line 1 \"<hidden names>\"\n", @give, "#line $line \"$file\"\n" if @give;
      push @in, { path => $path, unnamed => 0, round => 0 };
    } else {
      $found = 1;
      $out[$last_at] = '' if $last eq 'inline';
      my $between = "$before$after";
      $between =~ s{(//[^\n]*|/\*.*?\*/)|\[\[.*?\]\]|__attribute__\s*\(\(.*?\)\)}{$1 // ''}gse;
      push @out, "extern \"C++\"$between\{";
      push @in, { path => $top->{path}, unnamed => 1, round => 0 };
    }
    ($previous, $last, $last_at) = ('', '{', $#out);
    next;
  }
  if ($text eq '{') {
    # extern "C" { is no scope of its own.
    push @in, $previous eq 'extern' && $last =~ /^"/ ? { %$top } : { path => $top->{path}, unnamed => 0, round => 0 };
  } elsif ($text eq '}') {
    pop @in if @in > 1;
  } elsif ($text eq '(' || $text eq '[') {
    $top->{round}++;
  } elsif ($text eq ')' || $text eq ']') {
    $top->{round}--;
  } elsif (defined $word && $top->{unnamed} && !$top->{round} && !$keyword{$word} && $last !~ /^(?:::|=|\.)$/
      # What's declared, not the type it's declared with, and not a function with its body.
      && /\G(?=$gap(?:[=;\{(\[,]|:(?!:)|final\b))/ && !/\G\s*(\((?:[^()]++|(?-1))*+\))\s*(?:\{|->|const\b|noexcept\b)/) {
    $names{ $top->{path} }{$word} = 1;
  }
  $line += ($text =~ tr/\n//);
  push @out, $text;
  ($previous, $last, $last_at) = ($last, $text, $#out);
}
print @out;
exit($found ? 0 : 1);
PERL

# One file: the folder it's compiled in, the file, what it's compiled into, the command, and where its mark goes.
look() {
  local folder=$1 file=$2 object=$3 command=$4 mark=$5 compiled said failed errors argument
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
  said=$(perl -e "$OUTSIDE" "$file" | LC_ALL=C "${kept[@]}" -iquote "$(dirname "$file")" -Wshadow -fsyntax-only -x c++ - 2>&1)
  failed=$?
  # A name given to a namespace that isn't one to give is no error of the file's.
  errors=$(grep -E 'error:' <<< "$said")
  if [ $failed -ne 0 ] && { [ -z "$errors" ] || grep -qv '^<hidden names>:' <<< "$errors"; }; then
    # Two names that only the namespace kept apart: what the compiler did find still counts. It gets no mark, so
    # each run's log says so.
    whole=0
    echo "NOT ALL LOOKED AT $file: $(grep -m 1 -v '^<hidden names>:' <<< "${errors:-<hidden names>:}" || head -n 1 <<< "$said")"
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
    grep -qE "$UNNAMED" "$file" 2>/dev/null && perl -e "$OUTSIDE" "$file" > /dev/null || continue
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
