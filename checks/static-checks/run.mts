// Night check "static checks" (plan N5, 6b.5): semgrep, the house rules, gitleaks, npm audit,
// cppcheck and clang-tidy on the C++ that changed lately, and trivy on the release image.
// Weekly. Third-party tools run from Docker images; nothing of ours is Python.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--days 7] [--only a,b] [--update-baseline]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { finishNight } from '../shared/night.mts';
import { option, flag } from '../shared/slot.mts';
import { countByRule, overBaseline, parseClangTidy, parseCppcheck, parseGitleaks, parseNpmAudit, parseSemgrep, parseTrivy, summaryOf } from './parse.mts';
import type { ToolResult } from './parse.mts';
import { reposFolder } from '../../core/src/owner.ts';
import { requirePack } from '../../core/src/packs.ts';

const here = dirname(fileURLToPath(import.meta.url));
const BASELINE = join(here, 'baseline.json');
const mainCheckout = (): string => join(reposFolder(), 'knottyyoga');

function run(command: string, args: string[], options: { cwd?: string; input?: string; timeoutMs?: number } = {}): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { cwd: options.cwd, input: options.input, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: options.timeoutMs ?? 15 * 60 * 1000, shell: command === 'npm' });
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function skipped(name: string, why: string): ToolResult {
  return { name, ok: true, count: 0, detail: '', lines: [], skipped: why };
}

function houseRules(slot: string, update: boolean): ToolResult {
  const checker = join(here, '..', 'house-rules', 'check.mts');
  const out = run(process.execPath, ['--experimental-strip-types', '--no-warnings', checker, '--repo', slot, '--all', '--semgrep']);
  if (out.status > 1) return { name: 'house rules', ok: false, count: 0, detail: `the checker crashed: ${out.stderr.split('\n')[0]}`, lines: [] };
  const counts = countByRule(out.stdout);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (update || !existsSync(BASELINE)) {
    writeFileSync(BASELINE, JSON.stringify(counts, null, 2) + '\n');
    return { name: 'house rules', ok: true, count: 0, detail: `${total} findings in ${Object.keys(counts).length} rules, set as the baseline`, lines: [] };
  }
  const worse = overBaseline(counts, JSON.parse(readFileSync(BASELINE, 'utf8')));
  return { name: 'house rules', ok: worse.length === 0, count: worse.length, detail: `${total} findings, ${worse.length} rules over the baseline`, lines: worse.slice(0, 10).map((entry) => `${entry.rule}: ${entry.was} -> ${entry.now}`) };
}

function semgrepRegistry(slot: string): ToolResult {
  const out = run('docker', ['run', '--rm', '-v', `${slot}:/src:ro`, '-w', '/src', 'semgrep/semgrep', 'semgrep', 'scan', '--config', 'p/typescript', '--config', 'p/security-audit', '--json', '--quiet', '--metrics=off', '--disable-version-check', 'ui/src']);
  if (out.status !== 0 && out.status !== 1) return { name: 'semgrep', ok: false, count: 0, detail: `semgrep failed: ${(out.stderr || out.stdout).split('\n')[0]}`, lines: [] };
  return parseSemgrep(out.stdout);
}

function gitleaks(): ToolResult {
  const script = 'git config --global --add safe.directory /repo; gitleaks detect --source /repo --no-banner --redact --exit-code 0 --report-format json --report-path /tmp/report.json >/dev/null 2>&1; cat /tmp/report.json';
  const out = run('docker', ['run', '--rm', '--entrypoint', 'sh', '-v', `${mainCheckout()}:/repo:ro`, 'zricethezav/gitleaks:latest', '-c', script]);
  if (out.status !== 0) return { name: 'gitleaks', ok: false, count: 0, detail: `gitleaks failed: ${(out.stderr || out.stdout).split('\n')[0]}`, lines: [] };
  return parseGitleaks(out.stdout);
}

function npmAudit(slot: string): ToolResult {
  const out = run('npm', ['audit', '--json'], { cwd: join(slot, 'ui') });
  if (!out.stdout.trim()) return { name: 'npm audit', ok: false, count: 0, detail: `npm audit printed nothing: ${out.stderr.split('\n')[0]}`, lines: [] };
  return parseNpmAudit(out.stdout);
}

function recentCppFiles(slot: string, days: number): string[] {
  const log = run('git', ['-C', slot, 'log', `--since=${days}.days`, '--name-only', '--pretty=format:', '--diff-filter=ACMR', '--', 'server/knottyyoga_server/src/*.cpp']).stdout;
  const dirty = run('git', ['-C', slot, 'diff', '--name-only', 'HEAD', '--', 'server/knottyyoga_server/src/*.cpp']).stdout;
  const files = new Set([...log.split(/\r?\n/), ...dirty.split(/\r?\n/)].filter((f) => f.endsWith('.cpp') && existsSync(join(slot, f))));
  return [...files].sort();
}

function cppTools(slot: string, days: number): ToolResult[] {
  const files = recentCppFiles(slot, days).map((f) => f.replace(/^server\//, ''));
  if (!files.length) return [skipped('cppcheck', `no C++ changed in ${days} days`), skipped('clang-tidy', `no C++ changed in ${days} days`)];
  const list = files.map((f) => `/src/${f}`).join(' ');
  const script = [
    'apt-get update -qq >/dev/null 2>&1; apt-get install -y -qq --no-install-recommends cppcheck clang-tidy >/dev/null 2>&1 || { echo INSTALL_FAILED; exit 3; }',
    `echo ==CPPCHECK==; cppcheck --enable=warning --inline-suppr --std=c++17 --quiet --template='{file}:{line}:{severity}:{id}:{message}' ${list} 2>&1`,
    `echo ==TIDY==; clang-tidy -p /build --quiet --checks='-*,bugprone-use-after-move,bugprone-dangling-handle,bugprone-undefined-memory-manipulation,bugprone-infinite-loop,clang-analyzer-core.*' --extra-arg=-Wno-unknown-warning-option ${list.split(' ').filter((f) => !f.endsWith('_test.cpp')).slice(0, 25).join(' ')} 2>&1`,
  ].join('\n');
  const out = run('docker', ['run', '--rm', '-v', `${join(slot, 'server')}:/src:ro`, '-v', 'knottyyoga-linux-build-pinned:/build:ro', 'knottyyoga_build:latest', 'bash', '-c', script]);
  if (out.stdout.includes('INSTALL_FAILED')) return [skipped('cppcheck', 'apt install failed'), skipped('clang-tidy', 'apt install failed')];
  const [, cppcheck = '', tidy = ''] = out.stdout.split(/==CPPCHECK==|==TIDY==/);
  const cppcheckResult = parseCppcheck(cppcheck);
  cppcheckResult.detail += ` in ${files.length} changed files`;
  return [cppcheckResult, parseClangTidy(tidy)];
}

function trivy(): ToolResult {
  const out = run('docker', ['run', '--rm', '-v', '/var/run/docker.sock:/var/run/docker.sock', '-v', 'trivy-cache:/root/.cache', 'aquasec/trivy:latest', 'image', '--severity', 'HIGH,CRITICAL', '--scanners', 'vuln,secret', '--format', 'json', '--quiet', 'knottyyoga_server:latest']);
  if (out.status !== 0 || !out.stdout.trim().startsWith('{')) return { name: 'trivy', ok: false, count: 0, detail: `trivy failed: ${(out.stderr || out.stdout).split('\n').filter(Boolean).pop() ?? ''}`, lines: [] };
  return parseTrivy(out.stdout);
}

requirePack('studio-checks', 'checks\\static-checks');
const args = process.argv.slice(2);
const slot = option(args, 'slot');
const days = Number(option(args, 'days', '7'));
const only = option(args, 'only', '').split(',').filter(Boolean);
const wanted = (name: string) => only.length === 0 || only.includes(name);
const results: ToolResult[] = [];
const attempt = (name: string, tool: () => ToolResult | ToolResult[]) => {
  if (!wanted(name)) return;
  try { const r = tool(); results.push(...(Array.isArray(r) ? r : [r])); } catch (error) { results.push({ name, ok: false, count: 0, detail: `crashed: ${(error as Error).message.split('\n')[0]}`, lines: [] }); }
  const last = results[results.length - 1];
  console.log(`[${last.name}] ${last.skipped ? `not run: ${last.skipped}` : last.detail}`);
  for (const line of last.lines) console.log(`    ${line}`);
};

mkdirSync(dirname(BASELINE), { recursive: true });
attempt('house-rules', () => houseRules(slot, flag(args, 'update-baseline')));
attempt('semgrep', () => semgrepRegistry(slot));
attempt('gitleaks', () => gitleaks());
attempt('npm-audit', () => npmAudit(slot));
attempt('cpp', () => cppTools(slot, days));
attempt('trivy', () => trivy());

const failed = results.filter((result) => !result.ok);
finishNight(failed.length ? 'failed' : 'passed', summaryOf(results));
