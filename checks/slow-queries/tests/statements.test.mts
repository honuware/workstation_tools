import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeStatements, fingerprint, parseStatements, slowerThanLast } from '../statements.mts';

test('rows become statements, a query with tabs in it kept whole', () => {
  const [statement] = parseStatements([['5', '12.5', '62.5', '40', 'SELECT 1', 'FROM x']]);
  assert.deepEqual(statement, { calls: 5, meanMs: 12.5, totalMs: 62.5, rows: 40, query: 'SELECT 1\tFROM x' });
});

test('a query is the same query whatever its literals', () => {
  assert.equal(fingerprint("SELECT * FROM a WHERE id = $1 AND name = 'x'"), fingerprint("SELECT * FROM a WHERE id = 7 AND name = 'yy'"));
  assert.notEqual(fingerprint('SELECT * FROM a'), fingerprint('SELECT * FROM b'));
});

const make = (query: string, meanMs: number) => ({ query, meanMs, calls: 10, totalMs: meanMs * 10, rows: 1 });

test('only a statement over 20 percent and 1 ms slower is reported; a new one is not', () => {
  const last = [make('SELECT a FROM x WHERE id = $1', 10), make('SELECT b FROM y', 0.5), make('SELECT c FROM z', 100)];
  const now = [make('SELECT a FROM x WHERE id = $1', 13), make('SELECT b FROM y', 0.9), make('SELECT c FROM z', 110), make('SELECT new FROM n', 500)];
  const changes = slowerThanLast(now, last);
  assert.deepEqual(changes.map((change) => [change.percent, change.now]), [[30, 13]]);
});

test('the summary line says whether there was anything to compare with', () => {
  assert.match(describeStatements([make('q', 3)], [], false), /no earlier run to compare with/);
  assert.equal(describeStatements([make('q', 3)], [], true), "ten slowest queries, slowest 3 ms on average over 10 calls, none slower than last run's by more than 20%");
  assert.match(describeStatements([make('q', 3)], [{ query: 'q', was: 1, now: 3, percent: 200 }], true), /1 more than 20% slower/);
});
