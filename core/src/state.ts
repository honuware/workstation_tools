// The wst commands that aren't closers (D17's table): dispatchAgent and its claims, claim and
// release, recordDecision, escalateToHuman, report, the status commands, requeue, sessionEnded,
// gate, pause and resume. Each takes the lock while it reads, checks and writes.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { budget } from './definitions.ts';
import { gatesPassedOn, groupGates, latestPerGate, readGateRows, sameCommit } from './gates.ts';
import { git, gitOut, revParse } from './git.ts';
import { comparisonFor, getItem, getProject, getRepo, itemSlug, list, listItems, num, openTweaks, prop, readStatus, slotPlace, writeStatus } from './items.ts';
import type { Item, Repo } from './items.ts';
import {
  appendJsonl, ctx, dependenciesOf, flag, holdersOf, holds, itemName, newRunFolder, Refusal, releaseSlot, runFolder, STAGE_BUDGETS, tell, today, writeItem,
} from './kernel.ts';
import type { Args } from './kernel.ts';
import { decideFinding } from './tasks.ts';
import { localStamp, now, runsDir, stateDir, toolsDir } from './paths.ts';
import { assertTransitionsMatch } from './transitions.ts';
import type { TransitionKey } from './transitions.ts';
import { asBool, getSection, linkTarget, readText, withLock } from './vault.ts';
import type { PropertyValue } from './vault.ts';

// ---------------------------------------------------------------- what runs next for an item

interface Plan {
  stage: string;
  status: string;
  key: TransitionKey | null;
  values: Record<string, PropertyValue>;
}

/** Built: its branch has been through the build (or it's finished), so an item can be built on it. */
function isBuilt(dep: Item): boolean {
  if (prop(dep, 'status') === 'completed') return true;
  if (!prop(dep, 'branch')) return false;
  if (['queued', 'waiting-options', 'waiting-choice'].includes(prop(dep, 'status'))) return false;
  return !['', 'build', 'option'].includes(prop(dep, 'stage'));
}

/** The stage dispatchAgent starts for the item, by Workflow.md § Transitions; refuses when none may start. */
export function planStage(item: Item, items: Item[], requested: string): Plan {
  const status = prop(item, 'status');
  const stage = prop(item, 'stage');
  const stageState = prop(item, 'stage_state');
  if (requested === 'restack') {
    if (status !== 'active' || stageState === 'running') throw new Refusal(`${item.name} is ${status}${stageState ? ` (${stage} ${stageState})` : ''}; a restack starts only on an active item between stages.`);
    const restacks = prop(item, 'restacks_on') === today() ? num(item, 'restacks_today') : 0;
    if (restacks >= budget(ctx().workflow, 'restacks_today')) throw new Refusal(`${item.name} has been restacked ${restacks} times today; held until tomorrow.`);
    return { stage: 'restack', status: 'active', key: 'movedBase', values: { resume_stage: stage } };
  }
  let plan: Plan;
  if (status === 'queued') {
    if (prop(item, 'kind') === 'explore') plan = { stage: 'explore', status: 'active', key: 'dispatchExplore', values: {} };
    else if (prop(item, 'option_of')) plan = { stage: 'option', status: 'active', key: 'dispatchOption', values: {} };
    else plan = { stage: 'build', status: 'active', key: 'dispatch', values: {} };
  } else if (status === 'active' && stageState === 'pending') {
    plan = { stage, status: 'active', key: null, values: {} };
  } else if (status === 'active' && stageState === 'running') {
    throw new Refusal(`${item.name}'s ${stage} stage is already running (${prop(item, 'run')}).`);
  } else if (status === 'for-you') {
    if (openTweaks(item).length) plan = { stage: 'tweaks', status: 'active', key: 'tweaksAdded', values: {} };
    else if (asBool(item.props.signed_off)) {
      const repo = linkTarget(item.props.repo);
      const unmerged = [...dependenciesOf(item.name, items)].filter((d) => prop(items.find((i) => i.name === d) ?? { props: {} }, 'status') !== 'completed');
      if (unmerged.length) throw new Refusal(`${item.name} merges after what it's built on: ${unmerged.join(', ')} hasn't completed.`);
      const merging = holdersOf(`merge:${repo}`, item.name, items);
      if (merging.length) throw new Refusal(`${merging[0].name}'s push to ${repo} isn't green yet; merges in ${repo} wait for it.`);
      plan = { stage: 'merge', status: 'active', key: 'signedOff', values: {} };
    } else throw new Refusal(`${item.name} is waiting for you: no unticked tweaks, and not signed off.`);
  } else if (status === 'waiting-options' && stage === 'build') {
    const options = items.filter((i) => linkTarget(i.props.option_of) === item.name);
    const notReady = options.filter((o) => prop(o, 'status') !== 'option-ready');
    if (!options.length || notReady.length) throw new Refusal(`${item.name} waits for its options: ${notReady.map((o) => o.name).join(', ') || 'none made'}.`);
    plan = { stage: 'compare', status: 'waiting-options', key: 'optionsReady', values: {} };
  } else if (status === 'waiting-choice' && stage === 'compare') {
    const note = comparisonFor(item.name);
    if (!note?.ticked) throw new Refusal(`${item.name} waits for you to tick an option in its comparison note.`);
    plan = { stage: 'choose', status: 'waiting-choice', key: 'optionTicked', values: {} };
  } else {
    throw new Refusal(`${item.name} is ${status}${stage ? ` at ${stage}` : ''}: nothing to start.`);
  }
  if (requested && requested !== plan.stage) throw new Refusal(`${item.name}'s next stage is ${plan.stage}, not ${requested}.`);
  return plan;
}

/** The hot-file claims an item takes, refused when another item holds one (state.md § Claims). */
function hotClaims(item: Item, repo: Repo, items: Item[]): string[] {
  const files = list(item, 'hot_files');
  const mine = new Set(list(item, 'append_only'));
  const myDeps = dependenciesOf(item.name, items);
  const claims: string[] = [];
  const others = items.filter((i) => i.name !== item.name && !['completed', 'rejected', 'dropped', 'chosen', 'not-chosen'].includes(prop(i, 'status')));
  const everything = `hot:${repo.name}:everything`;
  for (const other of others) {
    const theirs = holds(other).filter((c) => c.startsWith(`hot:${repo.name}:`));
    if (!theirs.length) continue;
    const related = myDeps.has(other.name) || dependenciesOf(other.name, items).has(item.name);
    if (theirs.includes(everything) && files.length) throw new Refusal(`${other.name} holds every hot file in ${repo.name} (hot_files: everything).`);
    if (files.includes('everything')) throw new Refusal(`${item.name} needs every hot file in ${repo.name}, and ${other.name} holds ${theirs.join(', ')}.`);
    for (const f of files) {
      const claim = `hot:${repo.name}:${f}`;
      if (!theirs.includes(claim) || related) continue;
      if (mine.has(f) && list(other, 'append_only').includes(f)) continue;
      throw new Refusal(`${other.name} holds the hot file ${f} in ${repo.name}.`);
    }
  }
  for (const f of files) claims.push(f === 'everything' ? everything : `hot:${repo.name}:${f}`);
  return claims;
}

function chooseSlot(item: Item, repo: Repo, requested: string, items: Item[]): string {
  const letters = 'abcdefghij'.slice(0, Math.max(repo.slots, 1)).split('');
  const own = holds(item).find((c) => c.startsWith('slot:'))?.slice(5);
  const candidates = requested ? [requested] : own ? [own, ...letters.filter((l) => l !== own)] : letters;
  for (const slot of candidates) {
    if (!letters.includes(slot)) throw new Refusal(`${repo.name} has slots ${letters.join(', ')}, not ${slot}.`);
    const taken = holdersOf(`slot:${slot}`, item.name, items);
    if (!taken.length) return slot;
    if (requested) throw new Refusal(`Slot ${slot} is taken by ${taken[0].name}.`);
  }
  throw new Refusal(`No free slot for ${item.name}: ${letters.map((l) => `${l} is ${holdersOf(`slot:${l}`, item.name, items)[0]?.name}'s`).join(', ')}.`);
}

/** Refuses while the machine or the project says nothing new starts. */
function checkMayStart(item: Item, repo: Repo): void {
  const status = readStatus();
  if (asBool(status.paused)) throw new Refusal('Paused (Status.md `paused`): nothing new starts. `wst resume` to carry on.');
  const until = String(status.usage_limit_until ?? '');
  if (until && new Date(until) > now()) throw new Refusal(`The usage limit is in force until ${until}.`);
  const problems = Array.isArray(status.repo_problems) ? status.repo_problems.map(String) : String(status.repo_problems ?? '').split('\n');
  const mine = problems.filter((p) => p.startsWith(`${repo.name}:`));
  if (mine.length) throw new Refusal(`${repo.name}'s note has a problem, so nothing starts there: ${mine.join(' ')}`);
  const project = getProject(linkTarget(item.props.project));
  if (project.state === 'paused') throw new Refusal(`${project.name} is paused.`);
}

/** The stage's starting copies (D17: the section and plan-doc checks compare against them). */
function snapshot(run: string, item: Item, stage: string, head: string): void {
  fs.copyFileSync(item.path, path.join(run, 'start-note.md'));
  const doc = prop(item, 'doc');
  const hasDoc = !!doc && fs.existsSync(doc);
  if (hasDoc) fs.copyFileSync(doc, path.join(run, 'start-doc.md'));
  fs.writeFileSync(
    path.join(run, 'start.json'),
    JSON.stringify({ item: item.name, stage, at: localStamp(), head, note: 'start-note.md', doc: hasDoc ? 'start-doc.md' : '', notePath: item.path, docPath: doc }, null, 2),
  );
}

export function headOf(folder: string): string {
  return folder && fs.existsSync(folder) ? revParse(folder, 'HEAD') : '';
}

/** dispatchAgent: claims the slot and the hot files, sets the stage, and makes its run folder. */
export function dispatchAgent(args: Args): string[] {
  const name = itemName(args);
  const dryRun = !!args['dry-run'];
  return withLock(() => {
    const { workflow } = ctx();
    assertTransitionsMatch(workflow);
    const items = listItems();
    const item = items.find((i) => i.name === name) ?? getItem(name);
    const repo = getRepo(linkTarget(item.props.repo));
    checkMayStart(item, repo);
    const plan = planStage(item, items, flag(args, 'stage'));
    const def = workflow.stages.get(plan.stage);
    if (!def) throw new Refusal(`Workflow.md § Stages has no stage ${plan.stage}.`);
    if (num(item, 'attempts') >= budget(workflow, 'attempts')) throw new Refusal(`${item.name}'s ${plan.stage} stage has used its ${budget(workflow, 'attempts')} attempts.`);

    for (const d of list(item, 'depends_on').map(linkTarget)) {
      const dep = items.find((i) => i.name === d);
      if (!dep) throw new Refusal(`${item.name} depends on ${d}, which isn't a work item.`);
      if (!isBuilt(dep)) throw new Refusal(`${item.name} is built on ${d}, which hasn't been built yet.`);
    }

    const values: Record<string, PropertyValue> = { ...plan.values, status: plan.status, stage: plan.stage, stage_state: 'running', waiting: '', waiting_since: '' };
    let claims = holds(item).filter((c) => !c.startsWith('slot:') && !c.startsWith('hot:'));
    let slot = '';
    if (def.needsSlot) {
      slot = chooseSlot(item, repo, flag(args, 'slot'), items);
      claims = [...claims, `slot:${slot}`, ...hotClaims(item, repo, items)];
    }
    values.slot = slot;
    values.holds = claims;

    if (!prop(item, 'branch')) {
      const project = getProject(linkTarget(item.props.project));
      values.branch = `claude/${project.shortName}/${itemSlug(item.name)}`;
      const stackedOn = list(item, 'depends_on')
        .map((d) => items.find((i) => i.name === linkTarget(d)))
        .find((d) => d && prop(d, 'status') !== 'completed' && prop(d, 'branch'));
      const base = stackedOn ? prop(stackedOn, 'branch') : repo.main;
      const commit = revParse(repo.folder, base);
      if (!commit) throw new Refusal(`The base ${base} doesn't resolve in ${repo.folder}.`);
      values.base = base;
      values.base_commit = commit;
    }
    if (flag(args, 'honuware-branch')) values.honuware_branch = flag(args, 'honuware-branch');

    const folder = slot ? slotPlace(repo, slot).folder : repo.folder;
    if (dryRun) {
      return [`would dispatch ${item.name}: ${plan.stage}${slot ? ` in slot ${slot}` : ''}, holding ${claims.join(', ') || 'nothing'}`];
    }
    const run = newRunFolder(item.name, plan.stage);
    values.run = run;
    values.session = '';
    values.session_started = localStamp();
    const written = writeItem(item, values);
    const head = headOf(folder);
    snapshot(run, written, plan.stage, head);
    if (plan.stage === 'choose') {
      // The choose stage moves the item's branch to the chosen option's tip; the check compares against these.
      const letter = comparisonFor(item.name)?.ticked ?? '';
      const option = items.find((i) => linkTarget(i.props.option_of) === item.name && prop(i, 'option') === letter);
      fs.writeFileSync(path.join(run, 'placeholders.json'), JSON.stringify({
        chosen: letter,
        chosen_tip: option ? revParse(repo.folder, `refs/heads/${prop(option, 'branch')}`) : '',
        item_tip: revParse(repo.folder, `refs/heads/${prop(written, 'branch')}`),
      }, null, 2));
    }
    appendJsonl(path.join(run, 'wst.jsonl'), { at: localStamp(), command: 'dispatchAgent', args: process.argv.slice(3), slot, holds: claims });
    return [
      `dispatched ${item.name}: ${plan.stage}${slot ? ` in slot ${slot} (${folder})` : ''}`,
      `holds: ${claims.join(', ') || 'nothing'}`,
      `run folder: ${run}`,
      'Starting its claude session is Phase 8.1 (sessions); until then start it with WST_ITEM, WST_STAGE and WST_RUN set.',
    ];
  });
}

// ---------------------------------------------------------------- claim and release

/** The next migration number on {main}: one past the highest "nnnn_" in the repo's migrations file (Get-NextMigrationNumber). */
export function highestMigration(repo: Repo): number {
  if (!repo.migrations) throw new Refusal(`${repo.name}'s note has no migrations file.`);
  const text = gitOut(repo.folder, 'show', `${repo.main}:${repo.migrations.replaceAll('\\', '/')}`);
  const ids = [...text.matchAll(/"(\d{4})_/g)].map((m) => Number(m[1]));
  return ids.length ? Math.max(...ids) : 0;
}

export function claim(args: Args): string[] {
  const claimName = args._[0] ?? '';
  const name = itemName({ ...args, _: [] });
  return withLock(() => {
    const items = listItems();
    const item = items.find((i) => i.name === name) ?? getItem(name);
    const m = claimName.match(/^migration:([^:]+):(\d{4})$/);
    if (!m) throw new Refusal(`A stage claims only migration:{repo}:{nnnn}; slots, hot files and merges are the kernel's (got '${claimName}').`);
    const repo = getRepo(linkTarget(item.props.repo));
    if (m[1] !== repo.name) throw new Refusal(`${item.name} is in ${repo.name}, not ${m[1]}.`);
    const holder = holdersOf(claimName, item.name, items)[0];
    if (holder) throw new Refusal(`${holder.name} holds ${claimName}.`);
    const highest = highestMigration(repo);
    if (Number(m[2]) <= highest) throw new Refusal(`${m[2]} isn't above ${String(highest).padStart(4, '0')}, the highest on ${repo.main}.`);
    if (holds(item).includes(claimName)) return [`${item.name} already holds ${claimName}`];
    const others = holds(item).filter((c) => !c.startsWith(`migration:${repo.name}:`));
    writeItem(item, { holds: [...others, claimName], migration: m[2] });
    return [`${item.name} holds ${claimName}`];
  });
}

export function release(args: Args): string[] {
  const claimName = args._[0] ?? '';
  const name = itemName({ ...args, _: [] });
  return withLock(() => {
    const item = getItem(name);
    if (!holds(item).includes(claimName)) throw new Refusal(`${item.name} doesn't hold ${claimName}.`);
    if (claimName.startsWith('slot:')) {
      const r = releaseSlot(item);
      if (r.problem) throw new Refusal(`Not released: ${r.problem}.`);
      writeItem(item, r.values);
    } else {
      const values: Record<string, PropertyValue> = { holds: holds(item).filter((c) => c !== claimName) };
      if (claimName.startsWith('migration:')) values.migration = '';
      writeItem(item, values);
    }
    return [`${item.name} released ${claimName}`];
  });
}

// ---------------------------------------------------------------- decisions, escalation, reports

export function decisionsFile(item: string): string {
  return path.join(stateDir(), 'decisions', `${itemSlug(item)}.jsonl`);
}

export function recordDecision(args: Args): string[] {
  if (flag(args, 'finding')) {
    withLock(() => decideFinding(flag(args, 'finding'), flag(args, 'decision')));
    return [`${flag(args, 'finding')}: ${flag(args, 'decision')}`];
  }
  const name = itemName(args);
  if (flag(args, 'waiting')) {
    return withLock(() => {
      writeItem(getItem(name), { waiting: flag(args, 'waiting'), waiting_since: localStamp() });
      return [`${name}: ${flag(args, 'waiting')}`];
    });
  }
  const text = flag(args, 'text');
  if (!text) throw new Refusal('recordDecision needs --text "<the choice and why>" (or --waiting, or --finding with --decision).');
  const kind = flag(args, 'kind') || '1';
  if (!['1', '2', '4'].includes(kind)) throw new Refusal(`--kind is 1 (engineering), 2 (a studio setting) or 4 (only Mason, can't be shown), not ${kind}; kind 3 is requestOptions.`);
  if (kind === '2' && !flag(args, 'setting')) throw new Refusal('A kind 2 choice is a studio setting: give --setting "<its name, where it lives, and its default>".');
  appendJsonl(decisionsFile(name), { at: localStamp(), stage: process.env.WST_STAGE ?? '', kind, text, setting: flag(args, 'setting') });
  return [`recorded for ${name}: ${text}`];
}

export function escalateToHuman(args: Args): string[] {
  const name = itemName(args);
  const reason = flag(args, 'reason');
  if (!reason) throw new Refusal('escalateToHuman needs --reason "…".');
  const decision = !!args.decision;
  return withLock(() => {
    const item = getItem(name);
    if (decision) {
      const section = (getSection(item.text, 'Decision needed') ?? []).join('\n');
      if (!/default/i.test(section)) throw new Refusal('A decision goes to Mason with a default: write it under `## Decision needed` (templates\\sections\\decision-needed.md) first.');
    }
    const released = releaseSlot(item);
    const values: Record<string, PropertyValue> = {
      ...released.values,
      status: decision ? 'waiting-decision' : 'blocked',
      stage_state: prop(item, 'stage') ? 'pending' : '',
      blocked_reason: decision ? '' : released.problem ? `${reason} (and ${released.problem})` : reason,
    };
    const written = writeItem(item, values);
    const key = decision ? 'escalateDecision' : 'escalateBlocked';
    const notice = tell(written, key, { reason }, decision ? 'decision' : reason);
    if (notice) writeItem(getItem(name), { notified: [...list(written, 'notified'), notice] });
    return [`${name} is ${values.status}: ${reason}`];
  });
}

/** Blocks an item that ran out of a budget (or met a problem), and tells Mason. Under the caller's lock. */
export function blockItem(item: Item, reason: string): Item {
  const released = releaseSlot(item);
  const written = writeItem(item, {
    ...released.values,
    status: 'blocked',
    stage_state: prop(item, 'stage') ? 'pending' : '',
    blocked_reason: released.problem ? `${reason} (and ${released.problem})` : reason,
  });
  const notice = tell(written, 'escalateBlocked', { reason }, reason);
  return notice ? writeItem(getItem(item.name), { notified: [...list(written, 'notified'), notice] }) : written;
}

export function report(args: Args): string[] {
  const name = itemName(args);
  const values: Record<string, PropertyValue> = {};
  for (const [flagName, property] of [['user-surface', 'user_surface'], ['changed-steps', 'changed_steps'], ['merge-conflicts', 'merge_conflicts']]) {
    const v = flag(args, flagName);
    if (!v) continue;
    if (!/^\d+$/.test(v)) throw new Refusal(`--${flagName} is a whole number, not '${v}'.`);
    values[property] = Number(v);
  }
  if (!Object.keys(values).length) throw new Refusal('report takes --user-surface <n>, --changed-steps <n> or --merge-conflicts <n>.');
  return withLock(() => {
    writeItem(getItem(name), values);
    return Object.entries(values).map(([k, v]) => `${name}: ${k} = ${v}`);
  });
}

// ---------------------------------------------------------------- status

function budgetLines(item: Item): string[] {
  const { workflow } = ctx();
  return ['attempts', 'gate_runs', 'resumes', 'judge_sendbacks', 'review_rounds', 'breakit_fix_rounds', 'breakit_review_rounds', 'design_fix_rounds', 'ci_checks']
    .filter((b) => workflow.budgets.has(b))
    .map((b) => `${b}: ${num(item, b)} of ${budget(workflow, b)}`);
}

export function getTaskStatus(args: Args): { code: number; out: string[] } {
  const item = getItem(itemName(args));
  const check = flag(args, 'check');
  if (check === 'migration') {
    if (!asBool(item.props.needs_migration)) return { code: 0, out: [`${item.name} needs no migration.`] };
    const repo = getRepo(linkTarget(item.props.repo));
    const migrations = holds(item).filter((c) => c.startsWith(`migration:${repo.name}:`));
    if (migrations.length !== 1) return { code: 1, out: [`${item.name} needs a migration and holds ${migrations.length} migration claims, not one.`] };
    const number = migrations[0].split(':')[2];
    const folder = prop(item, 'slot') ? slotPlace(repo, prop(item, 'slot')).folder : repo.folder;
    const diff = git(folder, 'diff', `${prop(item, 'base_commit')}..HEAD`, '--', repo.migrations.replaceAll('\\', '/')).stdout;
    const used = [...diff.matchAll(/^\+.*"(\d{4})_/gm)].map((m) => m[1]);
    if (!used.includes(number)) return { code: 1, out: [`${item.name} holds ${number}, but the branch's ${repo.migrations} doesn't add a migration "${number}_…".`] };
    const others = used.filter((u) => u !== number);
    if (others.length) return { code: 1, out: [`${item.name} adds migrations ${others.join(', ')} it doesn't hold.`] };
    return { code: 0, out: [`${item.name} holds ${migrations[0]} and the branch uses it.`] };
  }
  if (check) throw new Refusal(`getTaskStatus --check takes migration, not ${check}.`);
  if (args.history) return { code: 0, out: history(item.name) };
  if (args.decisions) {
    const file = decisionsFile(item.name);
    return { code: 0, out: fs.existsSync(file) ? readText(file).trim().split(/\r?\n/) : ['No decisions recorded.'] };
  }
  const p = (k: string): string => prop(item, k);
  return {
    code: 0,
    out: [
      `${item.name}: ${p('status')}${p('stage') ? ` / ${p('stage')} (${p('stage_state') || 'no state'})` : ''}`,
      `slot: ${p('slot') || 'none'} · branch: ${p('branch') || 'none'} · base: ${p('base') || 'none'}${p('base_commit') ? ` at ${p('base_commit').slice(0, 7)}` : ''}`,
      `holds: ${holds(item).join(', ') || 'nothing'}`,
      ...budgetLines(item),
      ...(p('waiting') ? [`waiting: ${p('waiting')}`] : []),
      ...(p('blocked_reason') ? [`blocked: ${p('blocked_reason')}`] : []),
      ...(p('run') ? [`run folder: ${p('run')}`] : []),
    ],
  };
}

/** Every wst command recorded for the item, from its run folders, oldest first. */
function history(name: string): string[] {
  const out: string[] = [];
  const stem = `${itemSlug(name)}-`;
  if (!fs.existsSync(runsDir())) return ['No runs recorded.'];
  for (const day of fs.readdirSync(runsDir()).sort()) {
    const dir = path.join(runsDir(), day);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const run of fs.readdirSync(dir).filter((r) => r.startsWith(stem)).sort()) {
      const file = path.join(dir, run, 'wst.jsonl');
      if (!fs.existsSync(file)) continue;
      for (const line of readText(file).trim().split(/\r?\n/)) {
        try {
          const r = JSON.parse(line);
          out.push(`${r.at} ${run}: wst ${r.command} ${(r.args ?? []).join(' ')} -> ${r.code ?? 0}${r.out?.length ? `: ${r.out[0]}` : ''}`);
        } catch {
          /* a line cut short by a crash */
        }
      }
    }
  }
  return out.length ? out : ['No runs recorded.'];
}

export function listTasks(args: Args): string[] {
  const doc = flag(args, 'doc');
  const phase = flag(args, 'phase');
  const status = flag(args, 'status');
  const lines = listItems()
    .filter((i) => (!doc || prop(i, 'doc') === doc) && (!phase || prop(i, 'phase') === phase) && (!status || prop(i, 'status') === status))
    .map((i) => `${i.name} · ${prop(i, 'status')}${prop(i, 'stage') ? ` / ${prop(i, 'stage')} (${prop(i, 'stage_state')})` : ''} · priority ${prop(i, 'priority') || "the project's"} · slot ${prop(i, 'slot') || 'none'} · holds ${holds(i).join(', ') || 'nothing'}`);
  return lines.length ? lines : [doc || phase || status ? 'No work item matches.' : 'No work items.'];
}

/** The folder a commit like HEAD is read in: the item's slot, else its repo. */
function itemFolder(item: Item): string {
  const repo = getRepo(linkTarget(item.props.repo));
  return prop(item, 'slot') ? slotPlace(repo, prop(item, 'slot')).folder : repo.folder;
}

export function getGateResults(args: Args): { code: number; out: string[] } {
  const item = getItem(itemName(args));
  const repo = getRepo(linkTarget(item.props.repo));
  let rows = readGateRows(item.name);
  const commitArg = args['since-last-commit'] ? 'HEAD' : flag(args, 'commit');
  let commit = '';
  if (commitArg) {
    commit = /^[0-9a-f]{7,40}$/.test(commitArg) ? commitArg : revParse(process.env.WST_ITEM ? process.cwd() : itemFolder(item), commitArg);
    if (!commit) return { code: 1, out: [`${commitArg} doesn't resolve.`] };
  }
  if (args['since-stage-start']) {
    const started = prop(item, 'session_started');
    rows = rows.filter((r) => !started || r.started >= started);
  }
  if (args.passed) {
    if (!commit && !args['since-stage-start']) return { code: 2, out: ['--passed needs --commit <commit>, --since-last-commit or --since-stage-start.'] };
    if (!commit) {
      const latest = latestPerGate(rows);
      const failed = latest.filter((r) => !r.passed);
      if (!latest.length) return { code: 1, out: ['No gate has run since the stage started.'] };
      return failed.length ? { code: 1, out: [`Failed since the stage started: ${failed.map((r) => r.gate).join(', ')}`] } : { code: 0, out: latest.map((r) => `${r.gate}: ${r.line}`) };
    }
    const verdict = gatesPassedOn(rows, commit, groupGates(repo.name, repo.gates));
    return { code: verdict.ok ? 0 : 1, out: [verdict.why] };
  }
  const shown = commit ? rows.filter((r) => sameCommit(r.commit, commit)) : rows;
  const latest = latestPerGate(shown);
  return { code: 0, out: latest.length ? latest.map((r) => `${r.gate} ${r.passed ? 'passed' : 'FAILED'} on ${r.commit.slice(0, 7) || '?'} (${r.started}): ${r.line}`) : ['No gate results for this item.'] };
}

// ---------------------------------------------------------------- requeue, sessions, gates, pause

export function requeue(args: Args): string[] {
  const name = itemName(args);
  const kept = flag(args, 'kept');
  const reason = flag(args, 'reason');
  if (!kept || !reason) throw new Refusal('requeue needs --kept "<the branch it was renamed to>" and --reason "…".');
  return withLock(() => {
    const item = getItem(name);
    if (prop(item, 'stage_state') === 'running') throw new Refusal(`${name}'s ${prop(item, 'stage')} stage is running; the requeue waits for its closer.`);
    const written = writeItem(item, {
      previous_branch: kept, branch: '', base: '', base_commit: '', stage: '', stage_state: '', holds: [], slot: '', status: 'queued', ...STAGE_BUDGETS,
    });
    const notice = tell(written, 'baseRejected', { base: reason, kept }, kept);
    if (notice) writeItem(getItem(name), { notified: [...list(written, 'notified'), notice] });
    return [`${name} is queued again; its branch is kept as ${kept}.`];
  });
}

/**
 * A stage's session ended (sessions, 8.1, calls this when claude exits). Without its closer it counts
 * one attempt: the stage is pending again, or blocked once the attempts are used.
 */
export function sessionEnded(args: Args): string[] {
  const name = itemName(args);
  const reason = flag(args, 'reason') || 'the session ended without calling its closer';
  return withLock(() => {
    const item = getItem(name);
    const run = runFolder(item);
    if (run) fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ at: localStamp(), reason, head: headOf(itemFolder(item)) }, null, 2));
    if (prop(item, 'stage_state') !== 'running') return [`${name}: the ${prop(item, 'stage')} stage had finished (${prop(item, 'stage_state') || prop(item, 'status')}); nothing to count.`];
    const attempts = num(item, 'attempts') + 1;
    const limit = budget(ctx().workflow, 'attempts');
    if (attempts >= limit) {
      blockItem(writeItem(item, { attempts }), `the ${prop(item, 'stage')} stage ended ${attempts} times without meeting its criteria (last: ${reason})`);
      return [`${name} is blocked: ${attempts} attempts at ${prop(item, 'stage')}.`];
    }
    writeItem(item, { attempts, stage_state: 'pending' });
    return [`${name}: attempt ${attempts} of ${limit} at ${prop(item, 'stage')} counted (${reason}).`];
  });
}

/** wst gate: counts the stage's gate runs, then runs gate.ps1 (Phase 8.3's queue replaces it). */
export function gate(argv: string[]): number {
  const own = process.env.WST_ITEM;
  if (own) {
    const refused = withLock(() => {
      const item = getItem(own);
      const runs = num(item, 'gate_runs') + 1;
      const limit = budget(ctx().workflow, 'gate_runs');
      if (runs > limit) {
        blockItem(item, `the ${prop(item, 'stage')} stage has run its ${limit} gate runs`);
        return `No more gate runs: the stage has used its ${limit}; ${own} is blocked.`;
      }
      writeItem(item, { gate_runs: runs });
      return '';
    });
    if (refused) throw new Refusal(refused);
  }
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(toolsDir(), 'gate.ps1'), ...argv], { stdio: 'inherit' });
  return r.status ?? 1;
}

export function pause(paused: boolean): string[] {
  return withLock(() => {
    writeStatus({ paused });
    return [paused ? 'Paused: nothing new starts; running stages finish.' : 'Resumed.'];
  });
}

/** Status.md's own record of the stop failure: the usage limit until its reset (Workflow.md § Usage limit). */
export function recordUsageLimit(until: Date): void {
  withLock(() => writeStatus({ usage_limit_until: localStamp(until) }));
}

export { headOf as slotHead, itemFolder };
