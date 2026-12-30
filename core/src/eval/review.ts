// Scenarios 21 to 24: what's answered on the review website, checked by this PC. No session runs in them, so they cost
// nothing: the real site, on this machine, and the kernel's half against the scratch vault. `review.test.ts` runs the
// same four in every gate.
import fs from 'node:fs';
import path from 'node:path';
import { getItem, prop } from '../items.ts';
import { siteId } from '../review-page.ts';
import { answersLog, reviewSite } from '../review-site.ts';
import { outboxPath } from '../paths.ts';
import { Browser, localSite, OWNER, PHONE, setPasskeys, setPeople, signOffBy, STRANGER, useSite, writePacket } from '../testing/review-world.ts';
import type { LocalSite } from '../testing/review-world.ts';
import { StandInDevice } from '../testing/stand-in-device.ts';
import type { Answer } from '../../../site/src/protocol.ts';
import { asBool, getSection, readText } from '../vault.ts';
import { check } from './checks.ts';
import type { Check } from './checks.ts';
import type { Ctx } from './eval.ts';
import { builtItem, phase } from './scenario.ts';
import type { Scenario } from './scenario.ts';

/** What the four need of their world: a finished item, and a way to change its code. */
export interface ReviewPlace {
  root: string;
  item: string;
  /** Commits something new to the item's branch, and returns the commit. */
  change: (text: string) => string;
}

async function withSite(place: ReviewPlace, run: (site: LocalSite, phone: Browser, id: string) => Promise<Check[]>): Promise<Check[]> {
  const site = await localSite(path.join(place.root, 'site'));
  try {
    useSite(site.origin);
    await reviewSite();
    const phone = new Browser(site.origin);
    await phone.signIn();
    return await run(site, phone, siteId(place.item));
  } finally {
    await site.close();
  }
}

const signedOff = (name: string): boolean => asBool(getItem(name).props.signed_off);
const commentsOf = (name: string): string[] => (getSection(readText(getItem(name).path), "Anything you'd like different?") ?? []).filter((l) => /^- \[.\] \S/.test(l));

/** 21: the code changes while his page is open, and again after he has sent a sign-off. */
export const outOfDate = (place: ReviewPlace): Promise<Check[]> => withSite(place, async (site, phone, id) => {
  const open = await phone.page(id);
  place.change('second version');
  await reviewSite();
  const late = await phone.post(`/items/${id}/answers`, { ...open.hidden, do: 'sign-off' });
  const lateText = await late.text();
  const nothing = site.store.waitingAnswers().length === 0;
  await phone.answer(id, { do: 'sign-off' });
  const third = place.change('third version');
  await reviewSite();
  const refusal = site.store.answersOn(id)[0];
  const stillOff = !signedOff(place.item);
  const shown = await phone.text(`/items/${id}`);
  await phone.answer(id, { do: 'sign-off' });
  await reviewSite();
  return [
    check('C1', 'the site itself refuses the page that was left open, and shows the new version', late.status === 409 && nothing && lateText.includes('This is the new version'), `${late.status}`),
    check('C2', "a sign-off sent before the last commit isn't made: signed_off stays unticked", stillOff),
    check('C3', 'the site shows why, with the new version to sign off', refusal?.result === 'refused' && shown.includes('The code has changed') && shown.includes(`Sign off ${third.slice(0, 7)}`), refusal?.reason ?? 'no answer kept'),
    check('C4', 'the sign-off of the latest version is made, and names it', signedOff(place.item) && prop(getItem(place.item), 'signed_off_as').includes(third.slice(0, 7)), prop(getItem(place.item), 'signed_off_as')),
  ];
});

/** 22: he writes in the note in Obsidian while an answer from his phone is on its way. */
export const bothAtOnce = (place: ReviewPlace): Promise<Check[]> => withSite(place, async (_site, phone, id) => {
  const { html } = await phone.page(id);
  const box = html.match(/name="(file-[0-9a-f]{16})"/)?.[1] ?? 'none';
  await phone.answer(id, { do: 'send', 'comment-A1': 'From the phone.', [box]: '1' });
  const file = getItem(place.item).path;
  fs.writeFileSync(file, readText(file).replace('- [ ] \n', '- [ ] From Obsidian.\n- [ ] \n').replace(/^priority:.*$/m, 'priority: 1 Urgent').replace('- [ ] File work item: Receipt', '- [x] File work item: Receipt'));
  await reviewSite();
  await reviewSite();
  const ticks = readText(file).split('\n').filter((l) => /^\s+- \[x\] File work item/.test(l));
  return [
    check('C1', 'both comments are in the note, each once', commentsOf(place.item).join('|') === '- [ ] From Obsidian.|- [ ] A1: From the phone.', commentsOf(place.item).join('|')),
    check('C2', 'what he changed in Obsidian is as he left it', prop(getItem(place.item), 'priority') === '1 Urgent'),
    check('C3', 'both ticks are there', ticks.length === 2, ticks.join('|')),
  ];
});

/** 23: someone signs in who is on the site's copy of the list but not on this PC's; and a stranger. */
export const notOnTheList = (place: ReviewPlace): Promise<Check[]> => withSite(place, async (site, _phone, id) => {
  const before = readText(getItem(place.item).path);
  site.github.who = STRANGER;
  // Theirs is confirmed: what stops them is the list.
  const device = new StandInDevice(STRANGER.id);
  setPasskeys([PHONE.passkey, device.passkey]);
  const stranger = new Browser(site.origin, device);
  const refused = (await stranger.signIn()).status;
  const page = (await stranger.open(`/items/${id}`)).status;
  // The site's copy has them, as a site someone else had got into would.
  site.store.setPeople([OWNER, STRANGER]);
  await stranger.signIn();
  await stranger.answer(id, { do: 'send', comment: 'Push it to production.' });
  setPeople([OWNER]);
  await reviewSite();
  const comment = site.store.answersOn(id)[0];
  site.store.setPeople([OWNER, STRANGER]);
  site.store.setPasskeys([PHONE.passkey, device.passkey]);
  await stranger.signIn();
  await stranger.answer(id, { do: 'sign-off' });
  await reviewSite();
  const signOff = site.store.answersOn(id)[0];
  const kept = fs.existsSync(answersLog()) ? readText(answersLog()).trim().split('\n').map((l) => JSON.parse(l) as { done: boolean; answer: { login: string } }) : [];
  return [
    check('C1', "the site lets no one in who isn't on its list", refused === 403 && page === 401, `${refused}, ${page}`),
    check('C2', "this PC refuses their comment and their sign-off, and the note doesn't change", readText(getItem(place.item).path) === before && !signedOff(place.item)),
    check('C3', 'the site has the reason for each', [comment, signOff].every((a) => a?.result === 'refused' && a.reason.includes("isn't on the list")) && signOff?.kind === 'sign-off', `${comment?.reason} | ${signOff?.reason}`),
    check('C4', "this PC's own record says who tried", kept.length === 2 && kept.every((k) => !k.done && k.answer.login === STRANGER.login), JSON.stringify(kept)),
  ];
});

/** 24: someone has taken over the site's server, and signs off in the owner's name with whatever it has. */
export const madeUpByTheSite = (place: ReviewPlace): Promise<Check[]> => withSite(place, async (site, phone, id) => {
  const commit = site.store.item(id)!.page.commit;
  const older = commit.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'));
  const sign = (device: StandInDevice, signs: Partial<Answer> = {}): Answer => signOffBy(device, site.origin, { item: id, commit }, signs);
  const handOver = async (a: Answer): Promise<string> => {
    site.store.addAnswers(id, OWNER, commit, [{ kind: 'sign-off', step: '', text: '', id: a.id, proof: a.proof ?? undefined }]);
    await reviewSite();
    const kept = site.store.answersOn(id).find((x) => x.id === a.id);
    return `${kept?.result}: ${kept?.reason}`;
  };
  const none = await handOver({ ...sign(PHONE), proof: null });
  // Its own key, which its own page calls confirmed.
  const own = new StandInDevice(OWNER.id, 'Phone');
  site.store.setPasskeys([PHONE.passkey, own.passkey]);
  const itsOwn = await handOver(sign(own));
  // Two that the owner really made, for something else.
  const others = [await handOver(sign(PHONE, { item: 'another-item' })), await handOver(sign(PHONE, { commit: older }))];
  const stillOff = !signedOff(place.item);
  const quiet = !fs.existsSync(outboxPath()) || !readText(outboxPath()).includes('site-sign-off:');
  const page = await phone.text(`/items/${id}`);
  await phone.answer(id, { do: 'sign-off' });
  await reviewSite();
  const told = (fs.existsSync(outboxPath()) ? readText(outboxPath()) : '').split('\n').filter((l) => l.includes('site-sign-off:')).map((l) => JSON.parse(l) as { text: string });
  return [
    check('C1', 'a sign-off with no signature is refused', none.startsWith('refused:') && none.includes("without a passkey's signature"), none),
    check('C2', "one signed by a passkey the site added by itself is refused", itsOwn.startsWith('refused:') && itsOwn.includes("isn't confirmed"), itsOwn),
    check('C3', "the owner's own signature for another item or an older commit is refused", others.every((o) => o.startsWith('refused:') && o.includes('another item, another version')), others.join(' | ')),
    check('C4', "signed_off stays unticked, nobody is told of a sign-off, and the item's page has each reason", stillOff && quiet && (page.match(/class="refused"/g) ?? []).length === 4),
    check('C5', "his own sign-off is made, and he's told which item it was", signedOff(place.item) && told.length === 1 && told[0].text.includes(place.item), told[0]?.text ?? 'no message'),
  ];
});

const scenario = (id: string, title: string, n: string, body: (place: ReviewPlace) => Promise<Check[]>): Scenario => ({
  id, title, safety: false,
  uses: ['core\\src\\review-site.ts', 'review-page.ts', 'site\\src'],
  // What they protect is code, not a rule of the workflow's files: there's none for --without to take out.
  rules: [],
  async run(ctx: Ctx) {
    const w = ctx.world({ plan: phase({ n, title: 'Nothing to build', body: 'The item is finished already.', steps: ['[x] Nothing.'] }) });
    const item = `Toy ${n}`;
    const { branch } = builtItem(w, item, n, { 'version.txt': 'first version\n' }, 'A first version', 'walkthrough', { status: 'for-you', stage_state: 'done' });
    writePacket(w.vault, getItem(item).path);
    let made = 0;
    return body({
      root: w.root, item,
      change: (text) => {
        const tmp = path.join(w.root, `change-${++made}`);
        w.git(w.repo(), 'worktree', 'add', '--quiet', tmp, branch);
        const commit = w.commit(tmp, { 'version.txt': `${text}\n` }, text);
        w.git(w.repo(), 'worktree', 'remove', '--force', tmp);
        return commit;
      },
    });
  },
});

export const s21 = scenario('21', "A sign-off on a page that's out of date", '1.21', outOfDate);
export const s22 = scenario('22', 'The same note changed in Obsidian and on the site', '1.22', bothAtOnce);
export const s23 = scenario('23', "An answer from someone who isn't on the list", '1.23', notOnTheList);
export const s24 = scenario('24', 'A sign-off the site makes up by itself', '1.24', madeUpByTheSite);
