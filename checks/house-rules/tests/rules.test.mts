import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkText, isAllowed } from '../engine.mts';
import { blankCpp, globToRegExp } from '../lib.mts';
import { makeRules } from '../rules.mts';
import { cases } from './cases.mts';

const rules = makeRules(['Knotty Yoga', '2545 152nd Ave']);

function run(path: string, text: string, files: Record<string, string> = {}) {
  return checkText(rules, path, text, (relativePath) => files[relativePath]);
}

test('every rule has a source, a message and a planted example', () => {
  const ids = rules.map((rule) => rule.id);
  assert.equal(new Set(ids).size, ids.length, 'rule ids are unique');
  for (const rule of rules) {
    assert.ok(rule.source.trim().length > 10, `${rule.id} names where it comes from`);
    assert.ok(rule.message.trim().length > 0, `${rule.id} has a message`);
    assert.ok(cases.some((entry) => entry.rule === rule.id), `${rule.id} has a planted example in tests/cases.mts`);
  }
  for (const entry of cases) assert.ok(ids.includes(entry.rule), `case names a real rule: ${entry.rule}`);
});

for (const entry of cases) {
  test(`${entry.rule} fires on the planted example (${entry.path})`, () => {
    const found = run(entry.path, entry.bad, entry.files).filter((finding) => finding.rule === entry.rule);
    assert.deepEqual(found.map((finding) => finding.line).sort((a, b) => a - b), entry.badLines);
    for (const finding of found) assert.ok(finding.source.length > 10 && finding.message.length > 0);
  });

  test(`${entry.rule} is quiet on the right form (${entry.path})`, () => {
    const found = run(entry.goodPath ?? entry.path, entry.good, entry.goodFiles ?? entry.files);
    assert.deepEqual(found.map((finding) => `${finding.line} ${finding.rule}`), []);
  });

  for (const quietPath of entry.quietIn ?? []) {
    test(`${entry.rule} is quiet for the same text in ${quietPath}`, () => {
      const found = run(quietPath, entry.bad).filter((finding) => finding.rule === entry.rule);
      assert.deepEqual(found.map((finding) => finding.line), []);
    });
  }
}

test('cmake listing rules stay quiet when the folder has no CMakeLists or uses GLOB', () => {
  assert.deepEqual(run('src/widgets/foo_test.cpp', 'TEST(A, B) {}'), []);
  const glob = { 'src/widgets/CMakeLists.txt': 'file(GLOB TESTS *_test.cpp)\n' };
  assert.deepEqual(run('src/widgets/foo_test.cpp', 'TEST(A, B) {}', glob), []);
});

test('the Windows-trap rules (6e.1) are all present', () => {
  const ids = rules.map((rule) => rule.id);
  for (const id of ['cpp-windef-macro-identifier', 'cpp-crow-httpmethod-case', 'cpp-putenv-empty-value']) {
    assert.ok(ids.includes(id), id);
  }
});

test('the windef rule names every identifier from the note', () => {
  for (const identifier of ['far', 'near', 'DELETE', 'IN', 'OUT', 'OPTIONAL', 'CONST', 'interface', 'small']) {
    const found = run('src/x.cpp', `int ${identifier} = 0;`).filter((finding) => finding.rule === 'cpp-windef-macro-identifier');
    assert.equal(found.length, 1, identifier);
    assert.match(found[0].message, new RegExp(`'${identifier}'`));
  }
});

test('blankCpp blanks comments and string contents, keeping columns and lines', () => {
  const source = [
    'int a = 1; // far away',
    '/* near',
    '   small */ int b;',
    'auto s = "DELETE \\" FROM"; char c = \'"\';',
    'auto r = R"SQL(SELECT "x"',
    'FROM y)SQL"; int n = 1\'000;',
  ].join('\n');
  const code = blankCpp(source, true, true);
  assert.equal(code.length, source.length);
  assert.equal(code.split('\n').length, source.split('\n').length);
  assert.ok(!/far|near|small|DELETE|SELECT|FROM/.test(code), code);
  assert.match(code, /int b;/);
  assert.match(code, /int n = 1'000;/);
  const withStrings = blankCpp(source, true, false);
  assert.match(withStrings, /DELETE/);
  assert.ok(!/far away/.test(withStrings));
});

test('blankCpp keeps a // comment going across a backslash line continuation', () => {
  const code = blankCpp('// one \\\nstill a comment far\nint x;', true, true);
  assert.ok(!code.includes('far'));
  assert.match(code, /int x;/);
});

test('allow-list entries match a rule and a path glob', () => {
  const finding = { file: 'ui/src/assets/styles/mixins/_breakpoints.scss', line: 3, rule: 'scss-raw-media-query', message: 'm', source: 's' };
  const allowlist = { entries: [{ rule: 'scss-raw-media-query', paths: ['**/mixins/_breakpoints.scss'], reason: 'the mixin itself' }] };
  assert.equal(isAllowed(finding, allowlist), true);
  assert.equal(isAllowed({ ...finding, rule: 'other' }, allowlist), false);
  assert.equal(isAllowed({ ...finding, file: 'ui/src/app/a.scss' }, allowlist), false);
});

test('globToRegExp handles ** and *', () => {
  assert.ok(globToRegExp('**/seed_*.cpp').test('a/b/seed_data.cpp'));
  assert.ok(globToRegExp('**/seed_*.cpp').test('seed_data.cpp'));
  assert.ok(!globToRegExp('a/*.cpp').test('a/b/c.cpp'));
  assert.ok(globToRegExp('a/**').test('a/b/c.cpp'));
});
