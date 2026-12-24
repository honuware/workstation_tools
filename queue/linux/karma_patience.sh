#!/bin/bash
# karma_patience.sh <folder with node_modules>: has Karma wait longer for a Chrome that is slow to answer.
# Karma drops the browser, and the whole run fails as "stopped after n of m", when it doesn't answer a ping in 5
# seconds. With three slots' work on one host that happens to a Chrome that is only waiting for the processor (12/23:
# 8 full UI runs in half an hour). A Chrome that hangs is still stopped: browserNoActivityTimeout stays at 30 seconds.
# The defaults are changed in the gate's own copy, so it holds for Angular's built-in Karma config as for a repo's.
file="$1/node_modules/karma/lib/config.js"
[ -f "$file" ] || exit 0
sed -i -E 's/(this\.pingTimeout = )5000\b/\160000/; s/(this\.browserDisconnectTimeout = )2000\b/\120000/' "$file"
grep -q 'this\.pingTimeout = 60000' "$file" && grep -q 'this\.browserDisconnectTimeout = 20000' "$file" ||
  echo "karma_patience.sh: Karma's defaults have changed; its timeouts are its own"
exit 0
