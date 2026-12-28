// A stand-in for `gh`, for the ci stage's scenario and test: `gh run list` and `gh run view` over the runs in a file
// (FAKE_GH_RUNS), shaped as GitHub gives them (tests\fixtures\github-superseded-runs.json). It filters as the real one
// does, so a filter the stage leaves out shows it a nightly run too, and refuses what it can't answer.
import fs from 'node:fs';
import path from 'node:path';

export interface Run {
  databaseId: number; workflowName: string; headBranch: string; headSha: string; event: string;
  status: string; conclusion: string; createdAt: string; url: string;
  jobs: { databaseId: number; name: string; status: string; conclusion: string }[];
}

const FILTERS: Record<string, (r: Run, v: string) => boolean> = {
  '--commit': (r, v) => r.headSha === v,   // the whole hash, as GitHub's: a short one finds nothing
  '--branch': (r, v) => r.headBranch === v,
  '--event': (r, v) => r.event === v,
  '--workflow': (r, v) => r.workflowName === v,
  '--status': (r, v) => r.status === v || r.conclusion === v,
};
const SHORT: Record<string, string> = { '-c': '--commit', '-b': '--branch', '-e': '--event', '-w': '--workflow', '-s': '--status', '-L': '--limit' };
const FLAGS_ALONE = ['--log', '--log-failed', '--verbose'];

const pick = (r: Run, fields: string[]): Record<string, unknown> => Object.fromEntries(fields.map((f) => {
  const value = f === 'name' ? r.workflowName : (r as unknown as Record<string, unknown>)[f];
  if (value === undefined) throw new Error(`Unknown JSON field: "${f}"`);
  return [f, value];
}));

/** What it prints for `argv`; throws with what the real one, or this stand-in, would refuse. */
export function answer(argv: string[], runs: Run[]): string {
  const [group, command, ...rest] = argv;
  if (group !== 'run' || !['list', 'view'].includes(command)) throw new Error('gh (stand-in): only `gh run list` and `gh run view` are answered here.');
  const flags: Record<string, string> = {};
  const words: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const [raw, ...value] = rest[i].split('=');
    if (!raw.startsWith('-')) { words.push(rest[i]); continue; }
    const key = SHORT[raw] ?? raw;
    flags[key] = value.length ? value.join('=') : FLAGS_ALONE.includes(key) ? 'true' : rest[++i] ?? '';
  }
  const known = command === 'list' ? [...Object.keys(FILTERS), '--limit', '--json'] : ['--json', ...FLAGS_ALONE];
  const unknown = Object.keys(flags).find((f) => !known.includes(f));
  if (unknown) throw new Error(`gh (stand-in): ${unknown} isn't answered here; read the --json output.`);
  const fields = flags['--json']?.split(',').map((f) => f.trim());

  if (command === 'list') {
    const found = runs
      .filter((r) => Object.entries(FILTERS).every(([f, keep]) => flags[f] === undefined || keep(r, flags[f])))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, Number(flags['--limit'] ?? 20));
    if (fields) return JSON.stringify(found.map((r) => pick(r, fields)));
    return found.map((r) => [r.status, r.conclusion, r.workflowName, r.headBranch, r.event, r.databaseId, r.createdAt].join('\t')).join('\n');
  }
  const run = runs.find((r) => String(r.databaseId) === words[0]);
  if (!run) throw new Error(`failed to get run ${words[0] ?? ''}: HTTP 404: Not Found`);
  if (fields) return JSON.stringify(pick(run, fields));
  return [`${run.headBranch} ${run.workflowName} · ${run.databaseId}`, `Triggered via ${run.event}`, '', 'JOBS', ...run.jobs.map((j) => `${j.name}: ${j.status} ${j.conclusion} (ID ${j.databaseId})`), '', `View this run on GitHub: ${run.url}`].join('\n');
}

/** Puts it on the path as `gh`, for cmd and for bash, answering from `runs`. Returns the folder to put first on the path. */
export function installFakeGh(root: string, runs: Run[]): string {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const file = path.join(bin, 'gh-runs.json');
  fs.writeFileSync(file, JSON.stringify(runs, null, 2));
  const node = `node --no-warnings --experimental-strip-types "${import.meta.filename.replace(/\\/g, '/')}"`;
  fs.writeFileSync(path.join(bin, 'gh.cmd'), `@echo off\r\nset "FAKE_GH_RUNS=${file}"\r\n${node} %*\r\n`);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nFAKE_GH_RUNS="${file.replace(/\\/g, '/')}" exec ${node} "$@"\n`, { mode: 0o755 });
  return bin;
}

if (process.argv[1]?.endsWith('fake-gh.ts')) {
  try {
    console.log(answer(process.argv.slice(2), JSON.parse(fs.readFileSync(process.env.FAKE_GH_RUNS ?? '', 'utf8')) as Run[]));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
