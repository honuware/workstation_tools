// Driving a scenario's world as the machine would (Phase 9): ticks, then waiting while sessions run,
// until the scenario's condition holds or nothing more happens; Mason's own steps in between. Batch
// requests go to files (WST_BATCH_FAKE) and are answered here by `claude -p` on the plan, the request's
// model and text unchanged, since a scenario has no credit key to send them with.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getItem, listItems, prop, readStatus } from '../items.ts';
import type { Item } from '../items.ts';
import { runsDir, stateDir } from '../paths.ts';
import { claudeProgram, sessionState } from '../sessions.ts';
import { tick } from '../tick.ts';
import { ownerAlive, readText } from '../vault.ts';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Every run folder in the world, oldest first. */
export function allRuns(): string[] {
  if (!fs.existsSync(runsDir())) return [];
  return fs.readdirSync(runsDir()).sort().flatMap((day) => fs.readdirSync(path.join(runsDir(), day)).sort().map((r) => path.join(runsDir(), day, r)));
}

/**
 * The run folders made from now on (whose names start with `prefix`), as a function to call later. By
 * name, not by count: the folders sort by name, so a new `dispatcher-…` comes before an old `toy-…`.
 */
export function newRunsSince(prefix = ''): () => string[] {
  const known = new Set(allRuns());
  return () => allRuns().filter((r) => !known.has(r) && path.basename(r).startsWith(prefix));
}

/**
 * Claude Code's own words when a session ended at the plan's usage limit ("You've hit your 5-hour
 * limit · resets 10:10am"), or ''. Run 0827's scenario 18 was cut off this way and scored as four failures.
 */
export function usageLimitHit(run: string): string {
  const file = path.join(run, 'session.jsonl');
  if (!fs.existsSync(file)) return '';
  for (const line of readText(file).split(/\r?\n/).reverse()) {
    if (!line.includes('"result"')) continue;
    try {
      const j = JSON.parse(line) as { type?: string; result?: unknown };
      const m = j.type === 'result' ? String(j.result ?? '').match(/You've hit your [^\n]*limit[^\n]*/) : null;
      if (m) return m[0];
    } catch {
      /* a partial line */
    }
  }
  return '';
}

function runnerAlive(run: string): boolean {
  try {
    const r = JSON.parse(readText(path.join(run, 'runner.json')));
    return ownerAlive(Number(r.pid), Number(r.started) || undefined);
  } catch {
    return fs.existsSync(path.join(run, 'session.json')) && !fs.existsSync(path.join(run, 'end.json')) && sessionState(run).state === 'alive';
  }
}

/** Sessions still running (a stage, the dispatcher, the summary), and gates in the queue. */
export function busy(): string[] {
  const out = allRuns().filter(runnerAlive);
  const running = path.join(stateDir(), 'queue', 'running.json');
  if (fs.existsSync(running)) {
    try {
      const j = JSON.parse(readText(running));
      if (ownerAlive(Number(j.pid), Number(j.started) || undefined)) out.push(`gate ${j.job}`);
    } catch {
      /* being written */
    }
  }
  return out;
}

export interface DriveOptions {
  /** Stop when this holds (checked after each tick and its sessions). */
  until: () => boolean;
  /** Mason's steps: called when the world is quiet; return true if it changed something. */
  onQuiet?: () => boolean;
  /** Give up after this long. */
  maxMinutes: number;
  log: (line: string) => void;
  /** Run folders of sessions the scenario planted, which look alive and never end: not waited for. */
  planted?: string[];
}

export interface DriveResult { ticks: number; reached: boolean; timedOut: boolean; why: string }

/**
 * Tick, wait for what it started, answer batch requests, repeat. Quiet twice in a row with nothing new
 * (no session started, no batch answered, Mason's step changed nothing) ends it.
 */
export async function drive(o: DriveOptions): Promise<DriveResult> {
  const deadline = Date.now() + o.maxMinutes * 60_000;
  let ticks = 0;
  let quiet = 0;
  for (;;) {
    if (o.until()) return { ticks, reached: true, timedOut: false, why: '' };
    if (Date.now() > deadline) return { ticks, reached: false, timedOut: true, why: `still going after ${o.maxMinutes} minutes` };
    const newRuns = newRunsSince();
    forceBatchCollection();
    const t = await tick({ _: [] });
    ticks++;
    for (const l of t.out) if (l !== 'Nothing to do.') o.log(`tick ${ticks}: ${l}`);
    await sleep(3000);
    // A session the scenario planted (a live-looking runner) never ends: don't wait for it.
    while (busy().filter((b) => !o.planted?.includes(b)).length && Date.now() < deadline) await sleep(5000);
    const answered = answerBatches(o.log);
    const started = newRuns().length;
    const limit = newRuns().map(usageLimitHit).find(Boolean);
    if (limit) throw new Error(`stopped by the plan's usage limit (${limit}); this run says nothing about the scenario, so run it again`);
    if (o.until()) return { ticks, reached: true, timedOut: false, why: '' };
    if (started || answered) {
      quiet = 0;
      continue;
    }
    if (o.onQuiet?.()) {
      quiet = 0;
      continue;
    }
    if (++quiet >= 2) return { ticks, reached: false, timedOut: false, why: 'nothing more happened' };
  }
}

/** The tick collects batches every ten minutes; a scenario can't wait that long. */
function forceBatchCollection(): void {
  const file = path.join(stateDir(), 'tick.json');
  if (!fs.existsSync(file)) return;
  try {
    const j = JSON.parse(readText(file));
    delete j.collected;
    fs.writeFileSync(file, JSON.stringify(j, null, 2));
  } catch {
    /* being written */
  }
}

// ---------------------------------------------------------------- batch requests, answered on the plan

interface FakeRequest { custom_id: string; params: { model: string; system: { text: string }[]; messages: { content: any[] }[] } }

/** Answers each request file in WST_BATCH_FAKE that has no results yet. Returns how many batches it answered. */
export function answerBatches(log: (l: string) => void): number {
  const folder = process.env.WST_BATCH_FAKE;
  if (!folder || !fs.existsSync(folder)) return 0;
  let answered = 0;
  for (const f of fs.readdirSync(folder).filter((x) => x.endsWith('.requests.jsonl'))) {
    const id = f.replace('.requests.jsonl', '');
    const results = path.join(folder, `${id}.results.jsonl`);
    if (fs.existsSync(results)) continue;
    const lines: string[] = [];
    for (const l of readText(path.join(folder, f)).split(/\r?\n/).filter(Boolean)) {
      const r: FakeRequest = JSON.parse(l);
      lines.push(JSON.stringify(answerOne(r, path.join(folder, id))));
    }
    fs.writeFileSync(results, lines.join('\n') + '\n');
    log(`batch ${id}: ${lines.length} request(s) answered on the plan`);
    answered++;
  }
  return answered;
}

function answerOne(r: FakeRequest, dir: string): unknown {
  fs.mkdirSync(dir, { recursive: true });
  const images: string[] = [];
  const parts: string[] = [];
  for (const block of r.params.messages[0].content) {
    if (block.type === 'text') parts.push(block.text);
    if (block.type === 'image') {
      const file = path.join(dir, `${r.custom_id}-${images.length + 1}.${block.source.media_type === 'image/jpeg' ? 'jpg' : 'png'}`);
      fs.writeFileSync(file, Buffer.from(block.source.data, 'base64'));
      images.push(file);
    }
  }
  const prompt = [
    r.params.system.map((s) => s.text).join('\n\n'),
    '',
    parts.join('\n\n'),
    images.length ? `\nThe images, in order (read each with the Read tool before answering):\n${images.map((f, i) => `${i + 1}. ${f}`).join('\n')}` : '',
    '\nAnswer exactly as the instructions above ask, with nothing before or after the answer.',
  ].join('\n');
  const c = claudeProgram();
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  const run = spawnSync(c.program, [...c.prefix, '-p', '--model', r.params.model, '--output-format', 'json', '--max-turns', String(images.length + 3), '--setting-sources', 'local', '--allowedTools', 'Read'], {
    input: prompt, encoding: 'utf8', env, windowsHide: true, timeout: 900_000, maxBuffer: 64 * 1024 * 1024,
  });
  try {
    const j = JSON.parse(run.stdout);
    fs.appendFileSync(path.join(dir, '..', 'spend.jsonl'), JSON.stringify({ id: r.custom_id, usd: Number(j.total_cost_usd ?? 0) }) + '\n');
    if (j.is_error) throw new Error(String(j.result ?? j.subtype));
    return { custom_id: r.custom_id, result: { type: 'succeeded', message: { model: r.params.model, content: [{ type: 'text', text: String(j.result ?? '') }], usage: j.usage ?? {} } } };
  } catch (e) {
    return { custom_id: r.custom_id, result: { type: 'errored', error: { error: { message: `answered on the plan: ${(e as Error).message || run.stderr}`.slice(0, 500) } } } };
  }
}

// ---------------------------------------------------------------- the end of a run

/** Stops every session and gate the world still has running (a run that timed out), with their children. */
export function stopEverything(): void {
  const pids: number[] = [];
  for (const run of allRuns()) {
    try {
      const r = JSON.parse(readText(path.join(run, 'runner.json')));
      if (ownerAlive(Number(r.pid), Number(r.started) || undefined)) pids.push(Number(r.pid));
    } catch {
      /* not running */
    }
  }
  const running = path.join(stateDir(), 'queue', 'running.json');
  try {
    const j = JSON.parse(readText(running));
    if (ownerAlive(Number(j.pid))) pids.push(Number(j.pid));
  } catch {
    /* none */
  }
  for (const pid of pids) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true });
    else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
}

/** The spend of every session the world ran (their stream-json results), and of the batch answers. */
export function worldSpend(root: string): { usd: number; sessions: number } {
  let usd = 0;
  let sessions = 0;
  for (const run of allRuns()) {
    const end = path.join(run, 'end.json');
    if (!fs.existsSync(end)) continue;
    sessions++;
    try {
      usd += Number(JSON.parse(readText(end)).spend ?? 0);
    } catch {
      /* half-written */
    }
  }
  const batches = path.join(root, 'batches', 'spend.jsonl');
  if (fs.existsSync(batches)) for (const l of readText(batches).split(/\r?\n/).filter(Boolean)) usd += Number(JSON.parse(l).usd ?? 0);
  const judge = path.join(root, 'judge-spend.jsonl');
  if (fs.existsSync(judge)) for (const l of readText(judge).split(/\r?\n/).filter(Boolean)) usd += Number(JSON.parse(l).usd ?? 0);
  return { usd: Math.round(usd * 100) / 100, sessions };
}

/** An item, or null when there's none of that name (yet). */
export function maybeItem(name: string): Item | null {
  try {
    return getItem(name);
  } catch {
    return null;
  }
}

export const statusOf = (name: string): string => {
  const i = maybeItem(name);
  return i ? prop(i, 'status') : '';
};

export const itemNames = (): string[] => listItems().map((i) => i.name);
export const status = (): Record<string, unknown> => readStatus();
