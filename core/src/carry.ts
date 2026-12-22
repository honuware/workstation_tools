// An app item's own honuware commits (12/21, VAMP 12). Its library half (`<item> hw`, in server_components) merged
// before its break it, and its break-it fix then changed honuware too, on a `claude/hw/<item>-breakit-fix` branch of
// its own. Nothing merged that branch or moved the pin, so the app's merge failed its Linux gate: its code called
// functions its pinned honuware didn't have. Now, once Mason signs the app item off, the tick makes each such branch
// an item of the library, already at its merge and signed off with the app item. It merges and is pushed the way a
// library half is, and the app item depends on it, so the app's merge waits for it and then pins the commit it was
// pushed as (`prompts\merge.md` step 2a).
import { git, gitOut, revParse } from './git.ts';
import { getItem, getProject, itemSlug, list, listItems, listRepos, openTweaks, prop, signedOff } from './items.ts';
import type { Item, Repo } from './items.ts';
import { writeItem } from './kernel.ts';
import { createCarryItem } from './tasks.ts';
import { linkTarget } from './vault.ts';

/** The library whose apps' items may change it on branches of their own. */
export const LIBRARY = 'server_components';

export interface StrayBranch {
  branch: string;
  /** What follows the item's own name in the branch's (`breakit-fix`), or '' for the bare name. */
  suffix: string;
  /** Its commits that the library's main branch doesn't have, here or on its remote, newest first. */
  commits: string[];
}

function libraryRepo(): Repo | undefined {
  return listRepos().find((r) => r.name === LIBRARY);
}

/**
 * The item's own branches in the library (`claude/hw/<its slug>`, or that and `-` and more) that hold commits the
 * library's main branch doesn't have and that no unfinished item merges. A branch is the item's whose slug is the
 * longest that names it: `beta-1-extras-breakit-fix` is Beta 1 extras', not Beta 1's.
 */
export function strayBranches(item: Item, items: Item[] = listItems()): StrayBranch[] {
  const lib = libraryRepo();
  if (!lib || linkTarget(item.props.repo) === lib.name) return [];
  const prefix = `claude/${getProject(lib.project).shortName}/`;
  const names = (slug: string, branch: string): boolean => branch === `${prefix}${slug}` || branch.startsWith(`${prefix}${slug}-`);
  const own = itemSlug(item.name);
  // A library with no checkout here has no branches to carry.
  const refs = git(lib.folder, 'for-each-ref', '--format=%(refname:short)', `refs/heads/${prefix.replace(/\/$/, '')}`);
  if (refs.code !== 0) return [];
  const heads = refs.stdout.split(/\r?\n/).map((b) => b.trim()).filter((b) => b && names(own, b));
  const mains = [`refs/heads/${lib.main}`, `refs/remotes/origin/${lib.main}`].filter((r) => revParse(lib.folder, r));
  const out: StrayBranch[] = [];
  for (const branch of heads) {
    if (items.some((i) => i.name !== item.name && itemSlug(i.name).length > own.length && names(itemSlug(i.name), branch))) continue;
    // Another item's branch (a library half, or an item made for it here): an unfinished one merges it itself, and
    // a rejected or dropped one Mason turned down. A completed one's, with commits since, is stray again.
    const owner = items.find((i) => i.name !== item.name && [prop(i, 'branch'), `${prop(i, 'branch')}-merged`].includes(branch));
    if (owner && prop(owner, 'status') !== 'completed') continue;
    const commits = gitOut(lib.folder, 'rev-list', branch, '--not', ...mains).split(/\r?\n/).filter(Boolean);
    if (commits.length) out.push({ branch, suffix: branch.slice(`${prefix}${own}`.length).replace(/^-/, ''), commits });
  }
  return out;
}

/**
 * A branch suffix as a work item's name can have it: git allows `/`, `"`, `<`, `>` and `|` in a branch name, and an
 * item's name can't have them (`breakit-fix/round-2` is `breakit-fix-round-2`).
 */
export function nameSafe(suffix: string): string {
  return suffix.replace(/[\\/:*?"<>|]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * The tick's step: each signed-off item with no open tweaks whose own library branches hold commits that aren't
 * merged gets an item of the library for each, which it then depends on. Under the caller's lock.
 */
export function carryStrayBranches(dry = false): string[] {
  const lib = libraryRepo();
  if (!lib) return [];
  const out: string[] = [];
  const items = listItems();
  for (const item of items) {
    if (prop(item, 'status') !== 'for-you' || !signedOff(item, items) || openTweaks(item).length) continue;
    for (const s of strayBranches(item, items)) {
      const what = `${item.name}'s ${s.commits.length} honuware commit(s) on ${s.branch}`;
      if (dry) {
        out.push(`would carry ${what}: an item of ${lib.name} that merges first`);
        continue;
      }
      // One branch the kernel can't carry (no common history with the library's main branch, say) is that item's
      // news, not the tick's end: the rest still carry, and the tick goes on to the dispatcher.
      let name: string;
      try {
        name = createCarryItem(item, lib, s.branch, nameSafe(s.suffix) || 'commits');
      } catch (e) {
        out.push(`couldn't carry ${what}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      const now = getItem(item.name);
      writeItem(now, { depends_on: [...list(now, 'depends_on'), `[[${name}]]`] }, 'createTask');
      out.push(`carried ${what}: ${name} merges them first, and ${item.name}'s merge pins them`);
    }
  }
  return out;
}
