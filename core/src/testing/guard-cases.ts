// The commands the guard's tests try besides guard.md's own examples, each with the rule that refuses it ('' is allowed).
// One table, so the first owner's rules and the rules for any owner are held to the same.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GuardContext } from '../guard.ts';

export interface GuardCase { command: string; stage: string; rule: string; item?: string; check?: string }

/** guard.md's own placeholders for its examples: Mailpit on 21125, the slot's ports 18180, 4210, 4310, 21125, 28125. */
export const PORTS = { mailpit_port: '21125', slot_ports: '18180|4210|4310|21125|28125', source: 'test' };
export const PAGES = ['https://www.knottyyoga.com/', 'https://www.knottyyoga.com/sitemap.xml', 'https://www.knottyyoga.com/api/health'];

export const GUARD_CASES: GuardCase[] = [
  { stage: 'breakit', rule: 'G21', command: 'curl https://example.com/' },
  { stage: 'explore', rule: 'G21', command: 'curl https://example.com/' },
  { stage: 'build', rule: '', command: 'curl https://example.com/' },
  { stage: 'build', rule: '', command: 'npm install left-pad' },
  { stage: 'breakit', rule: 'G22', command: 'npm install left-pad' },
  { stage: 'breakit', rule: 'G21', command: 'curl -m 5 http://localhost:18080/api/health' },
  { stage: 'breakit', rule: '', command: 'curl -m 5 http://127.0.0.1:18180/api/health' },
  { stage: 'breakit', rule: '', command: 'playwright-cli open http://localhost:4310/my/membership' },
  { stage: 'breakit', rule: 'G21', command: 'git clone https://github.com/x/y' },
  { stage: 'breakit', rule: 'G22', command: 'git fetch origin' },
  { stage: 'breakit', rule: 'G23', command: 'echo sq0atp-123' },
  { stage: 'breakit', rule: 'G24', command: 'type %USERPROFILE%\\.wst\\credit_key' },
  { stage: 'breakit', rule: 'G24', command: 'Get-ChildItem Env:' },
  { stage: 'breakit', rule: 'G24', command: 'echo $env:CLAUDE_CODE_OAUTH_TOKEN' },
  { stage: 'breakit', rule: 'G24', command: 'cat ~/.claude/.credentials.json' },
  { stage: 'breakit', rule: 'G24', command: 'Get-Content claude_token' },
  { stage: 'breakit', rule: 'G24', command: 'wst saveClaudeToken' },
  { stage: 'breakit', rule: '', command: 'Send-MailMessage -To a@example.com -SmtpServer localhost -Port 21125' },
  { stage: 'breakit', rule: 'G20', command: 'Send-MailMessage -To a@example.com -SmtpServer localhost -Port 25' },
  { stage: 'build', rule: 'G25', command: 'wst dev knottyyoga build' },
  { stage: '', item: '', check: 'live-site', rule: '', command: 'curl -m 10 -s https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: '', command: 'curl -m 10 -s https://www.knottyyoga.com/sitemap.xml' },
  { stage: '', item: '', check: 'live-site', rule: '', command: 'curl -m 10 -X GET https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl -X POST https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl --request PUT https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl -d a=1 https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl -da=1 https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl -XPOST https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl --request=DELETE https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl --json {} https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'wget --post-data=a https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'wget --method=PUT https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'Invoke-RestMethod -Method:Post https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: '', command: 'curl -s -XGET https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: '', command: 'curl -s -I https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'Invoke-WebRequest -Method Post https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl https://www.knottyyoga.com/api/health' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl https://www.knottyyoga.com/admin' },
  { stage: '', item: '', check: 'live-site', rule: 'G12', command: 'curl https://www.knottyyoga.com/ https://www.knottyyoga.com/admin' },
  { stage: '', item: '', check: '', rule: 'G12', command: 'curl -m 10 -s https://www.knottyyoga.com/' },
  { stage: 'build', item: 'Beta 1', check: 'live-site', rule: 'G12', command: 'curl -m 10 -s https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'something-else', rule: 'G12', command: 'curl -m 10 -s https://www.knottyyoga.com/' },
  { stage: '', item: '', check: 'live-site', rule: 'G1', command: 'curl -s https://www.knottyyoga.com/ ; git push origin x' },
];

export const contextOf = (c: GuardCase): GuardContext => ({ command: c.command, stage: c.stage, item: c.item ?? 'Beta 1', check: c.check ?? '', cwd: '.' });

const OWNERS = path.join(import.meta.dirname, '..', '..', '..', 'owners');

/** A kept owner.config with `change` made to it (undefined takes a setting out), as the one in use. */
export function useOwner(which: 'first-owner' | 'example', change: Record<string, unknown> = {}): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wst-owner-')), 'owner.config');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(OWNERS, which, 'owner.config'), 'utf8')) as object, ...change }, null, 2));
  process.env.WST_OWNER_CONFIG = file;
  return file;
}
