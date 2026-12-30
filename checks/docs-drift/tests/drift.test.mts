import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  collectRoutes, compareEnvVars, compareNames, compareRoutes, documentedEnvVars, documentedRoutes, envVarsReadByCode, namesInNote,
} from '../drift.mts';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'drift.mts');

const CLAUDE_ENV = `# Project

## Environment Variables

| Env Var | Legacy fallback | Where Read | Purpose |
|---------|-----------------|-----------|---------|
| \`PORT\` | — | \`main.cpp\` | Listen port. |
| \`HONUWARE_LOG_DEST\` | \`KNOTTYYOGA_LOG_DEST\` | \`logging.cpp\` | Log sink. |
| \`HONUWARE_DB_HOST\` / \`_PORT\` / \`_USER\` | \`KNOTTYYOGA_DB_*\` (same suffixes) | \`init.cpp\` | Postgres. |
| \`HONUWARE_GONE\` | — | \`old.cpp\` | Removed from the code. |

## Other section

| \`NOT_AN_ENV_VAR\` | x |
`;

test('documentedEnvVars expands suffix lists and legacy wildcards, and only reads the Environment section', () => {
  const names = documentedEnvVars(CLAUDE_ENV).map((entry) => entry.name).sort();
  assert.deepEqual(names, [
    'HONUWARE_DB_HOST', 'HONUWARE_DB_PORT', 'HONUWARE_DB_USER', 'HONUWARE_GONE', 'HONUWARE_LOG_DEST',
    'KNOTTYYOGA_DB_HOST', 'KNOTTYYOGA_DB_PORT', 'KNOTTYYOGA_DB_USER', 'KNOTTYYOGA_LOG_DEST', 'PORT',
  ]);
});

test('documentedEnvVars reads a bullet list too', () => {
  const names = documentedEnvVars('## Environment variables\n\n- `HONUWARE_SECRET_KEY` — at-rest key.\n- `PORT` - the port.\n').map((entry) => entry.name);
  assert.deepEqual(names, ['HONUWARE_SECRET_KEY', 'PORT']);
});

test('envVarsReadByCode finds names handed to getenv and GetEnvWithFallback, and skips tests', () => {
  const read = envVarsReadByCode([
    { path: 'a/main.cpp', text: 'const char* p = std::getenv("PORT");\nauto x = Util::GetEnvWithFallback("HONUWARE_LOG_DEST", "KNOTTYYOGA_LOG_DEST");' },
    { path: 'a/other.cpp', text: 'constexpr const char* kSecretEnvName = "HONUWARE_SECRET_KEY";' },
    { path: 'a/thing_test.cpp', text: 'auto v = getenv("ONLY_IN_A_TEST");' },
  ]);
  assert.deepEqual([...read.keys()].sort(), ['HONUWARE_LOG_DEST', 'HONUWARE_SECRET_KEY', 'KNOTTYYOGA_LOG_DEST', 'PORT']);
});

test('compareEnvVars reports documented-not-read and read-not-documented, but not system variables or covered legacy names', () => {
  const documented = documentedEnvVars(CLAUDE_ENV);
  const read = new Map([
    ['PORT', 'main.cpp'], ['HONUWARE_LOG_DEST', 'logging.cpp'], ['KNOTTYYOGA_LOG_DEST', 'logging.cpp'],
    ['HONUWARE_NEW_THING', 'new.cpp'], ['HOME', 'repl.cpp'], ['KNOTTYYOGA_NEW_THING', 'new.cpp'],
  ]);
  const findings = compareEnvVars('CLAUDE.md', documented, read, (name) => name === 'HONUWARE_DB_HOST');
  const summary = findings.map((finding) => `${finding.rule} ${finding.message.split(' ')[0]}`).sort();
  assert.deepEqual(summary, [
    'env-var-documented-not-read HONUWARE_DB_PORT',
    'env-var-documented-not-read HONUWARE_DB_USER',
    'env-var-documented-not-read HONUWARE_GONE',
    'env-var-documented-not-read KNOTTYYOGA_DB_HOST',
    'env-var-documented-not-read KNOTTYYOGA_DB_PORT',
    'env-var-documented-not-read KNOTTYYOGA_DB_USER',
    'env-var-read-not-documented HONUWARE_NEW_THING',
    'env-var-read-not-documented KNOTTYYOGA_NEW_THING',
  ]);
});

const ROUTES_DOC = `## Routes

| Route | Module | Auth | Role |
|-------|--------|------|------|
| \`/\` | pages/public | No | - |
| \`/about\`, \`/classes\` | pages/public | No | - |
| \`/my/account\` | pages/account | Yes | - |
| \`/shop\` | pages/shop | No | - |
| \`/gone\` | pages/gone | No | - |
`;

const APP_ROUTES = `import { Routes } from '@angular/router';
const routes: Routes = [
  // comment with { braces } and a path: 'fake'
  { path: '', loadChildren: () => import('@pages/public/public.routes') },
  { path: 'my', loadChildren: () => import('@pages/account/account.routes'), canActivate: [AuthGuard] },
  { path: 'manage', loadChildren: () => import('@pages/manage/manage.routes').then((m) => m.MANAGE_ROUTES) },
  { path: 'shop', children: [ { path: '', component: ShopComponent }, { path: 'cart/:id', component: CartComponent } ] },
  { path: '**', component: PageNotFoundComponent },
];
export default routes;
`;

const FILES: Record<string, string> = {
  '/ui/src/app/pages/public/public.routes.ts': `const routes: Routes = [ { path: '', component: HomeComponent }, { path: 'about', loadComponent: () => import('./about') }, { path: 'classes', component: ClassesComponent } ];\nexport default routes;`,
  '/ui/src/app/pages/account/account.routes.ts': `export default [ { path: 'account', component: AccountComponent }, { path: 'purchases', component: PurchasesComponent }, ...LIBRARY_ROUTES ];`,
  '/ui/src/app/pages/manage/manage.routes.ts': `const CHILDREN: Routes = [ { path: 'tags', component: TagsComponent } ];\nexport const MANAGE_ROUTES: Routes = [ { path: '', component: ManageHome }, { path: 'products', children: CHILDREN } ];`,
};

const resolver = {
  readFile: (file: string) => FILES[file],
  resolveImport: (spec: string) => {
    const file = '/ui/src/app/' + spec.replace('@pages/', 'pages/') + '.ts';
    return FILES[file] === undefined ? undefined : { file, text: FILES[file] };
  },
};

test('documentedRoutes reads every route in the table cells', () => {
  assert.deepEqual(documentedRoutes(ROUTES_DOC).map((row) => row.route), ['/', '/about', '/classes', '/my/account', '/shop', '/gone']);
});

test('collectRoutes follows loadChildren, named exports, children identifiers and nested children', () => {
  const { paths, unresolved } = collectRoutes('/ui/src/app/app.routes.ts', APP_ROUTES, resolver);
  assert.deepEqual([...paths].sort(), [
    '/', '/about', '/classes', '/manage', '/manage/products/tags', '/my/account', '/my/purchases', '/shop', '/shop/cart/:id',
  ].sort());
  assert.ok(unresolved.some((entry) => entry.includes('LIBRARY_ROUTES')), 'a spread of an imported array is reported as unresolved');
});

test('compareRoutes flags a documented route the code does not declare, and a missing module', () => {
  const { paths } = collectRoutes('/ui/src/app/app.routes.ts', APP_ROUTES, resolver);
  const findings = compareRoutes('ui/CLAUDE.md', documentedRoutes(ROUTES_DOC), paths, (module) => module !== 'pages/gone');
  assert.deepEqual(findings.map((finding) => `${finding.rule} ${finding.message.split(' ')[1]}`), ['route-documented-missing /gone', 'route-module-missing pages/gone']);
});

test('namesInNote picks out file names and qualified or called function names, and skips prose', () => {
  const names = namesInNote('Fixed in `payment_helper.cpp:42` and `PersonHelper::SessionUsed`; call `Shutdown()`; set `HONUWARE_X`; see `C:\\a\\b.cpp` and `std::move`.');
  assert.deepEqual(names.map((entry) => `${entry.kind} ${entry.name}`), ['file payment_helper.cpp', 'symbol SessionUsed', 'symbol Shutdown']);
});

test('compareNames reports a name once, for the first line that mentions it', () => {
  const names = [
    { kind: 'file' as const, name: 'gone.cpp', line: 3 }, { kind: 'file' as const, name: 'gone.cpp', line: 9 },
    { kind: 'symbol' as const, name: 'GoneFunction', line: 4 }, { kind: 'file' as const, name: 'here.cpp', line: 5 },
  ];
  const findings = compareNames('memory/x.md', names, (name) => name === 'here.cpp', () => false);
  assert.deepEqual(findings.map((finding) => `${finding.line} ${finding.rule}`), ['3 note-file-missing', '4 note-symbol-missing']);
});

test('the command line compares a real tree and exits 1 on drift, 0 when the docs match', () => {
  const root = mkdtempSync(join(tmpdir(), 'drift-'));
  try {
    const repo = join(root, 'app');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'CLAUDE.md'), '## Environment\n\n- `PORT` - port\n- `HONUWARE_GONE` - removed\n');
    writeFileSync(join(repo, 'src', 'main.cpp'), 'int main() { return std::getenv("PORT") != nullptr; }\n');
    execFileSync('git', ['-C', repo, 'init', '-q']);
    execFileSync('git', ['-C', repo, 'add', '.']);
    const config = join(root, 'drift.config.json');
    writeFileSync(config, JSON.stringify({ envDocs: [{ doc: 'app/CLAUDE.md', code: ['app'] }], routeDocs: [], notesDir: join(root, 'no-notes'), noteRepos: [] }));
    const run = () => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script, 'env', '--root', root, '--config', config], { encoding: 'utf8' });
    const drifted = run();
    assert.equal(drifted.status, 1, drifted.stderr);
    assert.equal(drifted.stdout.trim(), 'app/CLAUDE.md:4 env-var-documented-not-read HONUWARE_GONE is documented but no code reads it');
    writeFileSync(join(repo, 'CLAUDE.md'), '## Environment\n\n- `PORT` - port\n');
    assert.equal(run().status, 0);
    assert.equal(spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script, 'bogus'], { encoding: 'utf8' }).status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
