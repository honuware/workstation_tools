// git, run without a shell (arguments are never parsed twice).
import { spawnSync } from 'node:child_process';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(program: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): RunResult {
  const r = spawnSync(program, args, { cwd, encoding: 'utf8', windowsHide: true, env: env ?? process.env, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs });
  if (r.error) return { code: 127, stdout: '', stderr: r.error.message };
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** git never asks for a password here: the kernel may hold the lock, and nobody is at a prompt. */
const GIT_ENV = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });

export function git(cwd: string, ...args: string[]): RunResult {
  return run('git', args, cwd, GIT_ENV());
}

/** A git command that talks to a remote: as git(), and given up after `timeoutMs`. */
export function gitRemote(cwd: string, timeoutMs: number, ...args: string[]): RunResult {
  return run('git', args, cwd, GIT_ENV(), timeoutMs);
}

/** git's trimmed output, or throws with git's message. */
export function gitOut(cwd: string, ...args: string[]): string {
  const r = git(cwd, ...args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

/** A commit's full id, or '' when it doesn't resolve. */
export function revParse(cwd: string, rev: string): string {
  const r = git(cwd, 'rev-parse', '--verify', '--quiet', `${rev}^{commit}`);
  return r.code === 0 ? r.stdout.trim() : '';
}

export function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  return git(cwd, 'merge-base', '--is-ancestor', ancestor, descendant).code === 0;
}

export function parents(cwd: string, commit: string): string[] {
  const line = gitOut(cwd, 'rev-list', '--parents', '-n', '1', commit);
  return line.split(/\s+/).slice(1);
}

/** Commits in `range` (git rev-list), newest first. */
export function revList(cwd: string, range: string): string[] {
  const out = gitOut(cwd, 'rev-list', range);
  return out ? out.split(/\r?\n/) : [];
}
