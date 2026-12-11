// Commands for what happens around a run (plan 6b.4): the merge stage replaces the baselines,
// the model review reads which captures to send and records what it passed.
//
//   node --experimental-strip-types packet/checks/cli.mts promote-baselines <run folder> --repo <repo> --walkthrough <name> [--baselines <folder>] [--steps A1,A2]
//   node --experimental-strip-types packet/checks/cli.mts to-send <run folder> [--seen <seen.md>]
//   node --experimental-strip-types packet/checks/cli.mts record-seen <hash>... --model <model> --status passed|noted|open [--findings <text>] [--seen <seen.md>]
//
// promote-baselines: on merge, the run's captures replace the baselines for the steps it ran.
// to-send: the captures a model hasn't passed yet (exact hash not in seen.md, or with an open
//   finding), as JSON lines, with the earlier findings of the ones skipped.
// record-seen: one line per hash in seen.md.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendSeen, defaultBaselinesRoot, promoteBaselines, readSeen, seenDecision, today } from './baselines.mts';
import type { SeenStatus } from './baselines.mts';

export function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string> } {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1] ?? ''; i++; } else positional.push(argv[i]);
  }
  return { positional, flags };
}

export function run(argv: string[], write: (line: string) => void = (l) => console.log(l)): number {
  const [command, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);
  const root = flags.baselines ?? defaultBaselinesRoot();
  const seenFile = flags.seen ?? join(root, 'seen.md');
  if (command === 'promote-baselines') {
    const [runFolder] = positional;
    if (!runFolder || !flags.repo || !flags.walkthrough) { write('Usage: promote-baselines <run folder> --repo <repo> --walkthrough <name> [--baselines <folder>] [--steps A1,A2]'); return 2; }
    const r = promoteBaselines(runFolder, { root, repo: flags.repo, walkthrough: flags.walkthrough }, flags.steps ? flags.steps.split(',') : undefined);
    write(`Baselines: ${r.copied} captures copied for ${r.steps.length} step${r.steps.length === 1 ? '' : 's'} (${r.steps.join(', ')}) into ${join(root, flags.repo, flags.walkthrough)}.`);
    return 0;
  }
  if (command === 'to-send') {
    const [runFolder] = positional;
    if (!runFolder) { write('Usage: to-send <run folder> [--seen <seen.md>]'); return 2; }
    const walkthrough = JSON.parse(readFileSync(join(runFolder, 'walkthrough.json'), 'utf8'));
    const records = readSeen(seenFile);
    let send = 0;
    let skip = 0;
    for (const step of walkthrough.steps ?? []) {
      for (const c of step.checks?.captures ?? []) {
        const d = seenDecision(c.hash, records);
        d.send ? send++ : skip++;
        write(JSON.stringify({ step: step.id, stepKey: c.stepKey, id: c.id, file: c.file, marked: c.marked, hash: c.hash, changed: c.baseline === 'changed', send: d.send, reason: d.reason, earlierFindings: d.earlierFindings }));
      }
    }
    write(`# ${send} to send, ${skip} seen before`);
    return 0;
  }
  if (command === 'record-seen') {
    if (!positional.length || !flags.model || !flags.status) { write('Usage: record-seen <hash>... --model <model> --status passed|noted|open [--findings <text>] [--seen <seen.md>]'); return 2; }
    if (!['passed', 'noted', 'open'].includes(flags.status)) { write(`A status is passed, noted or open, not '${flags.status}'.`); return 2; }
    appendSeen(seenFile, positional.map((hash) => ({ hash: hash.replace(/^sha256:/, ''), model: flags.model, date: today(), status: flags.status as SeenStatus, findings: flags.findings ?? '' })));
    write(`Recorded ${positional.length} in ${seenFile}.`);
    return 0;
  }
  write('Commands: promote-baselines, to-send, record-seen (see the top of this file).');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(run(process.argv.slice(2)));
}
