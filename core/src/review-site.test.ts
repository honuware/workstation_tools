// The review website from end to end: the real site on this machine, the kernel's half against a scratch vault, and
// what's answered there written into the note (plan: Build the review website, C1, C2 and C4).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileIssues } from './filed.ts';
import { getItem, openTweaks, prop } from './items.ts';
import { parseArgs, writeItem } from './kernel.ts';
import { localStamp, lockPath, outboxPath, stateDir } from './paths.ts';
import { siteId } from './review-page.ts';
import { addComment, answersLog, applyAnswer, commentLine, listPasskeys, listPeople, reviewPasskeys, reviewPeople, reviewSite, saveReviewSite } from './review-site.ts';
import { Browser, localSite, MASON, PC_TOKEN, PHONE, setPasskeys, setPeople, signOffBy, STRANGER, useSite, writePacket } from './testing/review-world.ts';
import type { LocalSite } from './testing/review-world.ts';
import { StandInDevice } from './testing/stand-in-device.ts';
import { FolderStore } from '../../site/src/media.ts';
import { codeOf } from '../../site/src/passkeys.ts';
import type { Answer } from '../../site/src/protocol.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { tick, tickLock } from './tick.ts';
import { getSection, setProperties, withLock } from './vault.ts';

const ITEM = 'Beta 7.9';
const ID = siteId(ITEM);
const BRANCH = 'claude/ky/beta-7.9';
const COMMENTS = "Anything you'd like different?";

let w: World;
let site: LocalSite;
let phone: Browser;
let note: string;
let tip: string;

/** A new commit on the item's branch, as a tweak or a restack makes. */
function changeCode(text: string): string {
  w.git(w.repo, 'checkout', '--quiet', BRANCH);
  const commit = w.commit(w.repo, 'greeting.txt', `${text}\n`, text);
  w.git(w.repo, 'checkout', '--quiet', 'master');
  return commit;
}

/** An item that waits for Mason, with a branch of its own and its packet written. */
function finished(name: string, branch: string, since: string): string {
  w.git(w.repo, 'branch', branch, 'master');
  const file = writeItemNote(w, name, { status: 'for-you', stage: 'walkthrough', stage_state: 'done', branch, base: 'master', base_commit: w.git(w.repo, 'rev-parse', 'master'), for_you_since: since }, 'For you');
  writePacket(w.vault, file);
  return file;
}

beforeEach(async () => {
  w = makeWorld();
  note = finished(ITEM, BRANCH, '2026-12-26T09:00:00');
  tip = changeCode('hello there');
  site = await localSite(path.join(w.root, 'site'));
  useSite(site.origin);
  phone = new Browser(site.origin);
});

afterEach(async () => {
  vi.restoreAllMocks();
  delete process.env.WST_RUN;
  await site.close();
});

const text = (): string => fs.readFileSync(getItem(ITEM).path, 'utf8');
const section = (heading: string): string[] => getSection(text(), heading) ?? [];
const log = (): { id: string; done: boolean; reason: string; answer: { login: string; commit: string } }[] => fs.readFileSync(answersLog(), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

describe('an item that waits for Mason', () => {
  it('arrives on the site, and what is answered there arrives in the note as if made in Obsidian', async () => {
    expect(await reviewSite()).toEqual([`sent to the review site: ${ITEM}`]);
    const front = await (await phone.signIn()).text();
    expect(front).toContain('A declined card now says why, under the card, and <strong>Pay</strong> works again.');

    const { html } = await phone.page(ID);
    const file = html.match(/name="(file-[0-9a-f]{16})"/)![1];
    const sent = await phone.answer(ID, { do: 'send', comment: 'Say which card it was.', 'comment-A2': 'The message should be red,\r\nlike the others.', [file]: '1' });
    expect(sent.status).toBe(303);
    const sentPage = await phone.text(`/items/${ID}`);
    expect(sentPage).toContain('The message should be red,\nlike the others.');
    expect(sentPage).toContain('collects it within a minute or two');

    const out = await reviewSite();
    expect(out.filter((l) => l.endsWith(': done'))).toHaveLength(3);
    expect(section(COMMENTS)).toEqual(['- [ ] Say which card it was.', '- [ ] A2: The message should be red, like the others.', '- [ ] ']);
    expect(openTweaks(getItem(ITEM))).toHaveLength(2);
    expect(section('What I did and why')).toContain('  - [x] File work item: Checkout title is cut off on narrow phones');
    expect(section('What I did and why')).toContain('  - [ ] File work item: Receipt email calls a workshop a class');
    expect(await phone.text(`/items/${ID}`)).toContain('Done. It&#39;s in the note.');

    // The comments are done, by a new commit; now it's signed off.
    fs.writeFileSync(note, text().replace(/- \[ \] (Say|A2)/g, '- [x] $1'));
    tip = changeCode('hello, in red');
    await reviewSite();
    expect((await phone.answer(ID, { do: 'sign-off' })).status).toBe(303);
    await reviewSite();
    const item = getItem(ITEM);
    expect(item.props.signed_off).toBe(true);
    expect(prop(item, 'signed_off_by')).toBe('site');
    expect(prop(item, 'signed_off_as')).toMatch(new RegExp(`^mason-test, ${tip.slice(0, 7)}, \\d+/\\d+/\\d{4} `));
    // What the note's own ticked box does, once it's signed off.
    withLock(() => fileIssues());
    expect(fs.existsSync(path.join(w.vault, 'Filed', 'Checkout title is cut off on narrow phones.md'))).toBe(true);
    expect(fs.existsSync(path.join(w.vault, 'Filed', 'Receipt email calls a workshop a class.md'))).toBe(false);
    expect(log().map((l) => [l.answer.login, l.done])).toEqual(Array(4).fill(['mason-test', true]));
  });

  it('is sent again only when it changes, says when it is worked on again, and is taken down once pushed', async () => {
    await reviewSite();
    expect(await reviewSite()).toEqual([]);
    fs.writeFileSync(note, text().replace('10 passed', '11 passed'));
    expect(await reviewSite()).toEqual([`sent to the review site: ${ITEM}`]);
    withLock(() => writeItem(getItem(ITEM), { status: 'active', stage: 'tweaks', stage_state: 'running' }));
    expect(await reviewSite()).toEqual([`sent to the review site: ${ITEM}`]);
    changeCode('half done');
    expect(await reviewSite()).toEqual([]);
    expect(site.store.item(ID)!.page.state).toBe('working');
    await phone.signIn();
    expect((await phone.page(ID)).html).not.toContain('<textarea');
    withLock(() => writeItem(getItem(ITEM), { pushed_commit: tip }));
    expect(await reviewSite()).toEqual([`taken off the review site: ${ID}`]);
    expect(site.store.items()).toEqual([]);
  });

  it('is said to be signed off for the whole of its merge, and to have stopped when that is blocked', async () => {
    const move = (values: Parameters<typeof writeItem>[1]): void => void withLock(() => writeItem(getItem(ITEM), values, 'kernel', ['Mason']));
    await reviewSite();
    await phone.signIn();
    await phone.answer(ID, { do: 'sign-off' });
    await reviewSite();
    expect(await phone.text(`/items/${ID}`)).toContain('Signed off: it merges next.');
    for (const stage_state of ['pending', 'running']) {
      move({ status: 'active', stage: 'merge', stage_state });
      await reviewSite();
      expect(await phone.text(`/items/${ID}`)).toContain('Signed off: it merges next.');
      expect(await phone.text('/')).not.toContain('Being worked on again');
    }
    // The merge changes the branch: the page was sent once, and stays.
    changeCode('merged with the main branch');
    expect(await reviewSite()).toEqual([]);
    move({ status: 'blocked', stage_state: 'done', blocked_reason: 'its gate failed' });
    expect(await reviewSite()).toEqual([`sent to the review site: ${ITEM}`]);
    const page = await phone.text(`/items/${ID}`);
    expect(page).toContain('This one has stopped');
    expect(page).not.toMatch(/being worked on again|<textarea|value="sign-off"/);
    expect(await phone.text('/')).toContain('Stopped: its note says why');
    expect(await reviewSite()).toEqual([]);
    // Put back, and changed again by a stage: that one is being worked on.
    move({ status: 'active', stage: 'tweaks', stage_state: 'running', blocked_reason: '' });
    await reviewSite();
    expect(site.store.item(ID)!.page.state).toBe('working');
  });

  it('is taken down when its media is deleted, and not when one file is missing', async () => {
    await reviewSite();
    const run = path.join(w.vault, 'media', ITEM, 'run-2');
    fs.rmSync(path.join(run, '01-a1-memberships.png'));
    await reviewSite();
    expect(site.store.item(ID)!.page.warnings).toEqual(["1 of the 3 files this walkthrough shows aren't on the computer any more."]);
    fs.rmSync(run, { recursive: true });
    expect(await reviewSite()).toEqual([`taken off the review site: ${ID}`]);
  });

  it("is left out when the rule signs it off, or it isn't Mason's yet; one that can't be sent holds up no other", async () => {
    finished('Beta 7.8', 'claude/ky/beta-7.8', '2026-12-26T08:00:00');
    const small = finished('Fix A small thing', 'claude/ky/fix-a-small-thing', '2026-12-26T08:00:00');
    fs.writeFileSync(small, setProperties(fs.readFileSync(small, 'utf8'), { doc: path.join(w.vault, 'Started', 'A small thing.md') }));
    w.git(w.repo, 'branch', '-D', 'claude/ky/beta-7.8');
    const out = await reviewSite();
    expect(out.sort()).toEqual(["Beta 7.8 wasn't sent to the review site: Beta 7.8 has no branch to look at.", `sent to the review site: ${ITEM}`]);
    expect(site.store.items().map((i) => i.id)).toEqual([ID]);
  });
});

describe('an answer is checked here, whatever the site says', () => {
  // Signed as it says, by Mason's phone: what's refused here is refused for another reason than its signature.
  const answer = (more: Partial<Answer> = {}): Answer => signOffBy(PHONE, site.origin, { item: ID, commit: tip, ...more });

  it("refuses a sign-off whose commit isn't the item's latest, and the site shows why", async () => {
    await reviewSite();
    await phone.signIn();
    await phone.answer(ID, { do: 'sign-off' });
    const newer = changeCode('changed meanwhile');
    await reviewSite();
    expect(getItem(ITEM).props.signed_off).toBe(false);
    const page = await phone.text(`/items/${ID}`);
    expect(page).toContain(`Refused: The code has changed: this was for ${tip.slice(0, 7)}, and the latest is ${newer.slice(0, 7)}.`);
    // The page is the new version already, and waits again.
    expect(page).toContain(`Sign off ${newer.slice(0, 7)}`);
    expect(await phone.text('/')).toContain('Refused this week');
  });

  it("refuses someone who isn't on this PC's list, whom the site still let in", async () => {
    const theirs = new StandInDevice(STRANGER.id);
    setPeople([MASON, STRANGER]);
    setPasskeys([PHONE.passkey, theirs.passkey]);
    phone.device = theirs;
    await reviewSite();
    site.github.who = STRANGER;
    await phone.signIn();
    await phone.answer(ID, { do: 'sign-off' });
    // Taken off the list here; the site's own copy is what it was when the answer was given.
    setPeople([MASON]);
    await reviewSite();
    expect(getItem(ITEM).props.signed_off).toBe(false);
    expect(site.store.answersOn(ID)[0]).toMatchObject({ result: 'refused', reason: "stranger isn't on the list of people who may answer." });
    // And they're signed out.
    expect((await phone.open('/')).status).toBe(401);
  });

  it('goes by the number, not the login, and by a role that may', () => {
    expect(applyAnswer(answer({ person: 5 }), [MASON]).done).toBe(false);
    expect(applyAnswer(answer(), [{ ...MASON, role: 'visitor' }]).reason).toBe("Mason's role (visitor) may not do that.");
    expect(applyAnswer(answer(), [{ ...MASON, role: 'constructor' }]).done).toBe(false);
    expect(getItem(ITEM).props.signed_off).toBe(false);
    expect(applyAnswer(answer(), [MASON]).done).toBe(true);
  });

  it('counts the library half: a new commit there is a new version too', () => {
    const item = getItem(ITEM);
    fs.writeFileSync(item.path, setProperties(item.text, { honuware_branch: 'claude/hw/beta-7.9' }));
    const lib = path.join(w.vault, 'Repos', 'server_components.md');
    fs.writeFileSync(lib, fs.readFileSync(path.join(w.vault, 'Repos', 'app.md'), 'utf8'));
    w.git(w.repo, 'branch', 'claude/hw/beta-7.9', 'master');
    const half = w.git(w.repo, 'rev-parse', 'master');
    expect(applyAnswer(answer(), [MASON]).reason).toContain(`the latest is ${tip.slice(0, 7)} + ${half.slice(0, 7)}`);
    expect(applyAnswer(answer({ commit: `${tip}+${half}` }), [MASON]).done).toBe(true);
  });

  it('refuses an item that is worked on again, finished, signed off, or gone, and a sign-off over an open comment', () => {
    const set = (values: Parameters<typeof setProperties>[1]): void => fs.writeFileSync(note, setProperties(text(), values));
    const why = (more: Partial<Answer> = {}): string => applyAnswer(answer(more), [MASON]).reason;
    const comment = { kind: 'comment' as const, text: 'Red, please.' };
    expect(why({ item: 'no-such-item' })).toBe("The item isn't here any more.");
    set({ status: 'active' });
    expect(why()).toContain('being worked on again');
    set({ stage: 'merge', signed_off: true });
    expect(why()).toBe(`${ITEM} is signed off, so it merges as it is.`);
    set({ status: 'blocked' });
    expect(why()).toBe(`${ITEM} has stopped: its note says why.`);
    set({ stage: 'walkthrough', signed_off: false });
    set({ status: 'for-you', pushed_commit: tip });
    expect(why()).toContain('is finished');
    set({ pushed_commit: '' });
    expect(applyAnswer(answer(comment), [MASON]).done).toBe(true);
    expect(why()).toContain('comments in the note that are not done yet');
    set({ signed_off: true });
    expect(why({ ...comment, text: 'And bigger.' })).toContain('is signed off');
    expect(applyAnswer(answer(), [MASON])).toEqual({ done: true, reason: 'It was signed off already.' });
    expect(why({ kind: 'file', text: '0'.repeat(16) })).toContain("isn't on the item's list");
  });

  it('takes an answer once: one cut off before the site heard of it is only told again', async () => {
    await reviewSite();
    await phone.signIn();
    await phone.answer(ID, { do: 'send', comment: 'Say which card it was.' });
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => (String(url).endsWith('/result') ? Promise.reject(new Error('cut off')) : real(url, init)));
    expect((await reviewSite()).at(-1)).toContain('cut off');
    vi.restoreAllMocks();
    fs.writeFileSync(note, text().replace('- [ ] Say which', '- [x] Say which'));
    await reviewSite();
    expect(section(COMMENTS)).toEqual(['- [x] Say which card it was.', '- [ ] ']);
    expect(log()).toHaveLength(1);
    expect(site.store.answersOn(ID)[0].result).toBe('done');
  });

  it('writes the same words again once the first were dealt with, and not while they are still open', async () => {
    const words = { do: 'send', 'comment-A2': 'The message should be red.' };
    await reviewSite();
    await phone.signIn();
    await phone.answer(ID, words);
    await reviewSite();
    await phone.answer(ID, words);
    await reviewSite();
    expect(section(COMMENTS)).toEqual(['- [ ] A2: The message should be red.', '- [ ] ']);
    // Ticked by the tweaks stage, with a new version that still isn't red.
    fs.writeFileSync(note, text().replace('- [ ] A2:', '- [x] A2:'));
    changeCode('hello, still not red');
    await reviewSite();
    await phone.answer(ID, words);
    await reviewSite();
    expect(section(COMMENTS)).toEqual(['- [x] A2: The message should be red.', '- [ ] A2: The message should be red.', '- [ ] ']);
    expect(openTweaks(getItem(ITEM))).toHaveLength(1);
    expect((await phone.page(ID)).html).not.toContain('value="sign-off"');
  });

  it("leaves alone or refuses what isn't an answer at all, and sends only what the page names", async () => {
    const asked: string[] = [];
    const items: { id: string; version: string }[] = [];
    const bad = http.createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      req.resume().on('end', () => {
        const body = req.url === '/api/sync' ? { items, answers: [null, { id: '../../etc' }, { id: '00000000-0000-4000-8000-00000000000a', kind: 'run', text: 'del *' }] } : req.url === '/api/media/missing' ? { names: ['../../secret.txt', 'f'.repeat(64) + '.png'] } : {};
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      });
    });
    await new Promise<void>((r) => bad.listen(0, '127.0.0.1', r));
    useSite(`http://127.0.0.1:${(bad.address() as { port: number }).port}`);
    const before = text();
    const out = await reviewSite();
    bad.close();
    expect(out.filter((l) => l.includes('has no id'))).toHaveLength(2);
    expect(out).toContain("an answer: refused, It couldn't be read.");
    expect(asked).toEqual(['POST /api/sync', 'POST /api/answers/00000000-0000-4000-8000-00000000000a/result', 'POST /api/media/missing', `PUT /api/items/${ID}`]);
    expect(text()).toBe(before);
  });
});

describe("a sign-off needs the signature of a passkey confirmed here", () => {
  const signedOff = (): unknown => getItem(ITEM).props.signed_off;
  /** What the site hands over in Mason's name, whether or not he pressed anything: put straight in its file. */
  async function handOver(a: Answer): Promise<string> {
    await reviewSite();
    site.store.addAnswers(a.item, { ...MASON, id: a.person, login: a.login }, a.commit, [{ kind: a.kind, step: '', text: '', id: a.id, proof: a.proof ?? undefined }]);
    await reviewSite();
    const kept = site.store.answersOn(ID).find((x) => x.id === a.id)!;
    return `${kept.result}: ${kept.reason}`;
  }
  const mine = (signs: Partial<Answer> = {}, wrong: Parameters<typeof signOffBy>[4] = {}, device = PHONE): Answer => signOffBy(device, site.origin, { item: ID, commit: tip }, signs, wrong);

  it('takes a good one, and tells Mason at once which item it was', async () => {
    expect(await handOver(mine())).toBe('done: Signed off: it merges next.');
    expect(signedOff()).toBe(true);
    const told = fs.readFileSync(outboxPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(told).toEqual([expect.objectContaining({ item: ITEM, urgent: true, text: `Mason signed off ${ITEM} on the review website (${tip.slice(0, 7)}): it merges next. If that isn't the one you meant, untick signed_off in its note.` })]);
  });

  it.each<[string, () => void]>([
    ['the item still waits', () => {}],
    ['its merge has started', () => void withLock(() => writeItem(getItem(ITEM), { status: 'active', stage: 'merge', stage_state: 'running' }))],
    ['the passkey was removed', () => setPasskeys([])],
  ])('still tells Mason, once, of one cut off before its message was written: %s', async (_what, meanwhile) => {
    await reviewSite();
    await phone.signIn();
    await phone.answer(ID, { do: 'sign-off' });
    // A folder in the outbox's place: nothing can be written to it.
    fs.mkdirSync(outboxPath(), { recursive: true });
    expect((await reviewSite()).join('\n')).toContain('an answer on the review site waits');
    expect(signedOff()).toBe(true);
    fs.rmdirSync(outboxPath());
    meanwhile();
    await reviewSite();
    const told = (): { item: string; text: string }[] => fs.readFileSync(outboxPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(told()).toEqual([expect.objectContaining({ item: ITEM, urgent: true, text: expect.stringContaining(`Mason signed off ${ITEM} on the review website (${tip.slice(0, 7)})`) })]);
    expect(site.store.answersOn(ID)[0]).toMatchObject({ result: 'done', reason: 'Signed off: it merges next.' });
    await reviewSite();
    // Nor does another sign-off of the same version say it again.
    await handOver(mine());
    expect(told()).toHaveLength(1);
  });

  it("says nothing of one cut off when the sign-off in the note is Mason's own by then", async () => {
    const a = mine();
    fs.mkdirSync(outboxPath(), { recursive: true });
    expect(() => applyAnswer(a, [MASON])).toThrow();
    fs.rmdirSync(outboxPath());
    fs.writeFileSync(note, setProperties(text(), { signed_off_by: '', signed_off_as: '' }));
    expect(applyAnswer(a, [MASON])).toEqual({ done: true, reason: 'It was signed off already.' });
    expect(fs.existsSync(outboxPath())).toBe(false);
  });

  it("takes a Windows PC's, whose key is of the other kind", async () => {
    const pc = new StandInDevice(MASON.id, 'PC', 'rsa');
    setPasskeys([PHONE.passkey, pc.passkey]);
    expect(await handOver(mine({}, {}, pc))).toContain('done');
  });

  it.each<[string, () => Answer, string]>([
    ['no signature', () => ({ ...mine(), proof: null }), "without a passkey's signature"],
    ['a wrong signature', () => { const a = mine(); return { ...a, proof: { ...a.proof!, signature: mine().proof!.signature } }; }, "signature doesn't hold"],
    ['a signature that is none', () => { const a = mine(); return { ...a, proof: { ...a.proof!, signature: 'AAAA' } }; }, "signature doesn't hold"],
    ["another device's signature under this passkey's name", () => { const a = mine({}, {}, new StandInDevice(MASON.id)); return { ...a, proof: { ...a.proof!, passkey: PHONE.passkey.id } }; }, "signature doesn't hold"],
    ["another item's", () => mine({ item: 'beta-7.8' }), 'another item, another version or another time'],
    ["an older commit's", () => mine({ commit: w.git(w.repo, 'rev-parse', `${tip}~1`) }), 'another item, another version or another time'],
    ['one for another kind of answer', () => mine({ kind: 'comment' }), 'is not this sign-off'],
    ["one for another person's sign-off", () => mine({ person: STRANGER.id }), 'is not this sign-off'],
    ['one from adding a passkey', () => mine({}, { type: 'webauthn.create' }), 'is not this sign-off'],
    ["another site's address", () => mine({}, { origin: 'https://honuware.example' }), "at another site's address"],
    ["a page inside another site's", () => mine({}, { crossOrigin: true }), "at another site's address"],
    ["a device's data for another site", () => mine({}, { host: 'honuware.example' }), "at another site's address"],
    ["a device's data that is cut short", () => mine({}, { short: true }), "at another site's address"],
    ["a device that didn't check who it was", () => mine({}, { verified: false }), "didn't check that it was you"],
    ['a passkey never confirmed here', () => mine({}, {}, new StandInDevice(MASON.id)), "isn't confirmed on the computer"],
  ])('refuses %s', async (_what, made, why) => {
    const result = await handOver(made());
    expect(result).toMatch(/^refused: /);
    expect(result).toContain(why);
    expect(signedOff()).toBe(false);
    expect(fs.existsSync(outboxPath())).toBe(false);
    // The reason is on the item's page, and a good one is still taken.
    await phone.signIn();
    expect(await phone.text(`/items/${ID}`)).toContain(`Refused: ${result.slice(9).replace(/'/g, '&#39;')}`);
    expect(await handOver(mine())).toContain('done');
  });

  it("refuses somebody else's passkey, though both people are on the list", async () => {
    const theirs = new StandInDevice(STRANGER.id);
    setPeople([MASON, STRANGER]);
    setPasskeys([PHONE.passkey, theirs.passkey]);
    expect(await handOver(mine({}, {}, theirs))).toContain("is someone else's");
    expect(signedOff()).toBe(false);
  });

  it('refuses one used twice: under a new id, and under the same one once it was taken back', async () => {
    const first = mine();
    expect(await handOver(first)).toContain('done');
    fs.writeFileSync(note, setProperties(text(), { signed_off: false }));
    expect(await handOver({ ...first, id: '00000000-0000-4000-8000-00000000000b' })).toBe("refused: The passkey's signature was used once already, and each is good for one sign-off.");
    // The site forgets it had this one, and hands it over again.
    vi.spyOn(site.store, 'waitingAnswers').mockReturnValue(site.store.answersOn(ID).filter((a) => a.id === first.id));
    await reviewSite();
    vi.restoreAllMocks();
    expect(signedOff()).toBe(false);
  });

  it('refuses a removed one at once, whatever the site still has', async () => {
    await reviewSite();
    await phone.signIn();
    expect((await phone.answer(ID, { do: 'sign-off' })).status).toBe(303);
    expect((await reviewPasskeys(parseArgs(['remove', codeOf(PHONE.passkey)])))[0]).toMatch(/^Removed\. .*Mason, "Phone"/);
    await reviewSite();
    expect(site.store.answersOn(ID)[0]).toMatchObject({ result: 'refused', reason: "The passkey that signed it isn't confirmed on the computer that does the work, or was removed there." });
    expect(signedOff()).toBe(false);
    // And the site offers it no more.
    expect((await phone.page(ID)).html).toContain('add a passkey</a>');
  });

  it("goes by this PC's own address for the site, not by the one the site gives", async () => {
    const elsewhere = signOffBy(PHONE, 'https://honuware.example', { item: ID, commit: tip });
    expect(applyAnswer(elsewhere, [MASON]).reason).toContain("another site's address");
  });

  it('asks none for a comment or a tick, and none in Obsidian', async () => {
    setPasskeys([]);
    await reviewSite();
    await phone.signIn();
    const { html } = await phone.page(ID);
    expect(html).not.toContain('value="sign-off"');
    await phone.answer(ID, { do: 'send', comment: 'Red.', [html.match(/name="(file-[0-9a-f]{16})"/)![1]]: '1' });
    expect((await reviewSite()).filter((l) => l.endsWith(': done'))).toHaveLength(2);
    fs.writeFileSync(note, setProperties(text(), { signed_off: true }));
    await tick(parseArgs([]));
    expect([signedOff(), prop(getItem(ITEM), 'signed_off_by')]).toEqual([true, '']);
  });
});

describe('a passkey added on the site', () => {
  const add = async (device: StandInDevice): Promise<string> => {
    const { hidden } = await phone.page('../passkeys');
    await phone.post('/passkeys', { form: hidden.form, name: device.passkey.name, passkey: device.passkey.id, key: device.passkey.key });
    return (await phone.text('/passkeys')).match(/reviewPasskeys confirm <b>([0-9A-Z]{4}-[0-9A-Z]{4})/)?.[1] ?? '';
  };
  const run = (...args: string[]): Promise<string[]> => reviewPasskeys(parseArgs(args));

  beforeEach(async () => {
    setPasskeys([]);
    await reviewSite();
    await phone.signIn();
  });

  it('counts once its code is confirmed here, and not before', async () => {
    expect(await run()).toEqual(['No passkey is confirmed, so nothing can be signed off on the site.']);
    const tablet = new StandInDevice(MASON.id, 'Tablet');
    phone.device = tablet;
    const code = await add(tablet);
    expect(code).toBe(codeOf(tablet.passkey));
    await reviewSite();
    expect(applyAnswer(signOffBy(tablet, site.origin, { item: ID, commit: tip }), [MASON]).done).toBe(false);
    expect((await run('confirm', code.toLowerCase().replace('-', ' ')))[0]).toMatch(new RegExp(`^Confirmed\\. ${code}: Mason, "Tablet", added `));
    expect(listPasskeys()).toEqual([expect.objectContaining({ id: tablet.passkey.id, person: MASON.id, key: tablet.passkey.key })]);
    expect(await run('confirm', code)).toEqual(['That one is confirmed already.']);
    expect((await run())[0]).toContain(`${code}: Mason, "Tablet"`);
    await reviewSite();
    expect(await phone.text('/passkeys')).toContain('Confirmed: it signs your sign-offs.');
    expect((await phone.answer(ID, { do: 'sign-off' })).status).toBe(303);
    await reviewSite();
    expect(getItem(ITEM).props.signed_off).toBe(true);
  });

  it('is confirmed only by a code that waits, which this PC works out itself and never shows', async () => {
    const code = await add(new StandInDevice(MASON.id));
    const wrong = await run('confirm', 'AAAA-AAAA').catch((e: Error) => e.message);
    expect(wrong).toContain('No passkey with the code AAAA-AAAA');
    expect(wrong).not.toContain(code);
    for (const bad of [['confirm'], ['confirm', 'ABC'], ['drop', code], ['confirm', code, code]]) await expect(run(...bad)).rejects.toThrow('takes confirm or remove');
    await expect(run('remove', code)).rejects.toThrow('No confirmed passkey');
    expect(listPasskeys()).toEqual([]);
  });

  it("is listed by its code, its person and its name, and the site is sent only those of people on the list", async () => {
    const stranger = new StandInDevice(STRANGER.id, 'someone@example.org');
    setPasskeys([PHONE.passkey, stranger.passkey]);
    const [mine, theirs] = await run();
    expect(mine).toMatch(new RegExp(`^${codeOf(PHONE.passkey)}: Mason, "Phone", added 12/26/2026 `));
    expect(theirs).toContain(`${codeOf(stranger.passkey)}: nobody on the list (${STRANGER.id}), "`);
    expect(theirs).not.toContain('someone@');
    await reviewSite();
    expect(site.store.passkeys().map((p) => p.id)).toEqual([PHONE.passkey.id]);
  });

  it('takes a code typed with an O for a nought and an L for a one', async () => {
    let device = PHONE;
    while (!/0.*1|1.*0/.test(codeOf(device.passkey))) device = new StandInDevice(MASON.id);
    setPasskeys([device.passkey]);
    await run('remove', codeOf(device.passkey).replace(/0/g, 'o').replace(/1/g, 'l'));
    expect(listPasskeys()).toEqual([]);
  });

  it('is refused when the site offers what no code should confirm', async () => {
    const good = new StandInDevice(MASON.id).passkey;
    const stranger = new StandInDevice(STRANGER.id).passkey;
    const noKey = { ...good, id: 'x'.repeat(22), key: 'A'.repeat(60) };
    const offers = (list: unknown): void => void vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ passkeys: list })));
    offers([good, good]);
    await expect(run('confirm', codeOf(good))).rejects.toThrow("doesn't happen by chance");
    offers([stranger]);
    await expect(run('confirm', codeOf(stranger))).rejects.toThrow("isn't on the list of people");
    offers([noKey]);
    await expect(run('confirm', codeOf(noKey))).rejects.toThrow('no kind this PC can check');
    offers(undefined);
    await expect(run('confirm', codeOf(good))).rejects.toThrow('same version');
    const other = { ...new StandInDevice(MASON.id).passkey, id: good.id };
    setPasskeys([good]);
    offers([other]);
    await expect(run('confirm', codeOf(other))).rejects.toThrow('same id');
    expect(listPasskeys()).toEqual([good]);
  });

  describe('while the site is slow to answer a confirm', () => {
    const tablet = new StandInDevice(MASON.id, 'Tablet').passkey;
    /** Confirms the tablet, with `meanwhile` done in another console before the site has answered. */
    async function confirmDuring(meanwhile: () => unknown, passkey = tablet): Promise<string[]> {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        await meanwhile();
        return new Response(JSON.stringify({ passkeys: [passkey] }));
      });
      return run('confirm', codeOf(passkey));
    }

    it('a passkey removed stays removed', async () => {
      setPasskeys([PHONE.passkey]);
      expect((await confirmDuring(() => run('remove', codeOf(PHONE.passkey))))[0]).toContain('Confirmed.');
      expect(listPasskeys()).toEqual([tablet]);
    });

    it("a person removed stays removed, with their passkeys, and theirs isn't confirmed", async () => {
      const theirs = new StandInDevice(STRANGER.id);
      const removed = (): unknown => reviewPeople(parseArgs(['remove', 'stranger']));
      setPeople([MASON, STRANGER]);
      setPasskeys([theirs.passkey]);
      await confirmDuring(removed);
      expect(listPasskeys()).toEqual([tablet]);
      setPeople([MASON, STRANGER]);
      await expect(confirmDuring(removed, new StandInDevice(STRANGER.id).passkey)).rejects.toThrow("isn't on the list of people");
      expect(listPasskeys()).toEqual([tablet]);
    });

    it('one confirmed in both consoles is there once', async () => {
      expect(await confirmDuring(() => setPasskeys([tablet]))).toEqual(['That one is confirmed already.']);
      expect(listPasskeys()).toEqual([tablet]);
    });
  });

  it("is written to the list only under wst's lock, so that no two commands undo each other", async () => {
    const real = fs.renameSync;
    const locked: boolean[] = [];
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('review_passkeys.json')) locked.push(fs.existsSync(lockPath()));
      real(from, to);
    });
    const device = new StandInDevice(MASON.id);
    const code = await add(device);
    await run('confirm', code);
    await run('remove', code);
    setPasskeys([device.passkey]);
    reviewPeople(parseArgs(['remove', 'mason-test']));
    expect(locked).toEqual([true, true, true]);
  });

  it("goes with its person, and no answer is taken while the list can't be read", async () => {
    setPeople([MASON, STRANGER]);
    setPasskeys([PHONE.passkey, new StandInDevice(STRANGER.id).passkey]);
    expect(reviewPeople(parseArgs(['remove', 'stranger']))).toContain('Passkeys removed with them: 1.');
    expect(listPasskeys()).toEqual([PHONE.passkey]);
    for (const bad of ['[{"id": 1}]', '[{"id": "cut o']) {
      fs.writeFileSync(path.join(path.dirname(process.env.WST_REVIEW_SITE_FILE!), 'review_passkeys.json'), bad);
      expect(() => listPasskeys()).toThrow("review_passkeys.json can't be read, so no answer is taken");
      expect((await reviewSite())[0]).toContain("review_passkeys.json can't be read, so no answer is taken");
    }
    process.env.WST_RUN = 'x';
    await expect(run()).rejects.toThrow('a session never reaches the review site');
  });
});

describe('the note, changed in Obsidian too', () => {
  it('keeps both', async () => {
    await reviewSite();
    await phone.signIn();
    await phone.answer(ID, { do: 'send', 'comment-A1': 'Bigger letters.' });
    fs.writeFileSync(note, text().replace('- [ ] \n', '- [ ] Written in Obsidian.\n- [ ] \n').replace('priority:', 'priority: 2 High'));
    await reviewSite();
    expect(section(COMMENTS)).toEqual(['- [ ] Written in Obsidian.', '- [ ] A1: Bigger letters.', '- [ ] ']);
    expect(prop(getItem(ITEM), 'priority')).toBe('2 High');
  });

  it('keeps both when the note is written between the read and the write', () => {
    // The first time the kernel looks again before it writes, Obsidian has just saved.
    const real = fs.readFileSync;
    let reads = 0;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options?: BufferEncoding) => {
      if (String(file) === note && ++reads === 2) fs.writeFileSync(note, String(real(note, 'utf8')).replace('- [ ] \n', '- [ ] Written in Obsidian.\n- [ ] \n'));
      return real(file, options);
    }) as typeof fs.readFileSync);
    const result = applyAnswer({ id: '00000000-0000-4000-8000-000000000001', item: ID, kind: 'comment', person: MASON.id, login: MASON.login, at: '2026-12-26T18:00:00Z', commit: tip, step: '', text: 'From the phone.', proof: null }, [MASON]);
    vi.restoreAllMocks();
    expect(result.done).toBe(true);
    expect(reads).toBeGreaterThan(2);
    expect(section(COMMENTS)).toEqual(['- [ ] Written in Obsidian.', '- [ ] From the phone.', '- [ ] ']);
  });

  it('writes a comment as one line that is only text', () => {
    expect(commentLine('A2', 'One\n## Two\t[[Three]] %%four%% <b> `five')).toBe("A2: One ## Two \\[\\[Three]] \\%\\%four\\%\\% \\<b> 'five");
    expect(commentLine('', 'write to someone@example.org')).not.toContain('someone@');
    expect(addComment('# T\n\n## Sign-off\nx\n', 'New')).toBe("# T\n\n## Anything you'd like different?\n\n- [ ] New\n\n## Sign-off\nx\n");
    expect(addComment(`## ${COMMENTS}\r\n- [ ] \r\n\r\n## Next\r\n`, 'New')).toBe(`## ${COMMENTS}\r\n- [ ] New\r\n- [ ] \r\n\r\n## Next\r\n`);
  });
});

describe('the tick', () => {
  it('makes no call with no site set up, and leaves nothing behind for it', async () => {
    fs.rmSync(process.env.WST_REVIEW_SITE_FILE!);
    const calls = vi.spyOn(globalThis, 'fetch');
    const out = (await tick(parseArgs([]))).out.join('\n');
    expect(calls).not.toHaveBeenCalled();
    expect(out).not.toMatch(/review site/);
    expect(await reviewSite()).toEqual(['No review site is set up.']);
    expect(calls).not.toHaveBeenCalled();
    expect(fs.readdirSync(stateDir()).filter((f) => f.startsWith('review'))).toEqual([]);
  });

  it('sends and collects with one set up, one at a time, and never in a dry run', async () => {
    const calls = vi.spyOn(globalThis, 'fetch');
    await tick(parseArgs(['--dry-run']));
    expect(calls).not.toHaveBeenCalled();
    const release = tickLock('review-site')!;
    expect((await tick(parseArgs([]))).out).toContain('The review site is being asked already.');
    release();
    expect((await tick(parseArgs([]))).out).toContain(`sent to the review site: ${ITEM}`);
  });

  it("goes on when the site doesn't answer, and tells Mason once after half an hour", async () => {
    useSite('http://127.0.0.1:9');
    const at = (minutes: number): Date => new Date(new Date('2026-12-26T12:00:00').getTime() + minutes * 60_000);
    const notices = (): string[] => (fs.existsSync(outboxPath()) ? fs.readFileSync(outboxPath(), 'utf8').split('\n').filter((l) => l.includes('review-site:')) : []);
    expect((await reviewSite(at(0)))[0]).toContain("the review site: POST /api/sync didn't answer");
    await reviewSite(at(29));
    expect(notices()).toEqual([]);
    await reviewSite(at(30));
    expect(JSON.parse(notices()[0])).toMatchObject({ key: `review-site:${localStamp(at(0))}` });
    useSite(site.origin);
    await reviewSite(at(31));
    expect(JSON.parse(fs.readFileSync(path.join(stateDir(), 'review-site.json'), 'utf8')).silentSince).toBeUndefined();
  });
});

describe("a sign-off made on the site, and taken back in Obsidian", () => {
  it("leaves nothing that says who signed off, so the next one in the note is Mason's own", async () => {
    await reviewSite();
    await phone.signIn();
    await phone.answer(ID, { do: 'sign-off' });
    await reviewSite();
    const record = (): string[] => ['signed_off_by', 'signed_off_as'].map((k) => prop(getItem(ITEM), k));
    // While it stands, a tick leaves it alone.
    withLock(() => writeItem(getItem(ITEM), { status: 'active', stage: 'merge', stage_state: 'running' }));
    await tick(parseArgs([]));
    expect(record()).toEqual(['site', expect.stringContaining(tip.slice(0, 7))]);
    fs.writeFileSync(getItem(ITEM).path, setProperties(text(), { status: 'for-you', stage: 'walkthrough', stage_state: 'done', signed_off: false }));
    await tick(parseArgs([]));
    expect(record()).toEqual(['', '']);
    changeCode('hello, in red');
    fs.writeFileSync(getItem(ITEM).path, setProperties(text(), { signed_off: true }));
    await tick(parseArgs([]));
    expect(record()).toEqual(['', '']);
  });
});

describe('an item the site does not take', () => {
  const at = (minutes: number): Date => new Date(new Date('2026-12-26T12:00:00').getTime() + minutes * 60_000);
  const notices = (): { key: string; text: string }[] => (fs.existsSync(outboxPath()) ? fs.readFileSync(outboxPath(), 'utf8').split('\n').filter((l) => l.includes('review-site-unsent:')).map((l) => JSON.parse(l)) : []);

  it('is told to Mason once after half an hour, and the front page names it meanwhile', async () => {
    await site.close();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const folder = path.join(w.root, 'site-2');
    const files = new FolderStore(path.join(folder, 'media'));
    const put = vi.spyOn(files, 'put').mockRejectedValue(new Error('the bucket answered 403'));
    site = await localSite(folder, { media: files });
    useSite(site.origin);
    phone = new Browser(site.origin);
    finished('Beta 7.8', 'claude/ky/beta-7.8', '2026-12-26T08:00:00');
    expect((await reviewSite(at(0))).join('\n')).toMatch(/Beta 7\.9 wasn't sent to the review site: PUT \/api\/media\/\S+ answered 500/);
    await reviewSite(at(29));
    expect(notices()).toEqual([]);
    const front = await (await phone.signIn()).text();
    expect(front).toContain('Not here, or not the latest: Beta 7.8, Beta 7.9.');
    expect(front).not.toContain('Nothing waits for you.');
    await reviewSite(at(31));
    await reviewSite(at(62));
    expect(notices()).toHaveLength(1);
    expect(notices()[0].text).toMatch(/^The review site hasn't taken Beta 7\.8 and Beta 7\.9 since .*answered 500/);
    // It works again: the items go, and nothing is left to say.
    put.mockRestore();
    await reviewSite(at(63));
    await reviewSite(at(64));
    expect(await phone.text('/')).not.toContain('Not here');
    expect(site.store.items()).toHaveLength(2);
    expect(notices()).toHaveLength(1);
  });

  it('is told also when it is the only one, and the others go', async () => {
    finished('Beta 7.8', 'claude/ky/beta-7.8', '2026-12-26T08:00:00');
    w.git(w.repo, 'branch', '-D', 'claude/ky/beta-7.8');
    await reviewSite(at(0));
    await reviewSite(at(30));
    expect(notices().map((n) => n.text)).toEqual([expect.stringMatching(/hasn't taken Beta 7\.8 since .*no branch to look at/)]);
    expect(site.store.items().map((i) => i.id)).toEqual([ID]);
  });
});

describe('setting it up', () => {
  it('makes a token and shows only its hash', () => {
    const out = saveReviewSite(parseArgs(['https://review.example.com/']));
    const saved = JSON.parse(fs.readFileSync(process.env.WST_REVIEW_SITE_FILE!, 'utf8'));
    expect(saved.site).toBe('https://review.example.com');
    expect(saved.token).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.token).not.toBe(PC_TOKEN);
    expect(out.join('\n')).not.toContain(saved.token);
    expect(out[2]).toMatch(/^[0-9a-f]{64}$/);
    expect(() => saveReviewSite(parseArgs(['http://review.example.com']))).toThrow('must be https');
  });

  it('keeps the list of people, by number', () => {
    setPeople([]);
    expect(reviewPeople(parseArgs([]))[0]).toContain('Nobody is on the list');
    expect(() => reviewPeople(parseArgs(['add', 'mason-test']))).toThrow('--id');
    reviewPeople(parseArgs(['add', 'mason-test', '--id', '101', '--name', 'Mason']));
    expect(listPeople()).toEqual([MASON]);
    expect(() => reviewPeople(parseArgs(['add', 'other', '--id', '101']))).toThrow('already');
    expect(() => reviewPeople(parseArgs(['add', 'other', '--id', '7', '--role', 'boss']))).toThrow('no role boss');
    expect(() => reviewPeople(parseArgs(['remove', 'other']))).toThrow("isn't on the list");
    expect(reviewPeople(parseArgs(['remove', 'Mason-Test'])).join()).toContain('Passkeys removed with them: 1.');
    reviewPeople(parseArgs(['add', 'mason-test', '--id', '101']));
    expect(reviewPeople(parseArgs(['remove', 'mason-test'])).join()).not.toContain('Passkeys');
    expect(listPeople()).toEqual([]);
  });

  it("takes no answer while the list can't be read, and is no session's to run", async () => {
    fs.writeFileSync(path.join(path.dirname(process.env.WST_REVIEW_SITE_FILE!), 'review_people.json'), '{"id": 1}');
    expect((await reviewSite())[0]).toContain("can't be read, so no answer is taken");
    process.env.WST_RUN = 'x';
    await expect(reviewSite()).rejects.toThrow('a session never reaches the review site');
    expect(() => reviewPeople(parseArgs([]))).toThrow('a session never');
    expect(() => saveReviewSite(parseArgs(['https://x.example.com']))).toThrow('a session never');
  });
});
