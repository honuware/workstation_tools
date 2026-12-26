// Telling Mason (8.4): quiet hours, once only, a security finding at once, and the 9 AM summary.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readStatus } from './items.ts';
import { parseArgs } from './kernel.ts';
import { checkSummaryLine, deliver, heldKind, isQuiet, queueNotice, readHeld, sendSummary, summaryLine } from './notify.ts';
import type { Held } from './notify.ts';
import { outboxPath } from './paths.ts';
import { makeWorld } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { withLock } from './vault.ts';
import { writeStatus } from './items.ts';

const sent = (w: World): { text: string; urgent?: boolean; attach?: string }[] =>
  fs.existsSync(w.env.WST_NOTIFY_LOG) ? fs.readFileSync(w.env.WST_NOTIFY_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];

afterEach(() => {
  delete process.env.WST_NOW;
});

describe('quiet hours', () => {
  it('run from midnight to 9 AM', () => {
    expect(isQuiet(new Date('2026-12-11T23:59:00'))).toBe(false);
    expect(isQuiet(new Date('2026-12-12T00:00:00'))).toBe(true);
    expect(isQuiet(new Date('2026-12-12T08:59:00'))).toBe(true);
    expect(isQuiet(new Date('2026-12-12T09:00:00'))).toBe(false);
  });

  it('hold a notice for the morning, and send a security finding at once', async () => {
    const w = makeWorld();
    queueNotice({ at: '2026-12-12T02:00:00', item: 'Beta 1', key: 'nextCheckForYou:run-1', text: 'Beta 1 is ready for you.' });
    queueNotice({ at: '2026-12-12T02:01:00', item: 'Beta 1', key: 'security', text: 'A security finding on /portal.', urgent: true });
    const out = await deliver(new Date('2026-12-12T02:05:00'));
    expect(out).toContain('held for the morning: 1');
    expect(sent(w).map((n) => n.text)).toEqual(['A security finding on /portal.']);
    expect(readHeld()).toEqual([expect.objectContaining({ kind: 'ready', item: 'Beta 1', text: 'Beta 1 is ready for you.' })]);
    expect(fs.existsSync(outboxPath())).toBe(false);
  });

  it('send everything outside them', async () => {
    const w = makeWorld();
    queueNotice({ item: 'Beta 1', key: 'ciGreen', text: 'Beta 1 is merged and CI is green.' });
    await deliver(new Date('2026-12-12T10:00:00'));
    expect(sent(w).map((n) => n.text)).toEqual(['Beta 1 is merged and CI is green.']);
    expect(readHeld()).toEqual([]);
  });
});

describe('a command the guard refused', () => {
  it('waits for the 9 AM summary even by day, while a stage that stopped is told at once', async () => {
    queueNotice({ item: 'Beta 1', key: 'guardRefused:G20', text: 'Beta 1: the stream guard refused 1 command(s) (G20: cat).' });
    queueNotice({ item: 'Beta 1', key: 'escalateBlocked:x', text: 'Beta 1 is blocked: x.' });
    const out = await deliver(new Date('2026-12-12T13:00:00'));
    expect(out).toContain('held for the morning: 1');
    expect(out).toContain('sent: Beta 1 is blocked: x.');
    expect(out.join()).not.toContain('sent: Beta 1: the stream guard');
    expect(readHeld().map((h) => [h.kind, h.item])).toEqual([['other', 'Beta 1']]);
  });
});

describe('a notice that depends on what happens next', () => {
  it('is kept for a later tick, dropped, or sent', async () => {
    const w = makeWorld();
    for (const key of ['wait', 'gone', 'send']) queueNotice({ item: 'Beta 1', key, text: key });
    const when = (n: { key: string }): 'now' | 'later' | 'never' => (n.key === 'wait' ? 'later' : n.key === 'gone' ? 'never' : 'now');
    await deliver(new Date('2026-12-12T10:00:00'), when);
    expect(sent(w).map((n) => n.text)).toEqual(['send']);
    await deliver(new Date('2026-12-12T10:10:00'));
    expect(sent(w).map((n) => n.text)).toEqual(['send', 'wait']);
  });
});

describe('once only', () => {
  it('never sends a notice twice, even when a tick died after sending it', async () => {
    const w = makeWorld();
    const notice = { at: '2026-12-12T10:00:00', item: 'Beta 1', key: 'ciRed', text: 'CI went red after Beta 1.' };
    queueNotice(notice);
    await deliver(new Date('2026-12-12T10:01:00'));
    // A tick killed after sending but before removing its sending file: the next tick finds it again.
    const dir = path.join(w.state, 'notify');
    fs.writeFileSync(path.join(dir, 'sending-20261212100100-1.jsonl'), JSON.stringify(notice) + '\n');
    queueNotice(notice);
    await deliver(new Date('2026-12-12T10:02:00'));
    expect(sent(w)).toHaveLength(1);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('sending-'))).toEqual([]);
  });

  it('keeps a notice held in quiet hours when the tick died before marking it done, and lists it once', async () => {
    const w = makeWorld();
    const notice = { at: '2026-12-12T02:00:00', item: 'Beta 1', key: 'nextCheckForYou:run-1', text: 'Beta 1 is ready for you.' };
    queueNotice(notice);
    await deliver(new Date('2026-12-12T02:05:00'));
    // Killed after holding it but before the sent log said so: its sending file is still there, and no record of it.
    const dir = path.join(w.state, 'notify');
    fs.rmSync(path.join(dir, 'sent.jsonl'), { force: true });
    fs.writeFileSync(path.join(dir, 'sending-20261212020500-1.jsonl'), JSON.stringify(notice) + '\n');
    await deliver(new Date('2026-12-12T02:06:00'));
    expect(readHeld()).toEqual([expect.objectContaining({ item: 'Beta 1', text: 'Beta 1 is ready for you.' })]);
  });
});

describe('the 9 AM summary', () => {
  const held = (kind: string, n: number): Held[] => Array.from({ length: n }, (_, i) => ({ time: '', kind, item: `I${i}`, text: 'x' }));

  it("says what was held by kind, in summary.md's words", () => {
    expect(summaryLine([])).toBe('Overnight: nothing to review.');
    expect(summaryLine([...held('ready', 2), ...held('decision', 1), ...held('merged', 3)])).toBe('Overnight: 2 ready to review, 1 decision waiting, 3 merged. The Queue view has them.');
    expect(summaryLine([...held('decision', 2), ...held('blocked', 1), ...held('other', 1)])).toBe('Overnight: 2 decisions waiting, 1 blocked, 1 other change. The Queue view has them.');
    expect(heldKind('escalateDecision:run-3')).toBe('decision');
    expect(heldKind('ciRed')).toBe('blocked');
    expect(heldKind('restart:2026-12-12')).toBe('other');
  });

  it('refuses a line that miscounts, sends the right one with its findings, then clears what was held, once a day', async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-12T09:05:00';
    withLock(() => writeStatus({ held: ['2:00 AM | ready | Beta 1 | Beta 1 is ready for you.', '3:00 AM | blocked | Beta 2 | Beta 2 is blocked.'] }));
    fs.mkdirSync(path.join(w.vault, 'media', 'explore'), { recursive: true });
    fs.writeFileSync(path.join(w.vault, 'media', 'explore', 'shot.png'), 'png');
    fs.writeFileSync(path.join(w.vault, 'Findings', 'A bug.md'), '---\nfileClass: Finding\nkind: bug\n---\n# The card overflows\n\n![[media/explore/shot.png]]\n');

    expect(checkSummaryLine('Overnight: 2 ready to review. The Queue view has them.').ok).toBe(false);
    expect(() => sendSummary(parseArgs(['--text', 'Overnight: 2 ready to review. The Queue view has them.']))).toThrow(/should read: Overnight: 1 ready to review, 1 blocked\./);
    expect(() => sendSummary(parseArgs(['--none']))).toThrow(/--none, but there are 2 held/);

    sendSummary(parseArgs(['--text', 'Overnight: 1 ready to review, 1 blocked. The Queue view has them.', '--finding', 'A bug']));
    expect(readHeld()).toEqual([]);
    expect(String(readStatus().last_summary)).toBe('12/12/2026');
    await deliver(new Date('2026-12-12T09:05:00'));
    const out = sent(w);
    expect(out.map((n) => n.text)).toEqual(['Overnight: 1 ready to review, 1 blocked. The Queue view has them.', 'bug: The card overflows']);
    expect(out[1].attach).toBe(path.join(w.vault, 'media/explore/shot.png'));
    expect(() => sendSummary(parseArgs(['--none']))).toThrow(/sent today already/);
  });

  it('--tonight writes the line and picks the findings itself: the night\'s own, still standing, three at most', async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-12T09:05:00';
    withLock(() => writeStatus({ held: ['2:00 AM | ready | Beta 1 | Beta 1 is ready for you.'] }));
    const finding = (name: string, kind: string, found: string, more = ''): void => fs.writeFileSync(path.join(w.vault, 'Findings', `${name}.md`), `---\nfileClass: Finding\nkind: ${kind}\nfound_date: ${found}\n${more}---\n# ${name}\n`);
    finding('Design one', 'design', '12/12/2026');
    finding('Bug one', 'bug', '12/11/2026');
    finding('Friction one', 'friction', '12/12/2026');
    finding('Hole one', 'security', '12/12/2026');
    finding('Old hole', 'security', '12/9/2026');
    finding('Fixed hole', 'security', '12/12/2026', 'status: fixed\n');
    expect(sendSummary(parseArgs(['--tonight']))).toEqual(['The summary goes out with 3 finding(s).']);
    await deliver(new Date('2026-12-12T09:05:00'));
    expect(sent(w).map((n) => n.text)).toEqual(['Overnight: 1 ready to review. The Queue view has them.', 'security: Hole one', 'bug: Bug one', 'friction: Friction one']);
    expect(readHeld()).toEqual([]);
  });

  it('--tonight sends nothing after a night with nothing, and counts as that day\'s summary', async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-12T09:05:00';
    expect(sendSummary(parseArgs(['--tonight']))).toEqual(['Nothing overnight; nothing sent.']);
    await deliver(new Date('2026-12-12T09:05:00'));
    expect(sent(w)).toEqual([]);
    expect(String(readStatus().last_summary)).toBe('12/12/2026');
  });
});
