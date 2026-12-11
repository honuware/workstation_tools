// Runs the semgrep rules (rules/*.yml) from semgrep's Docker image and turns the result into the
// same Finding shape as the regex checker. Semgrep has no native Windows build, and the Docker
// image needs no install: `docker pull semgrep/semgrep` once.

import { spawnSync } from 'node:child_process';
import type { Finding } from './lib.mts';

export const SEMGREP_IMAGE = process.env.HOUSE_RULES_SEMGREP_IMAGE ?? 'semgrep/semgrep';
const SEMGREP_FILES = /\.(ts|html|scss)$/;
const FILES_PER_RUN = 150;

export function isDockerAvailable(): boolean {
  const result = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 20000 });
  return result.status === 0;
}

type SemgrepResult = {
  check_id: string;
  path: string;
  start: { line: number };
  extra: { message: string; metadata?: { source?: string } };
};

export function runSemgrepOnce(sourceRoot: string, rulesDir: string, files: string[]): { findings: Finding[]; errors: string[] } {
  const args = [
    'run', '--rm',
    '-v', `${sourceRoot}:/src:ro`,
    '-v', `${rulesDir}:/rules:ro`,
    '-w', '/src',
    SEMGREP_IMAGE,
    'semgrep', 'scan',
    '--config', '/rules',
    '--json', '--quiet', '--metrics=off', '--disable-version-check', '--no-git-ignore',
    ...files,
  ];
  const result = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`semgrep failed (exit ${result.status}): ${(result.stderr || result.stdout).slice(0, 2000)}`);
  }
  const parsed = JSON.parse(result.stdout) as { results: SemgrepResult[]; errors?: { message?: string; path?: string }[] };
  const findings = parsed.results.map((entry) => ({
    file: entry.path.replace(/\\/g, '/'),
    line: entry.start.line,
    rule: entry.check_id.slice(entry.check_id.lastIndexOf('.') + 1),
    message: entry.extra.message,
    source: entry.extra.metadata?.source ?? 'MISSING SOURCE',
  }));
  const errors = (parsed.errors ?? []).map((error) => `${error.path ?? ''}: ${error.message ?? ''}`);
  return { findings, errors };
}

export function runSemgrep(repoRoot: string, paths: string[], rulesDir: string): { findings: Finding[]; errors: string[] } {
  const files = paths.filter((path) => SEMGREP_FILES.test(path) && !/(^|\/)(node_modules|out|dist|\.angular)\//.test(path));
  const findings: Finding[] = [];
  const errors: string[] = [];
  for (let start = 0; start < files.length; start += FILES_PER_RUN) {
    const run = runSemgrepOnce(repoRoot, rulesDir, files.slice(start, start + FILES_PER_RUN));
    findings.push(...run.findings);
    errors.push(...run.errors);
  }
  return { findings, errors };
}
