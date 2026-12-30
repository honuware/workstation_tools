// The only push (Workflow.md § Pushing, OQ-27): submitMerge pushes the gated merge commit to the
// main branch, and only when all five conditions hold. Never --force, never a tag, never a fetch
// first: a remote that moved refuses the push, and the item goes to the owner with git's words.
// A merge batch (OQ-45) is the same five conditions for an ordered list of items, pushed once.
import { gatesPassedOn, sameCode } from './gates.ts';
import type { GateRow } from './gates.ts';
import { git, gitRemote, isAncestor, parents, revList, revParse } from './git.ts';

/** One item of a merge batch: its name, its branch, and whether it's signed off. */
export interface BatchItem {
  name: string;
  branch: string;
  signedOff: boolean;
}

export interface PushInput {
  /** The slot's worktree, where HEAD is the merge (and any fix-ups). */
  folder: string;
  /** The owner's checkout of the repo. */
  ownerFolder: string;
  main: string;
  /** The item's branch; a batch's lead's, whose `-merged` branch keeps the merge when the owner's checkout couldn't fast-forward. */
  branch: string;
  signedOff: boolean;
  /** A merge batch: every item in the order it was merged, the lead first. None (or one): the item above alone, checked as ever. */
  batch?: BatchItem[];
  gateRows: GateRow[];
  requiredGates: string[];
  /** Its note says what each gate covers; none: a gate counts on its own commit only. */
  repo?: string;
}

export interface PushResult {
  ok: boolean;
  commit: string;
  /** The merge of the item (a batch's: the lead's). */
  merge: string;
  /** Each item's merge, in batch order (one item: its merge alone). */
  merges: string[];
  /** Why it was held, or git's message when the remote refused. */
  why: string[];
}

/**
 * The merges on HEAD's first-parent line whose second parents are the tips, in order (the last tip's merge nearest
 * HEAD), and every other commit on that line above the first merge: the fix-ups. Null when a merge on the way down
 * isn't the next tip's. One tip: the merge whose second parent is the branch's tip, and the fix-ups above it.
 */
export function findMerges(folder: string, head: string, tips: string[]): { merges: string[]; fixups: string[] } | null {
  const merges: string[] = new Array(tips.length).fill('');
  const fixups: string[] = [];
  let at = head;
  let next = tips.length - 1;
  for (let i = 0; i < 50 * tips.length && at && next >= 0; i++) {
    const ps = parents(folder, at);
    if (ps.length >= 2) {
      if (ps[1] !== tips[next]) return null;
      merges[next--] = at;
    } else fixups.push(at);
    at = ps[0] ?? '';
  }
  return next < 0 ? { merges, fixups } : null;
}

/** Why a batch's merges aren't on HEAD's first-parent line in order: a branch left out, a merge of something else, or the wrong order. */
function batchShapeProblem(folder: string, head: string, items: BatchItem[], tips: string[]): string {
  const missing = items.filter((_, i) => !isAncestor(folder, tips[i], head));
  if (missing.length) return `${missing.map((b) => `${b.name} (${b.branch})`).join(', ')} ${missing.length > 1 ? "aren't" : "isn't"} in HEAD (${head.slice(0, 7)}): every item of the batch is pushed, or none is.`;
  const seen: string[] = [];
  let at = head;
  for (let i = 0; i < 50 * items.length && at && seen.length < items.length; i++) {
    const ps = parents(folder, at);
    if (ps.length >= 2) {
      const k = tips.indexOf(ps[1]);
      if (k < 0) return `HEAD's first-parent line has the merge ${at.slice(0, 7)} (${git(folder, 'log', '-1', '--format=%s', at).stdout.trim()}), which isn't the merge of a batch item's branch tip.`;
      seen.unshift(items[k].name);
    }
    at = ps[0] ?? '';
  }
  return `HEAD (${head.slice(0, 7)}) isn't the batch's merges in order (${items.map((b) => b.name).join(', ')}), each of its branch's tip, with only fix-ups between and on top; it has ${seen.join(', ') || 'none of them'}.`;
}

/** The five conditions; each one that fails is a line saying why. */
export function pushProblems(p: PushInput): { problems: string[]; head: string; merge: string; merges: string[] } {
  const problems: string[] = [];
  const items = p.batch && p.batch.length > 1 ? p.batch : [{ name: '', branch: p.branch, signedOff: p.signedOff }];
  const one = items.length === 1;
  const head = revParse(p.folder, 'HEAD');
  const tips = items.map((b) => revParse(p.folder, `refs/heads/${b.branch}`));
  for (const b of items) if (!b.signedOff) problems.push(one ? '`signed_off` isn\'t ticked.' : `${b.name}: \`signed_off\` isn't ticked.`);
  if (!head) return { problems: [...problems, `HEAD doesn't resolve in ${p.folder}.`], head, merge: '', merges: [] };
  items.forEach((b, i) => {
    if (!tips[i]) problems.push(`The branch ${b.branch} doesn't exist.`);
  });
  const allTips = tips.every(Boolean);
  const found = allTips ? findMerges(p.folder, head, tips) : null;
  if (allTips && one && (!isAncestor(p.folder, tips[0], head) || !found)) problems.push(`HEAD (${head.slice(0, 7)}) isn't a merge of ${p.branch} (${tips[0].slice(0, 7)}) with fix-ups on top.`);
  if (allTips && !one && !found) problems.push(batchShapeProblem(p.folder, head, items, tips));
  const gates = gatesPassedOn(p.gateRows, head, p.requiredGates, sameCode(p.folder, p.repo ?? ''));
  if (!gates.ok) problems.push(`The gates haven't passed on ${head.slice(0, 7)}: ${gates.why}`);
  const remote = `origin/${p.main}`;
  if (!revParse(p.folder, remote)) problems.push(`${remote} doesn't resolve.`);
  else if (found) {
    // Each item's commits are its merge's second side only (merge^1..branch tip). Anything on the first side that the
    // remote lacks is on master but unpushed: the owner's own work, or a commit a branch was cut on top of. Neither goes
    // out with this push. An item stacked on the one before it brings only its own: the one before is under its merge.
    const allowed = new Set([...found.merges, ...found.fixups]);
    found.merges.forEach((m, i) => {
      for (const c of revList(p.folder, `${parents(p.folder, m)[0]}..${tips[i]}`)) allowed.add(c);
    });
    const foreign = revList(p.folder, `${remote}..${head}`).filter((c) => !allowed.has(c));
    if (foreign.length) {
      const subjects = foreign.slice(0, 5).map((c) => `${c.slice(0, 7)} ${git(p.folder, 'log', '-1', '--format=%s', c).stdout.trim()}`);
      const whose = one ? "the item's, its merge or a fix-up" : "the batch items', their merges or fix-ups";
      problems.push(`${remote}..HEAD has ${foreign.length} commit(s) that aren't ${whose} (unpushed commits on ${p.main}?): ${subjects.join('; ')}`);
    }
  }
  const ownersMain = revParse(p.ownerFolder, `refs/heads/${p.main}`);
  const kept = revParse(p.folder, `refs/heads/${p.branch}-merged`);
  if (ownersMain !== head && kept !== head) problems.push(`Neither ${p.main} in ${p.ownerFolder} nor ${p.branch}-merged is at ${head.slice(0, 7)}.`);
  return { problems, head, merge: found?.merges[0] ?? '', merges: found?.merges ?? [] };
}

/** Checks the conditions, then pushes exactly HEAD to the main branch. */
export function pushMerge(p: PushInput): PushResult {
  // Already on the remote (pushed with later commits on top, from the owner's checkout): nothing to push, and pushing the
  // older commit would be refused as a non-fast-forward. The 12/19 workstation_tools nightly was held so (12/21).
  const items = p.batch && p.batch.length > 1 ? p.batch : [{ name: '', branch: p.branch, signedOff: p.signedOff }];
  const head = revParse(p.folder, 'HEAD'), remote = `origin/${p.main}`;
  const tips = head ? items.map((b) => revParse(p.folder, `refs/heads/${b.branch}`)) : [];
  const found = tips.length && tips.every(Boolean) ? findMerges(p.folder, head, tips) : null;
  if (items.every((b) => b.signedOff) && found && revParse(p.folder, remote) && isAncestor(p.folder, head, remote)) return { ok: true, commit: head, merge: found.merges[0], merges: found.merges, why: [] };
  return pushNew(p);
}

function pushNew(p: PushInput): PushResult {
  const { problems, head, merge, merges } = pushProblems(p);
  if (problems.length) return { ok: false, commit: head, merge, merges, why: problems };
  const r = gitRemote(p.folder, 120_000, 'push', '--porcelain', 'origin', `${head}:refs/heads/${p.main}`);
  if (r.code !== 0) return { ok: false, commit: head, merge, merges, why: [`The remote refused the push: ${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-3).join(' / ')}`] };
  return { ok: true, commit: head, merge, merges, why: [] };
}
