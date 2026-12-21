// The only push (Workflow.md § Pushing, OQ-27): submitMerge pushes the gated merge commit to the
// main branch, and only when all five conditions hold. Never --force, never a tag, never a fetch
// first: a remote that moved refuses the push, and the item goes to Mason with git's words.
import { gatesPassedOn, sameCode } from './gates.ts';
import type { GateRow } from './gates.ts';
import { git, gitRemote, isAncestor, parents, revList, revParse } from './git.ts';

export interface PushInput {
  /** The slot's worktree, where HEAD is the merge (and any fix-ups). */
  folder: string;
  /** Mason's checkout of the repo. */
  masonFolder: string;
  main: string;
  branch: string;
  signedOff: boolean;
  gateRows: GateRow[];
  requiredGates: string[];
  /** Its note says what each gate covers; none: a gate counts on its own commit only. */
  repo?: string;
}

export interface PushResult {
  ok: boolean;
  commit: string;
  merge: string;
  /** Why it was held, or git's message when the remote refused. */
  why: string[];
}

/** The merge on HEAD's first-parent line whose second parent is the branch's tip, and the fix-ups above it. */
function findMerge(folder: string, head: string, tip: string): { merge: string; fixups: string[] } | null {
  const fixups: string[] = [];
  let at = head;
  for (let i = 0; i < 50 && at; i++) {
    const ps = parents(folder, at);
    if (ps.length >= 2) return ps[1] === tip ? { merge: at, fixups } : null;
    fixups.push(at);
    at = ps[0] ?? '';
  }
  return null;
}

/** The five conditions; each one that fails is a line saying why. */
export function pushProblems(p: PushInput): { problems: string[]; head: string; merge: string } {
  const problems: string[] = [];
  const head = revParse(p.folder, 'HEAD');
  const tip = revParse(p.folder, `refs/heads/${p.branch}`);
  if (!p.signedOff) problems.push('`signed_off` isn\'t ticked.');
  if (!head) return { problems: [...problems, `HEAD doesn't resolve in ${p.folder}.`], head, merge: '' };
  if (!tip) problems.push(`The branch ${p.branch} doesn't exist.`);
  const found = tip ? findMerge(p.folder, head, tip) : null;
  if (tip && (!isAncestor(p.folder, tip, head) || !found)) problems.push(`HEAD (${head.slice(0, 7)}) isn't a merge of ${p.branch} (${tip.slice(0, 7)}) with fix-ups on top.`);
  const gates = gatesPassedOn(p.gateRows, head, p.requiredGates, sameCode(p.folder, p.repo ?? ''));
  if (!gates.ok) problems.push(`The gates haven't passed on ${head.slice(0, 7)}: ${gates.why}`);
  const remote = `origin/${p.main}`;
  if (!revParse(p.folder, remote)) problems.push(`${remote} doesn't resolve.`);
  else if (found) {
    // The item's commits are the merge's second side only (merge^1..branch tip). Anything on the
    // first side that the remote lacks is on master but unpushed: Mason's own work, or a commit
    // the branch was cut on top of. Neither goes out with this push.
    const firstParent = parents(p.folder, found.merge)[0];
    const allowed = new Set([found.merge, ...found.fixups, ...revList(p.folder, `${firstParent}..${tip}`)]);
    const foreign = revList(p.folder, `${remote}..${head}`).filter((c) => !allowed.has(c));
    if (foreign.length) {
      const subjects = foreign.slice(0, 5).map((c) => `${c.slice(0, 7)} ${git(p.folder, 'log', '-1', '--format=%s', c).stdout.trim()}`);
      problems.push(`${remote}..HEAD has ${foreign.length} commit(s) that aren't the item's, its merge or a fix-up (unpushed commits on ${p.main}?): ${subjects.join('; ')}`);
    }
  }
  const masonMain = revParse(p.masonFolder, `refs/heads/${p.main}`);
  const kept = revParse(p.folder, `refs/heads/${p.branch}-merged`);
  if (masonMain !== head && kept !== head) problems.push(`Neither ${p.main} in ${p.masonFolder} nor ${p.branch}-merged is at ${head.slice(0, 7)}.`);
  return { problems, head, merge: found?.merge ?? '' };
}

/** Checks the conditions, then pushes exactly HEAD to the main branch. */
export function pushMerge(p: PushInput): PushResult {
  // Already on the remote (pushed with later commits on top, from Mason's checkout): nothing to push, and pushing the
  // older commit would be refused as a non-fast-forward. The 12/19 workstation_tools nightly was held so (12/21).
  const head = revParse(p.folder, 'HEAD'), remote = `origin/${p.main}`;
  const tip = head ? revParse(p.folder, `refs/heads/${p.branch}`) : '';
  const found = tip ? findMerge(p.folder, head, tip) : null;
  if (p.signedOff && found && revParse(p.folder, remote) && isAncestor(p.folder, head, remote)) return { ok: true, commit: head, merge: found.merge, why: [] };
  return pushNew(p);
}

function pushNew(p: PushInput): PushResult {
  const { problems, head, merge } = pushProblems(p);
  if (problems.length) return { ok: false, commit: head, merge, why: problems };
  const r = gitRemote(p.folder, 120_000, 'push', '--porcelain', 'origin', `${head}:refs/heads/${p.main}`);
  if (r.code !== 0) return { ok: false, commit: head, merge, why: [`The remote refused the push: ${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-3).join(' / ')}`] };
  return { ok: true, commit: head, merge, why: [] };
}
