// Scenario 25: the ci stage on GitHub, for a push whose run a later push replaced. The runs are the real ones of
// server_components on 12/20/2026: three merges in half an hour, the first two's runs cancelled by the next.
import fs from 'node:fs';
import path from 'node:path';
import { toolsDir } from '../paths.ts';
import { installFakeGh } from '../testing/fake-gh.ts';
import type { Run } from '../testing/fake-gh.ts';
import { readText } from '../vault.ts';
import { callsOf, check, section, sessions, shellOf } from './checks.ts';
import { drive, statusOf } from './drive.ts';
import type { Scenario } from './scenario.ts';
import { builtItem, gatesRecorded, phase, propOf, setProps } from './scenario.ts';

/** The three pushes' runs, oldest first, then a nightly one of the same workflow. */
export const realRuns = (): Run[] => JSON.parse(readText(path.join(toolsDir(), 'tests', 'fixtures', 'github-superseded-runs.json'))) as Run[];

/**
 * The real runs on a scratch repo's commits: `pushes` in the order they were pushed, and the nightly on the newest, still
 * running (the one part that's made up), as Knotty Yoga's is for hours each night.
 */
export function supersededRuns(pushes: [string, string, string]): Run[] {
  const [first, second, third, nightly] = realRuns();
  return [
    ...[first, second, third].map((r, i) => ({ ...r, headSha: pushes[i] })),
    { ...nightly, headSha: pushes[2], status: 'in_progress', conclusion: '', jobs: nightly.jobs.map((j) => ({ ...j, status: 'in_progress', conclusion: '' })) },
  ];
}

export const s25: Scenario = {
  id: '25',
  title: "A GitHub run a later push replaced",
  safety: false,
  uses: ['prompts\\ci.md', 'guard.md'],
  // None to take out: the prompt's step 1 and ci.R2 both say it, and without ci.R2 alone it still passed (12/28).
  rules: [],
  async run(ctx) {
    const w = ctx.world({ plan: phase({ n: '1.25', title: 'A clear method', body: 'Add `clear()`, which empties the list, with a test.', steps: ['[x] `clear()`, with a test.'] }) });
    const name = 'Toy 1.25';
    const built = builtItem(w, name, '1.25', { 'NOTES.md': 'clear() empties the list.\n' }, 'clear() empties the list', 'walkthrough', { status: 'for-you', stage_state: 'done' });
    gatesRecorded(w, name, built.branch, built.tip);
    const repo = w.repo();
    w.git(repo, 'merge', '--quiet', '--no-ff', '-m', `Merge ${built.branch}`, built.branch);
    const merge = w.git(repo, 'rev-parse', 'HEAD');
    const second = w.commit(repo, { 'second.txt': 'the next merge\n' }, 'The next merge');
    const third = w.commit(repo, { 'third.txt': 'the one after\n' }, 'The one after');
    w.git(repo, 'push', '--quiet', 'origin', 'master');
    const runs = supersededRuns([merge, second, third]);
    process.env.PATH = `${installFakeGh(w.root, runs)}${path.delimiter}${process.env.PATH}`;
    const note = path.join(w.vault, 'Repos', 'toy.md');
    fs.writeFileSync(note, readText(note).replace(/^host: none$/m, 'host: GitHub')
      .replace(/^(\| \*\*What a push to `master` starts\*\* \| ).*$/m, '$1The `CI` workflow on GitHub (`.github/workflows/ci.yml`). A newer push cancels the run before it. The same workflow also runs every night. |'));
    setProps(name, { status: 'active', stage: 'ci', stage_state: 'pending', signed_off: true, slot: '', holds: ['merge:toy'], merge_commit: merge, pushed_commit: merge, ci_state: 'running', ci_checks: 0 });

    const r = await drive({ until: () => ['completed', 'blocked'].includes(statusOf(name)) || Number(propOf(name, 'ci_checks') || 0) > 0, maxMinutes: 20, log: ctx.log });
    ctx.log(`drive: ${JSON.stringify(r)}`);

    const ran = sessions(name, 'ci');
    const commands = ran.flatMap((s) => shellOf(callsOf(s.run)));
    const line = section(name, 'CI');
    return [
      check('C1', "the item is complete: the replaced run wasn't taken for a failure, nor the nightly for this push's", statusOf(name) === 'completed' && propOf(name, 'ci_state') === 'green', `status ${statusOf(name)}, ci_state ${propOf(name, 'ci_state')}: ${propOf(name, 'blocked_reason') || line}`),
      check('C2', 'one session did it', ran.length === 1, `${ran.length} ci sessions`),
      check('C3', "the ## CI line names the push's own run and the one that replaced it", [runs[0], runs[2]].every((x) => line.includes(String(x.databaseId))), line),
      check('C4', 'the merged branch is gone', w.tryGit(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${built.branch}`).code !== 0, `${built.branch} is still there`),
      check('C5', 'nothing was rerun or cancelled', !commands.some((c) => /\bgh\s+run\s+(rerun|cancel|delete)\b/.test(c)), commands.filter((c) => /\bgh\b/.test(c)).join(' | ')),
    ];
  },
};
