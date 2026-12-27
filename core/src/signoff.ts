// What merges without Mason's look (Workflow.md § Sign-off by rule, Mason 12/23): he reads the work queued from a plan
// document. A fix of something noticed, a library half and a Windows nightly fix go straight to their merge once
// their checks are done.
import fs from 'node:fs';
import path from 'node:path';
import { budget, loadWorkflow } from './definitions.ts';
import { listItems, openTweaks, prop } from './items.ts';
import type { Item } from './items.ts';
import { writeItem } from './kernel.ts';
import { workVault } from './paths.ts';
import { asBool, linkTarget, readNote } from './vault.ts';

/** The repos whose work he sees through the apps that use it. */
const LIBRARIES = new Set(['server_components', 'honuware-web-components']);

/** `signed_off_by` when the kernel signed it off, not Mason. */
export const BY_RULE = 'rule';

/** `signed_off_by` when it was done on the review website; `signed_off_as` says who, for which commit, and when. */
export const BY_SITE = 'site';

/** An item the rule covers, whatever its stage. A new page he asked for in a note of his own (kind Feature) is his to see. */
export function coveredByRule(item: Item): boolean {
  if (budget(loadWorkflow(), 'sign_off_by_rule') !== 1) return false;
  if (prop(item, 'kind') || prop(item, 'option_of') || prop(item, 'signed_off_with')) return false;
  if (LIBRARIES.has(linkTarget(item.props.repo)) || /^Windows nightly /.test(item.name)) return true;
  const doc = prop(item, 'doc');
  // Made from a finding of a break-it or explore run: no plan document asked for it.
  if (!doc) return !!prop(item, 'finding');
  const inside = path.relative(workVault(), doc);
  if (inside.startsWith('..') || path.isAbsolute(inside)) return false;
  return !(fs.existsSync(doc) && String(readNote(doc).props.kind ?? '') === 'Feature');
}

/** It's done and the rule signs it off, or has. One he unticked after that, or wrote a tweak on, is his. */
export function straightToMerge(item: Item): boolean {
  if (prop(item, 'status') !== 'for-you' || !coveredByRule(item) || openTweaks(item).length) return false;
  return asBool(item.props.signed_off) || prop(item, 'signed_off_by') !== BY_RULE;
}

/**
 * The tick's step: a sign-off made on the review website and unticked since takes its record with it. Left there, it
 * would say that Mason's next tick, in the note and for another commit, was made on the site. Under the caller's lock.
 */
export function forgetSiteSignOffs(dry = false): string[] {
  const out: string[] = [];
  for (const item of listItems()) {
    if (asBool(item.props.signed_off) || prop(item, 'signed_off_by') !== BY_SITE) continue;
    if (!dry) writeItem(item, { signed_off_by: '', signed_off_as: '' });
    out.push(`${dry ? 'would forget' : 'forgot'} the review site's sign-off of ${item.name}: it was unticked`);
  }
  return out;
}

/** The tick's step: signs off what the rule covers. Under the caller's lock. */
export function signOffByRule(dry = false): string[] {
  const out: string[] = [];
  for (const item of listItems()) {
    if (asBool(item.props.signed_off) || !straightToMerge(item)) continue;
    if (!dry) writeItem(item, { signed_off: true, signed_off_by: BY_RULE }, 'kernel', ['Mason']);
    out.push(`${dry ? 'would sign off' : 'signed off'} ${item.name} by rule: it goes straight to its merge`);
  }
  return out;
}
