import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const checker = join(here, '..', 'check.mts');

function check(repo: string, ...extra: string[]) {
  return spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', checker, '--repo', repo, ...extra], { encoding: 'utf8' });
}

function git(repo: string, ...args: string[]): void {
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { stdio: 'ignore' });
}

function scratchRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'house-rules-'));
  git(repo, 'init', '-q');
  return repo;
}

test('a finding prints as file:line rule message (source) and exits non-zero', () => {
  const repo = scratchRepo();
  try {
    mkdirSync(join(repo, 'src', 'endpoints'), { recursive: true });
    writeFileSync(join(repo, 'src', 'endpoints', 'a.cpp'), 'int x;\nauto e = ErrorResponse::ServerError("x");\n');
    git(repo, 'add', '.');
    const result = check(repo);
    assert.equal(result.status, 1, result.stderr);
    const lines = result.stdout.trim().split('\n');
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^src\/endpoints\/a\.cpp:2 cpp-error-response-server-error .+ \(.+CLAUDE\.md.+\)$/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('a clean repo exits 0 with no output', () => {
  const repo = scratchRepo();
  try {
    writeFileSync(join(repo, 'a.cpp'), 'int x;\n');
    git(repo, 'add', '.');
    const result = check(repo);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout, '');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('--changed looks only at files changed since the base', () => {
  const repo = scratchRepo();
  try {
    writeFileSync(join(repo, 'old.cpp'), 'int far;\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    writeFileSync(join(repo, 'new.cpp'), 'int near;\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'change');
    const changed = check(repo, '--changed', 'HEAD~1');
    assert.equal(changed.status, 1);
    assert.match(changed.stdout, /^new\.cpp:1 cpp-windef-macro-identifier /);
    assert.ok(!changed.stdout.includes('old.cpp'));
    // An old violation in a file the change touches elsewhere is not the change's fault.
    writeFileSync(join(repo, 'old.cpp'), 'int far;\nint fine;\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'touch old');
    const touched = check(repo, '--changed', 'HEAD~1');
    assert.equal(touched.status, 0, touched.stdout);
    const wholeFile = check(repo, '--changed', 'HEAD~1', '--whole-files');
    assert.match(wholeFile.stdout, /^old\.cpp:1 /);
    const everything = check(repo, '--all');
    assert.match(everything.stdout, /old\.cpp:1/);
    assert.match(everything.stdout, /new\.cpp:1/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('--files checks just those files; the allow-list silences an entry', () => {
  const repo = scratchRepo();
  try {
    writeFileSync(join(repo, 'a.cpp'), 'int far;\n');
    writeFileSync(join(repo, 'b.cpp'), 'int near;\n');
    const allow = join(repo, 'allow.json');
    writeFileSync(allow, JSON.stringify({ entries: [{ rule: 'cpp-windef-macro-identifier', paths: ['b.cpp'], reason: 'test' }] }));
    const result = check(repo, '--files', 'a.cpp', 'b.cpp', '--allow', allow);
    assert.equal(result.status, 1);
    assert.deepEqual(result.stdout.trim().split('\n').map((line) => line.split(' ')[0]), ['a.cpp:1']);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('the allow-list file in the repo gives every entry a reason', () => {
  const allowlist = JSON.parse(readFileSync(join(here, '..', 'allowlist.json'), 'utf8')) as { entries: { rule: string; paths: string[]; reason: string }[] };
  for (const entry of allowlist.entries) {
    assert.ok(entry.reason.trim().length > 10, `${entry.rule} ${entry.paths.join(',')} needs a reason`);
    assert.ok(entry.paths.length > 0);
  }
});

test('a bad command line exits 2', () => {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', checker], { encoding: 'utf8' });
  assert.equal(result.status, 2);
});
