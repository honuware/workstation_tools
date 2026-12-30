import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyBumps, baseOfSpec, latestPatch, planBumps } from '../rehearse.mts';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'rehearse.mts');

const REGISTRY: Record<string, string[]> = {
  rxjs: ['7.8.0', '7.8.1', '7.8.2', '7.9.0', '8.0.0-beta.1'],
  zone: ['0.15.0', '0.15.1'],
  typescript: ['5.9.3', '5.9.4', '5.9.5-rc.1', '6.0.0'],
  stable: ['1.2.3'],
  tools: ['2.0.1', '2.0.2'],
};

test('baseOfSpec reads a plain version or a ^ ~ range and nothing else', () => {
  assert.deepEqual(baseOfSpec('^7.8.1'), { prefix: '^', version: '7.8.1' });
  assert.deepEqual(baseOfSpec('~0.15.0'), { prefix: '~', version: '0.15.0' });
  assert.deepEqual(baseOfSpec('1.63.0'), { prefix: '', version: '1.63.0' });
  for (const spec of ['latest', '*', 'file:../x', 'github:a/b', '^1.0.0 || ^2.0.0', '1.x', '>=1.0.0 <2.0.0']) assert.equal(baseOfSpec(spec), undefined, spec);
});

test('latestPatch stays inside the major and minor, ignores prereleases and never goes backwards', () => {
  assert.equal(latestPatch('7.8.0', REGISTRY.rxjs), '7.8.2');
  assert.equal(latestPatch('7.8.2', REGISTRY.rxjs), undefined);
  assert.equal(latestPatch('5.9.3', REGISTRY.typescript), '5.9.4');
  assert.equal(latestPatch('1.2.3', REGISTRY.stable), undefined);
});

test('planBumps bumps each dependency and skips what it cannot reason about', () => {
  const plan = planBumps(
    { dependencies: { rxjs: '~7.8.0', zone: '^0.15.0', local: 'file:../local' }, devDependencies: { typescript: '^5.9.3', stable: '1.2.3', missing: '^1.0.0' } },
    (name) => REGISTRY[name],
  );
  assert.deepEqual(plan.bumps.map((bump) => `${bump.name} ${bump.from}->${bump.to} ${bump.newSpec}`), [
    'rxjs 7.8.0->7.8.2 ~7.8.2', 'zone 0.15.0->0.15.1 ^0.15.1', 'typescript 5.9.3->5.9.4 ^5.9.4',
  ]);
  assert.deepEqual(plan.skipped.map((skip) => `${skip.name}: ${skip.reason}`), [
    'local: not a plain version or ^ ~ range', 'missing: no version list from the registry',
  ]);
});

test('applyBumps keeps the layout, line endings and every other line byte for byte', () => {
  const text = '{\r\n  "name": "x",\r\n  "dependencies": {\r\n    "rxjs": "~7.8.0",\r\n    "zone": "^0.15.0"\r\n  }\r\n}\r\n';
  const bumps = planBumps(JSON.parse(text), (name) => REGISTRY[name]).bumps;
  assert.equal(applyBumps(text, bumps), text.replace('~7.8.0', '~7.8.2').replace('^0.15.0', '^0.15.1'));
  assert.throws(() => applyBumps(text, [{ name: 'rxjs', section: 'dependencies', spec: '~9.9.9', from: '9.9.9', to: '9.9.10', newSpec: '~9.9.10' }]), /cannot find/);
});

function scratchRepo(): { root: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), 'rehearse-'));
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'ui'), { recursive: true });
  writeFileSync(join(repo, 'ui', 'package.json'), '{\n  "name": "ui",\n  "dependencies": {\n    "rxjs": "~7.8.0"\n  },\n  "devDependencies": {\n    "tools": "^2.0.1"\n  }\n}\n');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  writeFileSync(join(root, 'registry.json'), JSON.stringify(REGISTRY));
  return { root, repo };
}

test('the rehearsal bumps a scratch worktree, reports, removes it, and leaves the checkout alone', () => {
  const { root, repo } = scratchRepo();
  try {
    const before = readFileSync(join(repo, 'ui', 'package.json'), 'utf8');
    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', script, '--repo', repo, '--package-dir', 'ui', '--registry-file', join(root, 'registry.json'), '--worktree-root', join(root, 'wt')],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim().split('\n').slice(0, 3).join('\n'), 'rxjs 7.8.0 -> 7.8.2 (dependencies)\ntools 2.0.1 -> 2.0.2 (devDependencies)\n2 patch bumps, 0 skipped');
    assert.equal(readFileSync(join(repo, 'ui', 'package.json'), 'utf8'), before, 'the checkout is untouched');
    assert.equal(execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' }), '');
    assert.equal(execFileSync('git', ['-C', repo, 'branch', '--list', 'scratch/*'], { encoding: 'utf8' }).trim(), '', 'the scratch branch is deleted');
    assert.equal(existsSync(join(root, 'wt')) && execFileSync('git', ['-C', repo, 'worktree', 'list'], { encoding: 'utf8' }).includes('deps-rehearsal'), false);
  } finally {
    execFileSync('git', ['-C', repo, 'worktree', 'prune'], { stdio: 'ignore' });
    rmSync(root, { recursive: true, force: true });
  }
});

test('--keep leaves the bumped worktree and branch, and --run reports the command result', () => {
  const { root, repo } = scratchRepo();
  try {
    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', script, '--repo', repo, '--package-dir', 'ui', '--registry-file', join(root, 'registry.json'), '--worktree-root', join(root, 'wt'), '--keep', '--json', '--run', 'node -e "process.exit(3)"'],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.command.exitCode, 3);
    assert.equal(report.kept, true);
    assert.match(readFileSync(join(report.worktree, 'ui', 'package.json'), 'utf8'), /"rxjs": "~7\.8\.2"/);
    assert.match(execFileSync('git', ['-C', repo, 'branch', '--list', 'scratch/*'], { encoding: 'utf8' }), /scratch\/deps-rehearsal-/);
    execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', report.worktree], { stdio: 'ignore' });
  } finally {
    execFileSync('git', ['-C', repo, 'worktree', 'prune'], { stdio: 'ignore' });
    rmSync(root, { recursive: true, force: true });
  }
});

test('a usage error exits 2', () => {
  assert.equal(spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], { encoding: 'utf8' }).status, 2);
});
