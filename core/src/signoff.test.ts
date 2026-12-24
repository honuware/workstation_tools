// What merges without Mason's look (Workflow.md § Sign-off by rule, Mason 12/23): he reads the work queued from a plan
// document; what was noticed, and the library halves, go straight to their merge.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getItem, prop, signedOff } from './items.ts';
import { workVault } from './paths.ts';
import { signOffByRule } from './signoff.ts';
import { addLibrary, makeWorld, settingOff, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { blockNotice, folderFor } from './tick.ts';
import { asBool, setProperties, withLock, writeText } from './vault.ts';

let w: World;
const run = (dry = false): string[] => withLock(() => signOffByRule(dry));
const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(getItem(name).path, setProperties(fs.readFileSync(getItem(name).path, 'utf8'), values)));
const ready = { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: false };
const signed = (name: string): boolean => asBool(getItem(name).props.signed_off);
const notice = (name: string): string => blockNotice({ at: '', item: name, key: 'nextCheckForYou:run', text: '' }, new Date());

/** A note of the vault's own, as something noticed or filed is. */
function filed(name: string, kind = ''): string {
  const file = path.join(workVault(), 'Started', `${name}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `---\nfileClass: Filed issue\n${kind ? `kind: ${kind}\n` : ''}ready: true\n---\n# ${name}\n`);
  return file;
}

beforeEach(() => {
  w = makeWorld();
});

afterEach(() => {
  delete process.env.WST_WORKFLOW_DIR;
});

describe('sign-off by rule', () => {
  it('signs off a fix of something noticed, and leaves what was queued from a plan to Mason', () => {
    writeItemNote(w, 'Fix A', { ...ready, doc: filed('A') }, 'For you');
    writeItemNote(w, 'Fix B', { ...ready, doc: filed('B', 'Bug') }, 'For you');
    writeItemNote(w, 'Beta 1', ready, 'For you');
    expect(run(true)).toHaveLength(2);
    expect(signed('Fix A')).toBe(false);
    expect(run()).toEqual(['signed off Fix A by rule: it goes straight to its merge', 'signed off Fix B by rule: it goes straight to its merge']);
    expect(getItem('Fix A').props).toMatchObject({ status: 'for-you', signed_off: true, signed_off_by: 'rule' });
    expect(signedOff(getItem('Fix B'))).toBe(true);
    expect(signed('Beta 1')).toBe(false);
    // Never in his folder or his notices: the plan's item is.
    expect([folderFor(getItem('Fix A')), notice('Fix A')]).toEqual(['Active', 'never']);
    expect([folderFor(getItem('Beta 1')), notice('Beta 1')]).toEqual(['For you', 'now']);
    expect(run()).toEqual([]);
  });

  it('signs off a fix made from a finding, which has no plan document (12/23)', () => {
    writeItemNote(w, 'Stop Enter from sending twice', { ...ready, doc: '', finding: '[[bug Enter sends twice]]' }, 'For you');
    run();
    expect(signed('Stop Enter from sending twice')).toBe(true);
  });

  it('signs off a library half of a plan, and not a page he asked for in a note of his own', () => {
    addLibrary(w);
    writeItemNote(w, 'Beta 1 hw', { ...ready, repo: '[[server_components]]' }, 'For you');
    writeItemNote(w, 'A new page', { ...ready, doc: filed('A new page', 'Feature') }, 'For you');
    run();
    expect(signed('Beta 1 hw')).toBe(true);
    expect(signed('A new page')).toBe(false);
  });

  it("isn't for one that's unfinished, blocked or waiting for his answer, nor one with a tweak", () => {
    writeItemNote(w, 'Fix A', { ...ready, status: 'active', stage: 'review', doc: filed('A') });
    writeItemNote(w, 'Fix B', { ...ready, status: 'blocked', doc: filed('B') });
    writeItemNote(w, 'Fix C', { ...ready, status: 'waiting-decision', doc: filed('C') });
    expect(run()).toEqual([]);
    expect(folderFor(getItem('Fix C'))).toBe('For you');
  });

  it('leaves alone one whose tick Mason took away', () => {
    writeItemNote(w, 'Fix A', { ...ready, doc: filed('A') }, 'For you');
    run();
    set('Fix A', { signed_off: false });
    expect(run()).toEqual([]);
    expect(prop(getItem('Fix A'), 'signed_off_by')).toBe('rule');
    expect(folderFor(getItem('Fix A'))).toBe('For you');
  });

  it('leaves every sign-off to Mason with its setting at 0', () => {
    settingOff(w, 'sign_off_by_rule');
    writeItemNote(w, 'Fix A', { ...ready, doc: filed('A') }, 'For you');
    expect(run()).toEqual([]);
    expect([folderFor(getItem('Fix A')), notice('Fix A')]).toEqual(['For you', 'now']);
  });
});
