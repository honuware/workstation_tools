// wst: the kernel's command line (D17). Every command a session or the owner runs comes through here;
// each is recorded in the run's wst.jsonl with what came back. Run from source:
//   node --no-warnings --experimental-strip-types core\src\wst.ts <command> …
// (wst.cmd does this). Exit 0: done. 1: refused, with why on stderr. 2: not a command, or bad
// arguments. 3: createTask held a finding's item for the night cap.
import fs from 'node:fs';
import path from 'node:path';
import { answer, claimsReport } from './calls.ts';
import { CHECKS, runCheck } from './checks.ts';
import { ownClaim, readClaim } from './claims.ts';
import { mergeCheckup, putBack } from './checkup.ts';
import { close, closersKnown, DEFERRED_CLOSERS } from './closers.ts';
import { cloudProvision, cloudSetup, cloudStatus, cloudStop } from './cloud.ts';
import { adoptOwner, checkOwner, configReport } from './config.ts';
import { checkSetup, useRules } from './protect.ts';
import { loadWorkflow } from './definitions.ts';
import { recordDocEdit } from './doc-edits.ts';
import { guardHook, stopFailureHook, stopHook } from './hooks.ts';
import { listenCommand } from './forward.ts';
import { hostsReport } from './hosts.ts';
import { hostAdd, hostSetup } from './home.ts';
import { getItem, prop } from './items.ts';
import { appendJsonl, parseArgs, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { moveRepo } from './move-repo.ts';
import { loadOwner } from './owner.ts';
import { localStamp } from './paths.ts';
import { fetchPlatformRequests, savePlatformToken } from './platform.ts';
import { gateCommand, holdQueue, normalizeGateArgs, replayAgain, replayCommand } from './queue.ts';
import { reviewPasskeys, reviewPeople, saveReviewSite } from './review-site.ts';
import { creditKey, runSession, saveClaudeToken } from './sessions.ts';
import {
  claim, dispatchAgent, dropBatch, escalateToHuman, getGateResults, getTaskStatus, listTasks, pause, recordDecision, release, report, requeue, sessionEnded,
} from './state.ts';
import { createTask, recordFinding, withdrawFinding } from './tasks.ts';
import { batchAnswer, sendBatchCommand } from './batch.ts';
import { batchesRun, reviewSiteRun, tick } from './tick.ts';
import { withLock } from './vault.ts';
import { startLong, waitCommand } from './wait.ts';

interface Outcome {
  code: number;
  out: string[];
  /** What it printed as it went and `wst wait` repeats (a gate's result lines). */
  results?: string[];
}

const ok = (out: string[] | string): Outcome => ({ code: 0, out: Array.isArray(out) ? out : [out] });

/** Commands later phases build: they answer with the phase, not "unknown". */
export const DEFERRED: Record<string, string> = {};

const COMMANDS: Record<string, (args: Args, argv: string[]) => Outcome> = {
  dispatchAgent: (a) => ok(dispatchAgent(a)),
  claim: (a) => ok(claim(a)),
  release: (a) => ok(release(a)),
  recordDecision: (a) => ok(recordDecision(a)),
  escalateToHuman: (a) => ok(escalateToHuman(a)),
  report: (a) => ok(report(a)),
  // A merge batch's session (OQ-45): the batch goes back to the line, its items each to merge alone.
  dropBatch: (a) => ok(dropBatch(a)),
  getTaskStatus: (a) => getTaskStatus(a),
  listTasks: (a) => ok(listTasks(a)),
  // The six calls (calls.ts): who has joined, and which claims hold.
  claims: () => ok(claimsReport()),
  getGateResults: (a) => getGateResults(a),
  requeue: (a) => ok(requeue(a)),
  putBack: (a) => ok(putBack(a)),
  recordDocEdit: (a) => ok(recordDocEdit(a)),
  mergeCheckup: () => ok(mergeCheckup()),
  sessionEnded: (a) => ok(sessionEnded(a)),
  createTask: (a) => ok(withLock(() => createTask(a))),
  recordFinding: (a) => ok(withLock(() => recordFinding(a))),
  withdrawFinding: (a) => ok(withLock(() => withdrawFinding(a))),
  pause: () => ok(pause(true)),
  resume: () => ok(pause(false)),
  gate: (_a, argv) => gateCommand(parseArgs(normalizeGateArgs(argv))),
  replay: (a) => replayCommand(a),
  replayAgain: (a) => replayAgain(a),
  wait: (a) => waitCommand(a),
  holdQueue: (a) => holdQueue(a),
  creditKey: () => ok(creditKey()),
  // Cloud slot hosts (Hosts\cloud-<n>.md): each one's slots and spend, the cap, problems; --reach asks each over ssh.
  hosts: (a) => ok(hostsReport({ reach: !!a.reach })),
  // The cloud slots' hosts (Phase 12.3): the owner's, in a normal console, through the wst-cloud profile only.
  cloudProvision: (a) => ok(cloudProvision(a)),
  cloudStatus: (a) => ok(cloudStatus(a)),
  cloudSetup: (a) => ok(cloudSetup(a)),
  cloudStop: (a) => ok(cloudStop(a)),
  // A build machine at home (home.ts): its note and SSH entry, then its set-up. The owner's, in a normal console; no AWS.
  hostAdd: (a) => ok(hostAdd(a)),
  hostSetup: (a) => ok(hostSetup(a)),
  // Every setting, its value and where it came from; and an owner's kept configuration put in use (the owner's own).
  config: () => ok(configReport()),
  adoptOwner: (a) => ok(adoptOwner(a)),
  // Whether set-up is finished, and the switch to the rules for any owner and back (the owner's own).
  checkSetup: () => { const r = checkSetup(); return { code: r.ok ? 0 : 1, out: r.lines }; },
  useRules: (a) => ok(useRules(a)),
  // A repo's new address, in its note and the note's template copy at once. The owner's.
  moveRepo: (a) => ok(moveRepo(a)),
  // The review website: its address and this PC's token, and the people who may sign in there. Both the owner's.
  saveReviewSite: (a) => ok(saveReviewSite(a)),
  reviewPeople: (a) => ok(reviewPeople(a)),
  runSession: (a) => {
    runSession(path.resolve(a._[0] ?? ''));
    return ok([]);
  },
};

/** The commands that wait on the network or a child (the tick, batches). */
const ASYNC_COMMANDS: Record<string, (args: Args) => Promise<Outcome>> = {
  tick: (a) => tick(a),
  // Sends and collects the batches; the tick starts it on its own, so an upload holds up nothing else.
  batches: async () => ok(await batchesRun()),
  // Collects the review website's answers and sends it what waits; the tick starts it, once a minute.
  reviewSite: async () => ok(await reviewSiteRun()),
  // The devices whose signature a sign-off there needs, each confirmed here by its code. The owner's.
  reviewPasskeys: async (a) => ok(await reviewPasskeys(a)),
  saveClaudeToken: async (a) => ok(await saveClaudeToken(a._[0])),
  // Studios' requests that the owner approved on the platform site, each filed as a Finding (platform.ts). Both his.
  savePlatformToken: async (a) => ok(await savePlatformToken(a)),
  fetchPlatformRequests: () => fetchPlatformRequests(),
  sendBatch: (a) => sendBatchCommand(a),
  batchAnswer: async (a) => batchAnswer(a),
  // The listener a cloud session's `wst` calls come back to (forward.ts), started by the session's runner.
  forwardListen: (a) => listenCommand(a._[0] ?? '', typeof a.host === 'string' ? a.host : '', typeof a.shadow === 'string' ? a.shadow : '', Number(a.port) || 0, Number(a.parent) || 0),
  // The workflow scenarios (Phase 9), loaded only when asked for.
  eval: async (a) => (await import('./eval/eval.ts')).evalCommand(a),
  evalRun: async (a) => {
    const r = await (await import('./eval/eval.ts')).evalRun(a);
    return { code: r.pass ? 0 : 1, out: [`${r.scenario} run ${r.n}: ${r.pass ? 'passed' : 'failed'}`] };
  },
};

export const COMMAND_NAMES = (): string[] => [...Object.keys(COMMANDS), ...Object.keys(ASYNC_COMMANDS), 'check', 'hook', ...closersKnown()];

function usage(): string[] {
  return [
    'wst <command> [--flags]',
    `Commands: ${[...Object.keys(COMMANDS), ...Object.keys(ASYNC_COMMANDS)].join(', ')}`,
    `Closers: ${closersKnown().join(', ')}`,
    `Checks (wst check <name>): ${Object.keys(CHECKS).join(', ')}`,
    'Hooks (wst hook <name>, reading the hook input on stdin): guard, stop, stop-failure',
  ];
}

/** The run a command belongs to, for its record: WST_RUN, or the named item's run. */
function runFor(args: Args): string {
  if (process.env.WST_RUN) return process.env.WST_RUN;
  const name = (typeof args.item === 'string' && args.item) || process.env.WST_ITEM || '';
  if (!name) return '';
  try {
    return prop(getItem(name), 'run');
  } catch {
    return '';
  }
}

function readStdin(): string {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** The guard, which refuses when it can't work: any exit code but 2 would let the command run. */
function guardOrRefuse(stdin: string): ReturnType<typeof guardHook> {
  try {
    // A rule that needs no setting would let a command through on settings nobody can read.
    if (process.env.WST_STAGE) loadOwner();
    return guardHook(stdin);
  } catch (e) {
    return { code: 2, stdout: '', stderr: `The stream guard couldn't check this command, so it refuses it: ${(e as Error).message}` };
  }
}

export async function main(argv: string[]): Promise<Outcome> {
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help') return { code: 0, out: usage() };
  // Asking how a command works never runs it: on 12/15 `wst eval --help` started all 20 scenarios.
  if (rest.includes('--help') && command !== 'hook') {
    const lines = usage();
    const about = lines.filter((l) => l.includes(command));
    return { code: 0, out: about.length ? about : lines };
  }
  const args = parseArgs(rest);

  if (command === 'hook') {
    const which = args._[0];
    const stdin = readStdin();
    const r = which === 'guard' ? guardOrRefuse(stdin) : which === 'stop' ? stopHook(stdin) : which === 'stop-failure' ? stopFailureHook(stdin) : null;
    if (!r) return { code: 2, out: ['wst hook takes guard, stop or stop-failure.'] };
    if (r.stderr) process.stderr.write(r.stderr + '\n');
    return { code: r.code, out: r.stdout ? [r.stdout] : [] };
  }
  // Nothing runs on settings that are missing or wrong: the message names the setting and the file. (adoptOwner makes them.)
  if (command !== 'adoptOwner') checkOwner();
  // A session that runs under a claim: each command is the call `command`, which a claim that's over is refused.
  if (process.env.WST_CLAIM) {
    const claim = ownClaim();
    const a = answer({ call: 'command', worker: readClaim(claim)?.worker ?? '', claim, argv });
    if (!a.ok) return { code: 1, out: [`${a.why} This session has nothing more to do: end it.`] };
  }
  if (command === 'check') {
    const name = args._[0] ?? '';
    const r = await runCheck(name, { ...args, _: args._.slice(1) });
    return { code: r.ok ? 0 : 1, out: r.lines };
  }
  if (DEFERRED[command]) return { code: 1, out: [`wst ${command} is built in Phase ${DEFERRED[command]}.`] };
  if (ASYNC_COMMANDS[command]) return ASYNC_COMMANDS[command](args);
  if (COMMANDS[command]) return COMMANDS[command](args, rest);
  if (loadWorkflow().closers.has(command) || DEFERRED_CLOSERS[command]) return ok(close(command, args));
  return { code: 2, out: [`Not a wst command: ${command}.`, ...usage()] };
}

/** Runs a command and records it in the run's wst.jsonl (Workflow.md § Run records). */
export async function runRecorded(argv: string[]): Promise<Outcome> {
  let outcome: Outcome;
  const ended = startLong(argv, closersKnown());
  try {
    outcome = await main(argv);
  } catch (e) {
    const err = e as Error & { code?: unknown };
    const code = e instanceof Refusal ? err.code as number : 1;
    outcome = { code, out: [err.message] };
  }
  ended(outcome.code, [...(outcome.results ?? []), ...outcome.out]);
  const [command, ...rest] = argv;
  if (command === 'creditKey') {
    // The key itself: never recorded anywhere, only the fact that it was asked for.
    const run = process.env.WST_RUN ?? '';
    appendJsonl(run && path.join(run, 'wst.jsonl'), { at: localStamp(), command, args: [], stage: process.env.WST_STAGE ?? '', code: outcome.code, out: outcome.code ? outcome.out.slice(0, 1) : ['(the key, for apiKeyHelper)'] });
    return outcome;
  }
  if (command && command !== 'hook') {
    let run = '';
    try {
      run = runFor(parseArgs(rest));
    } catch {
      run = '';
    }
    appendJsonl(run && path.join(run, 'wst.jsonl'), { at: localStamp(), command, args: rest, stage: process.env.WST_STAGE ?? '', code: outcome.code, out: outcome.out.slice(0, 20) });
  }
  return outcome;
}

// No top-level await: `wst check rules` imports this module again (for the command names), and an
// import of a module still awaiting at its top level never settles (node exits 13).
const invoked = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (invoked) {
  void runRecorded(process.argv.slice(2)).then((outcome) => {
    const text = outcome.out.join('\n');
    if (text) (outcome.code === 0 || process.argv[2] === 'check' || process.argv[2] === 'hook' || process.argv[2] === 'getGateResults' || process.argv[2] === 'getTaskStatus' ? process.stdout : process.stderr).write(text + '\n');
    process.exitCode = outcome.code;
  });
}
