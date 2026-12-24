#!/bin/bash
# An Angular project's Linux gate, run by gate.ps1 in node:22-bookworm. The project is
# mounted read-only at /src and copied to /work without node_modules or build output.
#   GATE_CHROMIUM    1 to install Chromium (Karma needs it; Vitest doesn't)
#   GATE_STEP_1..n   "name=command", run in order; each prints "STEP <name> exit=<code>"
#   GATE_INCLUDE     a spec file or glob (wst gate --filter): only the step named test runs, on those specs
pkgs=rsync
[ "$GATE_CHROMIUM" = 1 ] && pkgs="rsync chromium"
apt-get update -qq > /dev/null && apt-get install -y -qq --no-install-recommends $pkgs > /dev/null
code=$?
echo "STEP setup exit=$code"
[ $code -ne 0 ] && exit 1
export CHROME_BIN=/usr/bin/chromium

rsync -a --exclude node_modules --exclude .angular --exclude .vs --exclude dist \
  --exclude e2e/mobile-audit/output --exclude e2e/mobile-audit/baseline \
  --exclude e2e/mobile-audit/test-results /src/ /work/
cd /work
npm ci --no-audit --no-fund > /tmp/npm_ci.log 2>&1
code=$?
echo "STEP npm-ci exit=$code"
if [ $code -ne 0 ]; then tail -n 40 /tmp/npm_ci.log; exit 1; fi
bash "$(dirname "$0")/karma_patience.sh" /work

failed=0
i=1
while true; do
  var="GATE_STEP_$i"
  step="${!var}"
  [ -z "$step" ] && break
  name="${step%%=*}"
  command="${step#*=}"
  if [ -n "$GATE_INCLUDE" ]; then
    [ "$name" != test ] && { i=$((i + 1)); continue; }
    case "$command" in npm\ *) command="$command -- --include=$GATE_INCLUDE" ;; *) command="$command --include=$GATE_INCLUDE" ;; esac
  fi
  bash -c "$command"
  code=$?
  echo "STEP $name exit=$code"
  [ $code -ne 0 ] && failed=1
  i=$((i + 1))
done
exit $failed
