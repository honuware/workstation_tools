// The guard (D8, D17, 7.4): what no stream session may run. Its rules are guard.md's patterns; this
// file only fills in the slot's ports, applies the stage limits, and checks the one exception (E1)
// in code. It fails closed: guard.md unreadable, a pattern that doesn't compile, a placeholder it
// can't fill, or a stream.json it can't read, and every command is refused. With the rules for any owner
// (workflow\rules\guard.md) the owner's own lists fill placeholders too (protect.ts), and so does a list that's missing.
import fs from 'node:fs';
import path from 'node:path';
import { loadGuardRules } from './definitions.ts';
import type { GuardRule } from './definitions.ts';
import { getRepo, listRepos, slotPlace } from './items.ts';
import { generalRules } from './owner.ts';
import { ownersPatterns, unprotected } from './protect.ts';

export interface GuardContext {
  command: string;
  /** WST_STAGE: the rules with an Applies to line are checked only in those stages. */
  stage: string;
  /** WST_ITEM, WST_CHECK: E1 is only for the live-site check, never a stage or the dispatcher. */
  item: string;
  check: string;
  /** Where the session runs: the nearest stream.json above it gives the slot's ports. */
  cwd: string;
}

export interface GuardVerdict {
  allow: boolean;
  rule: string;
  reason: string;
}

/** Matches nothing: a placeholder with no slot behind it, so G20 and G21 refuse every address. */
const NOTHING = '(?!)';

export interface SlotPorts {
  mailpit_port: string;
  slot_ports: string;
  source: string;
}

function findStreamJson(cwd: string): string {
  let dir = path.resolve(cwd || '.');
  for (;;) {
    const file = path.join(dir, 'stream.json');
    if (fs.existsSync(file)) return file;
    const up = path.dirname(dir);
    if (up === dir) return '';
    dir = up;
  }
}

/** The slot's ports from its stream.json (and its repo note for Mailpit). Throws when stream.json can't be read. */
export function slotPorts(cwd: string): SlotPorts {
  const file = findStreamJson(cwd);
  if (!file) return { mailpit_port: NOTHING, slot_ports: NOTHING, source: 'no stream.json' };
  let s;
  try {
    s = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (e) {
    throw new Error(`${file} can't be read: ${(e as Error).message}`);
  }
  const ports: number[] = [s.server?.port, s.ui?.port, s.ui?.walkthroughPort].map(Number).filter((n) => n > 0);
  let mailpit = Number(s.mailpit?.port) || 0;
  let mailpitWeb = Number(s.mailpit?.webPort) || 0;
  if ((!mailpit || !mailpitWeb) && s.repo && s.slot) {
    try {
      const place = slotPlace(getRepo(String(s.repo)), String(s.slot));
      mailpit ||= place.mailpitPort;
      mailpitWeb ||= place.mailpitWebPort;
    } catch {
      /* no repo note: no Mailpit port, so no mail address is allowed */
    }
  }
  if (mailpit) ports.push(mailpit);
  if (mailpitWeb) ports.push(mailpitWeb);
  return { mailpit_port: mailpit ? String(mailpit) : NOTHING, slot_ports: ports.length ? [...new Set(ports)].join('|') : NOTHING, source: file };
}

export function compileRule(rule: GuardRule, ports: Pick<SlotPorts, 'mailpit_port' | 'slot_ports'>): RegExp {
  let own: Record<string, string> | null = null;
  const filled = rule.pattern.replace(/\{([a-z_]+)\}/g, (whole, name: string) => (name === 'mailpit_port' || name === 'slot_ports' ? ports[name] : (own ??= ownersPatterns())[name] ?? whole));
  const left = filled.match(/\{([a-z_]+)\}/);
  if (left) throw new Error(`${rule.id}'s pattern has {${left[1]}}, which the guard can't fill`);
  return new RegExp(filled, 'im');
}

// ---------------------------------------------------------------- E1, the live-site exception

const URL = /https?:\/\/[^\s"'`<>|;)]+/gi;

/** E1's four conditions (guard.md); the fourth holds because every other rule is still checked. */
export function liveSiteAllows(g: GuardContext, pages: string[]): boolean {
  if (g.check !== 'live-site' || g.item || g.stage) return false;
  // Any method but GET: curl -X POST, -XPOST, --request=PUT, wget --method, PowerShell -Method Post.
  if (/(^|\s)(-X\s*|--request[\s=]+|--method[\s=]+|-Method[\s:]+)["']?(?!GET\b)\w/i.test(g.command)) return false;
  // Anything that sends a body (and so a POST): curl -d/--data*/-F/--form*/-T/--json, wget --post-*, -Body, -InFile.
  if (/(^|\s)(-d|--data(-raw|-binary|-urlencode|-ascii)?|-F|--form(-string)?|-T|--upload-file|--json|--post-data|--post-file|--body-data|--body-file|-Body|-InFile)(\s|=|$)/i.test(g.command)) return false;
  if (/(^|\s)-d\S/.test(g.command)) return false;
  const urls = g.command.match(URL) ?? [];
  if (!urls.length) return false;
  return urls.every((u) => pages.includes(u) && !new globalThis.URL(u).pathname.includes('/api/'));
}

function livePages(): string[] {
  try {
    return listRepos().flatMap((r) => r.liveSitePages);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- the verdict

export function guardCommand(g: GuardContext, rules?: GuardRule[], ports?: SlotPorts, pages?: () => string[]): GuardVerdict {
  let general = false;
  try {
    general = generalRules();
    if (!rules) {
      const open = general ? unprotected() : '';
      if (open) return { allow: false, rule: 'never_touch', reason: `The guard doesn't know what to protect, so it refuses everything: ${open}.` };
    }
    rules ??= loadGuardRules();
  } catch (e) {
    return { allow: false, rule: 'guard.md', reason: `The guard can't read its rules, so it refuses everything: ${(e as Error).message}` };
  }
  try {
    ports ??= slotPorts(g.cwd);
  } catch (e) {
    return { allow: false, rule: 'stream.json', reason: `The guard can't read the slot's ports, so it refuses everything: ${(e as Error).message}` };
  }
  for (const rule of rules) {
    if (!rule.id.startsWith('G')) continue;
    if (rule.appliesTo.length && !rule.appliesTo.includes(g.stage)) continue;
    let pattern: RegExp;
    try {
      pattern = compileRule(rule, ports);
    } catch (e) {
      return { allow: false, rule: rule.id, reason: `guard.md's ${rule.id} doesn't compile, so the guard refuses everything: ${(e as Error).message}` };
    }
    if (!pattern.test(g.command)) continue;
    // An owner's list can name more than sites (a server, a mail host): with the pages taken out, nothing of it may be left.
    if (rule.id === 'G12' && liveSiteAllows(g, (pages ?? livePages)()) && !(general && pattern.test(g.command.replace(URL, ' ')))) continue;
    return { allow: false, rule: rule.id, reason: `Refused by the stream guard, ${rule.id} (${rule.title}). guard.md says why; a session never runs this. If the work needs it, say so in the note and call \`wst escalateToHuman\`. If it was only text you were writing (a note, a commit message), write it with the Edit or Write tool: the guard reads a shell command whole, a heredoc's text too.` };
  }
  return { allow: true, rule: '', reason: '' };
}
