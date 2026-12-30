import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { describeViolations, loadInvariants, parseInvariants, productNote, runInvariants } from '../health.mts';

const note = `# Repo
## Gates
\`\`\`sql
-- invariant: not-in-gates
SELECT 1
\`\`\`
## Data health
Text.
\`\`\`sql
-- invariant: seats-within-capacity
-- a session has more confirmed seats than its capacity
SELECT id FROM event_sessions;
\`\`\`
\`\`\`sql
-- invariant: payments-add-up
-- a purchase is paid more than it costs
SELECT id, 2 FROM purchases
\`\`\`
## Git
`;

test('only the Data health section is read, name and meaning from the first two lines', () => {
  const invariants = parseInvariants(note);
  assert.deepEqual(invariants.map((i) => i.name), ['seats-within-capacity', 'payments-add-up']);
  assert.equal(invariants[0].meaning, 'a session has more confirmed seats than its capacity');
  assert.equal(invariants[1].sql, 'SELECT id, 2 FROM purchases');
});

test('a query with no invariant header is an error, as is a repeated name', () => {
  assert.throws(() => parseInvariants('## Data health\n```sql\nSELECT 1\n```\n'), /doesn't start with/);
  const twice = '## Data health\n```sql\n-- invariant: a\n-- m\nSELECT 1\n```\n```sql\n-- invariant: a\n-- m\nSELECT 2\n```\n';
  assert.throws(() => parseInvariants(twice), /Two Data health queries/);
});

test('a note with no section has none', () => {
  assert.deepEqual(parseInvariants('# x\n'), []);
});

test('rows returned are violations; a query that throws is reported as one', () => {
  const invariants = parseInvariants(note);
  const result = runInvariants('stream_ky_b', invariants, (_db, sql) => {
    if (sql.includes('event_sessions')) return [['7', '1', '2']];
    throw new Error('ERROR:  relation "purchases" does not exist\nLINE 1');
  });
  assert.equal(result.checked, 2);
  assert.equal(result.violations.length, 2);
  assert.deepEqual(result.violations[0].rows, [['7', '1', '2']]);
  assert.match(result.violations[1].rows[0][0], /the query failed: ERROR:  relation "purchases" does not exist/);
  assert.equal(describeViolations(result), '2 invariants, 2 broken: seats-within-capacity (1), payments-add-up (1)');
});

test('healthy data says so', () => {
  const result = runInvariants('stream_ky_b', parseInvariants(note), () => []);
  assert.equal(describeViolations(result), '2 invariants, none broken');
});

test("the invariants are the ones in the product's note in the owner's vault, unless another file is named", () => {
  const vault = mkdtempSync(join(tmpdir(), 'health-'));
  try {
    process.env.WORKSTATION_WORK_VAULT = vault;
    assert.equal(productNote(), join(vault, 'Repos', 'knottyyoga.md'));
    mkdirSync(join(vault, 'Repos'));
    writeFileSync(productNote(), note);
    assert.deepEqual(loadInvariants().map((i) => i.name), ['seats-within-capacity', 'payments-add-up']);
  } finally {
    delete process.env.WORKSTATION_WORK_VAULT;
    rmSync(vault, { recursive: true, force: true });
  }
});
