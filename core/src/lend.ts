// A cloud host lends its CPUs to one of this machine's slots (the owner, 12/22: "Why should my computer be the
// bottleneck?"). This machine runs two heavy jobs at once and its gates waited 8 minutes on average, while the
// hosts' 16 CPUs were nearly idle. So a local slot's Linux gate runs on a host, in a checkout of the slot's own
// there: its folder by the path map (wt\ky\a is ~/wt/ky/a), which no cloud slot uses, with the slot's own build
// volumes, so it takes no cloud slot and builds warm the next time. What's tested is the worktree as it stands,
// uncommitted changes too. Anything that goes wrong before a result sends the gate to this machine's queue instead.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { budget, loadWorkflow } from './definitions.ts';
import { runsInCloud } from './gatedefs.ts';
import type { GateDef, StreamSettings } from './gatedefs.ts';
import { gitOut } from './git.ts';
import { awsHosts, hostProblems, isHome, loadHosts, notStartedLately, reachable, underCap } from './hosts.ts';
import type { Host } from './hosts.ts';
import { SLOT_LETTERS } from './items.ts';
import { libraryOf } from './libraries.ts';
import { now, worktreeRoot } from './paths.ts';
import { remoteRoom } from './remote.ts';
import { pushTools, sendTree } from './sync.ts';

/** The repos a gate's containers mount: its own, and with co-dev the library's working tree. */
export function reposOf(gate: Pick<GateDef, 'repo'>, s: StreamSettings): string[] {
  const library = s.coDev ? libraryOf(gate.repo) : undefined;
  return [gate.repo, ...(library ? [library.name] : [])];
}

/** Whether a gate may go to a host: a slot's Linux gate, on worktrees under the slots' own root. */
export function mayBorrow(gate: Pick<GateDef, 'name' | 'repo' | 'night'>, s: StreamSettings): boolean {
  if (!/-linux$/.test(gate.name) || gate.night || !/^[a-z]$/.test(s.name)) return false;
  const root = path.resolve(worktreeRoot()).toLowerCase() + path.sep;
  return reposOf(gate, s).every((r) => !!s.repos[r] && path.resolve(s.repos[r]).toLowerCase().startsWith(root) && path.basename(s.repos[r]) === s.name);
}

/**
 * The hosts that could lend to a slot, its own first: each letter starts at another host, so a slot comes back to
 * the one holding its warm build. A host is left out when its notes have a problem, it's off, or the cap is reached.
 * Machines at home come before the AWS ones, which cost money, and the cap doesn't hold them back.
 */
export function lenders(letter: string, repos: string[], hosts = loadHosts()): Host[] {
  if (budget(loadWorkflow(), 'local_gates_on_hosts') !== 1 || !hosts.length) return [];
  const capped = !underCap(now(), hosts).ok;
  const bad = hostProblems(hosts);
  const good = hosts
    .filter((h) => (isHome(h) || !capped) && h.use !== 'off' && !bad.some((p) => p.startsWith(`${h.name}:`)) && repos.every((r) => h.slots.get(r)?.length) && !notStartedLately(h))
    .sort((a, b) => b.pricePerHour - a.pricePerHour || a.name.localeCompare(b.name));   // the ones with more CPUs first
  const inTurn = (some: Host[]): Host[] => {
    const from = some.length ? Math.max(0, SLOT_LETTERS.indexOf(letter)) % some.length : 0;
    return [...some.slice(from), ...some.slice(0, from)];
  };
  return [...inTurn(good.filter(isHome)), ...inTurn(awsHosts(good))];
}

/** The worktree as it stands as a commit: HEAD when nothing changed, else one on top of it no branch names. */
export function commitOfTree(folder: string): string {
  const head = gitOut(folder, 'rev-parse', 'HEAD');
  const index = path.join(os.tmpdir(), `wst-index-${process.pid}-${randomBytes(4).toString('hex')}`);
  const env = {
    ...process.env, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'wst', GIT_AUTHOR_EMAIL: 'wst@localhost', GIT_COMMITTER_NAME: 'wst', GIT_COMMITTER_EMAIL: 'wst@localhost',
  };
  const run = (...args: string[]): string => {
    const r = spawnSync('git', args, { cwd: folder, env, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`git ${args[0]} in ${folder} failed: ${(r.stderr ?? '').trim()}`);
    return r.stdout.trim();
  };
  try {
    // A copy of the slot's own index keeps git's record of unchanged files, so only changed ones are read.
    const own = path.resolve(folder, gitOut(folder, 'rev-parse', '--git-path', 'index'));
    if (fs.existsSync(own)) fs.copyFileSync(own, index);
    run('add', '-A');
    const tree = run('write-tree');
    return tree === gitOut(folder, 'rev-parse', 'HEAD^{tree}') ? head : run('commit-tree', tree, '-p', head, '-m', 'a worktree as it stood for a gate');
  } finally {
    fs.rmSync(index, { force: true });
    fs.rmSync(`${index}.lock`, { force: true });
  }
}

/** Whether the host answers and a gate sent now would start at once; no when it can't say. */
function roomOn(host: Host): boolean {
  try {
    if (!reachable(host)) return false;
    pushTools(host);
    return remoteRoom(host);
  } catch {
    return false;
  }
}

/**
 * Puts the gate's repos on a host that answers, and says which: the slot's own, unless its lanes are full and another
 * has one free (12/26: slots a and c waited up to 40 minutes on cloud-2, behind three video builds of its own, while
 * cloud-1 ran b's and d's gates at once). With no room anywhere it's the slot's own. Undefined when none can take it,
 * or the gate has only a bat script: it runs here, as before a host note named its repo.
 */
export function borrowHost(gate: GateDef, s: StreamSettings, say: (line: string) => void = () => undefined): Host | undefined {
  if (!mayBorrow(gate, s) || !runsInCloud(gate)) return undefined;
  const repos = reposOf(gate, s);
  const own = lenders(s.name, repos);
  const roomy = own.length > 1 ? own.find(roomOn) : undefined;
  if (roomy && roomy !== own[0]) say(`${own[0].name} has no room now: ${s.name}'s gate goes to ${roomy.name}.`);
  for (const host of roomy ? [roomy, ...own.filter((h) => h !== roomy)] : own) {
    try {
      if (!reachable(host)) continue;   // stopped, say: a gate alone doesn't start one
      pushTools(host);
      for (const r of repos) sendTree(host, s.repos[r], commitOfTree(s.repos[r]), host.slots.get(r)![0]);
      return host;
    } catch (e) {
      say(`${host.name} didn't get ${s.name}'s code (${(e as Error).message.split(/\r?\n/)[0]}).`);
    }
  }
  return undefined;
}
