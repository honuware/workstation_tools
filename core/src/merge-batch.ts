// Merge batches (OQ-45, Workflow.md § Pushing): one merge session merges up to `merge_batch_size` signed-off items
// of a repo, one after another, runs the gates once on top, and the kernel pushes them once. The lead is the item
// the line picks; the others (its companions) are at the merge stage too, merged by the lead's session, and nothing
// else starts or rescues them. Each item's `merge_batch` names the batch, the lead first.
import fs from 'node:fs';
import path from 'node:path';
import { budget, loadWorkflow } from './definitions.ts';
import { isAncestor } from './git.ts';
import { getProject, getRepo, list, listItems, listRepos, num, openTweaks, prop, walkthroughOf } from './items.ts';
import type { Item } from './items.ts';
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

/** Each item's line number in Work items.md (Mason's order), by name. */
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
 * `mayClaim` is dispatchAgent's hot-file test against the items outside the batch.
 */
export function joinRefusal(c: Item, batch: Item[], items: Item[], mayClaim: (c: Item) => string): string {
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
  if (waits.length) return `it merges after ${waits.join(', ')}`;
  return mayClaim(c);
}

/**
 * The batch the line picks (Workflow.md § Pushing, *Picking a batch*): the lead, then, up to `merge_batch_size` in
 * all, every other item of its repo that may merge now by the same test, in the order the line would take them.
 * Each pass takes the first that may join and starts again, so an item stacked on one just taken joins after it.
 * None when the lead merges alone, or the setting is 1.
 */
export function pickBatch(lead: Item, items: Item[], mayClaim: (c: Item) => string): Item[] {
  const limit = budget(loadWorkflow(), 'merge_batch_size');
  if (limit <= 1 || mergesAlone(lead)) return [lead];
  const batch = [lead];
  const candidates = items.filter((i) => i.name !== lead.name && linkTarget(i.props.repo) === linkTarget(lead.props.repo) && prop(i, 'status') === 'for-you').sort(lineOrder(items));
  for (let added = true; added && batch.length < limit;) {
    added = false;
    for (const c of candidates) {
      if (batch.includes(c) || joinRefusal(c, batch, items, mayClaim)) continue;
      batch.push(c);
      added = true;
      break;
    }
  }
  return batch;
}

/**
 * The commit step 2a pins for an item built on these server_components items: the latest of their `pushed_commit`s
 * (the one the others are ancestors of), as an app item's own honuware commits merge after its library half and
 * hold what its code calls (carry.ts). '' when one hasn't been pushed or they don't line up: step 2a's own text then.
 */
function pinText(library: string[], items: Item[]): string {
  const pushed = library.map((d) => prop(items.find((i) => i.name === d)!, 'pushed_commit'));
  if (pushed.some((c) => !c)) return '';
  const lib = listRepos().find((r) => r.name === 'server_components');
  const latest = pushed.find((c) => pushed.every((o) => o === c || (!!lib && isAncestor(lib.folder, o, c))));
  return latest ? `: pin \`GIT_TAG\` to \`${latest}\` (${library[pushed.indexOf(latest)]}'s \`pushed_commit\`, the latest of them)` : '';
}

/** `{batch_items}`: each item of the batch, in merge order, with what its session needs to merge it. */
export function batchItemsText(batch: Item[], items: Item[]): string {
  return batch.map((b, n) => {
    const doc = prop(b, 'doc');
    const plan = doc && fs.existsSync(doc) ? `plan \`${doc}\`, phase **${prop(b, 'phase')}**` : 'no plan doc (its note is the record: skip its completion summary)';
    const library = list(b, 'depends_on').map(linkTarget).filter((d) => linkTarget(items.find((i) => i.name === d)?.props.repo) === 'server_components');
    const lines = [`${n + 1}. **${b.name}**${n ? '' : ' (this session\'s own item)'}: branch \`${prop(b, 'branch')}\`; note \`${b.path}\`; ${plan}.`];
    if (library.length) lines.push(`   It was built on ${library.join(', ')} in server_components: step 2a applies to it${pinText(library, items)}.`);
    return lines.join('\n');
  }).join('\n');
}

/**
 * A companion whose lead's merge ended without the push (blocked, put back, escalated, its batch dropped) goes back
 * to Mason as it was, signed off, and the line takes it again. Its run gets an end.json. Returns the items released.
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

/** A companion back to Mason, signed off, out of the batch. Under the caller's lock. */
export function releaseCompanion(c: Item, reason: string, values: Record<string, string | boolean> = {}): Item {
  const run = prop(c, 'run');
  if (run && fs.existsSync(run) && !fs.existsSync(path.join(run, 'end.json'))) fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ at: localStamp(), reason }, null, 2));
  return writeItem(c, { status: 'for-you', stage_state: 'done', merge_batch: [], holds: holds(c).filter((h) => !h.startsWith('hot:')), ...values });
}
