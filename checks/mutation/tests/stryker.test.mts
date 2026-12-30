import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeMutation, isMutationTarget, pickTargets, readMutationReport, specFor, strykerConfig } from '../stryker.mts';

const existing = new Set(['ui/src/app/shared/pipes/money.pipe.spec.ts', 'ui/src/app/auth/login.component.spec.ts', 'ui/src/app/x/y.routes.spec.ts']);

test('a source with a spec beside it is a target; specs, routes, mocks and files with no spec are not', () => {
  assert.equal(specFor('ui/src/app/a.ts'), 'ui/src/app/a.spec.ts');
  assert.equal(isMutationTarget('ui/src/app/shared/pipes/money.pipe.ts', existing), true);
  assert.equal(isMutationTarget('ui/src/app/shared/pipes/money.pipe.spec.ts', existing), false);
  assert.equal(isMutationTarget('ui/src/app/x/y.routes.ts', existing), false);
  assert.equal(isMutationTarget('ui/src/app/other.ts', existing), false);
  assert.equal(isMutationTarget('server/a.ts', existing), false);
});

test('only the first few targets are taken', () => {
  const changed = ['ui/src/app/shared/pipes/money.pipe.ts', 'ui/src/app/auth/login.component.ts', 'README.md'];
  assert.deepEqual(pickTargets(changed, existing, 1), ['ui/src/app/shared/pipes/money.pipe.ts']);
});

test('the config runs one spec, one mutant at a time, with a line range when asked', () => {
  const config = strykerConfig({ file: 'ui/src/app/a.ts', spec: 'ui/src/app/a.spec.ts', range: '10-40', reportFile: 'reports/m.json' }) as { mutate: string[]; concurrency: number; testRunner: string; karma: { projectType: string; ngConfig: { testArguments: { include: string } } } };
  assert.deepEqual(config.mutate, ['src/app/a.ts:10-40']);
  assert.equal(config.concurrency, 1);
  assert.equal(config.testRunner, 'karma');
  assert.equal(config.karma.projectType, 'angular-cli');
  assert.equal(config.karma.ngConfig.testArguments.include, 'src/app/a.spec.ts');
});

const report = JSON.stringify({ files: { 'src\\app\\a.ts': { mutants: [
  { status: 'Killed', mutatorName: 'EqualityOperator', location: { start: { line: 3 } } },
  { status: 'Survived', mutatorName: 'ConditionalExpression', replacement: 'true', location: { start: { line: 9 } } },
  { status: 'NoCoverage', mutatorName: 'ArithmeticOperator', replacement: '-', location: { start: { line: 12 } } },
  { status: 'Timeout', mutatorName: 'UpdateOperator', location: { start: { line: 15 } } },
  { status: 'CompileError', mutatorName: 'X', location: { start: { line: 1 } } },
] } } });

test('the report gives per-file scores and names each survivor with its line', () => {
  const [result] = readMutationReport(report);
  assert.equal(result.file, 'src/app/a.ts');
  assert.equal(result.killed, 1);
  assert.equal(result.score, 50);
  assert.deepEqual(result.survivors, ['src/app/a.ts:9 ConditionalExpression -> true', 'src/app/a.ts:12 ArithmeticOperator -> -']);
  assert.equal(result.errors, 1);
});

test('a score under 70 fails the check; no mutants is not a failure', () => {
  assert.equal(describeMutation(readMutationReport(report)).failed, true);
  assert.equal(describeMutation(readMutationReport(report)).text, '1 files, 4 mutants, 2 survived, score 50% (pass 70%)');
  assert.equal(describeMutation([]).failed, false);
});
