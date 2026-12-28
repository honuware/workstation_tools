// The site's pages, for a phone first: plain HTML. The two that ask a device for a passkey have one small script
// (passkey.js), and the others none. Everything shown goes through `esc` or `rich`.
import { codeOf } from './passkeys.ts';
import { LONGEST_COMMENT, mayDo } from './protocol.ts';
import type { Person, Step } from './protocol.ts';
import type { Session, StoredAnswer, StoredItem, StoredPasskey } from './store.ts';

export const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A note's own Markdown on one line: bold, italics and code as such, a link as its words, and all else as plain text. */
export function rich(text: string): string {
  return text.split(/(`[^`]+`)/).map((part) => {
    if (/^`[^`]+`$/.test(part)) return `<code>${esc(part.slice(1, -1))}</code>`;
    return esc(part)
      .replace(/!?\[\[[^\]|]*\|([^\]]+)\]\]/g, '$1')
      .replace(/!?\[\[([^\]]+)\]\]/g, '$1')
      .replace(/!?\[([^\]]+)\]\([^)\s]*\)/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=$|[\s).,;:])/g, '$1<em>$2</em>')
      .replace(/\\(&#\d+;|[\\*_[\]|~$])/g, '$1');
  }).join('');
}

export const short = (commit: string): string => commit.split('+').map((c) => c.slice(0, 7)).join(' + ');

/** What a page says beside its own content: what was wrong with what was sent, and the words, so none are lost. */
export interface Again { message: string; words: Map<string, string>; ticked: Set<string> }

/** What a sign-off on this showing of the page has to be signed with: its id, what to sign, and the person's passkeys. */
export interface Ask { id: string; challenge: string; passkeys: string[] }

const SCRIPT = '<script src="/passkey.js" defer></script>';
/** Where the script says what went wrong on the device, and what's said when no script runs. */
const SAYS = '<p class="alert" role="alert" data-says hidden></p><noscript><p class="alert">A passkey needs JavaScript, which is off in this browser.</p></noscript>';
const hidden = (...names: string[]): string => names.map((n) => `<input type="hidden" name="${n}" value="">`).join('');

export class Pages {
  private timeZone: string;
  constructor(timeZone: string) {
    this.timeZone = timeZone;
  }

  /** `12/26/2026, 3:05 PM` */
  time(iso: string): string {
    return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: this.timeZone }).format(new Date(iso));
  }

  private frame(title: string, body: string, session: Session | null, script = ''): string {
    const who = session
      ? `${mayDo(session.person.role, 'sign-off') ? '<a class="link" href="/passkeys">Passkeys</a>' : ''}<form method="post" action="/sign-out"><input type="hidden" name="form" value="${session.form}"><span>${esc(session.person.name)}</span> <button class="quiet">Sign out</button></form>`
      : '';
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="color-scheme" content="light dark">
<title>${esc(title)}</title><link rel="stylesheet" href="/style.css">${script}</head>
<body><header><a href="/">Review</a>${who}</header><main>${body}</main></body></html>`;
  }

  signIn(next: string): string {
    return this.frame('Sign in', `<h1>Sign in</h1><p>This site is for the people on its list.</p><p><a class="button" href="/sign-in/github?next=${encodeURIComponent(next)}">Sign in with GitHub</a></p>`, null);
  }

  message(title: string, text: string, session: Session | null): string {
    return this.frame(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/">${session ? 'What waits for you' : 'Sign in'}</a></p>`, session);
  }

  // -------------------------------------------------------------- the front page

  front(session: Session, items: { item: StoredItem; looked: string[]; signedOff: boolean }[], refused: StoredAnswer[], unsent: string[]): string {
    const oldest = (a: { item: StoredItem }, b: { item: StoredItem }): number => Date.parse(a.item.page.since) - Date.parse(b.item.page.since);
    const waiting = items.filter((i) => i.item.page.state === 'waiting' && !i.signedOff).sort(oldest);
    const others = items.filter((i) => !waiting.includes(i)).sort(oldest);
    const card = ({ item, looked, signedOff }: { item: StoredItem; looked: string[]; signedOff: boolean }): string => {
      const p = item.page;
      const state = p.state === 'working' ? 'Being worked on again' : p.state === 'stopped' ? 'Stopped: its note says why' : p.state === 'signed-off' || signedOff ? 'Signed off' : `Waiting since ${this.time(p.since)}`;
      return `<li><a class="card" href="/items/${item.id}"><strong>${esc(p.name)}</strong><span>${rich(p.about)}</span><small>${esc(p.repo)} · ${esc(state)}${looked.length ? ` · opened by ${esc(looked.join(', '))}` : ''}</small></a></li>`;
    };
    return this.frame('What waits for you', [
      refused.length ? `<section class="refused"><h2>Refused this week</h2><ul>${refused.map((a) => `<li>${this.answer(a)}</li>`).join('')}</ul></section>` : '',
      `<h1>What waits for you</h1>`,
      unsent.length ? `<p class="alert">Not here, or not the latest: ${esc(unsent.join(', '))}. This site couldn’t take what was sent: read it in Obsidian.</p>` : '',
      waiting.length ? `<ol class="cards">${waiting.map(card).join('')}</ol>` : unsent.length ? '' : '<p>Nothing waits for you.</p>',
      others.length ? `<h2>Answered, not merged yet</h2><ul class="cards">${others.map(card).join('')}</ul>` : '',
    ].join(''), session);
  }

  // -------------------------------------------------------------- passkeys

  passkeys(session: Session, passkeys: StoredPasskey[], wrong: string): string {
    const { id, login, name } = session.person;
    const waits = (code: string): string => `<p class="note">Not confirmed yet. On the computer that does the work, in a normal console:<br><code>wst reviewPasskeys confirm <b>${code}</b></code></p><small>Then open this page again in a minute or two. One that isn’t confirmed within a day is dropped.</small>`;
    const card = (p: StoredPasskey): string => `<li class="card"><strong>${esc(p.name)}</strong><span>${codeOf(p)}</span><small>Added ${this.time(p.at)}</small>${p.confirmed ? '<span class="done">Confirmed: it signs your sign-offs.</span>' : waits(codeOf(p))}</li>`;
    return this.frame('Passkeys', [
      '<h1>Passkeys</h1><p>Each sign-off is signed by a device of yours, after your fingerprint, face or PIN. Add each device you sign off from.</p>',
      wrong ? `<p class="alert" role="alert">${esc(wrong)}</p>` : '',
      passkeys.length ? `<ul class="cards">${passkeys.map(card).join('')}</ul>` : '<p>You have none yet.</p>',
      `<form method="post" action="/passkeys" data-passkeys="${passkeys.map((p) => p.id).join(' ')}"><input type="hidden" name="form" value="${session.form}">${hidden('passkey', 'key')}`,
      '<h2>This device</h2><label for="name">What to call it</label><input id="name" name="name" maxlength="40" placeholder="Phone" autocomplete="off">',
      `${SAYS}<button data-ask="add" data-person="${id}" data-login="${esc(login)}" data-name="${esc(name)}">Add a passkey</button></form>`,
      passkeys.some((p) => p.confirmed) ? '<p><small>To remove one, on the computer: <code>wst reviewPasskeys remove</code> and its code.</small></p>' : '',
    ].join(''), session, SCRIPT);
  }

  // -------------------------------------------------------------- an item's page

  /** One answer in words: what it was, who gave it, and what became of it. */
  private answer(a: StoredAnswer, on?: StoredItem): string {
    const what = a.kind === 'sign-off' ? `Sign-off of ${short(a.commit)}` : a.kind === 'file' ? `File${on ? `: ${on.page.noticed.find((n) => n.key === a.text)?.title || 'what was noticed'}` : ' what was noticed'}` : `Comment${a.step ? ` on ${a.step}` : ''}`;
    const result = a.result === 'waiting' ? "Sent. The computer that does the work collects it within a minute or two of being on." : a.result === 'done' ? `Done. ${a.reason}` : `Refused: ${a.reason}`;
    return `<strong>${esc(what)}</strong>${on ? '' : ` <a href="/items/${a.item}">${esc(a.itemName)}</a>`}${a.kind === 'comment' ? `<q>${esc(a.text)}</q>` : ''}<span class="${a.result}">${esc(result.trim())}</span><small>${esc(a.name)}, ${this.time(a.at)}</small>`;
  }

  private step(step: Step, item: StoredItem, box: string): string {
    const shots = step.shots.map((s) => {
      const src = `/media/${item.id}/${s.file}`;
      const size = s.width && s.height ? ` width="${s.width}" height="${s.height}"` : '';
      return `${s.caption ? `<p>${rich(s.caption)}</p>` : ''}<a href="${src}"><img src="${src}" alt="${s.caption ? esc(s.caption) : `Screenshot of step ${esc(step.id)}`}"${size} loading="lazy"></a>`;
    }).join('');
    const expects = step.expects.map((e) => `<li class="${e.held ? 'held' : 'broke'}">${e.held ? '' : "<strong>Didn't hold:</strong> "}${rich(e.text)}${e.saw ? ` <em>Saw: ${rich(e.saw)}</em>` : ''}</li>`).join('');
    const notes = step.notes.length ? `<details><summary>Checks</summary>${step.notes.map((n) => `<p>${rich(n)}</p>`).join('')}</details>` : '';
    return `<section class="step" id="step-${esc(step.id)}"><h3>${esc(step.id)}</h3><p>${rich(step.text)}</p>${shots}${expects ? `<ul class="expects">${expects}</ul>` : ''}${notes}${box}</section>`;
  }

  item(session: Session, item: StoredItem, answers: StoredAnswer[], ask: Ask, again: Again | null): string {
    const p = item.page;
    const person: Person = session.person;
    const waitingFor = answers.filter((a) => a.result === 'waiting');
    const signed = waitingFor.find((a) => a.kind === 'sign-off');
    const open = p.state === 'waiting' && !signed;
    const may = { comment: open && mayDo(person.role, 'comment'), file: open && mayDo(person.role, 'file'), signOff: open && mayDo(person.role, 'sign-off') };
    const list = (title: string, lines: string[]): string => (lines.length ? `<h2>${esc(title)}</h2><ul>${lines.map((l) => `<li>${rich(l)}</li>`).join('')}</ul>` : '');
    const box = (step: string, label: string): string => {
      if (!may.comment) return '';
      const name = step ? `comment-${step}` : 'comment';
      const words = again?.words.get(step) ?? '';
      const area = `<label for="${esc(name)}">${esc(label)}</label><textarea id="${esc(name)}" name="${esc(name)}" rows="3" maxlength="${LONGEST_COMMENT}">${esc(words)}</textarea>`;
      return step ? `<details class="say"${words ? ' open' : ''}><summary>Comment on ${esc(step)}</summary>${area}</details>` : area;
    };

    const steps: string[] = [];
    let part = '';
    for (const s of p.steps) {
      if (s.part !== part && s.part) steps.push(`<h3 class="part">${rich(s.part)}</h3>`);
      part = s.part;
      steps.push(this.step(s, item, box(s.id, `What should be different in ${s.id}?`)));
    }

    const noticed = p.noticed.map((n) => {
      const sent = waitingFor.some((a) => a.kind === 'file' && a.text === n.key);
      const words = `${rich(n.text)}`;
      if (n.state === 'filed') return `<li>${words} <small>Filed.</small></li>`;
      if (n.state === 'ticked' || sent) return `<li>${words} <small>Ticked: it's filed once the item is signed off.</small></li>`;
      return may.file ? `<li><label class="tick"><input type="checkbox" name="file-${n.key}" value="1"${again?.ticked.has(n.key) ? ' checked' : ''}><span>${words}<small>File work item: ${esc(n.title)}</small></span></label></li>` : `<li>${words}</li>`;
    }).join('');

    const openComments = p.comments.some((c) => !c.done) || waitingFor.some((a) => a.kind === 'comment');
    const state = p.state === 'working' ? 'This one is being worked on again: a new version comes when it’s done, and there’s nothing to answer now.'
      : p.state === 'stopped' ? 'This one has stopped, and there’s nothing to answer here: its note, in Obsidian, says why.'
        : p.state === 'signed-off' ? 'Signed off: it merges next.'
          : signed ? `Signed off by ${signed.name} at ${this.time(signed.at)}, for ${short(signed.commit)}. It’s passed on as soon as the computer that does the work collects it.` : '';
    const signOff = !may.signOff ? '' : openComments
      ? '<p class="note">There are comments not dealt with yet. The sign-off comes back with the new version.</p>'
      : !ask.passkeys.length ? '<p class="note">To sign off here, <a href="/passkeys">add a passkey</a> for this device and confirm it on the computer. Until then, sign off in Obsidian.</p>'
        : `<details class="sign-off"><summary>Sign off…</summary><p>You looked at <code>${short(p.commit)}</code>. Signed off, it’s merged and pushed without another look. Your device asks for your fingerprint, face or PIN.</p>${SAYS}<input type="hidden" name="answer" value="${ask.id}">${hidden('passkey', 'client', 'authenticator', 'signature')}<button name="do" value="sign-off" data-ask="sign" data-challenge="${ask.challenge}">Sign off ${short(p.commit)}</button></details>`;
    const send = may.comment || may.file ? `<button name="do" value="send">Send ${may.comment ? 'comments' : ''}${may.comment && may.file ? ' and ' : ''}${may.file ? 'ticks' : ''}</button>` : '';

    const resend = (a: StoredAnswer): string => {
      const fits = a.kind === 'comment' && a.result === 'refused' && a.person === person.id && may.comment && (!a.step || p.steps.some((s) => s.id === a.step))
        && !answers.some((b) => b.kind === 'comment' && b.text === a.text && b.step === a.step && b.result !== 'refused');
      return fits ? `<form method="post" action="/items/${item.id}/answers"><input type="hidden" name="form" value="${session.form}"><input type="hidden" name="commit" value="${p.commit}"><input type="hidden" name="comment${a.step ? `-${esc(a.step)}` : ''}" value="${esc(a.text)}"><button class="quiet" name="do" value="send">Send it again, for this version</button></form>` : '';
    };

    return this.frame(p.name, [
      `<h1>${esc(p.name)}</h1><p class="about">${rich(p.about)}</p><p><small>${esc(p.repo)} · <code>${short(p.commit)}</code> · since ${this.time(p.since)}</small></p>`,
      again ? `<p class="alert" role="alert">${esc(again.message)}</p>` : '',
      // No boxes to put the words back in: they're shown, so they can be copied.
      again && !may.comment ? [...again.words].map(([step, text]) => `<p>${step ? `${esc(step)}: ` : ''}<q>${esc(text)}</q></p>`).join('') : '',
      state ? `<p class="note">${esc(state)}</p>` : '',
      answers.length ? `<section class="sent" id="sent"><h2>What was sent</h2><ul>${answers.map((a) => `<li>${this.answer(a, item)}${resend(a)}</li>`).join('')}</ul></section>` : '',
      p.warnings.map((w) => `<p class="alert">${rich(w)}</p>`).join(''),
      p.recording ? `<video controls playsinline preload="metadata" src="/media/${item.id}/${p.recording}"></video>` : '<p class="note">No recording.</p>',
      p.run ? `<p><small>${rich(p.run)}</small></p>` : '',
      `<form method="post" action="/items/${item.id}/answers" data-passkeys="${ask.passkeys.join(' ')}"><input type="hidden" name="form" value="${session.form}"><input type="hidden" name="commit" value="${p.commit}">`,
      steps.length ? `<h2>Step by step</h2>${steps.join('')}` : '',
      list('What changed', p.changed),
      list('Choices made without asking', p.choices),
      list('Tests', p.gates),
      p.open.map((o) => list(o.title, o.lines)).join(''),
      p.comments.length ? `<h2>Comments so far</h2><ul>${p.comments.map((c) => `<li>${rich(c.text)}${c.answers.map((a) => `<p class="reply">${rich(a)}</p>`).join('')}${c.done ? '' : ' <small>Not done yet.</small>'}</li>`).join('')}</ul>` : '',
      noticed ? `<h2>Noticed, not changed</h2><ul class="noticed">${noticed}</ul>` : '',
      may.comment ? `<h2>Anything you’d like different?</h2>${box('', 'About the whole item')}` : '',
      send,
      signOff,
      '</form>',
    ].join(''), session, may.signOff && ask.passkeys.length ? SCRIPT : '');
  }
}

export const STYLE = `
:root { color-scheme: light dark; --page: light-dark(#f7f6f3, #16181b); --card: light-dark(#fff, #212429); --ink: light-dark(#1d2126, #e8e9ea);
  --soft: light-dark(#5a626b, #a6adb5); --line: light-dark(#d9d7d1, #383d44); --act: light-dark(#1f5f8b, #8cc4ea); --on-act: light-dark(#fff, #10202c);
  --bad: light-dark(#a3271c, #ff9d92); --good: light-dark(#23683a, #86d19c); }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--page); color: var(--ink); font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
header { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: .25rem 1rem; border-bottom: 1px solid var(--line); background: var(--card); }
header a { font-weight: 700; padding: .6rem 0; color: var(--ink); text-decoration: none; }
header .link { font-weight: 400; margin-left: auto; color: var(--act); }
header form { display: flex; align-items: center; gap: .5rem; }
main { max-width: 46rem; margin: 0 auto; padding: 1rem 1rem 4rem; }
h1 { font-size: 1.5rem; line-height: 1.25; margin: .5rem 0; } h2 { font-size: 1.2rem; margin: 2rem 0 .5rem; } h3 { font-size: 1rem; margin: 0 0 .25rem; }
h3.part { margin: 1.5rem 0 .5rem; color: var(--soft); }
a { color: var(--act); } small { color: var(--soft); font-size: .875rem; } code { font-size: .9em; background: color-mix(in srgb, var(--ink) 8%, transparent); padding: .1em .3em; border-radius: 4px; }
b { white-space: nowrap; } ul, ol { padding-left: 1.2rem; } li { margin: .4rem 0; }
video, img { display: block; width: 100%; height: auto; border-radius: 8px; border: 1px solid var(--line); background: var(--card); }
video { max-height: 80vh; } .step a { display: block; margin: .5rem 0; }
.cards { list-style: none; padding: 0; }
.card, .step, .sent, .refused { display: block; background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: .8rem 1rem; margin: .75rem 0; }
.card { color: inherit; text-decoration: none; } .card span, .card small { display: block; margin-top: .25rem; }
.sent h2, .refused h2 { margin-top: 0; } .sent ul, .refused ul { list-style: none; padding: 0; }
.sent span, .sent small, .refused span, .refused small, .tick small { display: block; } q { display: block; border-left: 3px solid var(--line); padding-left: .6rem; margin: .25rem 0; quotes: none; white-space: pre-wrap; }
.refused .refused, .sent .refused { all: unset; display: block; color: var(--bad); } .done { color: var(--good); }
.expects { margin: .5rem 0; } .expects .broke { color: var(--bad); } .reply { margin: .25rem 0; color: var(--soft); }
.note, .alert { padding: .7rem 1rem; border-radius: 8px; border: 1px solid var(--line); background: var(--card); } .alert { border-color: var(--bad); color: var(--bad); }
label { display: block; margin: .5rem 0 .25rem; } textarea, input:not([type]) { width: 100%; font: inherit; color: inherit; background: var(--page); border: 1px solid var(--soft); border-radius: 8px; padding: .6rem; }
summary { padding: .7rem 0; min-height: 2.75rem; cursor: pointer; color: var(--act); }
.noticed { list-style: none; padding: 0; } .tick { display: flex; gap: .75rem; align-items: flex-start; padding: .5rem 0; min-height: 2.75rem; } .tick input { flex: none; width: 1.5rem; height: 1.5rem; margin: 0; }
button, .button { display: inline-block; min-height: 2.75rem; font: inherit; font-weight: 600; padding: .6rem 1.2rem; border-radius: 8px; border: 1px solid var(--act); background: var(--act); color: var(--on-act); text-decoration: none; cursor: pointer; }
main > form > button { width: 100%; margin-top: 1rem; } .sign-off { margin-top: 1.5rem; } .sign-off button { width: 100%; }
.sign-off summary { border: 1px solid var(--act); border-radius: 8px; padding: .6rem 1.2rem; font-weight: 600; text-align: center; list-style: none; } .sign-off summary::-webkit-details-marker { display: none; }
button.quiet { background: none; color: var(--act); border-color: var(--line); font-weight: 400; }
:focus-visible { outline: 3px solid var(--act); outline-offset: 2px; }
`;
