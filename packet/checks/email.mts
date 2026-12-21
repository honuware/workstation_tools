// Email: what the walkthrough's server sent, read from Mailpit's API (plan 6b.3, 6b.4).
//
// Each email a step sent is checked for a `{placeholder}` left in it (the server fills
// `{name}` slots with FormatString; one left over is a bug) and for dead links (every http
// link is fetched), then screenshotted at 320 px, as a phone's mail app shows it.
//
// The API is Mailpit's (https://mailpit.axllent.org/docs/api-v1/): GET /api/v1/messages,
// GET /api/v1/message/{id}, DELETE /api/v1/messages. The page for one email is /view/{id}.html.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from './findings.mts';
import { htmlToText, phraseFindings } from './phrases.mts';

export interface MailpitEndpoints {
  /** `http://127.0.0.1:28125` (the web page and API port). */
  web: string;
}

export interface MailSummary { ID: string; Subject: string; Created?: string }
export interface MailMessage { ID: string; Subject: string; HTML: string; Text: string }

export async function listMessages(m: MailpitEndpoints, fetchImpl: typeof fetch = fetch): Promise<MailSummary[]> {
  const response = await fetchImpl(`${m.web}/api/v1/messages?limit=200`);
  if (!response.ok) throw new Error(`Mailpit's message list answered ${response.status}.`);
  const body: any = await response.json();
  return body.messages ?? [];
}

export async function getMessage(m: MailpitEndpoints, id: string, fetchImpl: typeof fetch = fetch): Promise<MailMessage> {
  const response = await fetchImpl(`${m.web}/api/v1/message/${encodeURIComponent(id)}`);
  if (!response.ok) throw new Error(`Mailpit's message ${id} answered ${response.status}.`);
  const body: any = await response.json();
  return { ID: body.ID ?? id, Subject: body.Subject ?? '', HTML: body.HTML ?? '', Text: body.Text ?? '' };
}

/** Empties the mailbox (a walkthrough starts with none, so every email in it is its own). */
export async function clearMessages(m: MailpitEndpoints, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await fetchImpl(`${m.web}/api/v1/messages`, { method: 'DELETE' });
  if (!response.ok) throw new Error(`Mailpit's delete answered ${response.status}.`);
}

/** Every `{word}` slot left in the text: the slot syntax FormatString uses (`{first_name}`). */
export function findPlaceholders(text: string): string[] {
  const withoutStyle = text.replace(/<style\b[\s\S]*?<\/style>/gi, '').replace(/<script\b[\s\S]*?<\/script>/gi, '');
  return [...new Set((withoutStyle.match(/\{[A-Za-z_][A-Za-z0-9_]*\}/g) ?? []))];
}

/** The http(s) links in an email's HTML (href) and plain text, without repeats. */
export function extractLinks(html: string, text: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) out.add(decodeEntities(m[1]));
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) out.add(m[0].replace(/[.,;]+$/, ''));
  return [...out].filter((u) => /^https?:\/\//i.test(u));
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&#x2F;/gi, '/').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
}

export interface LinkResult { url: string; ok: boolean; status: number | null; error?: string }

/** Opens one link: a GET that follows redirects; a 2xx (or 3xx the fetch followed) is open, 4xx and 5xx are dead. */
export async function checkLink(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 10000): Promise<LinkResult> {
  // A timer that keeps the process alive, not AbortSignal.timeout's: a link to a port that refuses (Windows takes a second or
  // two to say so) has nothing else holding the process, and Node ended the test that checked one with a promise still pending.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
  try {
    const response = await fetchImpl(url, { redirect: 'follow', signal: abort.signal, headers: { 'user-agent': 'walkthrough-kit' } });
    await response.arrayBuffer().catch(() => undefined);
    return { url, ok: response.status < 400, status: response.status };
  } catch (error) {
    return { url, ok: false, status: null, error: String((error as Error)?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

export interface EmailResult {
  id: string;
  subject: string;
  placeholders: string[];
  links: LinkResult[];
  screenshot?: string;
  findings: Finding[];
}

export function judgeEmail(message: MailMessage, links: LinkResult[], phrases: string[] = []): EmailResult {
  const placeholders = findPlaceholders(`${message.Subject}\n${message.HTML}\n${message.Text}`);
  const findings: Finding[] = [];
  // The second studio's run (plan 6d.4): none of the studio phrases may be in an email either.
  if (phrases.length) {
    findings.push(...phraseFindings(`email "${message.Subject}"`, `${message.Subject}\n${htmlToText(message.HTML)}\n${message.Text}`, phrases));
  }
  for (const p of placeholders) {
    findings.push({ source: 'email', kind: 'placeholder-left', severity: 'error', detail: `"${message.Subject}" still has ${p}` });
  }
  for (const l of links.filter((x) => !x.ok)) {
    findings.push({ source: 'email', kind: 'dead-link', severity: 'error', detail: `"${message.Subject}" links to ${l.url}, which ${l.status === null ? `didn't open (${l.error})` : `answered ${l.status}`}` });
  }
  return { id: message.ID, subject: message.Subject, placeholders, links, findings };
}

/**
 * The emails that arrived since the last call (`seen` holds the ids already handled): read,
 * checked, and screenshotted at 320 px into `folder`. `open320` makes the page; the kit passes
 * one that opens a new page in its own browser.
 */
export async function checkNewEmails(
  m: MailpitEndpoints,
  seen: Set<string>,
  options: { folder: string; screenshotPage?: (url: string, file: string) => Promise<void>; fetchImpl?: typeof fetch; prefix?: string; phrases?: string[] },
): Promise<EmailResult[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const fresh = (await listMessages(m, fetchImpl)).filter((s) => !seen.has(s.ID));
  const results: EmailResult[] = [];
  for (const summary of fresh) {
    seen.add(summary.ID);
    const message = await getMessage(m, summary.ID, fetchImpl);
    const links = [];
    for (const url of extractLinks(message.HTML, message.Text)) links.push(await checkLink(url, fetchImpl));
    const result = judgeEmail(message, links, options.phrases);
    if (options.screenshotPage) {
      mkdirSync(options.folder, { recursive: true });
      const name = `${options.prefix ?? 'email'}-${String(seen.size).padStart(2, '0')}.png`;
      await options.screenshotPage(`${m.web}/view/${encodeURIComponent(summary.ID)}.html`, join(options.folder, name));
      result.screenshot = name;
    }
    results.push(result);
  }
  return results;
}
