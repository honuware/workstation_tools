#!/bin/bash
# The kernel's Linux gate (plan 7.1), run by gate.ps1 in node:22-bookworm. workstation_tools is
# mounted read-only at /src and copied to /work without node_modules, Python environments or
# git history; the kernel's tests read workflow\ and packet\ beside core\.
apt-get update -qq > /dev/null && apt-get install -y -qq --no-install-recommends rsync > /dev/null
code=$?
echo "STEP setup exit=$code"
[ $code -ne 0 ] && exit 1

rsync -a --exclude node_modules --exclude .venv --exclude .git /src/ /work/
# The copy is made its own git repository, as a CI checkout is: the cloud tests read workstation_tools' own
# commit (sync.ts pushTools), and a worktree's .git names a Windows path this container can't follow.
cd /work && git init -q && git add -A && git -c user.name=gate -c user.email=gate@localhost commit -qm snapshot
code=$?
echo "STEP snapshot exit=$code"
[ $code -ne 0 ] && exit 1
cd /work/core
npm ci --no-audit --no-fund > /tmp/npm_ci.log 2>&1
code=$?
echo "STEP npm-ci exit=$code"
if [ $code -ne 0 ]; then tail -n 40 /tmp/npm_ci.log; exit 1; fi

failed=0
npx tsc -p tsconfig.json
code=$?
echo "STEP tsc exit=$code"
[ $code -ne 0 ] && failed=1
npx vitest run
code=$?
echo "STEP vitest exit=$code"
[ $code -ne 0 ] && failed=1
exit $failed
