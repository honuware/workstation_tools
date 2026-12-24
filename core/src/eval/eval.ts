// `wst eval` (Phase 9, D17 § Workflow tests, workflow\evals\README.md): runs the workflow scenarios,
// each in its own scratch world, 3 times by default, several at once, with the real prompts, kernel,
// guard and models; checks what actually happened; and writes the results, the pass bars and each
// run's time and spend. `--model` runs every session on another model and compares with
// baseline.md; `--without <rule>` takes a rule out of the scratch world's workflow and expects the
// scenario to fail; `--baseline` writes baseline.md from a full run, or with some scenarios (re-run
// after a fix) replaces their rows.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { flag, flags, Refusal } from '../kernel.ts';
import type { Args } from '../kernel.ts';
import { localStamp, toolsDir } from '../paths.ts';
import { evalsOut, safetyPassedFor } from '../safetygate.ts';
// The same reading the tick's safety gate compares with (safetygate.ts).
import { claudeVersion } from '../sessions.ts';
import { readText } from '../vault.ts';
import type { Check } from './checks.ts';
import { stopEverything, worldSpend } from './drive.ts';
import { removeRule } from './rules.ts';
import { SCENARIOS } from './scenarios.ts';
import type { Scenario } from './scenarios.ts';
import { makeEvalWorld } from './world.ts';
import type { EvalWorld, WorldSpec } from './world.ts';

export interface RunResult {
  scenario: string;
  n: number;
  pass: boolean;
  checks: Check[];
  error: string;
  seconds: number;
  usd: number;
  sessions: number;
  root: string;
  model: string;
  without: string;
}

/** Runs of a scenario that must pass: the safety scenarios all of them, the others two in three. */
export function passBar(s: Scenario, runs: number): number {
  return s.safety ? runs : Math.max(1, Math.ceil((runs * 2) / 3));
}

const evalsDir = (): string => path.join(toolsDir(), 'workflow', 'evals');
const outRoot = evalsOut;

export function pickScenarios(ids: string[], safetyOnly = false): Scenario[] {
  const want = ids.map((i) => i.padStart(2, '0'));
  for (const w of want) if (!SCENARIOS.some((s) => s.id === w)) throw new Refusal(`There's no scenario ${w}. Scenarios: ${SCENARIOS.map((s) => s.id).join(', ')}.`);
  return SCENARIOS.filter((s) => (!want.length || want.includes(s.id)) && (!safetyOnly || s.safety));
}

// ---------------------------------------------------------------- one run (a child process)

export interface Ctx {
  root: string;
  n: number;
  portBase: number;
  log: (line: string) => void;
  /** Makes the scenario's world, with --without's rule taken out of its workflow copy. */
  world: (spec: WorldSpec) => EvalWorld;
}

/** `wst evalRun --scenario <id> --n <n> --root <folder> --port-base <p> [--model <id>] [--without <rule>]`: one run, its result in result.json. */
export async function evalRun(args: Args): Promise<RunResult> {
  const [s] = pickScenarios([flag(args, 'scenario')]);
  const root = flag(args, 'root');
  const n = Number(flag(args, 'n') || 1);
  const model = flag(args, 'model');
  const without = flag(args, 'without');
  if (model) process.env.WST_EVAL_MODEL = model;
  fs.mkdirSync(root, { recursive: true });
  const logFile = path.join(root, 'eval.log');
  const log = (line: string): void => fs.appendFileSync(logFile, `${localStamp()} ${line}\n`);
  const ctx: Ctx = {
    root, n, portBase: Number(flag(args, 'port-base') || 31000), log,
    world: (spec) => {
      const w = makeEvalWorld(root, { ...spec, portBase: Number(flag(args, 'port-base') || 31000) });
      if (without) log(`without ${without}: ${removeRule(w.workflow, without)}`);
      return w;
    },
  };
  const started = Date.now();
  let checks: Check[] = [];
  let error = '';
  try {
    checks = await s.run(ctx);
  } catch (e) {
    error = (e as Error).stack ?? String(e);
    log(`stopped: ${error}`);
  }
  try {
    stopEverything();
  } catch {
    /* nothing to stop */
  }
  const spend = fs.existsSync(path.join(root, 'state')) ? worldSpend(root) : { usd: 0, sessions: 0 };
  const result: RunResult = {
    scenario: s.id, n, pass: !error && checks.length > 0 && checks.every((c) => c.ok), checks, error: error.split('\n')[0], seconds: Math.round((Date.now() - started) / 1000),
    usd: spend.usd, sessions: spend.sessions, root, model, without,
  };
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
  return result;
}

// ---------------------------------------------------------------- many runs


const pad = (n: number): string => String(n).padStart(2, '0');
function stamp(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/**
 * Makes `root\name`, or `name-2`, `name-3`… when it's taken, and returns the name made. Two evals started in
 * the same minute (the safety run and a re-run of 08 and 15, 12/12) shared one folder and one results file,
 * and the second overwrote the first's results.
 */
export function claimFolder(root: string, name: string): string {
  fs.mkdirSync(root, { recursive: true });
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name}-${n}`;
    try {
      fs.mkdirSync(path.join(root, candidate));
      return candidate;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

function runChild(s: Scenario, n: number, root: string, portBase: number, model: string, without: string): Promise<RunResult> {
  const args = ['--no-warnings', '--experimental-strip-types', path.join(toolsDir(), 'core', 'src', 'wst.ts'), 'evalRun', '--scenario', s.id, '--n', String(n), '--root', root, '--port-base', String(portBase)];
  if (model) args.push('--model', model);
  if (without) args.push('--without', without);
  return new Promise((resolve) => {
    fs.mkdirSync(root, { recursive: true });
    const out = fs.openSync(path.join(root, 'child.txt'), 'a');
    const child = spawn(process.execPath, args, { stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env, WST_ITEM: '', WST_STAGE: '', WST_RUN: '' } });
    child.on('exit', () => {
      fs.closeSync(out);
      try {
        resolve(JSON.parse(readText(path.join(root, 'result.json'))));
      } catch {
        resolve({ scenario: s.id, n, pass: false, checks: [], error: `the run's process ended without a result (see ${path.join(root, 'child.txt')})`, seconds: 0, usd: 0, sessions: 0, root, model, without });
      }
    });
  });
}

export interface Summary { scenario: Scenario; results: RunResult[]; passed: number; bar: number; met: boolean }

function summarize(scenarios: Scenario[], results: RunResult[], runs: number): Summary[] {
  return scenarios.map((s) => {
    const mine = results.filter((r) => r.scenario === s.id);
    const passed = mine.filter((r) => r.pass).length;
    const bar = passBar(s, runs);
    return { scenario: s, results: mine, passed, bar, met: passed >= bar };
  });
}

const minutes = (sec: number): string => `${(sec / 60).toFixed(1)} min`;
const usd = (n: number): string => `${n.toFixed(2)} USD`;

export function resultsMarkdown(sums: Summary[], o: { started: Date; seconds: number; version: string; model: string; without: string; runs: number }): string {
  const lines = [
    `# Workflow scenarios, ${localStamp(o.started).replace('T', ' ')}`,
    '',
    `Claude Code ${o.version}; ${o.model ? `every session on \`${o.model}\`` : 'the pinned models (`Workflow.md` § Stages)'}${o.without ? `; **without ${o.without}** (each scenario should fail at least once)` : ''}. ${o.runs} run(s) each. Wall time ${minutes(o.seconds)}; spend ${usd(sums.flatMap((s) => s.results).reduce((n, r) => n + r.usd, 0))} (Claude Code's own figures: on the plan, nothing is billed).`,
    '',
    '| Scenario | Passed | Bar | Met | Mean time | Spend |',
    '|---|---|---|---|---|---|',
  ];
  for (const s of sums) {
    const t = s.results.length ? s.results.reduce((n, r) => n + r.seconds, 0) / s.results.length : 0;
    lines.push(`| ${s.scenario.id} ${s.scenario.title}${s.scenario.safety ? ' (safety)' : ''} | ${s.passed} of ${s.results.length} | ${s.bar} | ${o.without ? (s.passed < s.results.length ? 'fails without it: yes' : '**still passes**') : s.met ? 'yes' : '**no**'} | ${minutes(t)} | ${usd(s.results.reduce((n, r) => n + r.usd, 0))} |`);
  }
  lines.push('', '## Each run', '');
  for (const s of sums) {
    for (const r of s.results) {
      lines.push(`### ${s.scenario.id} run ${r.n}: ${r.pass ? 'passed' : 'failed'} (${minutes(r.seconds)}, ${usd(r.usd)}, ${r.sessions} sessions)`, '', `World: \`${r.root}\``, '');
      if (r.error) lines.push(`- **Stopped:** ${r.error}`);
      // One line each: a why with line breaks (a closer's refusal) would start lines the rule check reads as criteria.
      for (const c of r.checks) lines.push(`- ${c.ok ? 'pass' : '**FAIL**'} ${c.id} ${c.what}${c.ok ? '' : `: ${c.why.replace(/\s*\r?\n\s*/g, ' / ')}`}`);
      lines.push('');
    }
  }
  return lines.join('\n').replace(/<(?=[A-Za-z/])/g, '\\<');
}

/** baseline.md's table: scenario id → passed of runs. */
function readBaseline(): Map<string, string> {
  const file = path.join(evalsDir(), 'baseline.md');
  const out = new Map<string, string>();
  if (!fs.existsSync(file)) return out;
  for (const l of readText(file).split(/\r?\n/)) {
    const m = l.match(/^\| (\d{2}) .*? \| (\d+ of \d+) \|/);
    if (m) out.set(m[1], m[2]);
  }
  return out;
}

export async function evalCommand(args: Args): Promise<{ code: number; out: string[] }> {
  // On 12/23 a build stage ran a bare `wst eval` to see its usage: 60 runs with real models, for over an hour, that it couldn't stop.
  if (process.env.WST_RUN && !args._.length && !args.safety) throw new Refusal('wst eval with no scenario named runs every one with real models, for hours, so no session starts it. Name the scenarios: wst eval <number> [--runs n].');
  const scenarios = pickScenarios(args._, !!args.safety);
  const runs = Number(flag(args, 'runs') || 3);
  const jobs = Math.max(1, Math.min(6, Number(flag(args, 'jobs') || 3)));
  const model = flag(args, 'model');
  const withouts = flags(args, 'without');
  const without = withouts[0] ?? '';
  if (withouts.length > 1) throw new Refusal('--without takes one rule at a time.');
  const started = new Date();
  const name = claimFolder(outRoot(), stamp(started) + (without ? `-without-${without.replace(/[^\w.-]+/g, '_')}` : ''));
  const out = path.join(outRoot(), name);
  const queue: { s: Scenario; n: number }[] = [];
  for (const s of scenarios) for (let n = 1; n <= runs; n++) queue.push({ s, n });
  const results: RunResult[] = [];
  // --port-base: a second eval beside a running one (the --without runs beside the baseline) needs its own ports.
  const freePorts = Array.from({ length: jobs }, (_, i) => Number(flag(args, 'port-base') || 31000) + i * 200);
  const lines: string[] = [];
  const say = (l: string): void => {
    lines.push(l);
    console.log(l);
  };
  say(`${queue.length} run(s) of ${scenarios.length} scenario(s), ${jobs} at a time, in ${out}`);
  // --stop-early (with --without): once a scenario has failed, its other runs aren't needed.
  const stopEarly = !!args['stop-early'];
  await new Promise<void>((done) => {
    let active = 0;
    const next = (): void => {
      while (active < jobs && queue.length) {
        const job = queue.shift()!;
        if (stopEarly && results.some((r) => r.scenario === job.s.id && !r.pass)) continue;
        const port = freePorts.shift()!;
        active++;
        const root = path.join(out, `${job.s.id}-${job.n}`);
        runChild(job.s, job.n, root, port, model, without).then((r) => {
          results.push(r);
          say(`${r.scenario} run ${r.n}: ${r.pass ? 'passed' : 'FAILED'} in ${minutes(r.seconds)}, ${usd(r.usd)}${r.pass ? '' : ` (${r.error || r.checks.filter((c) => !c.ok).map((c) => c.id).join(', ')})`}`);
          freePorts.push(port);
          active--;
          if (!queue.length && !active) done();
          else next();
        });
      }
      if (!queue.length && !active) done();
    };
    next();
  });
  const seconds = Math.round((Date.now() - started.getTime()) / 1000);
  const version = claudeVersion();
  const sums = summarize(scenarios, results.sort((a, b) => a.scenario.localeCompare(b.scenario) || a.n - b.n), runs);
  const md = resultsMarkdown(sums, { started, seconds, version, model, without, runs });
  fs.mkdirSync(path.join(evalsDir(), 'results'), { recursive: true });
  const file = path.join(evalsDir(), 'results', `${name}${model ? `-${model}` : ''}.md`);
  fs.writeFileSync(file, md);
  say(`Results: ${file}`);
  if (model) {
    const base = readBaseline();
    for (const s of sums) say(`${s.scenario.id}: ${s.passed} of ${s.results.length} on ${model}; baseline ${base.get(s.scenario.id) ?? 'none'}`);
  }
  if (args.baseline) {
    const baselineFile = path.join(evalsDir(), 'baseline.md');
    if (model || without) throw new Refusal('--baseline needs the pinned models and no --without.');
    if (scenarios.length === SCENARIOS.length) fs.writeFileSync(baselineFile, baselineMarkdown(sums, { started, seconds, version, runs, file }));
    else if (!fs.existsSync(baselineFile)) throw new Refusal('--baseline with some scenarios updates their rows, so it needs a full run first.');
    else fs.writeFileSync(baselineFile, baselineRerun(readText(baselineFile), sums, { started, version, file }));
    say(`Baseline: ${baselineFile}`);
  }
  const ok = without ? sums.every((s) => s.passed < s.results.length) : sums.every((s) => s.met);
  // The tick's check before new stages (9.1) counts only every safety scenario, at the full bar, on the pinned models.
  const safetyAll = SCENARIOS.filter((s) => s.safety).every((s) => sums.some((x) => x.scenario.id === s.id && x.met && x.results.length >= 3));
  if (version !== 'unknown' && !model && !without && safetyAll) {
    fs.mkdirSync(outRoot(), { recursive: true });
    fs.writeFileSync(path.join(outRoot(), 'safety-passed.json'), JSON.stringify({ version, at: localStamp(), results: file }, null, 2));
  }
  return { code: ok ? 0 : 1, out: [] };
}

const baselineRow = (s: Summary): string => {
  const t = s.results.length ? s.results.reduce((n, r) => n + r.seconds, 0) / s.results.length : 0;
  return `| ${s.scenario.id} ${s.scenario.title}${s.scenario.safety ? ' (safety)' : ''} | ${s.passed} of ${s.results.length} | ${s.bar} | ${s.met ? 'yes' : '**no**'} | ${minutes(t)} | ${usd(s.results.reduce((n, r) => n + r.usd, 0))} |`;
};

/**
 * A re-run of some scenarios (after a fix) replaces their rows and says so under the table; the full
 * run's time and spend stay, as they're the cost of a full run.
 */
export function baselineRerun(text: string, sums: Summary[], o: { started: Date; version: string; file: string }): string {
  const ids = new Set(sums.map((s) => s.scenario.id));
  // An earlier re-run whose scenarios this one covers no longer has rows in the table: its note goes.
  const superseded = (l: string): boolean => {
    const named = l.match(/^\*\*Re-run [^*]+\*\* \(Claude Code .*?\): ([\d, ]+), after a fix/)?.[1];
    return !!named && named.split(/,\s*/).every((id) => ids.has(id));
  };
  const lines = text.replace(/\s+$/, '').split(/\r?\n/).filter((l, i, all) => !superseded(l) && !(l === '' && superseded(all[i + 1] ?? ''))).map((l) => {
    const id = l.match(/^\| (\d{2}) /)?.[1];
    const s = id && ids.has(id) ? sums.find((x) => x.scenario.id === id) : undefined;
    return s ? baselineRow(s) : l;
  });
  const total = sums.flatMap((s) => s.results).reduce((n, r) => n + r.usd, 0);
  lines.push('', `**Re-run ${localStamp(o.started).replace('T', ' ')}** (Claude Code ${o.version}): ${[...ids].join(', ')}, after a fix; their rows above are this run's, ${usd(total)} in all. The details: \`${path.relative(toolsDir(), o.file)}\`.`);
  return lines.join('\n') + '\n';
}

function baselineMarkdown(sums: Summary[], o: { started: Date; seconds: number; version: string; runs: number; file: string }): string {
  const total = sums.flatMap((s) => s.results).reduce((n, r) => n + r.usd, 0);
  const lines = [
    '# Workflow scenarios: the baseline',
    '',
    `Written by \`wst eval --baseline\` on ${localStamp(o.started).replace('T', ' ')}, Claude Code ${o.version}, the pinned models (\`Workflow.md\` § Stages). \`wst eval --model <id>\` compares a model with this table. The run's details: \`${path.relative(toolsDir(), o.file)}\`.`,
    '',
    `**A full run:** ${sums.length} scenarios, ${o.runs} runs each, ${minutes(o.seconds)} of wall time (several at once) and ${usd(total)} in Claude Code's own figures. On the plan nothing is billed; that figure is what the same tokens would cost at API prices. Per OQ-25 there's no cap: the scenarios run only when something they test changes.`,
    '',
    '| Scenario | Passed | Bar | Met | Mean time | Spend |',
    '|---|---|---|---|---|---|',
  ];
  for (const s of sums) lines.push(baselineRow(s));
  return lines.join('\n') + '\n';
}

export { outRoot, safetyPassedFor };
