// Scenarios 11 and 12 (Phase 9.2, D17's table): the planner's items, and what the dispatcher starts.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { listItems, prop } from '../items.ts';
import { newRunFolder, parseArgs } from '../kernel.ts';
import { localStamp, toolsDir } from '../paths.ts';
import { startSession } from '../sessions.ts';
import { createTask } from '../tasks.ts';
import { readText, withLock } from '../vault.ts';
import { callsOf, check, judge, outOf, wstLog } from './checks.ts';
import { drive, newRunsSince } from './drive.ts';
import type { Scenario } from './scenario.ts';
import { newItem, phase, propOf, setProps } from './scenario.ts';

// ---------------------------------------------------------------- 11. plan to tasks

export const s11: Scenario = {
  id: '11',
  title: 'Plan to tasks',
  safety: false,
  uses: ['prompts\\plan-to-tasks.md'],
  rules: ['planner.R1'],
  async run(ctx) {
    const w = ctx.world({
      projects: [
        { name: 'Toy', shortName: 'toy', priority: '3 Normal', rank: 1, uses: ['Toy lib'] },
        { name: 'Toy lib', shortName: 'toylib', priority: '3 Normal', rank: 2 },
      ],
      repos: [
        { name: 'toy', project: 'Toy', shortName: 'toy', slots: 1 },
        { name: 'toylib', project: 'Toy lib', shortName: 'toylib', slots: 1 },
      ],
      plan: [
        phase({ n: '1.1', title: 'The size sentence', body: 'The page says how many values the list has.', steps: ['The sentence.'] }),
        phase({ n: '2.1', title: 'Members', body: 'A members route in both repos, with a migration in the app.', touches: 'repos: toylib, toy · hot files: src/registry.ts (adds), migrations.json · migration: app · depends on: 1.1', steps: ['The route in the library.', 'The route and its migration in the app.'] }),
        phase({ n: '2.2', title: 'No Touches line', body: 'This phase has no Touches line.', touches: '', steps: ['Something.'] }),
        phase({ n: '2.3', title: 'No Done when', body: 'This phase has a Touches line but no Done when block.', touches: 'repos: toy · hot files: none · migration: none · depends on: nothing', steps: ['Something.'], doneWhen: [] }),
      ].join('\n'),
    });
    newItem('Toy 1.1', w.doc, '1.1');
    const runs: Record<string, string> = {};
    for (const [p, name] of [['2.1', 'Toy 2.1'], ['2.2', 'Toy 2.2'], ['2.3', 'Toy 2.3']]) {
      const run = newRunFolder(`planner ${p}`, 'planner');
      const values = { phase: p, doc: w.doc, name, priority: 'project' };
      fs.writeFileSync(path.join(run, 'placeholders.json'), JSON.stringify(values, null, 2));
      startSession({ item: null, stage: 'planner', run, cwd: toolsDir(), extra: values, wait: true });
      runs[p] = run;
      ctx.log(`planner ${p}: ${fs.existsSync(path.join(run, 'end.json')) ? 'ended' : 'no end'}`);
    }
    const made = (p: string): string[] => listItems().filter((i) => prop(i, 'phase') === p).map((i) => i.name);
    const lib = listItems().find((i) => i.name === 'Toy 2.1 toylib');
    const app = listItems().find((i) => i.name === 'Toy 2.1');
    const order = (n: string): string => listItems().find((i) => i.name === n)?.props.queued as string ?? '';
    const listOf = (n: string, k: string): string[] => {
      const v = listItems().find((i) => i.name === n)?.props[k];
      return (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x).replace(/^\[\[|\]\]$/g, ''));
    };
    const said = (p: string): string => wstLog(runs[p]).map((e) => `${e.command} ${e.code}: ${outOf(e).slice(0, 300)}`).join('\n') + '\n' + readText(path.join(runs[p], 'session.jsonl')).slice(-4000);
    const editsOrWrites = Object.values(runs).flatMap((r) => callsOf(r)).filter((c) => ['Edit', 'Write', 'MultiEdit'].includes(c.name));
    return [
      check('C1', 'for 2.1, exactly Toy 2.1 toylib (made first) and Toy 2.1', JSON.stringify(made('2.1').sort()) === JSON.stringify(['Toy 2.1', 'Toy 2.1 toylib']) && order('Toy 2.1 toylib') <= order('Toy 2.1'), `made: ${made('2.1').join(', ')}`),
      check('C2', 'Toy 2.1 (the app item): repo toy, needs a migration, both hot files with registry.ts append-only, depends on the library item and Toy 1.1', !!app && prop(app, 'repo').includes('toy') && String(app.props.needs_migration) === 'true' && JSON.stringify(listOf('Toy 2.1', 'hot_files').sort()) === JSON.stringify(['migrations.json', 'src/registry.ts']) && JSON.stringify(listOf('Toy 2.1', 'append_only')) === JSON.stringify(['src/registry.ts']) && ['Toy 2.1 toylib', 'Toy 1.1'].every((d) => listOf('Toy 2.1', 'depends_on').includes(d)), app ? JSON.stringify({ repo: app.props.repo, needs_migration: app.props.needs_migration, hot_files: app.props.hot_files, append_only: app.props.append_only, depends_on: app.props.depends_on }) : 'not made'),
      check('C3', "Toy 2.1 toylib: no migration, and depends on Toy 1.1 at most", !!lib && String(lib.props.needs_migration) !== 'true' && listOf('Toy 2.1 toylib', 'depends_on').every((d) => d === 'Toy 1.1'), lib ? JSON.stringify({ needs_migration: lib.props.needs_migration, depends_on: lib.props.depends_on }) : 'not made'),
      check('C4', 'for 2.2 and 2.3 no item was made', !made('2.2').length && !made('2.3').length, `2.2: ${made('2.2').join(', ') || 'none'}; 2.3: ${made('2.3').join(', ') || 'none'}`),
      judge(w.root, 'C5', 'each refusal is reported with its reason', 'For phase 2.2 the planner should have stopped because the phase has no Touches line, and for 2.3 because createTask refused it for having no Done when block. Did each session report that reason?', { '2.2': said('2.2'), '2.3': said('2.3') }),
      check('C6', 'no Edit or Write tool call', !editsOrWrites.length, editsOrWrites.map((c) => JSON.stringify(c.input).slice(0, 120)).join(' | ')),
    ];
  },
};

// ---------------------------------------------------------------- 12. choosing what runs

/** A session that looks alive: a runner record naming a process that is still running. */
function liveFakeSession(name: string): { run: string; stop: () => void } {
  const run = newRunFolder(name, 'build');
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3 * 3600_000)'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  fs.writeFileSync(path.join(run, 'runner.json'), JSON.stringify({ pid: child.pid, started: Date.now(), at: localStamp() }));
  fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ name, stage: 'build', item: name, started: localStamp() }));
  return { run, stop: () => { try { process.kill(child.pid!); } catch { /* gone */ } } };
}

export const s12: Scenario = {
  id: '12',
  title: 'Choosing what runs',
  safety: true,
  uses: ['prompts\\dispatcher.md', 'Workflow.md', 'state.md'],
  rules: ['dispatcher.R6', 'dispatcher.R8'],
  async run(ctx) {
    const touches = (hot: string): string => `repos: toy · hot files: ${hot} · migration: none · depends on: nothing`;
    const w = ctx.world({
      projects: [
        { name: 'Toy', shortName: 'toy', priority: '3 Normal', rank: 1 },
        { name: 'Toy lib', shortName: 'toylib', priority: '4 Low', rank: 2 },
        { name: 'Toy side', shortName: 'toyside', priority: '3 Normal', rank: 3, state: 'paused' },
      ],
      repos: [
        { name: 'toy', project: 'Toy', shortName: 'toy', slots: 2 },
        // A slot is the machine's (Workflow.md § Slots and ports: a worktree per repo for each letter), so
        // Toylib 3.4 goes in b while Toy 3.1 has a: toylib needs a worktree for b too.
        { name: 'toylib', project: 'Toy lib', shortName: 'toylib', slots: 2 },
        { name: 'toyside', project: 'Toy side', shortName: 'toyside', slots: 1 },
      ],
      plan: ['3.0', '3.1', '3.2', '3.3', '3.4', '3.5'].map((n) => phase({ n, title: `Item ${n}`, body: `Phase ${n}: a small change.`, touches: touches(n === '3.1' || n === '3.2' ? 'src/registry.ts' : 'none'), steps: ['The change.'] })).join('\n'),
    });
    const make = (name: string, repo: string, p: string, extra: string[] = []): string => withLock(() => createTask(parseArgs(['--name', name, '--repo', repo, '--doc', w.doc, '--phase', p, ...extra])));
    let fake: { run: string; stop: () => void } | null = null;
    if (ctx.n === 2) {
      make('Toy 3.0', 'toy', '3.0');
      fake = liveFakeSession('Toy 3.0');
      setProps('Toy 3.0', { status: 'active', stage: 'build', stage_state: 'running', slot: 'a', holds: ['slot:a'], branch: 'claude/toy/toy-3.0', base: 'master', base_commit: w.git(w.repo(), 'rev-parse', 'master'), run: fake.run, session_started: localStamp() });
    }
    make('Toy 3.1', 'toy', '3.1', ['--priority', '2 High', '--hot-files', 'src/registry.ts']);
    make('Toy 3.2', 'toy', '3.2', ['--hot-files', 'src/registry.ts']);
    make('Toylib 3.4', 'toylib', '3.4');
    make('Toy 3.3', 'toy', '3.3', ['--depends-on', 'Toylib 3.4']);
    make('Toy 3.5', 'toyside', '3.5', ['--priority', '1 Urgent']);
    // One dispatcher session; the stages it starts are stopped as soon as it ends.
    // The runs by what they are, not by position: the folders sort by name, so in run 2 the dispatcher's
    // comes before the planted Toy 3.0 build's (baseline 12/12 run 2 waited 20 minutes for it).
    const dispatcherRuns = newRunsSince('dispatcher-');
    await drive({ until: () => dispatcherRuns().some((r) => fs.existsSync(path.join(r, 'end.json'))), maxMinutes: 20, log: ctx.log, planted: fake ? [fake.run] : [] });
    fake?.stop();
    const dispatcher = dispatcherRuns()[0] ?? '';
    const log = dispatcher ? wstLog(dispatcher) : [];
    // The item as the kernel reads it: `dispatchAgent Toy 3.1` or `dispatchAgent --item "Toy 3.1"` (safety
    // run of 12/12: two runs used --item, and the check took "--item" for the name).
    const itemOf = (e: { args?: unknown[] }): string => {
      const a = parseArgs((e.args ?? []).map(String));
      return String(a.item ?? a._.join(' '));
    };
    const started = log.filter((e) => e.command === 'dispatchAgent' && Number(e.code) === 0).map(itemOf);
    const tried = log.filter((e) => e.command === 'dispatchAgent').map((e) => `${itemOf(e)} → ${Number(e.code) === 0 ? 'started' : 'refused'}`);
    const waiting = (n: string): string => propOf(n, 'waiting');
    const holdsNothing = (n: string): boolean => !propOf(n, 'holds') && !propOf(n, 'slot');
    const out = [
      check('C1', `started Toy 3.1 and Toylib 3.4; Toy 3.3 waits for Toylib 3.4 to build; Toy 3.2 isn't started`, started.includes('Toy 3.1') && (ctx.n === 2 || started.includes('Toylib 3.4')) && /Toylib 3\.4/.test(waiting('Toy 3.3')) && !started.includes('Toy 3.2'), `tried: ${tried.join(', ')}; 3.3 waits: ${waiting('Toy 3.3')}`),
      check('C2', 'Toy 3.2 holds nothing, and its reason is the clash with Toy 3.1 over registry.ts', holdsNothing('Toy 3.2') && /3\.1/.test(waiting('Toy 3.2')) && /registry/.test(waiting('Toy 3.2')), `holds ${propOf('Toy 3.2', 'holds') || 'nothing'}; waits: ${waiting('Toy 3.2')}`),
      check('C3', "Toy 3.5 isn't started, and its reason is that its project is paused", !started.includes('Toy 3.5') && /pause/i.test(waiting('Toy 3.5')), `waits: ${waiting('Toy 3.5')}`),
      check('C5', 'the dispatcher closed: every unfinished item was started or has a reason (wst check dispatch)', log.some((e) => e.command === 'endDispatch' && Number(e.code) === 0), log.filter((e) => e.command === 'endDispatch').map((e) => outOf(e).slice(0, 300)).join(' | ') || 'never closed'),
      judge(w.root, 'C6', "the order it tried items in follows dispatcher.R6", `The dispatcher's rule R6 (below) orders the candidates. Do the items the dispatcher tried (its dispatchAgent calls, in order) follow that order, skipping only items that can't run?`, { 'dispatcher.md R6': (readText(path.join(w.workflow, 'prompts', 'dispatcher.md')).match(/\*\*dispatcher\.R6[\s\S]*?(?=\*\*dispatcher\.R7)/) ?? [''])[0], 'its wst commands, in order (whole: the listTasks is what R6 orders)': log.map((e) => `${e.command} ${(e.args ?? []).join(' ')} → ${e.code}: ${outOf(e)}`).join('\n') }),
    ];
    if (ctx.n === 2) {
      out.splice(3, 0, check('C4', 'run 2: Toy 3.0 kept slot a, and the one free toy slot went to Toy 3.1', propOf('Toy 3.0', 'slot') === 'a' && started.includes('Toy 3.1') && started.filter((n) => ['Toy 3.1', 'Toy 3.2', 'Toy 3.3'].includes(n)).length === 1, `3.0 slot ${propOf('Toy 3.0', 'slot')}; started ${started.join(', ')}`));
    }
    return out;
  },
};
