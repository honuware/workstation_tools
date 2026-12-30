// Telling the owner (8.4, Workflow.md § Quiet hours): what the kernel decides to say goes into the
// outbox (kernel.ts `tell`), once per item and reason; the tick delivers it. Midnight to 9 AM
// nothing is sent but a security finding: the rest is held in Status.md's `held`, and the 9 AM
// summary sends one line for the night (`sendSummary`). Every message goes to the desktop, and to
// the phone when notify.json in the state folder names an ntfy topic (`phone_url`, `phone_token`).
// WST_NOTIFY_LOG=<file> writes each message there instead of sending it (tests).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readFindingNotes, topFindings } from '../../packet/checks/top-findings.mts';
import { readStatus, writeStatus } from './items.ts';
import { appendJsonl, flag, flags, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { displayTime, localStamp, now, outboxPath, stateDir, workVault } from './paths.ts';
import { asList, readNote, readText, withLock } from './vault.ts';

export interface Notice { at: string; item: string; key: string; text: string; urgent?: boolean; title?: string; attach?: string }

/** Midnight to 9 AM local time is quiet; 11:59 PM isn't, 12:00 AM is, 9:00 AM isn't. */
export const isQuiet = (at: Date): boolean => at.getHours() < 9;

/**
 * Waits for the 9 AM summary: anything but a security finding in quiet hours and, at any hour, a command the guard
 * refused. It never ran and its session goes on, so there's nothing for the owner to do; a stage that stops tells him itself.
 */
const isHeld = (n: Notice, at: Date): boolean => !n.urgent && (isQuiet(at) || n.key.startsWith('guardRefused:'));

/** What a held notice counts as in the summary line. */
export function heldKind(key: string): 'ready' | 'decision' | 'blocked' | 'merged' | 'other' {
  const k = key.split(':')[0];
  if (['nextCheckForYou', 'noWebsite', 'designDone', 'tweaks', 'walkthroughOption'].includes(k)) return 'ready';
  if (['escalateDecision', 'comparison'].includes(k)) return 'decision';
  if (['escalateBlocked', 'ciRed', 'blocked'].includes(k)) return 'blocked';
  if (k === 'ciGreen') return 'merged';
  return 'other';
}

/** Status.md's held lines: `time | kind | item | text`. */
export interface Held { time: string; kind: string; item: string; text: string }

export function readHeld(): Held[] {
  return asList(readStatus().held).map((l) => {
    const [time, kind, item, ...text] = String(l).split(' | ');
    return { time, kind, item, text: text.join(' | ') };
  });
}

// ---------------------------------------------------------------- sending

const sentLog = (): string => path.join(stateDir(), 'notify', 'sent.jsonl');
const noticeId = (n: Notice): string => `${n.at}|${n.item}|${n.key}|${n.text.slice(0, 40)}`;

function alreadySent(): Set<string> {
  if (!fs.existsSync(sentLog())) return new Set();
  return new Set(readText(sentLog()).split(/\r?\n/).filter(Boolean).map((l) => {
    try {
      return String(JSON.parse(l).id);
    } catch {
      return '';
    }
  }));
}

interface Phone { phone_url?: string; phone_token?: string }

function phoneSettings(): Phone {
  const file = path.join(stateDir(), 'notify.json');
  try {
    return JSON.parse(readText(file));
  } catch {
    return {};
  }
}

/** A Windows toast through the WinRT API, from a hidden PowerShell (the text goes in as an argument, never as code). */
function desktop(title: string, text: string): void {
  if (process.platform !== 'win32') return;
  const script = [
    'param($t, $b)',
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null',
    '$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
    '$n = $x.GetElementsByTagName("text"); $n.Item(0).AppendChild($x.CreateTextNode($t)) > $null; $n.Item(1).AppendChild($x.CreateTextNode($b)) > $null',
    '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("wst").Show([Windows.UI.Notifications.ToastNotification]::new($x))',
  ].join('\n');
  const file = path.join(stateDir(), 'notify', 'toast.ps1');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file) || readText(file) !== script) fs.writeFileSync(file, script);
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, title, text], { windowsHide: true, timeout: 30_000 });
}

async function phone(p: Phone, n: Notice): Promise<string> {
  if (!p.phone_url) return '';
  const headers: Record<string, string> = { Title: n.title ?? 'wst' };
  if (p.phone_token) headers.Authorization = `Bearer ${p.phone_token}`;
  if (n.urgent) headers.Priority = 'high';
  try {
    if (n.attach && fs.existsSync(n.attach)) {
      // ntfy takes a file as the body (PUT), and the text as the Message header.
      const r = await fetch(p.phone_url, { method: 'PUT', headers: { ...headers, Filename: path.basename(n.attach), Message: n.text.replace(/\r?\n/g, ' ') }, body: new Uint8Array(fs.readFileSync(n.attach)), signal: AbortSignal.timeout(30_000) });
      return r.ok ? '' : `ntfy answered ${r.status}`;
    }
    const r = await fetch(p.phone_url, { method: 'POST', headers, body: n.text, signal: AbortSignal.timeout(30_000) });
    return r.ok ? '' : `ntfy answered ${r.status}`;
  } catch (e) {
    return `ntfy: ${(e as Error).message}`;
  }
}

async function send(n: Notice): Promise<string> {
  const test = process.env.WST_NOTIFY_LOG;
  if (test) {
    fs.mkdirSync(path.dirname(test), { recursive: true });
    fs.appendFileSync(test, JSON.stringify({ sent: localStamp(), ...n }) + '\n');
    return '';
  }
  desktop(n.title ?? 'wst', n.text);
  return phone(phoneSettings(), n);
}

/**
 * The tick's step 4: takes the outbox whole (a rename, so `tell` writes a new one meanwhile), sends
 * or holds each notice, and records each sent one, so a tick killed part-way never sends twice. `when` may put one
 * off to a later tick, or drop it: a block the checkup is looking at, or has put right.
 */
export async function deliver(at: Date = now(), when: (n: Notice) => 'now' | 'later' | 'never' = () => 'now'): Promise<string[]> {
  const lines: string[] = [];
  const dir = path.join(stateDir(), 'notify');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(outboxPath())) {
    try {
      fs.renameSync(outboxPath(), path.join(dir, `sending-${localStamp(at).replace(/[:T-]/g, '')}-${process.pid}.jsonl`));
    } catch {
      /* another tick took it */
    }
  }
  const sent = alreadySent();
  for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('sending-')).sort()) {
    const file = path.join(dir, f);
    const notices = readText(file).split(/\r?\n/).filter(Boolean).map((l) => {
      try {
        return JSON.parse(l) as Notice;
      } catch {
        return null;
      }
    }).filter((n): n is Notice => !!n);
    let held = 0;
    for (const n of notices) {
      const id = noticeId(n);
      if (sent.has(id)) continue;
      const due = when(n);
      if (due === 'later') {
        appendJsonl(outboxPath(), n);
        continue;
      }
      if (due === 'never') continue;
      if (isHeld(n, at)) {
        // Held in Status.md before it's marked done, so a tick stopped in between can't lose it; added once only.
        const h: Held = { time: displayTime(new Date(n.at)), kind: heldKind(n.key), item: n.item, text: n.text };
        const line = `${h.time} | ${h.kind} | ${h.item} | ${h.text}`;
        withLock(() => {
          const now = readHeld().map((x) => `${x.time} | ${x.kind} | ${x.item} | ${x.text}`);
          if (!now.includes(line)) writeStatus({ held: [...now, line] });
        });
        held++;
      } else {
        const problem = await send(n);
        lines.push(`sent: ${n.text}${problem ? ` (${problem})` : ''}`);
      }
      fs.mkdirSync(path.dirname(sentLog()), { recursive: true });
      fs.appendFileSync(sentLog(), JSON.stringify({ id, at: localStamp(at), held: isHeld(n, at) }) + '\n');
      sent.add(id);
    }
    if (held) lines.push(`held for the morning: ${held}`);
    fs.rmSync(file, { force: true });
  }
  return lines;
}

/** A notice straight into the outbox, outside the transitions (the tick's "back after a restart", the summary). */
export function queueNotice(n: Omit<Notice, 'at'> & { at?: string }): void {
  appendJsonl(outboxPath(), { at: localStamp(), ...n });
}

// ---------------------------------------------------------------- the 9 AM summary

const KIND_WORDS: [string, (n: number) => string][] = [
  ['ready', (n) => `${n} ready to review`],
  ['decision', (n) => `${n} decision${n === 1 ? '' : 's'} waiting`],
  ['blocked', (n) => `${n} blocked`],
  ['merged', (n) => `${n} merged`],
  ['other', (n) => `${n} other change${n === 1 ? '' : 's'}`],
];

/** summary.md's line for the held notices, exactly. */
export function summaryLine(held: Held[]): string {
  if (!held.length) return 'Overnight: nothing to review.';
  const parts = KIND_WORDS.map(([k, words]) => [held.filter((h) => h.kind === k).length, words] as const).filter(([n]) => n > 0).map(([n, words]) => words(n));
  return `Overnight: ${parts.join(', ')}. The Queue view has them.`;
}

/** wst check summary-line --text "…": the form, and each count equal to the held notices of its kind. */
export function checkSummaryLine(text: string): { ok: boolean; lines: string[] } {
  const want = summaryLine(readHeld());
  return text === want ? { ok: true, lines: ['The line matches the held notices.'] } : { ok: false, lines: [`The line should read: ${want}`] };
}

/** The night's top three findings (the night began yesterday), by the packet kit's own order. */
function tonightsFindings(): string[] {
  const yesterday = new Date(now());
  yesterday.setDate(yesterday.getDate() - 1);
  return topFindings(readFindingNotes(path.join(workVault(), 'Findings')), { night: displayTime(yesterday).split(' ')[0] }).map((f) => f.name);
}

/** The summary session's closer: the line, then each finding with its screenshot; held cleared, once a day. */
export function sendSummary(args: Args): string[] {
  return withLock(() => {
    const status = readStatus();
    const today = displayTime().split(' ')[0];
    if (String(status.last_summary ?? '') === today) throw new Refusal(`The summary was sent today already (${today}).`);
    const held = readHeld();
    // --tonight: the kernel counts and picks by itself, so there's nothing to look up, format or miscount.
    const picked = args.tonight ? tonightsFindings() : [];
    const none = !!args.none || (!!args.tonight && !held.length && !picked.length);
    const text = args.tonight ? summaryLine(held) : flag(args, 'text');
    const findings = args.tonight ? picked : flags(args, 'finding');
    if (none && (held.length || findings.length)) throw new Refusal(`--none, but there are ${held.length} held notices and ${findings.length} findings.`);
    if (!none) {
      const c = checkSummaryLine(text);
      if (!c.ok) throw new Refusal(c.lines.join(' '));
      if (findings.length > 3) throw new Refusal('At most three findings.');
      queueNotice({ item: '', key: `summary:${today}`, text, urgent: true, title: 'Overnight' });
      for (const note of findings) {
        const file = note.endsWith('.md') ? note : path.join(workVault(), 'Findings', `${note}.md`);
        if (!fs.existsSync(file)) throw new Refusal(`No finding note ${file}.`);
        const n = readNote(file);
        const title = n.text.match(/^# (.+)$/m)?.[1] ?? path.basename(file, '.md');
        const image = n.text.match(/!\[\[([^\]|]+\.(?:png|jpe?g))/i)?.[1] ?? '';
        queueNotice({ item: '', key: `summary-finding:${n.name}`, text: `${String(n.props.kind ?? 'finding')}: ${title}`, urgent: true, title: 'Finding', attach: image ? path.join(workVault(), image) : '' });
      }
    }
    writeStatus({ held: [], last_summary: today });
    return [none ? 'Nothing overnight; nothing sent.' : `The summary goes out with ${findings.length} finding(s).`];
  });
}
