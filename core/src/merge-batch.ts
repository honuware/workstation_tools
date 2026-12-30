// Merge batches (OQ-45, Workflow.md § Pushing): one merge session merges up to `merge_batch_size` signed-off items
// of a repo, one after another, runs the gates once on top, and the kernel pushes them once. The lead is the item
// the line picks; the others (its companions) are at the merge stage too, merged by the lead's session, and nothing
// else starts or rescues them. Each item's `merge_batch` names the batch, the lead first.
import fs from 'node:fs';
import path from 'node:path';
import { budget, loadWorkflow } from './definitions.ts';
import { git, isAncestor, revParse } from './git.ts';
import { libraryOf } from './libraries.ts';
import type { CoDevLibrary } from './libraries.ts';
import { getProject, getRepo, list, listItems, num, openTweaks, prop, walkthroughOf } from './items.ts';
import type { Item, Repo } from './items.ts';
import { dependenciesOf, holds, writeItem } from './kernel.ts';
import { localStamp, now, workVault } from './paths.ts';
import { asBool, linkTarget, readNote, readText, withLock } from './vault.ts';

/** The batch an item merges in, the lead first; none when it merges alone. */
export const batchOf = (item: Item): string[] => (list(item, 'merge_batch').length > 1 ? list(item, 'merge_batch') : []);

/** It leads a batch: its session merges the others too. */
export const leadsBatch = (item: Item): boolean => batchOf(item)[0] === item.name;

/** The lead whose session merges it, or '' (it leads, or merges alone). */
export const leadOf = (item: Item): string => {
  const b = batchOf(item);
  return b.length && b[0] !== item.name && b.includes(item.name) ? b[0] : '';
};

/** The prompt a stage's session runs: a batch's lead merges with `prompts\merge-batch.md`, and a desktop app is walked through with `prompts\walkthrough-app.md`. */
export function promptOf(def: { name: string; prompt: string }, item: Item | null): string {
  if (def.name === 'merge' && item && leadsBatch(item)) return 'merge-batch';
  if (def.name === 'walkthrough' && item && prop(item, 'repo') && walkthroughOf(item, getRepo(linkTarget(item.props.repo))) === 'app') return 'walkthrough-app';
  return def.prompt;
}

/**
 * Why an item merges alone, or '' when it may join a batch: its batch was dropped once (`merge_alone`, cleared when
 * it has merged), it's a Windows nightly item (its merge is that night's fix, and the night's runs read it alone),
 * or it's a special kind (an explore item, an option).
 */
export function mergesAlone(item: Item): string {
  if (asBool(item.props.merge_alone)) return 'its batch was dropped, so it merges alone (`merge_alone`)';
  if (/^Windows nightly /.test(item.name)) return 'a Windows nightly item merges alone';
  if (prop(item, 'kind')) return `a ${prop(item, 'kind')} item merges alone`;
  if (prop(item, 'option_of')) return 'an option merges alone';
  return '';
}

const level = (p: string): number => Number(p.charAt(0)) || 3;

/**
 * dispatcher.R6's order, as the kernel can read it: effective priority (its own, else its project's, raised by any
 * unfinished item that depends on it), its project's priority, its project's rank, its place in Work items.md, then
 * queued, oldest first. Lower comes first.
 */
export function lineOrder(items: Item[]): (a: Item, b: Item) => number {
  const projectOf = (i: Item): { priority: string; rank: number } => {
    const name = linkTarget(i.props.project);
    try {
      const file = path.join(workVault(), 'Projects', `${name}.md`);
      return { priority: getProject(name).priority, rank: fs.existsSync(file) ? Number(readNote(file).props.rank ?? 0) || 0 : 0 };
    } catch {
      return { priority: '', rank: 0 };
    }
  };
  const own = (i: Item): number => level(prop(i, 'priority') || projectOf(i).priority);
  const unfinished = items.filter((i) => !['completed', 'rejected', 'dropped', 'chosen', 'not-chosen'].includes(prop(i, 'status')));
  const effective = (i: Item): number => Math.min(own(i), ...unfinished.filter((o) => o.name !== i.name && dependenciesOf(o.name, items).has(i.name)).map(own));
  const places = listPlaces();
  const key = (i: Item): number[] => [effective(i), level(projectOf(i).priority), projectOf(i).rank, places.get(i.name) ?? Number.MAX_SAFE_INTEGER, new Date(prop(i, 'queued') || 0).getTime() || 0];
  return (a, b) => {
    const [x, y] = [key(a), key(b)];
    for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k] - y[k];
    return a.name.localeCompare(b.name);
  };
}

/** Each item's line number in Work items.md (the owner's order), by name. */
function listPlaces(): Map<string, number> {
  const file = path.join(workVault(), 'Work items.md');
  const out = new Map<string, number>();
  if (!fs.existsSync(file)) return out;
  readText(file).split(/\r?\n/).forEach((l, n) => {
    const m = l.match(/\[\[(?:[^\]|]*\/)?([^\]|/]+)(?:\|[^\]]*)?\]\]/);
    if (m && !out.has(m[1])) out.set(m[1], n + 1);
  });
  return out;
}

/**
 * Why `c` can't merge now beside the batch so far, by the test the line uses for a merge (dispatchAgent's), less
 * the one-at-a-time rule the batch replaces; or ''. What it's built on has completed or is earlier in the batch.
 */
export function joinRefusal(c: Item, batch: Item[], items: Item[]): string {
  const lead = batch[0];
  if (linkTarget(c.props.repo) !== linkTarget(lead.props.repo)) return 'another repo';
  if (prop(c, 'status') !== 'for-you') return `it's ${prop(c, 'status')}`;
  if (!asBool(c.props.signed_off)) return "it isn't signed off";
  if (openTweaks(c).length) return 'it has open tweaks';
  const alone = mergesAlone(c);
  if (alone) return alone;
  const due = prop(c, 'not_before');
  if (due && new Date(due) > now()) return 'not due yet';
  if (num(c, 'attempts') >= budget(loadWorkflow(), 'attempts')) return 'its attempts are used';
  try {
    if (getProject(linkTarget(c.props.project)).state === 'paused') return 'its project is paused';
  } catch {
    return 'no project';
  }
  const names = new Set(batch.map((b) => b.name));
  const waits = [...dependenciesOf(c.name, items)].filter((d) => !names.has(d) && prop(items.find((i) => i.name === d) ?? { props: {} }, 'status') !== 'completed');
  return waits.length ? `it merges after ${waits.join(', ')}` : '';
}

/**
 * The items whose merges are in the main branch here but not on the remote, in the order they were merged: a merge
 * session fast-forwards it when the gates have passed, and one that ended before its push left them there. The next
 * session pushes exactly these. On 12/23 one that was given another ten could push neither, and 17 items stood still.
 */
export function unpushedMerges(repo: Repo, items: Item[]): Item[] {
  const remote = `refs/remotes/origin/${repo.main}`;
  if (!revParse(repo.folder, remote)) return [];
  const tips = git(repo.folder, 'log', '--first-parent', '--merges', '--reverse', '--format=%P', `${remote}..refs/heads/${repo.main}`).stdout.split(/\r?\n/).map((l) => l.split(' ')[1]).filter(Boolean);
  if (!tips.length) return [];
  const open = items.filter((i) => linkTarget(i.props.repo) === repo.name && prop(i, 'branch') && asBool(i.props.signed_off)
    && (prop(i, 'status') === 'for-you' || (['active', 'blocked'].includes(prop(i, 'status')) && prop(i, 'stage') === 'merge')));
  const byTip = new Map(open.map((i) => [revParse(repo.folder, `refs/heads/${prop(i, 'branch')}`), i]));
  return tips.map((t) => byTip.get(t)).filter((i): i is Item => !!i);
}

/**
 * The batch the line picks (Workflow.md § Pushing, *Picking a batch*): the lead, then, up to `merge_batch_size` in
 * all, every other item of its repo that may merge now by the same test, in the order the line would take them.
 * Each pass takes the first that may join and starts again, so an item stacked on one just taken joins after it.
 * None when the lead merges alone, or the setting is 1.
 */
export function pickBatch(lead: Item, items: Item[]): Item[] {
  const merged = unpushedMerges(getRepo(linkTarget(lead.props.repo)), items);
  if (merged[0]?.name === lead.name) return [lead, ...merged.slice(1).filter((i) => prop(i, 'status') === 'for-you')];
  const limit = budget(loadWorkflow(), 'merge_batch_size');
  if (limit <= 1 || mergesAlone(lead)) return [lead];
  const batch = [lead];
  const candidates = items.filter((i) => i.name !== lead.name && linkTarget(i.props.repo) === linkTarget(lead.props.repo) && prop(i, 'status') === 'for-you').sort(lineOrder(items));
  for (let added = true; added && batch.length < limit;) {
    added = false;
    for (const c of candidates) {
      if (batch.includes(c) || joinRefusal(c, batch, items)) continue;
      batch.push(c);
      added = true;
      break;
    }
  }
  return batch;
}

/**
 * The commit step 2a pins for an item built on these items of its library: the latest of their `pushed_commit`s
 * (the one the others are ancestors of), as an app item's own honuware commits merge after its library half and
 * hold what its code calls (carry.ts). '' when one hasn't been pushed or they don't line up: step 2a's own text then.
 */
function pinText(lib: CoDevLibrary, library: string[], items: Item[]): string {
  const pushed = library.map((d) => prop(items.find((i) => i.name === d)!, 'pushed_commit'));
  if (pushed.some((c) => !c)) return '';
  const latest = pushed.find((c) => pushed.every((o) => o === c || isAncestor(lib.folder, o, c)));
  return latest ? `: pin \`${lib.unmerged.pinPattern.match(/\w+/)?.[0] ?? 'it'}\` to \`${latest}\` (${library[pushed.indexOf(latest)]}'s \`pushed_commit\`, the latest of them)` : '';
}

/** `{batch_items}`: each item of the batch, in merge order, with what its session needs to merge it. */
export function batchItemsText(batch: Item[], items: Item[]): string {
  return batch.map((b, n) => {
    const doc = prop(b, 'doc');
    const plan = doc && fs.existsSync(doc) ? `plan \`${doc}\`, phase **${prop(b, 'phase')}**` : 'no plan doc (its note is the record: skip its completion summary)';
    const lib = libraryOf(linkTarget(b.props.repo));
    const library = lib ? list(b, 'depends_on').map(linkTarget).filter((d) => linkTarget(items.find((i) => i.name === d)?.props.repo) === lib.name) : [];
    const lines = [`${n + 1}. **${b.name}**${n ? '' : ' (this session\'s own item)'}: branch \`${prop(b, 'branch')}\`; note \`${b.path}\`; ${plan}.`];
    if (lib && library.length) lines.push(`   It was built on ${library.join(', ')} in ${lib.name}: step 2a applies to it${pinText(lib, library, items)}.`);
    return lines.join('\n');
  }).join('\n');
}

/**
 * A companion whose lead's merge ended without the push (blocked, put back, escalated, its batch dropped) goes back
 * to the owner as it was, signed off, and the line takes it again. Its run gets an end.json. Returns the items released.
 */
export function settleBatches(): string[] {
  return withLock(() => {
    const items = listItems();
    const out: string[] = [];
    const merging = (i: Item | undefined): boolean => !!i && prop(i, 'status') === 'active' && prop(i, 'stage') === 'merge' && prop(i, 'stage_state') === 'running';
    for (const c of items) {
      // A lead whose merge stopped (its session ended, it was blocked) leads nothing any more.
      if (leadsBatch(c) && !merging(c)) {
        writeItem(c, { merge_batch: [] });
        out.push(c.name);
        continue;
      }
      const lead = leadOf(c);
      if (!lead || prop(c, 'status') !== 'active' || prop(c, 'stage') !== 'merge') continue;
      const l = items.find((i) => i.name === lead);
      if (merging(l) && list(l!, 'merge_batch').includes(c.name)) continue;
      releaseCompanion(c, `${lead}'s merge stopped before its push`);
      out.push(c.name);
    }
    return out;
  });
}

/** A companion back to the owner, signed off, out of the batch. Under the caller's lock. */
export function releaseCompanion(c: Item, reason: string, values: Record<string, string | boolean> = {}): Item {
  const run = prop(c, 'run');
  if (run && fs.existsSync(run) && !fs.existsSync(path.join(run, 'end.json'))) fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ at: localStamp(), reason }, null, 2));
  return writeItem(c, { status: 'for-you', stage_state: 'done', merge_batch: [], holds: holds(c).filter((h) => !h.startsWith('hot:')), ...values });
}
