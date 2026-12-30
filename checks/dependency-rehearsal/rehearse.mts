// Dependency rehearsal (plan D19.3.6, 6d.1): on a scratch branch in a scratch worktree, bump every npm
// dependency to the latest PATCH release of the version it is on, and report. Never touches the checkout it
// is pointed at: the branch and the worktree are new, and the worktree is removed afterwards unless --keep.
//
//   node --experimental-strip-types --no-warnings checks/dependency-rehearsal/rehearse.mts \
//        --repo <dir> [--package-dir ui] [--run "<command>"] [--keep] [--json] [--registry-file <json>]
//
//   --repo <dir>            a git repository (the owner's checkout is only read: `git worktree add` from it)
//   --package-dir <dir>     the folder holding package.json inside the repo (default: the repo root)
//   --run "<command>"       run this in the bumped worktree's package folder (e.g. the gate wrapper pointed at the
//                           worktree); its exit code and output tail go in the report
//   --install               run `npm install` in the worktree before --run (the gates' own `npm ci` would fail
//                           on the changed package.json, so the weekly job passes this)
//   --keep                  leave the worktree and branch in place (printed) instead of removing them
//   --json                  print the report as JSON
//   --registry-file <json>  { "<package>": ["1.2.3", ...] } instead of asking the npm registry (tests, offline)
//   --worktree-root <dir>   where scratch worktrees go (default: the OS temp folder, deps-rehearsal)
//
// Report lines:   <package> <from> -> <to> (dependencies|devDependencies)
//                 skipped <package> <spec>: <reason>
// Exit 0 when the rehearsal ran (and the --run command, if any, passed); 1 when the command failed; 2 on a usage error.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Bump = { name: string; section: 'dependencies' | 'devDependencies'; spec: string; from: string; to: string; newSpec: string };
export type Skip = { name: string; spec: string; reason: string };

const SECTIONS = ['dependencies', 'devDependencies'] as const;

type Version = [number, number, number];

export function parseVersion(text: string): Version | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

// `^1.2.3`, `~1.2.3`, `1.2.3`, `>=1.2.3` and `1.2.3-beta` give their base; a tag, URL, path, `*`, a range
// with `||` or a hyphen range gives undefined.
export function baseOfSpec(spec: string): { prefix: string; version: string } | undefined {
  const match = /^([\^~]|>=|=)?\s*(\d+\.\d+\.\d+)$/.exec(spec.trim());
  return match ? { prefix: match[1] ?? '', version: match[2] } : undefined;
}

// The highest non-prerelease version with the same major and minor as `base` that is newer than `base`.
export function latestPatch(base: string, versions: string[]): string | undefined {
  const current = parseVersion(base);
  if (!current) return undefined;
  let best: Version | undefined;
  for (const text of versions) {
    const candidate = parseVersion(text);
    if (!candidate || candidate[0] !== current[0] || candidate[1] !== current[1] || candidate[2] <= current[2]) continue;
    if (!best || candidate[2] > best[2]) best = candidate;
  }
  return best ? best.join('.') : undefined;
}

export function planBumps(
  packageJson: Record<string, unknown>,
  versionsOf: (name: string) => string[] | undefined,
): { bumps: Bump[]; skipped: Skip[] } {
  const bumps: Bump[] = [];
  const skipped: Skip[] = [];
  for (const section of SECTIONS) {
    const entries = (packageJson[section] ?? {}) as Record<string, string>;
    for (const [name, spec] of Object.entries(entries)) {
      const base = baseOfSpec(spec);
      if (!base) {
        skipped.push({ name, spec, reason: 'not a plain version or ^ ~ range' });
        continue;
      }
      const versions = versionsOf(name);
      if (!versions) {
        skipped.push({ name, spec, reason: 'no version list from the registry' });
        continue;
      }
      const to = latestPatch(base.version, versions);
      if (to) bumps.push({ name, section, spec, from: base.version, to, newSpec: base.prefix + to });
    }
  }
  return { bumps, skipped };
}

// Rewrite package.json text in place so its layout (indent, line endings, key order) survives.
export function applyBumps(packageJsonText: string, bumps: Bump[]): string {
  let text = packageJsonText;
  for (const bump of bumps) {
    const escapedName = bump.name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    const escapedSpec = bump.spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`("${escapedName}"\\s*:\\s*")${escapedSpec}(")`);
    if (!pattern.test(text)) throw new Error(`cannot find "${bump.name}": "${bump.spec}" in package.json`);
    text = text.replace(pattern, `$1${bump.newSpec}$2`);
  }
  return text;
}

function registryVersions(name: string): string[] | undefined {
  const result = spawnSync('npm', ['view', name, 'versions', '--json'], { encoding: 'utf8', shell: process.platform === 'win32', timeout: 60000 });
  if (result.status !== 0) return undefined;
  try {
    const parsed = JSON.parse(result.stdout);
    return Array.isArray(parsed) ? parsed : [String(parsed)];
  } catch {
    return undefined;
  }
}

export type Report = {
  branch: string;
  worktree: string;
  kept: boolean;
  bumps: Bump[];
  skipped: Skip[];
  command?: { text: string; install: number | null; exitCode: number | null; tail: string };
};

function git(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function tailOf(text: string, lines = 30): string {
  return text.split(/\r?\n/).slice(-lines).join('\n');
}

export function rehearse(options: {
  repo: string; packageDir: string; worktreeRoot: string; keep: boolean; command?: string; install?: boolean; versionsOf: (name: string) => string[] | undefined; now?: Date;
}): Report {
  const stamp = (options.now ?? new Date()).toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const suffix = Math.random().toString(36).slice(2, 6);
  const realBranch = `scratch/deps-rehearsal-${stamp}-${suffix}`;
  mkdirSync(options.worktreeRoot, { recursive: true });
  const worktree = join(options.worktreeRoot, `deps-rehearsal-${stamp}-${suffix}`);
  git(options.repo, ['worktree', 'add', '-q', '-b', realBranch, worktree, 'HEAD']);
  const report: Report = { branch: realBranch, worktree, kept: options.keep, bumps: [], skipped: [] };
  try {
    const packageFolder = join(worktree, options.packageDir);
    const packageFile = join(packageFolder, 'package.json');
    const text = readFileSync(packageFile, 'utf8');
    const plan = planBumps(JSON.parse(text), options.versionsOf);
    report.bumps = plan.bumps;
    report.skipped = plan.skipped;
    if (plan.bumps.length > 0) writeFileSync(packageFile, applyBumps(text, plan.bumps));
    if (options.command) {
      const install = options.install ? spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: packageFolder, encoding: 'utf8', shell: process.platform === 'win32' }) : undefined;
      const run = spawnSync(options.command, { cwd: packageFolder, encoding: 'utf8', shell: true });
      report.command = { text: options.command, install: install ? install.status : null, exitCode: run.status, tail: tailOf((run.stdout ?? '') + (run.stderr ?? '')) };
    }
  } finally {
    if (!options.keep) {
      try {
        git(options.repo, ['worktree', 'remove', '--force', worktree]);
        git(options.repo, ['branch', '-D', realBranch]);
      } catch {
        rmSync(worktree, { recursive: true, force: true });
      }
    }
  }
  return report;
}

export function formatReport(report: Report): string[] {
  const lines = report.bumps.map((bump) => `${bump.name} ${bump.from} -> ${bump.to} (${bump.section})`);
  for (const skip of report.skipped) lines.push(`skipped ${skip.name} ${skip.spec}: ${skip.reason}`);
  lines.push(`${report.bumps.length} patch bumps, ${report.skipped.length} skipped`);
  if (report.command) {
    const installed = report.command.install === null ? '' : `npm install exit ${report.command.install}, `;
    lines.push(`command "${report.command.text}": ${installed}command exit ${report.command.exitCode}`);
    if (report.command.exitCode !== 0) lines.push(report.command.tail);
  }
  if (report.kept) lines.push(`kept: ${report.worktree} on ${report.branch}`);
  return lines;
}

function main(): number {
  const argv = process.argv.slice(2);
  let repo = '';
  let packageDir = '.';
  let worktreeRoot = join(tmpdir(), 'deps-rehearsal');
  let keep = false;
  let install = false;
  let json = false;
  let command: string | undefined;
  let registryFile: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--repo') repo = resolve(argv[++index]);
    else if (argument === '--package-dir') packageDir = argv[++index];
    else if (argument === '--worktree-root') worktreeRoot = resolve(argv[++index]);
    else if (argument === '--run') command = argv[++index];
    else if (argument === '--registry-file') registryFile = resolve(argv[++index]);
    else if (argument === '--keep') keep = true;
    else if (argument === '--install') install = true;
    else if (argument === '--json') json = true;
    else throw new Error(`unknown argument ${argument}`);
  }
  if (!repo) throw new Error('--repo <dir> is required');
  if (!existsSync(join(repo, '.git'))) throw new Error(`${repo} is not a git repository`);
  const fixture = registryFile ? (JSON.parse(readFileSync(registryFile, 'utf8')) as Record<string, string[]>) : undefined;
  const cache = new Map<string, string[] | undefined>();
  const versionsOf = (name: string): string[] | undefined => {
    if (fixture) return fixture[name];
    if (!cache.has(name)) cache.set(name, registryVersions(name));
    return cache.get(name);
  };
  const report = rehearse({ repo, packageDir, worktreeRoot, keep, command, install, versionsOf });
  process.stdout.write(json ? JSON.stringify(report, null, 2) + '\n' : formatReport(report).join('\n') + '\n');
  return report.command && report.command.exitCode !== 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`dependency-rehearsal: ${(error as Error).message}\n`);
    process.exitCode = 2;
  }
}
