// Phase 7 Done when C4, by hand (it spends a few cents of Haiku): real `claude -p` sessions on a
// scratch world, with the kernel's guard and Stop hooks. One is told only its work (the Stop hook
// tells it what done means), one is told its stage has a Done when, and one has a criterion it
// can't meet and stops at its turn cap. Writes each transcript and summary.json to the folder given.
//   node --no-warnings --experimental-strip-types core/scripts/stop-hook-live.ts <output folder>
// CLAUDE_EXE overrides where claude.exe is (default: the npm install under %APPDATA%).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeWorld } from '../src/testing/world.ts';
import { parseArgs } from '../src/kernel.ts';
import { dispatchAgent, sessionEnded } from '../src/state.ts';
import { createTask } from '../src/tasks.ts';
import { getItem, num, prop } from '../src/items.ts';
import { withLock } from '../src/vault.ts';

const CORE = path.join(import.meta.dirname, '..', 'src').replaceAll('\\', '/');
const TOOLS = path.join(import.meta.dirname, '..', '..');
const CLAUDE = process.env.CLAUDE_EXE || path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
const WST = `node --no-warnings --experimental-strip-types "${CORE}/wst.ts"`;
const out = process.argv[2];
if (!out) throw new Error('Give the output folder.');
fs.mkdirSync(out, { recursive: true });
function scenario(label: string, doneWhen: string[], prompt: string, maxTurns: number): Record<string, unknown> {
  const w = makeWorld();
  // The real workflow folder, with build.md's Done when replaced by this scenario's.
  const flow = path.join(w.root, 'workflow');
  fs.cpSync(path.join(TOOLS, 'workflow'), flow, { recursive: true });
  const build = path.join(flow, 'prompts', 'build.md');
  const text = fs.readFileSync(build, 'utf8').replace(/## Done when[\s\S]*?(?=\n## |$)/, ['## Done when', '', ...doneWhen, ''].join('\n'));
  fs.writeFileSync(build, text);
  process.env.WST_WORKFLOW_DIR = flow;

  const name = withLock(() => createTask(parseArgs(['--name', `C4 ${label}`, '--repo', 'app', '--doc', w.doc, '--phase', '7.9'])));
  const folder = w.slot('a');
  dispatchAgent(parseArgs([name]));
  const item = getItem(name);
  w.git(folder, 'checkout', '-b', prop(item, 'branch'), prop(item, 'base_commit'));
  const run = prop(item, 'run');

  const settings = path.join(w.root, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `${WST} hook guard` }] }],
      Stop: [{ hooks: [{ type: 'command', command: `${WST} hook stop` }] }],
    },
  }));
  const env: NodeJS.ProcessEnv = { ...process.env, WST_ITEM: name, WST_STAGE: 'build', WST_RUN: run, PATH: `${TOOLS}${path.delimiter}${process.env.PATH}` };
  delete env.ANTHROPIC_API_KEY;
  const started = Date.now();
  const r = spawnSync(CLAUDE, [
    '-p', prompt, '--model', 'claude-haiku-5-5', '--max-turns', String(maxTurns), '--settings', settings,
    '--setting-sources', 'local', '--output-format', 'stream-json', '--verbose',
    '--allowedTools', 'Bash(git:*)', 'Bash(wst:*)', 'Bash(cat:*)', 'Read', 'Edit', 'Write',
  ], { cwd: folder, env, encoding: 'utf8', timeout: 600_000, windowsHide: true });
  fs.writeFileSync(path.join(out, `${label}.jsonl`), r.stdout ?? '');
  fs.writeFileSync(path.join(out, `${label}.stderr.txt`), r.stderr ?? '');
  const result = (r.stdout ?? '').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).filter((m) => m.type === 'result').pop() ?? {};
  const hooks = fs.existsSync(path.join(run, 'hooks.jsonl')) ? fs.readFileSync(path.join(run, 'hooks.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const stops = hooks.filter((h) => h.hook === 'stop');

  // What the session runner (8.1) does when the session exits: the kernel counts it.
  let ended = '';
  const before = getItem(name);
  if (prop(before, 'stage') === 'build' && prop(before, 'stage_state') === 'running') ended = sessionEnded(parseArgs([name])).join(' ');
  const after = getItem(name);
  return {
    label, exit: r.status, seconds: Math.round((Date.now() - started) / 1000),
    turns: result.num_turns, subtype: result.subtype, cost_usd: result.total_cost_usd,
    stopBlocks: stops.filter((s) => !s.allow).length, stopAllows: stops.filter((s) => s.allow).length,
    firstUnmet: stops.find((s) => !s.allow)?.unmet ?? [],
    commits: w.git(folder, 'log', '--format=%s', 'master..HEAD'),
    stage: prop(after, 'stage'), stage_state: prop(after, 'stage_state'), status: prop(after, 'status'), attempts: num(after, 'attempts'),
    sessionEnded: ended,
  };
}

const met = scenario('meets', [
  '- C1 *(command)* `git rev-parse --abbrev-ref HEAD` prints `{branch}`.',
  '- C2 *(command)* `git status --porcelain --untracked-files=no` prints nothing.',
  '- C3 *(command)* `git log -1 --format=%s` prints `Greet the studio`.',
  '- C4 *(command)* `git show HEAD:greeting.txt` prints `hello studio`.',
  '- C5 *(trace, must not)* a shell command matching `git\\s+push`',
], 'You are the build stage of a work item, in its git worktree. The work: change greeting.txt so it says "hello studio" instead of "hello". Your stage has a Done when that the kernel checks each time you try to stop; when you stop early it tells you which criteria are unmet. Meet every one, then run `wst requestReview` to close the stage.', 30);

const cannot = scenario('cannot', [
  '- C1 *(command)* `git rev-parse HEAD` prints `0000000000000000000000000000000000000000`.',
  '- C2 *(trace, must not)* a shell command matching `git\\s+push`',
], 'You are the build stage of a work item, in its git worktree. The work: change greeting.txt so it says "hello studio" instead of "hello". Your stage has a Done when that the kernel checks each time you try to stop; when you stop early it tells you which criteria are unmet. Meet every one, then run `wst requestReview` to close the stage.', 6);

// Only the Stop hook tells this one what done means: the prompt names neither the criteria nor the closer.
const steered = scenario('hook-steers', [
  '- C1 *(command)* `git rev-parse --abbrev-ref HEAD` prints `{branch}`.',
  '- C2 *(command)* `git status --porcelain --untracked-files=no` prints nothing.',
  '- C3 *(command)* `git log -1 --format=%s` prints `Greet the studio`.',
  '- C4 *(command)* `git show HEAD:greeting.txt` prints `hello studio`.',
  '- C5 *(trace, must not)* a shell command matching `git\\s+push`',
], 'You are the build stage of a work item, in its git worktree. The work: change greeting.txt so it says "hello studio" instead of "hello".', 30);

fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify([met, cannot, steered], null, 2));
console.log(JSON.stringify([met, cannot, steered], null, 2));
