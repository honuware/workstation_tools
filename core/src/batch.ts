// Batch requests (8.5, Workflow.md § Batch requests, plan D18 *Batches*): one question in, one answer
// out, no tools, through the Message Batches API at half price, paid with the credit. A closer can't
// wait on the network, so it leaves a request "due" in the state folder; the tick sends what's due,
// collects every open batch every ten minutes, writes each answer where the table says, resends a
// batch not back in 24 hours once, and moves an item on when every batch it waits on is in.
//
// The fixed instructions go first, in the system prompt, marked for caching; `## This request` is
// the user message; `## Done when` is never sent. WST_BATCH_FAKE=<folder> swaps the API for files
// (tests, C2): a request batch is written there, and its answers are read from <id>.results.jsonl.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import { appendSeen, readSeen, seenDecision, today as seenToday } from '../../packet/checks/baselines.mts';
import type { CaptureResult } from '../../packet/checks/summary.mts';
import { isChangedStep, latestRun, walkthroughLines } from './checks.ts';
import { addSpend, creditSettings, creditView, mayStart } from './credit.ts';
import { budget, loadWorkflow } from './definitions.ts';
import { itemSlug, getFinding, getItem, getRepo, list, listFindings, listItems, num, prop, readStatus, SLOT_LETTERS, slotPlace, writeStatus } from './items.ts';
import type { Item } from './items.ts';
import { appendJsonl, parseArgs, Refusal, releaseSlot, STAGE_BUDGETS, tell, writeItem, writeNoteBody } from './kernel.ts';
import type { TransitionKey } from './transitions.ts';
import type { Args } from './kernel.ts';
import { overHours, overHoursLine } from './hours.ts';
import { ownerName } from './owner.ts';
import { runsDir, displayTime, localStamp, now, stateDir, toolsDir, workflowDir, workVault } from './paths.ts';
import { replaysDir } from './replays.ts';
import { blockItem, cloudSlotRefusal, mergeSlot, recordDecision } from './state.ts';
import { loadHosts } from './hosts.ts';
import { replayingInSlot } from './replays.ts';
import { createTask, madeTonight, nightOf, writeFinding } from './tasks.ts';
import { linkTarget, ownerAlive, readTable, readText, setSection, VaultError, withLock } from './vault.ts';
import type { PropertyValue } from './vault.ts';

// ---------------------------------------------------------------- the table and the prices

export interface RequestDef { name: string; model: string; effort: string; prompt: string; maxTokens: number }

export function requestDefs(dir = workflowDir()): Map<string, RequestDef> {
  const text = readText(path.join(dir, 'Workflow.md'));
  const out = new Map<string, RequestDef>();
  for (const r of readTable(text, 'Workflow.md', 'Batch requests', ['Request', 'Model', 'Effort', 'Prompt', 'Sent by', 'The answer goes to', 'Max output tokens'])) {
    out.set(r.cells.Request, { name: r.cells.Request, model: r.cells.Model, effort: r.cells.Effort, prompt: r.cells.Prompt, maxTokens: Number(r.cells['Max output tokens']) });
  }
  return out;
}

export interface Price { input: number; output: number; cacheWrite: number; cacheRead: number }

export function batchPrices(dir = workflowDir()): Map<string, Price> {
  const text = readText(path.join(dir, 'Workflow.md'));
  const out = new Map<string, Price>();
  for (const r of readTable(text, 'Workflow.md', 'The credit', ['Model', 'Input', 'Output', 'Cache write', 'Cache read'])) {
    out.set(r.cells.Model, { input: Number(r.cells.Input), output: Number(r.cells.Output), cacheWrite: Number(r.cells['Cache write']), cacheRead: Number(r.cells['Cache read']) });
  }
  return out;
}

export interface Usage { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }

/** P1: a batch answer's cost, at the batch prices. */
export function requestCost(model: string, u: Usage, prices = batchPrices()): number {
  const p = prices.get(model);
  if (!p) throw new VaultError(`Workflow.md § The credit has no batch price for ${model}.`);
  return ((u.input_tokens ?? 0) * p.input + (u.output_tokens ?? 0) * p.output + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite + (u.cache_read_input_tokens ?? 0) * p.cacheRead) / 1_000_000;
}

// ---------------------------------------------------------------- a request's text

/** Placeholders that change only when the owner edits a file, so they may sit in the cached part. */
export const STABLE = new Set(['owner', 'design_rules', 'house_rules', 'proposed_decided']);
/** Placeholders whose value is image files, one per line: attached after the text. */
const IMAGES = new Set(['capture', 'contact_sheets', 'frames']);

export interface PromptParts { fixed: string; request: string }

/** The prompt file in its two parts: from `## Fixed instructions` up to `## This request`, and from there up to `## Done when`. */
export function promptParts(text: string, label: string): PromptParts {
  const lines = text.split(/\r?\n/);
  const at = (h: string): number => lines.findIndex((l) => l.trim() === h);
  const fixedAt = at('## Fixed instructions');
  const requestAt = at('## This request');
  if (fixedAt < 0 || requestAt < 0 || requestAt < fixedAt) throw new VaultError(`${label} needs "## Fixed instructions" and, after it, "## This request".`);
  let end = lines.findIndex((l, i) => i > requestAt && l.trim() === '## Done when');
  if (end < 0) end = lines.length;
  return { fixed: lines.slice(fixedAt, requestAt).join('\n').trim(), request: lines.slice(requestAt + 1, end).join('\n').trim() };
}

/** `wst check cache-order`'s rule: nothing but a stable placeholder before `## This request`. */
export function cacheOrderProblems(text: string, label: string): string[] {
  let parts: PromptParts;
  try {
    parts = promptParts(text, label);
  } catch (e) {
    return [(e as Error).message];
  }
  return [...parts.fixed.matchAll(/\{([a-z_]+)\}/g)].filter((m) => !STABLE.has(m[1])).map((m) => `{${m[1]}} comes before "## This request", so the start of each request would differ and nothing would be cached.`);
}

type Block = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: 'image/png' | 'image/jpeg'; data: string } };

export interface BuiltRequest { custom_id: string; params: { model: string; max_tokens: number; system: { type: 'text'; text: string; cache_control: { type: 'ephemeral' } }[]; messages: { role: 'user'; content: Block[] }[]; output_config?: { effort: string } } }

function fill(text: string, values: Record<string, string>, label: string, images: string[]): string {
  const missing = new Set<string>();
  const out = text.replace(/\{([a-z_]+)\}/g, (whole, k: string) => {
    const v = values[k];
    if (v === undefined || v === '') {
      missing.add(k);
      return whole;
    }
    if (IMAGES.has(k)) {
      const files = v.split(/\r?\n/).filter(Boolean);
      const first = images.length + 1;
      images.push(...files);
      return files.length === 1 ? `(image ${first}, attached below)` : `(images ${first} to ${images.length}, attached below, in this order)`;
    }
    return v;
  });
  if (missing.size) throw new Refusal(`${label} has no value for ${[...missing].map((m) => `{${m}}`).join(', ')}; a request is never sent with a hole in it.`);
  return out;
}

/** One request of the batch: the fixed part cached in the system prompt, this request's part and its images as the user message. */
export function buildRequest(def: RequestDef, customId: string, values: Record<string, string>, model = def.model): BuiltRequest {
  const label = `prompts\\${def.prompt}.md`;
  const parts = promptParts(readText(path.join(workflowDir(), 'prompts', `${def.prompt}.md`)), label);
  const images: string[] = [];
  values = { owner: ownerName(), ...values };
  const fixed = fill(parts.fixed, values, label, images);
  if (images.length) throw new VaultError(`${label}: an image placeholder sits in the fixed part.`);
  const request = fill(parts.request, values, label, images);
  const content: Block[] = [{ type: 'text', text: request }];
  for (const file of images) {
    content.push({ type: 'image', source: { type: 'base64', media_type: /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png', data: fs.readFileSync(file).toString('base64') } });
  }
  return {
    custom_id: customId,
    params: {
      model, max_tokens: def.maxTokens,
      system: [{ type: 'text', text: fixed, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content }],
      output_config: { effort: def.effort },
    },
  };
}

// ---------------------------------------------------------------- the API, or files standing in for it

export interface Answer { custom_id: string; ok: boolean; text: string; usage: Usage; model: string; error: string }

interface Transport {
  send(requests: BuiltRequest[]): Promise<string>;
  /** A batch of `count` requests made since `since` that isn't one of `known`: a send that timed out may have made it. */
  find(since: Date, count: number, known: string[]): Promise<string | null>;
  ended(id: string): Promise<boolean>;
  results(id: string): Promise<Answer[]>;
}

function fakeTransport(folder: string): Transport {
  return {
    async send(requests) {
      fs.mkdirSync(folder, { recursive: true });
      const n = fs.readdirSync(folder).filter((f) => f.endsWith('.requests.jsonl')).length + 1;
      const id = `msgbatch_fake_${String(n).padStart(3, '0')}`;
      fs.writeFileSync(path.join(folder, `${id}.requests.jsonl`), requests.map((r) => JSON.stringify(r)).join('\n') + '\n');
      // `timeout-next`: the batch is made, but its answer doesn't come in time (12/21).
      const late = path.join(folder, 'timeout-next');
      if (fs.existsSync(late)) {
        fs.rmSync(late);
        throw new Anthropic.APIConnectionTimeoutError({ message: 'Request to api.anthropic.com timed out after 120s' });
      }
      return id;
    },
    async find(since, count, known) {
      if (!fs.existsSync(folder)) return null;
      const made = fs.readdirSync(folder).filter((f) => f.endsWith('.requests.jsonl')).sort()
        .map((f) => ({ id: f.replace(/\.requests\.jsonl$/, ''), file: path.join(folder, f) }))
        .filter((b) => !known.includes(b.id) && fs.statSync(b.file).mtimeMs >= since.getTime() - 60_000 && readText(b.file).split(/\r?\n/).filter(Boolean).length === count);
      return made[0]?.id ?? null;
    },
    async ended(id) {
      return fs.existsSync(path.join(folder, `${id}.results.jsonl`));
    },
    async results(id) {
      return readText(path.join(folder, `${id}.results.jsonl`)).split(/\r?\n/).filter(Boolean).map((l) => toAnswer(JSON.parse(l)));
    },
  };
}

function toAnswer(r: any): Answer {
  const res = r.result ?? {};
  if (res.type !== 'succeeded') return { custom_id: r.custom_id, ok: false, text: '', usage: {}, model: '', error: res.type === 'errored' ? `errored: ${res.error?.error?.message ?? res.error?.type ?? ''}` : String(res.type) };
  const text = (res.message?.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  return { custom_id: r.custom_id, ok: true, text, usage: res.message?.usage ?? {}, model: res.message?.model ?? '', error: '' };
}

function apiTransport(): Transport {
  // The key is read here, into this client only; never into an environment, a prompt or a record.
  const client = new Anthropic({ apiKey: fs.readFileSync(creditSettings().keyFile, 'utf8').trim(), timeout: 120_000 });
  return {
    async send(requests) {
      // No retries: a retried create after a timeout could make (and bill) a second batch.
      // Ten minutes: on 12/21 the API took over 120s to answer 50 to 80 MB screenshots batches; the client gave up,
      // the batches were made all the same, and each was sent (and paid for) again every ten minutes, 30 in all.
      const b = await client.messages.batches.create({ requests: requests as any }, { maxRetries: 0, timeout: CREATE_TIMEOUT_MS });
      return b.id;
    },
    async find(since, count, known) {
      for await (const b of client.messages.batches.list({ limit: 100 })) {
        if (new Date(b.created_at).getTime() < since.getTime() - 60_000) break;
        const c = b.request_counts;
        if (!known.includes(b.id) && c.processing + c.succeeded + c.errored + c.canceled + c.expired === count) return b.id;
      }
      return null;
    },
    async ended(id) {
      return (await client.messages.batches.retrieve(id)).processing_status === 'ended';
    },
    async results(id) {
      const out: Answer[] = [];
      for await (const r of await client.messages.batches.results(id)) out.push(toAnswer(r));
      return out;
    },
  };
}

const CREATE_TIMEOUT_MS = 10 * 60_000;
const LOOK_FOR_MS = 30 * 60_000;

/** A send whose answer didn't come in time: the batch may have been made all the same. */
const mayHaveGone = (e: unknown): boolean => e instanceof Anthropic.APIConnectionTimeoutError || /timed out/i.test(String((e as Error)?.message ?? ''));

const transport = (): Transport => (process.env.WST_BATCH_FAKE ? fakeTransport(process.env.WST_BATCH_FAKE) : apiTransport());

// ---------------------------------------------------------------- the records

/** What a batch is for: which closer's or tick's request, and what waits on it. */
export type Purpose = 'screenshots' | 'closer look' | 'design' | 'triage' | 'sorting' | 'platform text';

export interface RequestMeta { custom_id: string; request: string; model: string; [k: string]: string }

export interface BatchRecord {
  id: string;
  purpose: Purpose;
  item: string;
  sent: string;
  resends: number;
  state: 'open' | 'in' | 'resent' | 'lost';
  /** The batch this one resends. */
  resendOf?: string;
  requests: RequestMeta[];
  /** Kept so a resend sends exactly the same. */
  file: string;
  cost?: number;
  /** Why it can't be collected, and since when: the hourly checkup looks at it. */
  problem?: string;
  problem_since?: string;
}

export const batchesDir = (): string => path.join(stateDir(), 'batches');
const recordFile = (id: string): string => path.join(batchesDir(), `${id}.json`);

export function readRecord(id: string): BatchRecord {
  return JSON.parse(readText(recordFile(id)));
}

function writeRecord(r: BatchRecord): void {
  fs.mkdirSync(batchesDir(), { recursive: true });
  const tmp = recordFile(r.id) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(r, null, 2));
  fs.renameSync(tmp, recordFile(r.id));
}

export function allRecords(): BatchRecord[] {
  if (!fs.existsSync(batchesDir())) return [];
  return fs.readdirSync(batchesDir()).filter((f) => f.endsWith('.json')).map((f) => {
    try {
      return JSON.parse(readText(path.join(batchesDir(), f))) as BatchRecord;
    } catch {
      return null;
    }
  }).filter((r): r is BatchRecord => !!r);
}

/** Status.md's open_batches, from the records (state.md: id, kind, item, sent, resends, what waits on it). Under the lock. */
function writeOpenBatches(): void {
  const lines = allRecords().filter((r) => r.state === 'open').map((r) => `${r.id} | ${r.purpose} | ${r.item || '(none)'} | ${r.sent} | ${r.resends} | ${r.requests.length} request(s)`);
  writeStatus({ open_batches: lines });
}

// ---------------------------------------------------------------- due requests (from the closers)

export interface Due {
  purpose: Purpose;
  item: string;
  findings?: string[];
  at: string;
  /** Why it couldn't be sent, since when, and the last try: it stays due, and the hourly checkup looks at it. */
  problem?: string;
  problem_since?: string;
  tried?: string;
}
/** A request that couldn't be sent is tried again this often. */
const RETRY_MS = 10 * 60_000;

const dueDir = (): string => path.join(batchesDir(), 'due');

/** A closer asks for a batch: the tick sends it. Written whole (a rename), so a crash never leaves half a request. */
export function queueDue(purpose: Purpose, item: string, extra: Partial<Due> = {}): void {
  fs.mkdirSync(dueDir(), { recursive: true });
  const file = path.join(dueDir(), `${Date.now()}-${process.pid}-${purpose.replace(/\W+/g, '-')}.json`);
  fs.writeFileSync(file + '.tmp', JSON.stringify({ purpose, item, at: localStamp(), ...extra }));
  fs.renameSync(file + '.tmp', file);
}

export function dueRequests(): { file: string; due: Due }[] {
  if (!fs.existsSync(dueDir())) return [];
  return fs.readdirSync(dueDir()).filter((f) => f.endsWith('.json')).sort().map((f) => ({ file: path.join(dueDir(), f), due: JSON.parse(readText(path.join(dueDir(), f))) as Due }));
}

// ---------------------------------------------------------------- sending

export interface Planned { request: BuiltRequest; meta: RequestMeta }

/** The mark written just before a batch goes out, and removed once its record is written. */
export function sendingMark(key: string): string {
  return path.join(batchesDir(), 'sending', `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.json`);
}

/**
 * Sends with the mark in place, so a tick stopped between the send and the record never sends
 * (and pays for) it a second time: the next tick finds the mark and gives up on it instead.
 */
async function sendOnce(mark: string, requests: BuiltRequest[], t: Transport = transport()): Promise<string> {
  fs.mkdirSync(path.dirname(mark), { recursive: true });
  fs.writeFileSync(mark, JSON.stringify({ at: localStamp(), since: now().toISOString(), requests: requests.length }));
  try {
    return await t.send(requests);
  } catch (e) {
    // Refused or unreachable before anything was made: it may be sent again. Timed out: it may have been made, so the
    // mark stays, and the next try looks for the batch before anything is sent again.
    if (!mayHaveGone(e)) fs.rmSync(mark, { force: true });
    throw e;
  }
}

function recordSent(id: string, purpose: Purpose, item: string, planned: Planned[], at: Date): BatchRecord {
  const file = path.join(batchesDir(), `${id}.requests.jsonl`);
  fs.writeFileSync(file, planned.map((p) => JSON.stringify(p.request)).join('\n') + '\n');
  const record: BatchRecord = { id, purpose, item, sent: localStamp(at), resends: 0, state: 'open', requests: planned.map((p) => p.meta), file };
  writeRecord(record);
  return record;
}

/** Sends one batch, if the credit allows it (P7). Returns its record, or why it wasn't sent. */
export async function sendBatch(purpose: Purpose, item: string, planned: Planned[], at: Date = now(), key = ''): Promise<{ record: BatchRecord | null; why: string }> {
  if (!planned.length) return { record: null, why: 'nothing to send' };
  fs.mkdirSync(batchesDir(), { recursive: true });
  // `key` names the request (the due file); without one, every call is its own.
  const intent = sendingMark(key || `${planned.map((p) => p.meta.custom_id).join('|')} ${Date.now()} ${process.pid}`);
  let record: BatchRecord | null = null;
  if (fs.existsSync(intent)) {
    const mark = JSON.parse(readText(intent));
    const sentAs = String(mark.id ?? '');
    if (!sentAs) {
      // Timed out, or a tick stopped while sending: a batch it made is taken as this request's, and nothing is sent again.
      const since = new Date(String(mark.since ?? ''));
      const found = Number.isNaN(since.getTime()) ? null : await transport().find(since, planned.length, allRecords().map((r) => r.id));
      // The API can make a big batch minutes after its send timed out (12/21: eight minutes), so it is looked for again
      // for half an hour before it is taken as lost; it is never sent again either way.
      if (!found && at.getTime() - since.getTime() < LOOK_FOR_MS) throw new Error(`its send timed out at ${displayTime(since)}, and the batch it may have made is looked for again before anything is sent`);
      if (!found) return { record: null, why: 'a tick was stopped while sending it, so it may have gone already; it is not sent twice' };
      record = recordSent(found, purpose, item, planned, at);
      fs.writeFileSync(intent, JSON.stringify({ at: localStamp(), id: found }));
    } else {
      // Sent and recorded by a tick stopped before it finished: finish its bookkeeping, don't send again.
      record = allRecords().find((r) => r.id === sentAs) ?? null;
      if (!record) return { record: null, why: `it went as ${sentAs}, but that batch has no record` };
    }
  } else {
    const prices = batchPrices();
    const cap = planned.reduce((n, p) => n + requestCost(p.meta.model, { output_tokens: p.request.params.max_tokens, input_tokens: 20_000 }, prices), 0);
    const verdict = mayStart(purpose === 'platform text' ? 'daily' : 'items', cap, at);
    if (!verdict.ok) return { record: null, why: verdict.why };
    const id = await sendOnce(intent, planned.map((p) => p.request));
    record = recordSent(id, purpose, item, planned, at);
    fs.writeFileSync(intent, JSON.stringify({ at: localStamp(), id }));
  }
  const sent = record;
  withLock(() => {
    writeOpenBatches();
    if (item) {
      const it = getItem(item);
      // A retry can come after the answers did, when the item no longer waits for them, or waits for a later batch: back on
      // it, the old one passes for the next one's (12/23, a design recheck never asked for).
      const over = sent.state !== 'open' && (prop(it, 'status') !== 'waiting-batch' || prop(it, 'waiting_since') > sent.sent);
      if (!over && !list(it, 'batches').includes(sent.id)) writeItem(it, { batches: [...list(it, 'batches'), sent.id] });
    }
  });
  return { record: sent, why: '' };
}

// ---------------------------------------------------------------- what each purpose sends

const isPhone = (c: { size: string }): boolean => c.size.startsWith('phone');
const isDesktop = (c: { size: string }): boolean => c.size === 'desktop' || c.size === 'wide';
const sizeWidth = (size: string): string => ({ 'phone-small': '360', 'phone-se': '375', phone: '390', 'phone-large': '430', 'phone-320': '320', 'phone-landscape': '844', tablet: '768', 'tablet-landscape': '1024', desktop: '1280', wide: '2560' } as Record<string, string>)[size] ?? size;

export function seenFile(platform = 'win32'): string {
  return path.join(workVault(), 'media', platform === 'win32' ? 'Baselines' : 'Baselines-linux', 'seen.md');
}

/** The captures of the item's latest run that a model looks at (Workflow.md § Batch requests; P3's step). */
export function screenshotPlan(item: Item, step: number): Planned[] {
  const run = latestRun(item.name);
  if (!run) return [];
  const defs = requestDefs();
  const haiku = defs.get('screenshot review')!;
  const sonnet = defs.get('screenshot review, closer look')!;
  const seen = readSeen(seenFile(run.data.platform));
  const out: Planned[] = [];
  for (const s of run.data.steps ?? []) {
    const captures = (s.checks?.captures ?? []) as CaptureResult[];
    const stepChanged = isChangedStep(s);
    for (const c of captures) {
      if (!seenDecision(c.hash, seen).send) continue;
      if (step >= 2 && !isPhone(c) && !isDesktop(c)) continue;
      const flagged = c.findings.some((f) => !f.expected && f.severity !== 'info');
      // Sonnet: the phone captures of a changed step, and anything a script flagged; from step 1, only what's flagged.
      const closer = flagged || (step === 0 && stepChanged && isPhone(c));
      const values = captureValues(run.folder, s, c);
      // A step can capture more than one screen (stepKey "C2" and "C2-person"), with the same capture ids: the
      // custom id is made from the stepKey, as a batch with two alike is refused whole.
      const stepKey = c.stepKey || s.id;
      const customId = `${stepKey}-${c.id}`.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 62);
      out.push({ request: buildRequest(haiku, `h-${customId}`.slice(0, 64), values), meta: { custom_id: `h-${customId}`.slice(0, 64), request: haiku.name, model: haiku.model, step: s.id, stepKey, capture: c.id, size: c.size, engine: c.engine, hash: c.hash, run: run.folder } });
      if (closer) out.push({ request: buildRequest(sonnet, `s-${customId}`.slice(0, 64), { ...values, haiku_findings: '(not yet: this request went with Haiku\'s, in the same batch)' }), meta: { custom_id: `s-${customId}`.slice(0, 64), request: sonnet.name, model: sonnet.model, step: s.id, stepKey, capture: c.id, size: c.size, engine: c.engine, hash: c.hash, run: run.folder } });
    }
  }
  return out;
}

function captureValues(runFolder: string, s: { id: string; text: string; expects?: { text: string }[] }, c: CaptureResult): Record<string, string> {
  const marksFile = path.join(runFolder, (c.marked ?? c.file).replace(/\.marked\.png$|\.png$/, '.marks.json'));
  let marks = '(none)';
  try {
    marks = (JSON.parse(readText(marksFile)) as { n?: number; number?: number; role?: string; name?: string }[]).map((m, i) => `${m.n ?? m.number ?? i + 1}. ${m.role ?? ''} "${m.name ?? ''}"`).join('\n') || '(none)';
  } catch {
    /* no marks file: none listed */
  }
  const scripts = c.findings.filter((f) => !f.expected && f.severity !== 'info');
  return {
    step: s.id, step_text: s.text || s.id, expect: (s.expects ?? []).map((e) => e.text).join('; ') || '(nothing listed)',
    size: `${sizeWidth(c.size)} px (${c.size})`, engine: c.engine,
    script_findings: scripts.length ? scripts.map((f, i) => `${i + 1}. ${f.source} ${f.kind}: ${f.detail}`).join('\n') : '- none',
    marks, capture: path.join(runFolder, c.marked ?? c.file),
  };
}

function designPlan(item: Item, step: number): Planned[] {
  const run = latestRun(item.name);
  const def = requestDefs().get('design')!;
  const steps = (run?.data.steps ?? []).filter(isChangedStep);
  const sheets = steps.map((s) => s.checks?.contactSheet).filter((x): x is string => !!x).map((f) => path.join(run!.folder, f));
  // The screenshot reviews' findings, and the layout script's (a page that scrolls sideways at 320 px, DR9):
  // design sees contact sheets of the viewport, where what runs off the edge is simply not there.
  const findings = steps.map((s) => {
    const captures = s.checks?.captures ?? [];
    const found = captures.flatMap((c) => c.findings.filter((f) => f.source === 'review' || (f.source === 'layout' && !f.expected)).map((f) => `${f.source === 'layout' ? `layout script at ${c.size}` : 'review'}: ${f.kind}: ${f.detail}`));
    return `- ${s.id}: ${found.length ? [...new Set(found)].join('; ') : 'nothing found'}`;
  }).join('\n');
  const rules = path.join(workflowDir(), 'Design rules.md');
  const model = step >= 3 ? 'claude-sonnet-5-6' : def.model;
  const values: Record<string, string> = {
    ...stringValues(item), design_rules: fs.existsSync(rules) ? readText(rules) : '', review_findings: findings || '- none', contact_sheets: sheets.join('\n'),
  };
  return [{ request: buildRequest(def, 'design', values, model), meta: { custom_id: 'design', request: def.name, model, steps: steps.map((s) => s.id).join(',') } }];
}

/** An item with no plan doc (a bug fix) is described by its finding, or failing that by its own note: never a hole. */
function withoutPlan(item: Item): Record<string, string> {
  const finding = linkTarget(item.props.finding);
  const body = (t: string): string => t.replace(/^---\r?\n[\s\S]*?\n---\r?\n/, '').trim();
  let text = '';
  try {
    if (finding) text = body(getFinding(finding).text);
  } catch {
    /* renamed since: the note says what it's for */
  }
  return { item: item.name, phase: 'none (it has no plan doc: what it fixes follows)', plan_text: text || body(item.text).split(/^## /m)[0].trim() || item.name };
}

function stringValues(item: Item): Record<string, string> {
  const doc = prop(item, 'doc');
  if (!doc || !prop(item, 'phase')) return withoutPlan(item);
  let plan = '';
  try {
    const lines = readText(doc).split(/\r?\n/);
    const head = lines.findIndex((l) => new RegExp(`^#+ .*\\b${prop(item, 'phase').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(l));
    if (head >= 0) {
      const level = lines[head].match(/^#+/)![0].length;
      const end = lines.findIndex((l, i) => i > head && new RegExp(`^#{1,${level}} `).test(l));
      plan = lines.slice(head, end < 0 ? undefined : end).join('\n');
    }
  } catch {
    plan = '';
  }
  return { item: item.name, phase: prop(item, 'phase'), plan_text: plan || '(the phase text could not be read)' };
}

/**
 * The pages, endpoints and emails the item's changes touch, as its newest break-it run listed them. Not only its
 * current run's: a question asked again while the fix stage runs found no list there, so triage called all eight
 * of the pilot's findings "not part of the item" (12/15).
 */
export function surfaceOf(item: Item): string {
  const run = prop(item, 'run');
  const files = run ? [path.join(run, 'surface.md')] : [];
  const mine = `${itemSlug(item.name)}-breakit-`;
  for (const day of fs.existsSync(runsDir()) ? fs.readdirSync(runsDir()).sort().reverse() : []) {
    const dir = path.join(runsDir(), day);
    if (!fs.statSync(dir).isDirectory()) continue;
    const runs = fs.readdirSync(dir).filter((n) => n.startsWith(mine) && /^\d+$/.test(n.slice(mine.length)));
    files.push(...runs.sort((x, y) => Number(y.slice(mine.length)) - Number(x.slice(mine.length))).map((n) => path.join(dir, n, 'surface.md')));
  }
  const found = files.find((f) => fs.existsSync(f));
  return found ? readText(found) : `(the item reported ${prop(item, 'user_surface') || 'no'} user surface)`;
}

function triagePlan(names: string[]): Planned[] {
  const def = requestDefs().get('triage')!;
  return names.map((name, i) => {
    const f = getFinding(name);
    const related = linkTarget(f.props.related_item);
    const item = related ? getItem(related) : null;
    const open = listFindings().filter((o) => o.name !== f.name && prop(o, 'status') === 'open' && prop(o, 'page') === prop(f, 'page'));
    const touches = item?.text.match(/^\*\*Touches:\*\*\s*(.+)$/m)?.[1] ?? '';
    const values = {
      finding: f.name, finding_text: f.text,
      open_findings: open.length ? open.map((o) => `- ${o.name} (${prop(o, 'fingerprint')})`).join('\n') : '- none',
      surface: item ? surfaceOf(item) : prop(f, 'source') === 'platform' ? "none: this is a studio's request" : 'none: this is an explore finding',
      touches: touches || '(none)', findings_items_tonight: String(madeTonight()),
    };
    const id = `t${i + 1}`;
    return { request: buildRequest(def, id, values), meta: { custom_id: id, request: def.name, model: def.model, finding: f.name } };
  });
}

/**
 * The entries of an item's Opportunities for improvement that are to be sorted: each `- **O<n>**` line with its nested
 * lines, less those withdrawn (a nested `- Withdrawn:` line). An entry is never removed or renumbered, so the only way
 * a stage takes back one that isn't one is to withdraw it (12/18: a walkthrough told its entry wasn't one deleted it,
 * then was refused for deleting it, and was blocked).
 */
export function opportunityEntries(text: string): string {
  const section = text.match(/^## Opportunities for improvement\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? '';
  const blocks: string[][] = [];
  for (const line of section.split(/\r?\n/)) {
    if (/^- \*\*O\d+\*\*/.test(line)) blocks.push([line]);
    else if (/^\s+\S/.test(line) && blocks.length) blocks[blocks.length - 1].push(line);
  }
  return blocks.filter((b) => !b.slice(1).some((l) => /^\s+- Withdrawn:/.test(l))).map((b) => b.join('\n')).join('\n');
}

function sortingPlan(item: Item): Planned[] {
  const def = requestDefs().get('sorting your tweaks')!;
  const entries = opportunityEntries(item.text);
  if (!entries) return [];
  const read = (f: string): string => (fs.existsSync(f) ? readText(f) : '');
  const values = {
    entries, design_rules: read(path.join(workflowDir(), 'Design rules.md')), house_rules: read(path.join(workflowDir(), 'House rules.md')) || '(none)',
    proposed_decided: read(path.join(workVault(), 'Proposed rules.md')) || '(none)', item: item.name, phase: prop(item, 'phase') || '(none)',
  };
  return [{ request: buildRequest(def, 'sorting', values), meta: { custom_id: 'sorting', request: def.name, model: def.model } }];
}

/**
 * A request that couldn't be made or that the API refused. It stays due, so it goes once its cause is put right, and
 * the item says why it waits, once: on 12/16 a design request no one could make was dropped and asked for again
 * every two minutes for five hours, with a line in the note each time.
 */
function cantSend(file: string, due: Due, why: string, at: Date): void {
  const kept: Due = { ...due, problem: why, problem_since: due.problem_since ?? localStamp(at), tried: localStamp(at) };
  fs.writeFileSync(file + '.tmp', JSON.stringify(kept));
  fs.renameSync(file + '.tmp', file);
  if (due.item && due.problem !== why) withLock(() => writeItem(getItem(due.item), { waiting: `the ${due.purpose} request can't be sent: ${why}` }));
}

/**
 * The findings the night cap held come back the next night, once a night and as many as it has room for: bugs first,
 * then the oldest. They're triaged again, replayed first if they never were, since what they saw may be fixed or filed
 * by now. One whose item is still being worked on waits for it to end: open, it would count as that item's own.
 */
export function releaseHeld(at: Date = now()): string[] {
  const mark = path.join(batchesDir(), 'held-released');
  if (fs.existsSync(mark) && readText(mark).trim() === nightOf(at)) return [];
  const room = budget(loadWorkflow(), 'findings_items_tonight') - madeTonight(at);
  const ended = (f: Item): boolean => {
    const related = linkTarget(f.props.related_item);
    try {
      return !related || ['completed', 'dropped', 'rejected'].includes(prop(getItem(related), 'status'));
    } catch {
      return true;
    }
  };
  const bugsFirst = (f: Item): number => (prop(f, 'kind') === 'bug' ? 0 : 1);
  const held = listFindings().filter((f) => prop(f, 'status') === 'waiting-night-cap' && ended(f))
    .sort((a, b) => bugsFirst(a) - bugsFirst(b) || a.name.localeCompare(b.name)).slice(0, Math.max(room, 0));
  if (!held.length) return [];
  for (const f of held) writeFinding(f, { status: 'open', decision: '' }, 'back from the night cap: triaged again', '', false);
  queueDue('triage', '', { findings: held.map((f) => f.name) });
  fs.mkdirSync(path.dirname(mark), { recursive: true });
  fs.writeFileSync(mark, nightOf(at));
  return [`${held.length} finding(s) the night cap held go to triage again`];
}

/** Sends what the closers left due. A due request the credit can't pay for marks the check skipped (P6); one that can't be sent holds up no other. */
export async function sendDue(at: Date = now()): Promise<string[]> {
  const lines: string[] = [];
  const step = creditView(at).step;
  for (const { file, due } of dueRequests()) {
    let item: Item | null = null;
    try {
      item = due.item ? getItem(due.item) : null;
    } catch {
      fs.rmSync(file, { force: true });
      continue;
    }
    if (due.tried && at.getTime() - new Date(due.tried).getTime() < RETRY_MS) continue;
    if (due.purpose === 'triage') {
      // Triage reads `reproduced`: a bug or security finding is replayed first (Workflow.md § Findings).
      const waiting = (due.findings ?? []).filter((n) => needsReplay(n));
      if (waiting.length) {
        startReplays(waiting);
        lines.push(`triage for ${due.item || 'findings'} waits for ${waiting.length} replay(s)`);
        continue;
      }
    }
    let planned: Planned[] = [];
    let sent: { record: BatchRecord | null; why: string };
    try {
      planned = due.purpose === 'screenshots' && item ? screenshotPlan(item, step)
        : due.purpose === 'design' && item ? designPlan(item, step)
          : due.purpose === 'triage' ? triagePlan(due.findings ?? [])
            : due.purpose === 'sorting' && item ? sortingPlan(item)
              : [];
      sent = planned.length ? await sendBatch(due.purpose, due.item, planned, at, path.basename(file)) : { record: null, why: 'nothing to send' };
    } catch (e) {
      lines.push(`${due.purpose} for ${due.item || 'findings'} not sent: ${(e as Error).message}`);
      cantSend(file, due, (e as Error).message, at);
      continue;
    }
    const { record, why } = sent;
    if (record) lines.push(`sent ${record.id}: ${due.purpose} for ${due.item || 'findings'}, ${record.requests.length} request(s)`);
    else {
      lines.push(`${due.purpose} for ${due.item || 'findings'} not sent: ${why}`);
      if (item && why !== 'nothing to send') withLock(() => skipped(getItem(item!.name), due.purpose, why));
      // Every capture seen before: nothing to send, and the step lines already carry the earlier findings.
    }
    fs.rmSync(file, { force: true });
  }
  withLock(() => advanceWaiting(at, lines));
  return lines;
}

const replayMark = (finding: string): string => path.join(replaysDir(), `${finding.replace(/[^\w.-]+/g, '_')}.json`);

/** A bug or security finding with a script and no replay result yet; one whose replay already ran and failed to answer isn't waited on. */
function needsReplay(name: string): boolean {
  let f: Item;
  try {
    f = getFinding(name);
  } catch {
    return false;
  }
  if (!['bug', 'security'].includes(prop(f, 'kind')) || !prop(f, 'replay_script') || prop(f, 'reproduced')) return false;
  const mark = replayMark(name);
  if (!fs.existsSync(mark)) return true;
  const { pid, started } = JSON.parse(readText(mark));
  // A mark with no process yet: the tick that wrote it was stopped before starting the replay (startReplay retries it).
  if (!Number(pid)) return true;
  return ownerAlive(Number(pid), Number(started) || undefined);
}

/**
 * The slot a break-it finding replays in: the one the break-it run left at the build it found the bug in.
 * The item still holds it, or its closer let it go (detached where it was, kernel.ts releaseSlot) and no
 * other item has taken it since. Otherwise '' (an explore finding too): the repo note's night slot.
 */
export function replaySlot(item: Item): string {
  const repo = getRepo(linkTarget(item.props.repo));
  if (prop(item, 'slot')) return slotPlace(repo, prop(item, 'slot')).folder;
  const run = prop(item, 'run');
  let cwd = '';
  try {
    cwd = String(JSON.parse(readText(path.join(run, 'session.json'))).cwd ?? '');
  } catch {
    return '';
  }
  const letter = SLOT_LETTERS.split('').find((l) => path.resolve(slotPlace(repo, l).folder).toLowerCase() === path.resolve(cwd).toLowerCase());
  if (!letter) return '';
  const taken = listItems().some((i) => i.name !== item.name && list(i, 'holds').includes(`slot:${letter}`));
  return taken ? '' : slotPlace(repo, letter).folder;
}

/**
 * A slot no item holds and no replay has, for replays whose own was taken since: a cloud slot first, so the build
 * isn't this machine's. '' when the repo has no slots made yet (the
 * repo note's default then); null when every slot is held: a replay there would break what's running in it.
 */
export function spareSlot(repoName: string): string | null {
  const repo = getRepo(repoName);
  const hosts = loadHosts();
  const cloud = hosts.filter((h) => !cloudSlotRefusal(h, '', 'breakit', hosts)).flatMap((h) => h.slots.get(repoName) ?? []);
  const made = [...cloud, ...'abcdefghij'.slice(0, Math.max(repo.slots, 1))].filter((l) => fs.existsSync(slotPlace(repo, l).folder));
  if (!made.length) return '';
  const free = made.find((l) => !replayingInSlot(l) && !listItems().some((i) => list(i, 'holds').includes(`slot:${l}`)));
  if (free) return slotPlace(repo, free).folder;
  // The merges' slot, idle while a push's CI runs: three long stages held every other one for an hour (12/17). A merge
  // doesn't start in it while a replay runs there (state.ts chooseSlot).
  const merges = mergeSlot(repo);
  const folder = slotPlace(repo, merges).folder;
  return fs.existsSync(folder) && !listItems().some((i) => list(i, 'holds').includes(`slot:${merges}`)) ? folder : null;
}

/** Starts `wst replay <findings>` in the background, once, all of them on one build (it queues like any gate). */
function startReplays(names: string[]): void {
  const todo = names.filter((name) => {
    const mark = replayMark(name);
    if (!fs.existsSync(mark)) return true;
    // Marked first, then started: a mark with no process, older than two minutes, is a start a killed tick never made.
    const { pid } = JSON.parse(readText(mark));
    return !Number(pid) && Date.now() - fs.statSync(mark).mtimeMs >= 120_000;
  });
  const bySlot = new Map<string, string[]>();
  for (const name of todo) {
    let folder: string | null = '';
    try {
      const related = linkTarget(getFinding(name).props.related_item);
      folder = related ? replaySlot(getItem(related)) || spareSlot(linkTarget(getItem(related).props.repo)) : '';
    } catch {
      /* no item: the default slot */
    }
    if (folder === null) continue;   // no free slot: the next tick tries again
    bySlot.set(folder, [...(bySlot.get(folder) ?? []), name]);
  }
  for (const [folder, some] of bySlot) {
    for (const name of some) {
      fs.mkdirSync(path.dirname(replayMark(name)), { recursive: true });
      fs.writeFileSync(replayMark(name), JSON.stringify({ pid: 0, at: localStamp() }));
    }
    const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(toolsDir(), 'core', 'src', 'wst.ts'), 'replay', ...some, ...(folder ? ['--slot', folder] : [])], {
      detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, WST_ITEM: '', WST_STAGE: '', WST_RUN: '' },
    });
    child.unref();
    for (const name of some) fs.writeFileSync(replayMark(name), JSON.stringify({ pid: child.pid ?? 0, started: Date.now(), at: localStamp(), slot: folder }));
  }
}

function noteLine(item: Item, line: string): void {
  writeNoteBody(item, (t) => t.replace(/\s*$/, `\n\n*${displayTime()}: ${line}*\n`));
}

/** P6, and a batch not back after its resend: the item goes on without the check, and its note says so. */
function skipped(item: Item, purpose: Purpose, why: string): void {
  const check = purpose === 'design' ? 'design' : purpose === 'triage' ? 'breakit' : 'screenshots';
  // A design that won't come counts as answered (with nothing), so the item goes on to the owner.
  writeItem(item, { skipped_checks: [...new Set([...list(item, 'skipped_checks'), check])], ...(purpose === 'design' ? { design_answered: 'skipped', design_defects: 0 } : {}) });
  if (purpose === 'design') writeNoteBody(getItem(item.name), (t) => setSection(t, 'Design', [`**Skipped:** ${why}.`]));
  else noteLine(getItem(item.name), `The ${purpose} check was skipped: ${why}.`);
}

// ---------------------------------------------------------------- collecting

/** Every ten minutes: each open batch that's ended is read and its answers written; one not back in 24 hours is resent once, then given up. */
export async function collectBatches(at: Date = now()): Promise<string[]> {
  const lines: string[] = [];
  const open = allRecords().filter((x) => x.state === 'open');
  // The client (and the key file it reads) only when there's a batch to ask about: no credit, no key, no call.
  const t = open.length ? transport() : null;
  for (const r of open) {
    if (!t) break;
    try {
      await collectOne(r, t, at, lines);
    } catch (e) {
      const why = (e as Error).message;
      lines.push(`${r.id} can't be collected: ${why}`);
      // What it wrote before it failed stays; only a record still open says why.
      const left = readRecord(r.id);
      if (left.state === 'open') writeRecord({ ...left, problem: why, problem_since: left.problem_since ?? localStamp(at) });
    }
  }
  withLock(() => advanceWaiting(at, lines));
  return lines;
}

/** One open batch: read if it has ended, resent or given up if it's late. */
async function collectOne(r: BatchRecord, t: Transport, at: Date, lines: string[]): Promise<void> {
  if (await t.ended(r.id)) {
    const answers = await t.results(r.id);
    const prices = batchPrices();
    let cost = 0;
    const dir = path.join(batchesDir(), r.id);
    fs.mkdirSync(dir, { recursive: true });
    for (const a of answers) {
      const meta = r.requests.find((m) => m.custom_id === a.custom_id);
      if (meta && a.ok) cost += requestCost(meta.model, a.usage, prices);
      fs.writeFileSync(path.join(dir, `${a.custom_id}.md`), a.ok ? a.text : `(no answer: ${a.error})`);
    }
    if (cost) addSpend(r.purpose === 'platform text' ? 'daily' : 'items', cost, `${r.purpose} batch ${r.id}`, r.item, at, true);
    // A tick killed after the answers were written but before the record says so doesn't write them twice.
    const written = path.join(dir, 'written');
    withLock(() => {
      if (!fs.existsSync(written)) {
        writeAnswers(r, answers);
        fs.writeFileSync(written, localStamp(at));
      }
      writeRecord({ ...r, state: 'in', cost, problem: undefined, problem_since: undefined });
      writeOpenBatches();
    });
    lines.push(`${r.id} is in: ${answers.filter((a) => a.ok).length} of ${r.requests.length} answered, ${cost.toFixed(4)} USD`);
    return;
  }
  if (at.getTime() - new Date(r.sent).getTime() < 24 * 3600_000) return;
  const limit = budget(loadWorkflow(), 'batch_resends');
  if (r.resends < limit) {
    const requests = readText(r.file).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as BuiltRequest);
    const intent = sendingMark(`resend of ${r.id}`);
    if (fs.existsSync(intent)) {
      // A tick was stopped while resending it: the resend may have gone, so it isn't sent again.
      withLock(() => {
        writeRecord({ ...r, state: 'lost' });
        writeOpenBatches();
        if (r.item) skipped(getItem(r.item), r.purpose, 'a tick was stopped while resending the batch, so it was not sent a third time');
      });
      lines.push(`${r.id}: a tick was stopped while resending it; not sent again`);
      return;
    }
    const id = await sendOnce(intent, requests, t);
    const file = path.join(batchesDir(), `${id}.requests.jsonl`);
    writeRecord({ ...r, id, file, sent: localStamp(at), resends: r.resends + 1, resendOf: r.id, state: 'open' });
    writeRecord({ ...r, state: 'resent' });
    fs.copyFileSync(r.file, file);
    fs.rmSync(intent, { force: true });
    withLock(() => {
      if (r.item) {
        const it = getItem(r.item);
        writeItem(it, { batches: list(it, 'batches').map((b) => (b === r.id ? id : b)), batch_resends: num(it, 'batch_resends') + 1 });
      }
      writeOpenBatches();
    });
    lines.push(`${r.id} wasn't back in 24 hours: resent as ${id}`);
  } else {
    withLock(() => {
      writeRecord({ ...r, state: 'lost' });
      writeOpenBatches();
      if (r.item) skipped(getItem(r.item), r.purpose, "the batch didn't come back after a resend");
    });
    lines.push(`${r.id} wasn't back after its resend: ${r.item || 'its findings'} go(es) on without it`);
  }
}

// ---------------------------------------------------------------- writing the answers

function writeAnswers(r: BatchRecord, answers: Answer[]): void {
  const byId = new Map(answers.map((a) => [a.custom_id, a]));
  if (r.purpose === 'screenshots' || r.purpose === 'closer look') return writeScreenshotAnswers(r, byId);
  if (r.purpose === 'design') return writeDesignAnswer(r, byId.get('design'));
  if (r.purpose === 'triage') return writeTriageAnswers(r, byId);
  if (r.purpose === 'sorting') return writeSortingAnswer(r, byId.get('sorting'));
}

/** A screenshot answer as the validator's review-answer check reads it. */
export function parseReviewAnswer(text: string): { verdict: string; checks: string[]; findings: { element: string; kind: string; text: string }[]; problems: string[] } {
  const lines = text.trim().split(/\r?\n/).map((l) => l.trimEnd());
  const problems: string[] = [];
  const verdict = lines.find((l) => l.startsWith('VERDICT:'))?.slice(8).trim() ?? '';
  if (!/^(ok|findings)$/.test(verdict)) problems.push(`VERDICT is "${verdict || '(none)'}", not ok or findings.`);
  const checksAt = lines.indexOf('CHECKS:');
  const findingsAt = lines.indexOf('FINDINGS:');
  if (checksAt < 0 || findingsAt < 0 || findingsAt < checksAt) problems.push('The answer needs CHECKS: and then FINDINGS:.');
  const checks = checksAt >= 0 ? lines.slice(checksAt + 1, findingsAt < 0 ? undefined : findingsAt).filter((l) => l.startsWith('- ') && l !== '- none') : [];
  const findings: { element: string; kind: string; text: string }[] = [];
  for (const l of findingsAt >= 0 ? lines.slice(findingsAt + 1).filter((x) => x.startsWith('- ') && x !== '- none') : []) {
    const m = l.match(/^- (element \d+|page): (broken|cut off|overlapping|unreadable|misaligned|confusing|differs from the step): (.+)$/);
    if (!m) problems.push(`Not a finding line: "${l}".`);
    else findings.push({ element: m[1], kind: m[2], text: m[3] });
  }
  if (verdict === 'ok' && findings.length) problems.push('VERDICT: ok with findings listed.');
  if (verdict === 'findings' && !findings.length) problems.push('VERDICT: findings with none listed.');
  return { verdict, checks, findings, problems };
}

function writeScreenshotAnswers(r: BatchRecord, byId: Map<string, Answer>): void {
  const item = r.item ? getItem(r.item) : null;
  const runFolder = r.requests[0]?.run;
  if (!runFolder || !fs.existsSync(path.join(runFolder, 'walkthrough.json'))) return;
  const file = path.join(runFolder, 'walkthrough.json');
  const data = JSON.parse(readText(file));
  const seen: Parameters<typeof appendSeen>[1] = [];
  for (const meta of r.requests) {
    const a = byId.get(meta.custom_id);
    const step = (data.steps ?? []).find((s: any) => s.id === meta.step);
    const capture = (step?.checks?.captures ?? []).find((c: any) => c.id === meta.capture && (!meta.stepKey || (c.stepKey || step.id) === meta.stepKey));
    if (!a?.ok || !capture) continue;
    const parsed = parseReviewAnswer(a.text);
    if (parsed.problems.length) {
      capture.findings.push({ source: 'review', kind: 'unreadable answer', severity: 'info', detail: `${meta.request}: ${parsed.problems[0]}` });
      continue;
    }
    for (const f of parsed.findings) capture.findings.push({ source: 'review', kind: f.kind, severity: 'warning', selector: f.element, detail: `${meta.model.includes('sonnet') ? 'Sonnet' : 'Haiku'}: ${f.text}` });
    seen.push({ hash: meta.hash, model: meta.model, date: seenToday(), status: parsed.findings.length ? 'open' : 'passed', findings: parsed.findings.map((f) => `${f.element}: ${f.kind}: ${f.text}`).join('; ') });
  }
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  if (seen.length) appendSeen(seenFile(data.platform), seen);
  // The step lines in ## Walkthrough are made from walkthrough.json, so they carry the answers now.
  const run = item ? latestRun(item.name) : null;
  if (item && run && run.folder === runFolder) writeNoteBody(item, (t) => setSection(t, 'Walkthrough', walkthroughLines(run)));
}

export interface DesignAnswer { defects: { rule: string; step: string; width: string; what: string }[]; suggestions: { step: string; width: string; what: string; general: boolean }[]; clean: string; problems: string[] }

/** A design line's step: one of the request's changed steps, several (A1, A3), or ll (a DR28 inconsistency is across them). */
function stepsInRequest(step: string, steps: Set<string>): boolean {
  return step === 'all' || step.split(/\s*,\s*/).every((s) => steps.has(s));
}

export function parseDesignAnswer(text: string, ruleIds: Set<string> | null = null, steps: Set<string> | null = null): DesignAnswer {
  const out: DesignAnswer = { defects: [], suggestions: [], clean: '', problems: [] };
  for (const l of text.trim().split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
    let m = l.match(/^DEFECT: (DR\d+) \| ([^|]+?) \| ([^|]+?) \| (.+)$/);
    if (m) {
      out.defects.push({ rule: m[1], step: m[2], width: m[3], what: m[4] });
      if (ruleIds && !ruleIds.has(m[1])) out.problems.push(`${m[1]} isn't a rule in Design rules.md.`);
      if (steps && !stepsInRequest(m[2], steps)) out.problems.push(`${m[2]} isn't a changed step in the request.`);
      continue;
    }
    m = l.match(/^SUGGESTION: ([^|]+?) \| ([^|]+?) \| (.+?) \| general: (yes|no)$/);
    if (m) {
      out.suggestions.push({ step: m[1], width: m[2], what: m[3], general: m[4] === 'yes' });
      if (steps && !stepsInRequest(m[1], steps)) out.problems.push(`${m[1]} isn't a changed step in the request.`);
      continue;
    }
    m = l.match(/^CLEAN: (.+)$/);
    if (m && !out.clean) {
      out.clean = m[1];
      continue;
    }
    out.problems.push(`Not a DEFECT, SUGGESTION or one CLEAN line: "${l}".`);
  }
  if (out.clean && (out.defects.length || out.suggestions.length)) out.problems.push('CLEAN with defects or suggestions.');
  if (!out.clean && !out.defects.length && !out.suggestions.length) out.problems.push('An empty answer.');
  if (out.defects.length > 12 || out.suggestions.length > 12) out.problems.push('More than 12 defects or suggestions.');
  return out;
}

export function designRuleIds(): Set<string> {
  const file = path.join(workflowDir(), 'Design rules.md');
  return new Set(fs.existsSync(file) ? [...readText(file).matchAll(/\bDR(\d+)\b/g)].map((m) => `DR${m[1]}`) : []);
}

/** submitDesign (the kernel's closer): `## Design` from the answer, in templates\sections\design.md's format. */
export function designSection(a: DesignAnswer, changedSteps: number, at: Date, before: string[] | null): string[] {
  const when = displayTime(at);
  if (before) {
    // The recheck: the first review's section stays, with a line under its header, each defect still there marked,
    // and each one it hadn't seen before added. Those were only counted as "still open" and then dropped, so
    // neither of the pilot's items showed what its recheck had found (12/15).
    const stepsOf = (step: string): string[] => step.split(/\s*,\s*/);
    const same = (line: string, d: DesignAnswer['defects'][number]): boolean => {
      const m = line.match(/^- \*\*D\d+\.\*\* (DR\d+) · ([^·]+?) · /);
      return !!m && m[1] === d.rule && (m[2] === 'all' || d.step === 'all' || stepsOf(m[2]).some((s) => stepsOf(d.step).includes(s)));
    };
    const listed = before.filter((l) => /^- \*\*D\d+\.\*\*/.test(l));
    const fresh = a.defects.filter((d) => !listed.some((l) => same(l, d)));
    const open = listed.filter((l) => a.defects.some((d) => same(l, d))).length;
    const said = [open ? `${open} defect${open === 1 ? '' : 's'} still open` : 'none open', ...(fresh.length ? [`${fresh.length} new`] : [])].join(', ');
    const first = Math.max(0, ...listed.map((l) => Number(l.match(/D(\d+)/)![1]))) + 1;
    const added = fresh.map((d, i) => `- **D${first + i}.** ${d.rule} · ${d.step} · ${d.width}: ${d.what} *(New in the recheck.)*`);
    const out: string[] = [];
    for (let i = 0; i < before.length; i++) {
      // The new ones go at the end of the list: before the blank line above the suggestions.
      if (added.length && before[i].trim() === '### Suggestions') {
        while (out.length && (!out[out.length - 1].trim() || out[out.length - 1] === 'None.')) out.pop();
        out.push(...added.splice(0), '');
      }
      out.push(before[i]);
      if (i === 0) out.push(`*Recheck, ${when}: ${said}.*`);
      if (/^- \*\*D\d+\.\*\*/.test(before[i]) && a.defects.some((d) => same(before[i], d))) {
        let j = i + 1;
        while (j < before.length && /^\s+- /.test(before[j])) out.push(before[j++]);
        out.push('  - Still open after the fix.');
        i = j - 1;
      }
    }
    return [...out, ...added];
  }
  const head = `*Design review, ${when}: ${changedSteps} changed steps, ${a.defects.length} defects, ${a.suggestions.length} suggestions.*`;
  return [
    head, ...(a.clean ? [`*${a.clean}*`] : []), '',
    '### Defects', ...(a.defects.length ? a.defects.map((d, i) => `- **D${i + 1}.** ${d.rule} · ${d.step} · ${d.width}: ${d.what}`) : ['None.']), '',
    '### Suggestions', ...(a.suggestions.length ? a.suggestions.map((s, i) => `- [ ] **S${i + 1}.** ${s.step} · ${s.width}: ${s.what}${s.general ? ' *General.*' : ''}`) : ['None.']),
  ];
}

function writeDesignAnswer(r: BatchRecord, a: Answer | undefined): void {
  const item = getItem(r.item);
  if (!a?.ok) return skipped(item, 'design', `the design request had no answer (${a?.error || 'missing'})`);
  const steps = new Set((r.requests[0]?.steps ?? '').split(',').filter(Boolean));
  const parsed = parseDesignAnswer(a.text, designRuleIds(), steps);
  if (parsed.problems.length) return skipped(item, 'design', `the design answer didn't keep to its form (${parsed.problems[0]})`);
  const recheck = num(item, 'design_fix_rounds') > 0;
  const before = recheck ? (item.text.match(/^## Design\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? '').trimEnd().split(/\r?\n/) : null;
  const lines = designSection(parsed, steps.size, now(), before);
  const written = writeNoteBody(item, (t) => setSection(t, 'Design', lines));
  writeItem(written, { design_defects: parsed.defects.length, design_suggestions: parsed.suggestions.length, design_answered: r.id });
}

export interface TriageAnswer { fields: Record<string, string>; calls: string[]; problems: string[] }

const TRIAGE_FIELDS: [string, RegExp][] = [
  ['FINDING', /.+/], ['REPRODUCED', /^(reproduced|not reproduced|not applicable)$/], ['DUPLICATE', /^(no|yes: .+)$/],
  ['PART OF THE ITEM', /^(yes|no|not applicable)$/], ['PART WHY', /.+/], ['SIGNIFICANT', /^(yes|no|not applicable)$/], ['SIGNIFICANT WHY', /.+/],
  ['OUTCOME', /^(dropped|duplicate|fix in the item|new work item|waiting for the night cap)$/], ['PRIORITY', /^(1 Urgent|2 High|3 Normal|4 Low|none)$/], ['TELL', /^(at once|no)$/],
];
const KIND_PRIORITY: Record<string, string> = { security: '1 Urgent', bug: '1 Urgent', friction: '4 Low', 'dead end': '4 Low', design: '4 Low', 'feature request': '3 Normal' };

/** triage-answer: the fields in order, each a value its list allows, and calls that match the outcome; then R1 to R7 recomputed (C2). */
export function parseTriageAnswer(text: string, finding?: { kind: string; source: string; reproduced: string }, nightCount = 0, nightCap = 10): TriageAnswer {
  const lines = text.trim().split(/\r?\n/).map((l) => l.trim());
  const fields: Record<string, string> = {};
  const problems: string[] = [];
  TRIAGE_FIELDS.forEach(([name, allowed], i) => {
    const l = lines[i] ?? '';
    if (!l.startsWith(`${name}: `)) return problems.push(`Line ${i + 1} isn't "${name}: …" (it's "${l}").`);
    fields[name] = l.slice(name.length + 2).trim();
    if (!allowed.test(fields[name])) problems.push(`${name} is "${fields[name]}", which its list doesn't allow.`);
  });
  if (lines[TRIAGE_FIELDS.length] !== 'CALLS:') problems.push('CALLS: is missing after TELL.');
  const calls = lines.slice(TRIAGE_FIELDS.length + 1).filter(Boolean);
  if (!calls.some((c) => c.startsWith('wst recordDecision '))) problems.push('No `wst recordDecision` call.');
  const creates = calls.filter((c) => c.startsWith('wst createTask '));
  if ((fields.OUTCOME === 'new work item') !== (creates.length === 1)) problems.push('A `createTask` line goes with `new work item`, and only with it.');
  if (calls.some((c) => !/^wst (recordDecision|createTask) /.test(c))) problems.push('A call that is neither recordDecision nor createTask.');
  if (finding && !problems.length) {
    const want = expectedTriage(fields, finding, nightCount, nightCap);
    if (fields.OUTCOME !== want.OUTCOME) problems.push(`OUTCOME is "${fields.OUTCOME}", but the rules give "${want.OUTCOME}".`);
    // These two follow from the outcome and the kind alone: the rules' value is used, never a reason to lose the answer
    // (the pilot, 12/15: "fix in the item" with a work item's priority left a confirmed bug undecided).
    else Object.assign(fields, { PRIORITY: want.PRIORITY, TELL: want.TELL });
  }
  return { fields, calls, problems };
}

/** triage.R1 to R7, from the answer's judgement fields and the finding's facts. */
export function expectedTriage(f: Record<string, string>, finding: { kind: string; source: string; reproduced: string }, nightCount: number, nightCap: number): Record<'OUTCOME' | 'PRIORITY' | 'TELL', string> {
  let outcome: string;
  if ((finding.kind === 'bug' || finding.kind === 'security') && finding.reproduced === 'not reproduced') outcome = 'dropped';
  else if (f.DUPLICATE?.startsWith('yes')) outcome = 'duplicate';
  else if (finding.source === 'explore' || finding.source === 'platform') outcome = 'new work item';
  else if (f['PART OF THE ITEM'] === 'yes' && f.SIGNIFICANT === 'no') outcome = 'fix in the item';
  else outcome = 'new work item';
  if (outcome === 'new work item' && nightCount >= nightCap && finding.kind !== 'security') outcome = 'waiting for the night cap';
  return { OUTCOME: outcome, PRIORITY: outcome === 'new work item' || outcome === 'waiting for the night cap' ? KIND_PRIORITY[finding.kind] : 'none', TELL: finding.kind === 'security' ? 'at once' : 'no' };
}

/** Splits a call line as a shell would: words, and "quoted strings" with \" inside. */
export function splitCall(line: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (const m of line.matchAll(re)) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]);
  return out;
}

/**
 * A checked triage answer's calls, for the finding. createTask goes first: it records the decision itself,
 * and it refuses a finding that recordDecision has already moved off open ("new work item" makes it
 * queued), whichever order the answer gave them in.
 */
export function applyTriageCalls(finding: string, parsed: TriageAnswer): void {
  const ordered = [...parsed.calls].sort((x, y) => Number(/^wst recordDecision /.test(x)) - Number(/^wst recordDecision /.test(y)));
  // Two findings from one batch each named as the other's duplicate would both be dropped and nothing kept
  // (run 0517's scenario 14): a duplicate of a finding that is itself dropped is refused, and stays open.
  // A studio's words are in the request triage read, so nothing it wrote in words of its own goes on: the work item's
  // name and plan line are the kernel's, a duplicate must be of a finding there is, and the decision is the OUTCOME
  // field's (one of a list), with that finding's own name: never the call's --decision.
  const outside = prop(getFinding(finding), 'source') === 'platform';
  let duplicateOf = '';
  if (parsed.fields.OUTCOME === 'duplicate') {
    const target = (parsed.fields.DUPLICATE ?? '').replace(/^yes:\s*/, '').replace(/^\[\[|\]\]$/g, '').trim();
    let dropped = false;
    try {
      const of = getFinding(target);
      duplicateOf = of.name;
      dropped = prop(of, 'status') === 'dropped';
    } catch {
      if (outside) throw new Refusal(`${finding} is named a duplicate of something that isn't a finding.`);
      /* not a finding: the recordDecision below names it as given */
    }
    if (dropped) throw new Refusal(`${finding} is named a duplicate of ${target}, which is itself dropped; nothing would be kept.`);
  }
  // The reason the item's `## Break it` gives under the finding (break-it.md rule 4), from the answer's own fields.
  const f = parsed.fields;
  const because = f.OUTCOME === 'dropped' ? "the kernel's replay of it on the build didn't fail"
    : f.OUTCOME === 'fix in the item' ? [f['PART WHY'], f['SIGNIFICANT WHY']].filter(Boolean).join('; ')
      : f.OUTCOME === 'new work item' ? f['SIGNIFICANT WHY'] || f['PART WHY'] || '' : '';
  for (const call of ordered) {
    const argv = splitCall(call).slice(1);
    const args: Args = parseArgs(argv.slice(1));
    if (argv[0] === 'recordDecision') {
      if (outside) {
        recordDecision({ _: [], finding, decision: duplicateOf ? `duplicate of ${duplicateOf}` : f.OUTCOME });
        continue;
      }
      const decision = flag(args, 'decision');
      const words: Record<string, string> = { dropped: 'dropped: did not reproduce', duplicate: `duplicate of ${(f.DUPLICATE ?? '').replace(/^yes: /, '')}`, 'fix in the item': 'fixed in the item' };
      recordDecision({ ...args, finding, decision: words[decision] ?? decision, because });
    } else if (argv[0] === 'createTask') {
      createTask(outside ? { _: [], finding, priority: f.PRIORITY } : { ...args, finding, priority: f.PRIORITY, because });
    }
  }
}

/**
 * submitTriage (the kernel's closer): checks each answer, then runs its calls. A bad answer (cut off, out of form,
 * or two findings each the other's duplicate) is asked for once more; a second one leaves the finding open, for the owner.
 */
export function writeTriageAnswers(r: BatchRecord, byId: Map<string, Answer>): void {
  const cap = budget(loadWorkflow(), 'findings_items_tonight');
  const askedBefore = new Set(allRecords().filter((x) => x.purpose === 'triage' && x.id !== r.id).flatMap((x) => x.requests.map((q) => q.finding)));
  const again: string[] = [];
  for (const meta of r.requests) {
    const a = byId.get(meta.custom_id);
    let f: Item;
    try {
      f = getFinding(meta.finding);
    } catch {
      continue;
    }
    const facts = { kind: prop(f, 'kind'), source: prop(f, 'source'), reproduced: prop(f, 'reproduced') };
    const parsed = a?.ok ? parseTriageAnswer(a.text, facts, madeTonight(), cap) : { fields: {}, calls: [], problems: [`no answer (${a?.error || 'missing'})`] };
    const refuse = (why: string): void => {
      const retry = !askedBefore.has(f.name);
      appendJsonl(path.join(batchesDir(), r.id, 'triage.jsonl'), { finding: f.name, ok: false, why, again: retry });
      if (retry) {
        again.push(f.name);
        return;
      }
      if (f.props.related_item) {
        const it = getItem(linkTarget(f.props.related_item));
        noteLine(it, `Triage of [[${f.name}]] was refused (${why}); it stays open for you.`);
      }
    };
    if (parsed.problems.length || parsed.fields.FINDING !== f.name) {
      refuse(parsed.problems[0] ?? `it answered for "${parsed.fields.FINDING}"`);
      continue;
    }
    // A call the kernel refuses (a work item from a bug no replay reproduced, say) is a bad answer too: it
    // leaves the finding open for the owner, rather than stopping the tick that collects the batch.
    try {
      applyTriageCalls(f.name, parsed);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      refuse(e.message);
      continue;
    }
    appendJsonl(path.join(batchesDir(), r.id, 'triage.jsonl'), { finding: f.name, ok: true, outcome: parsed.fields.OUTCOME });
  }
  if (again.length) queueDue('triage', r.item, { findings: again });
}

const flag = (a: Args, k: string): string => (typeof a[k] === 'string' ? (a[k] as string) : '');

function writeSortingAnswer(r: BatchRecord, a: Answer | undefined): void {
  if (!a?.ok) return;
  const file = path.join(workVault(), 'Proposed rules.md');
  const head = fs.existsSync(file) ? readText(file).trimEnd() : '# Proposed rules';
  fs.writeFileSync(file, `${head}\n\n## From [[${r.item}]], ${displayTime()}\n\n${a.text.trim()}\n`);
}

// ---------------------------------------------------------------- moving waiting items on

/** An item waiting on batches moves on when every batch it waits on is in (or lost). Under the lock. */
export function advanceWaiting(at: Date, lines: string[]): void {
  const records = new Map(allRecords().map((r) => [r.id, r]));
  for (const item of listItems().filter((i) => prop(i, 'status') === 'waiting-batch')) {
    const ids = list(item, 'batches');
    const stage = prop(item, 'stage');
    // A design batch that's in, with no answer noted on the item, answered an earlier wait: this one's isn't sent yet.
    const asked = (id: string): boolean => records.get(id)?.purpose === 'design' && records.get(id)?.state !== 'in';
    if (stage === 'design' && !prop(item, 'design_answered') && !ids.some(asked)) {
      // The next check: the design request goes once no screenshot batch is open.
      const screenshotsOpen = ids.some((id) => records.get(id)?.state === 'open');
      const due = dueRequests().some((d) => d.due.item === item.name && d.due.purpose === 'design');
      if (!screenshotsOpen && !due && !lines.some((l) => l.includes(`design for ${item.name}`))) {
        queueDue('design', item.name);
        lines.push(`design for ${item.name} is due`);
      }
      continue;
    }
    if (ids.some((id) => records.get(id)?.state === 'open')) continue;
    const mine = ids.map((id) => records.get(id)).filter((r): r is BatchRecord => !!r);
    if (stage === 'breakit') {
      // Not sent yet: its replays are running, or a bad answer is to be asked for again.
      if (dueRequests().some((d) => d.due.item === item.name && d.due.purpose === 'triage')) continue;
      // A triage the credit couldn't pay for (skipped: the findings stay open for the owner) sends no batch to wait on.
      const triageSkipped = list(item, 'skipped_checks').includes('breakit') && !dueRequests().some((d) => d.due.item === item.name && d.due.purpose === 'triage');
      if (!mine.some((r) => r.purpose === 'triage') && !triageSkipped) continue;
      const fixInItem = mine.filter((r) => r.purpose === 'triage').some((r) => fs.existsSync(path.join(batchesDir(), r.id, 'triage.jsonl'))
        && readText(path.join(batchesDir(), r.id, 'triage.jsonl')).includes('"outcome":"fix in the item"'));
      const late = fixInItem && overHours(item);
      if (late) noteLine(item, overHoursLine("the fixes of break it's findings, which stay open", item));
      if (fixInItem && !late) moveOn(item, { status: 'active', stage: 'breakit-fix', stage_state: 'pending' }, 'triageInItem', lines);
      else moveOn(getItem(item.name), { status: 'active', stage: 'walkthrough', stage_state: 'pending' }, late ? 'overTime' : 'triageNoneInItem', lines);
      continue;
    }
    if (stage === 'design') {
      if (!prop(item, 'design_answered')) continue;
      const due = num(item, 'design_defects') > 0 && num(item, 'design_fix_rounds') === 0;
      if (due) moveOn(item, { status: 'active', stage: 'design-fix', stage_state: 'pending', design_answered: '' }, 'designDefects', lines);
      else moveOn(getItem(item.name), { status: 'for-you', stage: 'design', stage_state: 'done', for_you_since: localStamp(at), design_answered: '' }, 'designDone', lines);
    }
  }
}

/** Moves a waiting item by its § Transitions row; the row's words, if it has any, go to the owner once. */
function moveOn(item: Item, values: Record<string, PropertyValue>, key: TransitionKey, lines: string[]): void {
  const records = new Map(allRecords().map((r) => [r.id, r]));
  const keep = list(item, 'batches').filter((id) => records.get(id)?.state === 'open');
  const next: Record<string, PropertyValue> = { batches: keep, ...values };
  if (values.status !== 'waiting-batch') Object.assign(next, { waiting: '', waiting_since: '' });
  if (values.stage !== undefined && values.stage !== prop(item, 'stage')) Object.assign(next, STAGE_BUDGETS);
  // It kept its slot while it waited (closers.ts apply); with the owner, it needs none.
  let problem = '';
  if (values.status === 'for-you' && prop(item, 'slot')) {
    const released = releaseSlot(item);
    problem = released.problem;
    Object.assign(next, released.values);
  }
  let written = writeItem(item, next);
  if (problem) {
    blockItem(written, problem);
    lines.push(`${item.name} is blocked: ${problem}`);
    return;
  }
  const variant = key === 'nextCheckForYou' && list(written, 'skipped_checks').includes('design') && String(readStatus().credit_state) === 'spent' ? 1 : 0;
  const notice = tell(written, key, {}, `${key}:${prop(written, 'run')}`, variant);
  if (notice) written = writeItem(written, { notified: [...list(written, 'notified'), notice] });
  lines.push(`${item.name}: ${prop(written, 'status')} / ${prop(written, 'stage')}`);
}

// ---------------------------------------------------------------- wst sendBatch

/** wst sendBatch --request "<name>" [--item <i>] --values-file <json> [--images a.png,b.png]: one request of any kind (the 6d.4 run's platform text). Prints the batch id. */
export async function sendBatchCommand(args: Args): Promise<{ code: number; out: string[] }> {
  const name = flag(args, 'request');
  const def = requestDefs().get(name);
  if (!def) throw new Refusal(`Workflow.md § Batch requests has no request "${name}".`, 2);
  const valuesFile = flag(args, 'values-file');
  if (!valuesFile || !fs.existsSync(valuesFile)) throw new Refusal('wst sendBatch takes --values-file <a JSON object of the placeholders>.', 2);
  const values = JSON.parse(readText(valuesFile)) as Record<string, string>;
  const purpose: Purpose = name === 'platform text' ? 'platform text' : name === 'triage' ? 'triage' : name === 'design' ? 'design' : name.startsWith('screenshot') ? 'screenshots' : 'sorting';
  const { record, why } = await sendBatch(purpose, flag(args, 'item'), [{ request: buildRequest(def, 'r1', values), meta: { custom_id: 'r1', request: def.name, model: def.model } }]);
  if (!record) throw new Refusal(`Not sent: ${why}.`);
  return { code: 0, out: [record.id] };
}

/** wst batchAnswer <batch id> [r1]: an answer once it's in (the 6d.4 run reads its platform-text answer with it). */
export function batchAnswer(args: Args): { code: number; out: string[] } {
  const id = String(args._[0] ?? '');
  const file = path.join(batchesDir(), id, `${String(args._[1] ?? 'r1')}.md`);
  if (!fs.existsSync(file)) throw new Refusal(`${id} isn't in yet (or has no such request).`);
  return { code: 0, out: [readText(file)] };
}
