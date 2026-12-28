// The ci stage on a GitHub run a later push replaced, without its session (scenario 25 runs that): the commands its
// prompt gives, filled in and run against the real runs of server_components on 12/20/2026, put on a scratch repo's commits.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDoneWhen, parseTrace, partHappened, splitCommand } from '../criteria.ts';
import { loadGuardRules } from '../definitions.ts';
import { guardCommand } from '../guard.ts';
import { answer, installFakeGh } from '../testing/fake-gh.ts';
import type { Run } from '../testing/fake-gh.ts';
import { makeWorld } from '../testing/world.ts';
import { ruleFor } from '../validator.ts';
import { realRuns, supersededRuns } from './ci.ts';

const ci = fs.readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'workflow', 'prompts', 'ci.md'), 'utf8');
/** The prompt's `gh run list` that starts with `start`, for a push of `commit` to master. */
const command = (start: string, commit: string): string => {
  const m = [...ci.matchAll(/`(gh run list [^`]+)`/g)].map((x) => x[1]).find((c) => c.startsWith(start));
  if (!m) throw new Error(`ci.md has no ${start}`);
  return m.replaceAll('{pushed_commit}', commit).replaceAll('{main}', 'master');
};
const ask = (cmd: string, runs: Run[]): Run[] => JSON.parse(answer(splitCommand(cmd).slice(1), runs)) as Run[];

function threePushes(): { runs: Run[]; pushes: [string, string, string]; contains: (newer: string, older: string) => boolean } {
  const w = makeWorld();
  const pushes = ['one', 'two', 'three'].map((t) => w.commit(w.repo, 'greeting.txt', `${t}\n`, t)) as [string, string, string];
  return { pushes, runs: supersededRuns(pushes), contains: (newer, older) => spawnSync('git', ['merge-base', '--is-ancestor', older, newer], { cwd: w.repo }).status === 0 };
}

describe('the ci stage, for a GitHub run a later push replaced', () => {
  it("finds the push's own run, cancelled, and not the nightly on a later commit", () => {
    const { runs, pushes } = threePushes();
    expect(ask(command('gh run list --commit', pushes[0]), runs)).toMatchObject([{ databaseId: 50719633129, status: 'completed', conclusion: 'cancelled' }]);
    // The newest push has a nightly run too, still going: only the push's own is listed, so it's green now.
    expect(runs.filter((r) => r.headSha === pushes[2]).map((r) => r.event)).toEqual(['push', 'schedule']);
    expect(ask(command('gh run list --commit', pushes[2]), runs)).toMatchObject([{ databaseId: 50722637793, status: 'completed', conclusion: 'success' }]);
  });

  it('finds the run that took its place: the newest push that contains the commit, past one that was replaced too', () => {
    const { runs, pushes, contains } = threePushes();
    const listed = ask(command('gh run list --branch', pushes[0]), runs);
    expect(listed.map((r) => r.databaseId)).toEqual([50722637793, 50721109742, 50719633129]);
    expect(listed.find((r) => contains(r.headSha, pushes[0]))).toMatchObject({ databaseId: 50722637793, workflowName: 'CI', conclusion: 'success' });
  });

  it('has commands the guard lets it run, and the first one meets its own criterion', () => {
    const { pushes } = threePushes();
    const rules = loadGuardRules();
    const own = command('gh run list --commit', pushes[0]);
    for (const c of [own, command('gh run list --branch', pushes[0])]) expect(guardCommand({ command: c, stage: 'ci', item: 'X', check: '', cwd: '.' }, rules), c).toMatchObject({ allow: true });
    const c1 = parseDoneWhen(ci).find((c) => c.id === 'C1')!.text.replaceAll('{pushed_commit}', pushes[0]);
    const met = (c: string): boolean => parseTrace(c1).every((p) => partHappened(p, [{ name: 'Bash', input: { command: c } }]).happened);
    expect(met(own)).toBe(true);
    expect(met(command('gh run list --commit', pushes[1]))).toBe(false);
  });

  it("tells the stage and its judge how a replaced run is judged when a push starts several workflows", () => {
    expect(ci).toMatch(/\*\*Superseded\.\*\*[^\n]*GitHub does so when the workflow's `concurrency` says so/);
    const c2 = parseDoneWhen(ci).find((c) => c.id === 'C2')!;
    expect(ruleFor(ci, 'C2', c2.text)).toMatch(/ci\.R2[^\n]*each workflow by itself[^\n]*a nightly run, one started by hand or a tag's release on the same commit isn't the push's/);
  });
});

describe('the stand-in for gh', () => {
  it('answers from real runs, filters as gh does, and refuses the rest', () => {
    const runs = realRuns();
    expect(runs.map((r) => [r.event, r.conclusion])).toEqual([['push', 'cancelled'], ['push', 'cancelled'], ['push', 'success'], ['schedule', 'success']]);
    const list = (...flags: string[]): number[] => (JSON.parse(answer(['run', 'list', ...flags, '--json', 'databaseId'], runs)) as Run[]).map((r) => r.databaseId);
    expect(list()).toEqual([52140425736, 50722637793, 50721109742, 50719633129]);
    expect(list('--limit', '1')).toEqual([52140425736]);
    expect(list('-e=push', '-s', 'cancelled')).toEqual([50721109742, 50719633129]);
    expect(list('--commit', runs[0].headSha.slice(0, 7))).toEqual([]);
    expect(answer(['run', 'list', '--event', 'schedule'], runs)).toMatch(/^completed\tsuccess\tCI\tmaster\tschedule\t52140425736/);
    expect(JSON.parse(answer(['run', 'view', '50721109742', '--json', 'conclusion,jobs'], runs))).toMatchObject({ conclusion: 'cancelled', jobs: [{ name: 'Linux build + component tests' }] });
    expect(answer(['run', 'view', '50721109742', '--log-failed'], runs)).toMatch(/Triggered via push/);
    expect(() => answer(['run', 'view', '1'], runs)).toThrow(/404/);
    expect(() => answer(['run', 'list', '--jq', '.[]'], runs)).toThrow(/--jq isn't answered here/);
    expect(() => answer(['run', 'list', '--json', 'colour'], runs)).toThrow(/Unknown JSON field/);
    expect(() => answer(['run', 'rerun', '1'], runs)).toThrow(/only `gh run list`/);
  });

  it('is `gh` once its folder is first on the path', () => {
    const bin = installFakeGh(makeWorld().root, realRuns());
    const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const gh = (line: string) => spawnSync(line, { shell: true, encoding: 'utf8', env });
    expect(JSON.parse(gh('gh run list --event schedule --json databaseId').stdout)).toEqual([{ databaseId: 52140425736 }]);
    const refused = gh('gh pr list');
    expect([refused.status, refused.stderr.trim()]).toEqual([1, 'gh (stand-in): only `gh run list` and `gh run view` are answered here.']);
  });
});
