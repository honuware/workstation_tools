// Runs the semgrep rules against semgrep/fixtures. A line `ruleid: <id>` (in a // or <!-- --> comment)
// means the next line must produce that finding; any finding without a marker is a hit on the right
// form and fails the test. Skipped, with a message, when Docker is not running.

import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isDockerAvailable, runSemgrep } from '../semgrep.mts';

const here = dirname(fileURLToPath(import.meta.url));
const rulesDir = join(here, '..', 'semgrep', 'rules');
const fixturesDir = join(here, '..', 'semgrep', 'fixtures');

function listFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(folder, entry.name)) : [join(folder, entry.name)],
  );
}

function ruleIdsDeclared(): string[] {
  return readdirSync(rulesDir)
    .filter((name) => name.endsWith('.yml'))
    .flatMap((name) => [...readFileSync(join(rulesDir, name), 'utf8').matchAll(/^\s*- id:\s*(\S+)/gm)].map((match) => match[1]));
}

function expectedMarkers(): Set<string> {
  const expected = new Set<string>();
  for (const file of listFiles(fixturesDir)) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    const path = relative(fixturesDir, file).replace(/\\/g, '/');
    lines.forEach((line, index) => {
      const marker = /\bruleid:\s*([\w-]+)/.exec(line);
      if (marker) expected.add(`${path}:${index + 2} ${marker[1]}`);
    });
  }
  return expected;
}

test('every semgrep rule names its source', () => {
  for (const name of readdirSync(rulesDir).filter((entry) => entry.endsWith('.yml'))) {
    const text = readFileSync(join(rulesDir, name), 'utf8');
    const rules = [...text.matchAll(/^\s*- id:/gm)].length;
    const sources = [...text.matchAll(/^\s*source:\s*"\S.{10,}/gm)].length;
    assert.equal(sources, rules, `${name}: each rule needs metadata.source`);
  }
});

test('every semgrep rule has a planted example', () => {
  const markers = [...expectedMarkers()].map((entry) => entry.split(' ')[1]);
  for (const id of ruleIdsDeclared()) assert.ok(markers.includes(id), `${id} has a ruleid: marker in semgrep/fixtures`);
});

test('semgrep rules fire on the planted examples and nowhere else', { skip: isDockerAvailable() ? false : 'Docker is not running' }, () => {
  const files = listFiles(fixturesDir).map((file) => relative(fixturesDir, file).replace(/\\/g, '/'));
  const run = runSemgrep(fixturesDir, files, rulesDir);
  assert.deepEqual(run.errors, []);
  const actual = new Set(run.findings.map((finding) => `${finding.file}:${finding.line} ${finding.rule}`));
  assert.deepEqual([...actual].sort(), [...expectedMarkers()].sort());
  for (const finding of run.findings) assert.notEqual(finding.source, 'MISSING SOURCE', finding.rule);
});
